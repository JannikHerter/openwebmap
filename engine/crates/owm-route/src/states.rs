//! The graph a hierarchy is built on: a node per directed road plus what a driver there has to remember, an
//! edge per turn that is allowed. A shortest way in it obeys every rule, so nothing built on top has to know
//! about turns any more.
//!
//! What a road can be reached with ("state"):
//! - a turn restriction over several roads that has begun (`carry`),
//! - the first half of a U-turn on a short road inside a junction (`begun`),
//! - roads only for residents, and streets that lead nowhere, may be used at the start and at the end of a way,
//!   not in its middle: such a road has a state for the start and one for the end ([`Phase`]). Going on from
//!   an end costs [`LAST_RESORT`].

use crate::cost::{Car, Lane, Live, begins_u_turn, passable};
use owm_graph::block::{ARMS, BORDER, Block, Dictionary, Edge, Node, Rule, arm};
use owm_graph::turns::{Arm, Turn, turn};
use std::collections::HashMap;
use std::rc::Rc;

pub const NONE: u32 = u32::MAX;
/// No way: larger than any cost, small enough to add three of them.
pub const INF: u32 = u32::MAX / 4;
/// What it costs to use roads for residents or a dead end in the middle of a way, in milliseconds: some
/// places can't be reached in any other way. (Valhalla searches a second time without these rules.)
pub const LAST_RESORT: u32 = 3_600_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Phase {
    /// An ordinary road.
    Through,
    /// Not yet out of the streets around the start.
    Start,
    /// In the streets around the destination: no way out of them any more.
    End,
}

#[derive(Clone, Copy, Debug)]
pub struct State {
    /// The road's number in the whole graph: [`Roads::road`].
    pub road: u32,
    pub phase: Phase,
    pub begun: bool,
    /// Turn restrictions that have begun, a number in a list of the builder's; 0 = none.
    pub carry: u32,
}

/// All blocks of a region, unpacked.
pub struct Roads {
    pub d: Dictionary,
    pub blocks: Vec<Rc<Block>>,
    /// Before each block: how many junctions and roads.
    pub nodes: Vec<u32>,
    pub edges: Vec<u32>,
    /// The road's other direction, `NONE` where the region ends.
    pub opposite: Vec<u32>,
}

/// Where a road ends: the junction and which of its roads we come by.
pub type End = ((u32, u32), usize);

impl Roads {
    pub fn new(d: Dictionary, blocks: Vec<Rc<Block>>) -> Self {
        let sums = |count: &dyn Fn(&Block) -> usize| {
            let mut sum = 0;
            let mut out = vec![0];
            for b in &blocks {
                sum += count(b) as u32;
                out.push(sum);
            }
            out
        };
        let nodes = sums(&|b| b.nodes.len());
        let edges = sums(&|b| b.edges.len());
        let mut r = Roads { d, blocks, nodes, edges, opposite: Vec::new() };
        r.opposite = (0..*r.edges.last().unwrap())
            .map(|k| r.end(k).map_or(NONE, |((b, n), s)| r.road(b, n) + s as u32))
            .collect();
        r
    }

    /// The first road of a junction.
    pub fn road(&self, b: u32, n: u32) -> u32 {
        self.edges[b as usize] + self.blocks[b as usize].nodes[n as usize].first
    }

    /// The block of a road and its number there.
    pub fn place(&self, road: u32) -> (u32, u32) {
        let b = self.edges.partition_point(|&e| e <= road) - 1;
        (b as u32, road - self.edges[b])
    }

    pub fn edge(&self, road: u32) -> (&Block, &Edge) {
        let (b, k) = self.place(road);
        let b = &self.blocks[b as usize];
        (b, &b.edges[k as usize])
    }

    pub fn lane(&self, road: u32) -> Lane {
        let (b, e) = self.edge(road);
        Lane::new(self.d.way(b, e.way), e.reversed)
    }

    pub fn end(&self, road: u32) -> Option<End> {
        let (b, k) = self.place(road);
        let block = &self.blocks[b as usize];
        let e = &block.edges[k as usize];
        if e.to & BORDER == 0 {
            return Some(((b, e.to), e.back.into()));
        }
        let x = block.border[(e.to & !BORDER) as usize];
        (x.block != NONE).then_some(((x.block, x.node), x.back.into()))
    }

    /// A junction's number in the whole graph.
    pub fn junction(&self, at: (u32, u32)) -> u32 {
        self.nodes[at.0 as usize] + at.1
    }

    /// The junction a road starts from.
    pub fn start(&self, road: u32) -> (u32, u32) {
        let (b, k) = self.place(road);
        (b, self.blocks[b as usize].nodes.partition_point(|n| n.first <= k) as u32 - 1)
    }
}

struct Junction<'a> {
    node: &'a Node,
    block: &'a Block,
    number: u32,
    arms: [Arm; ARMS],
}

impl<'a> Junction<'a> {
    fn new(r: &'a Roads, at: (u32, u32)) -> Self {
        let block = &r.blocks[at.0 as usize];
        let node = &block.nodes[at.1 as usize];
        let mut arms = [Arm::default(); ARMS];
        for (s, a) in arms.iter_mut().enumerate().take(node.count as usize) {
            *a = arm(&r.d, block, node, s);
        }
        Junction { node, block, number: at.1, arms }
    }

    fn turn(&self, from: usize, to: usize) -> Turn {
        if from >= ARMS || to >= ARMS {
            return Turn::default();
        }
        if let Ok(at) = self.block.odd_turns.binary_search_by_key(&self.number, |x| x.0) {
            let w = self.block.odd_turns[at].1[to];
            return Turn {
                kind: (w >> (3 * from)) as u8 & 7,
                left: w >> (24 + from) & 1 == 1,
                stop_impact: (w >> (32 + 3 * from)) as u8 & 7,
                right: w >> (56 + from) & 1 == 1,
            };
        }
        let f = self.node.flags;
        let count = (self.node.count as usize).min(ARMS);
        turn(&self.arms[..count], from, to, f >> 3 & 1 == 1, f & 1 == 1)
    }
}

/// Whether a restriction over several roads holds for a car that doesn't say when it leaves.
pub fn holds(r: &Rule) -> bool {
    let (timed, kind) = (r[0] >> 46 & 1 == 1, r[2] & 15);
    let car = r[2] >> 4 & (1 | 1 << 7) != 0;
    let probability = r[2] >> 40 & 127;
    // kinds 10 and 11: probably restricted
    car && !timed && !(matches!(kind, 10 | 11) && probability < 100)
}

/// Progress in restrictions: (block, number there, roads done).
type Carry = Vec<(u32, u32, u8)>;

pub struct Graph {
    pub states: Vec<State>,
    /// The turns from state i: `first[i]..first[i + 1]`.
    pub first: Vec<u32>,
    pub head: Vec<u32>,
    /// Per road its ordinary state (or that of the end of a way), `NONE` where no car may go.
    pub of_road: Vec<u32>,
    /// All further states, by road.
    pub more: HashMap<u32, Vec<u32>>,
    /// How many turns the signs forbid.
    pub banned: usize,
}

struct Builder<'a> {
    r: &'a Roads,
    g: Graph,
    carries: Vec<Carry>,
    known: HashMap<Carry, u32>,
    extra: HashMap<(u32, Phase, bool, u32), u32>,
    rules: Vec<bool>,
}

/// Roads that are only for the start and the end of a way.
fn special(lane: &Lane, e: &Edge) -> bool {
    lane.destination_only || e.not_thru
}

impl Graph {
    pub fn new(r: &Roads) -> Graph {
        let n = r.opposite.len();
        let g = Graph {
            states: Vec::new(),
            first: vec![0],
            head: Vec::new(),
            of_road: vec![NONE; n],
            more: HashMap::new(),
            banned: 0,
        };
        let mut b = Builder {
            r,
            g,
            carries: vec![Vec::new()],
            known: HashMap::from([(Vec::new(), 0)]),
            extra: HashMap::new(),
            rules: r.d.rules.iter().map(holds).collect(),
        };
        for road in 0..n as u32 {
            let (block, e) = r.edge(road);
            let lane = Lane::new(r.d.way(block, e.way), e.reversed);
            if lane.open && r.opposite[road as usize] != NONE {
                let phase = if special(&lane, e) { Phase::End } else { Phase::Through };
                b.g.of_road[road as usize] = b.g.states.len() as u32;
                b.g.states.push(State { road, phase, begun: false, carry: 0 });
            }
        }
        for road in 0..n as u32 {
            let s = b.g.of_road[road as usize];
            if s != NONE && b.g.states[s as usize].phase == Phase::End {
                b.state(road, Phase::Start, false, 0);
            }
        }
        let mut i = 0;
        while i < b.g.states.len() {
            b.turns(i);
            b.g.first.push(b.g.head.len() as u32);
            i += 1;
        }
        b.g
    }

    pub fn out(&self, s: u32) -> &[u32] {
        &self.head[self.first[s as usize] as usize..self.first[s as usize + 1] as usize]
    }

    /// Every state of a road.
    pub fn all(&self, road: u32) -> impl Iterator<Item = u32> {
        let s = self.of_road[road as usize];
        let more = self.more.get(&road).into_iter().flatten().copied();
        (s != NONE).then_some(s).into_iter().chain(more)
    }

    /// What each turn costs together with the road after it, in milliseconds; [`INF`] = closed.
    pub fn costs(&self, r: &Roads, car: &Car, live: &dyn Fn(u32) -> Live) -> Vec<u32> {
        let mut out = Vec::with_capacity(self.head.len());
        for (i, s) in self.states.iter().enumerate() {
            let turns = self.out(i as u32);
            let Some((at, came)) = r.end(s.road) else { continue };
            if turns.is_empty() {
                continue;
            }
            let j = Junction::new(r, at);
            let first = r.road(at.0, at.1);
            let from = r.lane(s.road);
            let before = live(s.road);
            for &t in turns {
                let road = self.states[t as usize].road;
                let slot = (road - first) as usize;
                let e = &j.block.edges[j.node.first as usize + slot];
                let onto = Lane::new(r.d.way(j.block, e.way), e.reversed);
                let turn = j.turn(came, slot);
                let along = car.along(&onto, e, live(road));
                let mut across = car.across(j.node, &from, before, &onto, e, came, turn, s.begun);
                if s.phase == Phase::End && self.states[t as usize].phase == Phase::Through {
                    across += LAST_RESORT;
                }
                out.push(along.saturating_add(across).min(INF));
            }
        }
        out
    }
}

impl Builder<'_> {
    fn state(&mut self, road: u32, phase: Phase, begun: bool, carry: u32) -> u32 {
        if phase != Phase::Start && !begun && carry == 0 {
            return self.g.of_road[road as usize];
        }
        let g = &mut self.g;
        *self.extra.entry((road, phase, begun, carry)).or_insert_with(|| {
            g.states.push(State { road, phase, begun, carry });
            let s = g.states.len() as u32 - 1;
            g.more.entry(road).or_default().push(s);
            s
        })
    }

    /// The turns a state allows, by the rules of Valhalla's search (`bidirectional_astar.cc`).
    fn turns(&mut self, i: usize) {
        let r = self.r;
        let s = self.g.states[i];
        let (_, e) = r.edge(s.road);
        let Some((at, came)) = r.end(s.road) else { return };
        let j = Junction::new(r, at);
        let first = r.road(at.0, at.1);
        let through = s.phase != Phase::Start || !e.not_thru;
        let destination_only = r.lane(s.road).destination_only;
        let mut onward = false;
        let count = j.node.count as usize;
        for slot in (0..count).filter(|&k| k != came).chain([came]) {
            // back only where there is no other way
            if slot == came && onward {
                break;
            }
            if slot != came && !passable(j.node) {
                continue;
            }
            let road = first + slot as u32;
            if self.g.of_road[road as usize] == NONE {
                continue;
            }
            if slot < 8 && e.restrictions >> slot & 1 == 1 {
                self.g.banned += 1;
                continue;
            }
            let next = &j.block.edges[j.node.first as usize + slot];
            let onto = Lane::new(r.d.way(j.block, next.way), next.reversed);
            let Some(carry) = self.carry(&s, slot) else {
                self.g.banned += 1;
                continue;
            };
            onward |= (!onto.destination_only || destination_only) && !(through && next.not_thru);
            let phase = match (s.phase, special(&onto, next)) {
                (Phase::Start, true) => Phase::Start,
                (_, true) => Phase::End,
                (_, false) => Phase::Through,
            };
            let begun = begins_u_turn(j.node, &onto, next, j.turn(came, slot));
            let t = self.state(road, phase, begun, carry);
            self.g.head.push(t);
        }
    }

    /// Restrictions that go on after one more road, or nothing if one of them forbids it.
    fn carry(&mut self, s: &State, slot: usize) -> Option<u32> {
        let r = self.r;
        let (b, k) = r.place(s.road);
        let longer = &r.blocks[b as usize].longer;
        // those that begin on the road we come from
        let from = longer.partition_point(|x| (x.backwards, x.edge) < (false, k));
        let begin = longer[from..]
            .iter()
            .zip(from as u32..)
            .take_while(|(x, _)| !x.backwards && x.edge == k)
            .filter(|(x, _)| self.rules[usize::from(x.rule)])
            .map(|(_, n)| (b, n, 0));
        let going = self.carries[s.carry as usize].iter().copied().chain(begin);
        let mut now = Carry::new();
        for (b, n, done) in going {
            let x = &r.blocks[b as usize].longer[n as usize];
            if usize::from(x.slots[usize::from(done)]) == slot {
                if usize::from(done) + 1 == x.slots.len() {
                    return None;
                }
                now.push((b, n, done + 1));
            }
        }
        if now.is_empty() {
            return Some(0);
        }
        if let Some(&c) = self.known.get(&now) {
            return Some(c);
        }
        let c = self.carries.len() as u32;
        self.carries.push(now.clone());
        self.known.insert(now, c);
        Some(c)
    }
}
