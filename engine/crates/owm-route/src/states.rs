//! The graph a hierarchy is built on: a node per directed road plus what a driver there has to remember, an
//! edge per turn that is allowed. A shortest way in it obeys every rule, so nothing built on top has to know
//! about turns any more.
//!
//! What a road can be reached with ("state"):
//! - a turn restriction over several roads that has begun (`carry`),
//! - the first half of a U-turn on a short road inside a junction (`begun`),
//! - roads only for residents, and streets that lead nowhere, may be used at the start and at the end of a way,
//!   not in its middle ([`Phase`]). Breaking that rule costs [`LAST_RESORT`].

use crate::cost::{Lane, Live};
use crate::vehicle::{Mode, Vehicle};
use owm_graph::block::{ARMS, BORDER, Block, Border, Dictionary, Edge, Node, Rule, arm};
use owm_graph::turns::{Arm, Turn, turn};
use std::collections::HashMap;
use std::rc::Rc;

pub const NONE: u32 = u32::MAX;
/// No way: larger than any cost, small enough to add three of them.
pub const INF: u32 = u32::MAX / 4;
/// What it costs to use roads for residents or a dead end in the middle of a way, in milliseconds: some
/// places can't be reached in any other way. (Valhalla searches a second time without these rules.)
pub const LAST_RESORT: u32 = 3_600_000;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Phase {
    /// Out of the streets around the start and on. From here a way may not turn into a street that leads
    /// nowhere, or one for residents, unless it is in one already.
    #[default]
    Out,
    /// Into the streets around the destination: what a search backwards from there allows. The other way round:
    /// not out of such a street, unless into another one.
    In,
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

/// Which block: its map cell.
pub type BlockKey = owm_store::cell::Key;

/// Some blocks of the graph, unpacked, with one numbering of their roads: all blocks for a builder, those around
/// a way for a search.
pub struct Roads {
    /// Who travels on them.
    pub mode: Mode,
    pub d: Rc<Dictionary>,
    /// Ascending.
    pub keys: Vec<BlockKey>,
    pub blocks: Vec<Rc<Block>>,
    /// Before each block: how many junctions and roads.
    pub nodes: Vec<u32>,
    pub edges: Vec<u32>,
    /// Per block and road into another block where it ends: `None` if that one isn't here.
    ends: Vec<Vec<Option<End>>>,
}

/// Where a road ends: the junction and which of its roads we come by.
pub type End = ((u32, u32), usize);

impl Roads {
    /// `blocks`: sorted by key.
    pub fn new(mode: Mode, d: Rc<Dictionary>, blocks: Vec<(BlockKey, Rc<Block>)>) -> Self {
        let (keys, blocks): (Vec<_>, Vec<_>) = blocks.into_iter().unzip();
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
        // of each block its roads into others, by which one that is
        let crossings: Vec<Vec<(BlockKey, u32, u32)>> = blocks
            .iter()
            .map(|b| {
                let mut all: Vec<_> = b.border.iter().map(|x| (x.cell, x.rank, x.edge)).collect();
                all.sort_unstable();
                all
            })
            .collect();
        let end = |own: BlockKey, x: &Border| {
            let i = keys.binary_search(&x.cell).ok()?;
            let k = crossings[i].binary_search_by_key(&(own, x.rank), |c| (c.0, c.1)).ok()?;
            let (nodes, edge) = (&blocks[i].nodes, crossings[i][k].2);
            let n = nodes.partition_point(|n| n.first <= edge).checked_sub(1)?;
            Some(((i as u32, n as u32), (edge - nodes[n].first) as usize))
        };
        let ends = keys.iter().zip(&blocks).map(|(&own, b)| b.border.iter().map(|x| end(own, x)).collect());
        let ends = ends.collect();
        Roads { mode, d, keys, blocks, nodes, edges, ends }
    }

    /// How many directed roads.
    pub fn count(&self) -> usize {
        self.edges[self.blocks.len()] as usize
    }

    /// The place of a block in the list.
    pub fn find(&self, key: BlockKey) -> Option<u32> {
        self.keys.binary_search(&key).ok().map(|i| i as u32)
    }

    /// The first road of a junction.
    pub fn road(&self, b: u32, n: u32) -> u32 {
        self.edges[b as usize] + self.blocks[b as usize].nodes[n as usize].first
    }

    /// The block of a road (its place in the list) and its number there.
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
        self.mode.lane(self.d.way(b, e.way), e.reversed)
    }

    /// `None` where the block after it isn't here, or where the graph ends.
    pub fn end(&self, road: u32) -> Option<End> {
        let (b, k) = self.place(road);
        let block = &self.blocks[b as usize];
        let e = &block.edges[k as usize];
        if e.to & BORDER == 0 {
            return Some(((b, e.to), e.back.into()));
        }
        self.ends[b as usize][(e.to & !BORDER) as usize]
    }

    /// The road's other direction, `NONE` where [`Roads::end`] is.
    pub fn opposite(&self, road: u32) -> u32 {
        self.end(road).map_or(NONE, |((b, n), s)| self.road(b, n) + s as u32)
    }

    /// Whether the graph knows where a road leads.
    fn leads_on(&self, road: u32) -> bool {
        let (b, e) = self.edge(road);
        e.to & BORDER == 0 || b.border[(e.to & !BORDER) as usize].cell != 0
    }

    /// A junction's number in the whole list.
    pub fn junction(&self, at: (u32, u32)) -> u32 {
        self.nodes[at.0 as usize] + at.1
    }

    /// The junction a road starts from.
    pub fn start(&self, road: u32) -> (u32, u32) {
        let (b, k) = self.place(road);
        (b, self.blocks[b as usize].nodes.partition_point(|n| n.first <= k) as u32 - 1)
    }

    /// How long it takes over the junction before each of these roads, and along the road, in milliseconds.
    pub fn time(&self, vehicle: &Vehicle, live: &dyn Fn(u32) -> Live, way: &[u32]) -> Vec<(u32, u32)> {
        let mut out = Vec::with_capacity(way.len());
        for (i, &road) in way.iter().enumerate() {
            let lane = self.lane(road);
            let along = vehicle.drive_time(&lane, self.edge(road).1, live(road));
            let mut wait = 0;
            if let Some((at, came)) = i.checked_sub(1).and_then(|i| self.end(way[i])) {
                let j = Junction::new(self, at);
                let slot = (road - self.road(at.0, at.1)) as usize;
                if slot < ARMS && came < ARMS {
                    let (from, arms) = (self.lane(way[i - 1]), [&j.arms[came], &j.arms[slot]]);
                    let turn = j.turn(came, slot);
                    wait = vehicle.junction_time(j.node, &from, &lane, arms[0], arms[1], turn);
                }
            }
            out.push((wait, along));
        }
        out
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

/// Whether a restriction over several roads holds for somebody who doesn't say when they leave.
pub fn holds(mode: Mode, r: &Rule) -> bool {
    let (timed, kind) = (r[0] >> 46 & 1 == 1, r[2] & 15);
    let probability = r[2] >> 40 & 127;
    // kinds 10 and 11: probably restricted
    mode.restricted(r[2] >> 4 & 0xfff) && !timed && !(matches!(kind, 10 | 11) && probability < 100)
}

/// Progress in restrictions: (block, number there, roads done), sorted.
pub type Carry = Vec<(BlockKey, u32, u8)>;

/// The states of some roads, made when a search comes to them.
pub struct Graph<'a> {
    pub r: &'a Roads,
    pub states: Vec<State>,
    /// Per road its ordinary state (or that of the end of a way), `NONE` where nobody may go or nobody asked.
    of_road: Vec<u32>,
    /// All further states, by road.
    more: HashMap<u32, Vec<u32>>,
    extra: HashMap<(u32, Phase, bool, u32), u32>,
    carries: Vec<Carry>,
    known: HashMap<Carry, u32>,
    /// How many turns the signs forbid.
    pub banned: usize,
}

/// Every state of a graph and every turn, in lists.
pub struct Turns {
    /// The turns from state i: `first[i]..first[i + 1]`.
    pub first: Vec<u32>,
    pub head: Vec<u32>,
}

impl Turns {
    pub fn out(&self, s: u32) -> &[u32] {
        &self.head[self.first[s as usize] as usize..self.first[s as usize + 1] as usize]
    }
}

/// One turn: the junction, the road onto which it goes and its state.
struct Leaving<'a> {
    node: &'a Node,
    came: usize,
    turn: Turn,
    road: u32,
    edge: &'a Edge,
    onto: Lane,
    phase: Phase,
}

impl<'a> Graph<'a> {
    pub fn new(r: &'a Roads) -> Self {
        Graph {
            r,
            states: Vec::new(),
            of_road: vec![NONE; r.count()],
            more: HashMap::new(),
            extra: HashMap::new(),
            carries: vec![Vec::new()],
            known: HashMap::from([(Vec::new(), 0)]),
            banned: 0,
        }
    }

    /// The states of all roads, and the turns between them.
    pub fn complete(&mut self) -> Turns {
        (0..self.r.count() as u32).for_each(|road| _ = self.base(road));
        self.turns_at(&|_| true)
    }

    /// The turns at some junctions from the states that there are, and the states these lead to.
    pub fn turns_at(&mut self, here: &dyn Fn((u32, u32)) -> bool) -> Turns {
        let mut t = Turns { first: vec![0], head: Vec::new() };
        let mut i = 0;
        while i < self.states.len() {
            if self.r.end(self.states[i].road).is_some_and(|e| here(e.0)) {
                self.turns(i as u32, &mut t.head);
            }
            t.first.push(t.head.len() as u32);
            i += 1;
        }
        t
    }

    /// A road's ordinary state, with which a way can also begin. `NONE`: it isn't open.
    pub fn base(&mut self, road: u32) -> u32 {
        let known = self.of_road[road as usize];
        if known != NONE {
            return known;
        }
        let (block, e) = self.r.edge(road);
        let lane = self.r.mode.lane(self.r.d.way(block, e.way), e.reversed);
        if !lane.open || !self.r.leads_on(road) {
            return NONE;
        }
        self.states.push(State { road, phase: Phase::Out, begun: false, carry: 0 });
        self.of_road[road as usize] = self.states.len() as u32 - 1;
        self.of_road[road as usize]
    }

    /// The state with this description; `NONE` if the road isn't open.
    pub fn named(&mut self, road: u32, phase: Phase, begun: bool, carry: Carry) -> u32 {
        if self.base(road) == NONE {
            return NONE;
        }
        let carry = self.carried(carry);
        self.state(road, phase, begun, carry)
    }

    /// The restrictions a state has begun.
    pub fn carry_of(&self, s: u32) -> &Carry {
        &self.carries[self.states[s as usize].carry as usize]
    }

    /// Every state of a road that has come up.
    pub fn all(&self, road: u32) -> impl Iterator<Item = u32> {
        let s = self.of_road[road as usize];
        let more = self.more.get(&road).into_iter().flatten().copied();
        (s != NONE).then_some(s).into_iter().chain(more)
    }

    /// What the turns of a state cost together with the road after each, in milliseconds; [`INF`] = closed.
    pub fn costs(
        &self,
        s: u32,
        turns: &[u32],
        vehicle: &Vehicle,
        live: &dyn Fn(u32) -> Live,
        out: &mut Vec<u32>,
    ) {
        let r = self.r;
        let s = &self.states[s as usize];
        let Some((at, came)) = r.end(s.road).filter(|_| !turns.is_empty()) else { return };
        let j = Junction::new(r, at);
        let first = r.road(at.0, at.1);
        let from = r.lane(s.road);
        let before = live(s.road);
        for &t in turns {
            let road = self.states[t as usize].road;
            let slot = (road - first) as usize;
            let e = &j.block.edges[j.node.first as usize + slot];
            let onto = r.mode.lane(r.d.way(j.block, e.way), e.reversed);
            let turn = j.turn(came, slot);
            let along = vehicle.along(&onto, e, live(road));
            let mut across = vehicle.across(j.node, &from, before, &onto, e, came, turn, s.begun);
            if s.phase == Phase::In && self.states[t as usize].phase == Phase::Out {
                across += LAST_RESORT;
            }
            out.push(along.saturating_add(across).min(INF));
        }
    }

    /// [`Graph::costs`] of all states.
    pub fn all_costs(&self, t: &Turns, vehicle: &Vehicle, live: &dyn Fn(u32) -> Live) -> Vec<u32> {
        let mut out = Vec::with_capacity(t.head.len());
        for s in 0..self.states.len() as u32 {
            self.costs(s, t.out(s), vehicle, live, &mut out);
        }
        out
    }

    fn state(&mut self, road: u32, phase: Phase, begun: bool, carry: u32) -> u32 {
        if phase == Phase::Out && !begun && carry == 0 {
            return self.base(road);
        }
        *self.extra.entry((road, phase, begun, carry)).or_insert_with(|| {
            self.states.push(State { road, phase, begun, carry });
            let s = self.states.len() as u32 - 1;
            self.more.entry(road).or_default().push(s);
            s
        })
    }

    fn carried(&mut self, c: Carry) -> u32 {
        if let Some(&n) = self.known.get(&c) {
            return n;
        }
        let n = self.carries.len() as u32;
        self.carries.push(c.clone());
        self.known.insert(c, n);
        n
    }

    /// The turns a state allows, by the rules of Valhalla's search (`bidirectional_astar.cc`). Nothing if the
    /// block of the junction isn't here.
    pub fn turns(&mut self, s: u32, out: &mut Vec<u32>) {
        self.leave(s, |t, _| out.push(t));
    }

    /// [`Graph::turns`] and [`Graph::costs`] at once.
    pub fn expand(
        &mut self,
        s: u32,
        vehicle: &Vehicle,
        live: &dyn Fn(u32) -> Live,
        out: &mut Vec<(u32, u32)>,
    ) {
        let state = self.states[s as usize];
        let from = self.r.lane(state.road);
        let before = live(state.road);
        self.leave(s, |t, x| {
            let across = vehicle.across(x.node, &from, before, &x.onto, x.edge, x.came, x.turn, state.begun);
            let last = if state.phase == Phase::In && x.phase == Phase::Out { LAST_RESORT } else { 0 };
            out.push((
                t,
                vehicle.along(&x.onto, x.edge, live(x.road)).saturating_add(across + last).min(INF),
            ));
        });
    }

    fn leave(&mut self, s: u32, mut each: impl FnMut(u32, &Leaving)) {
        let r = self.r;
        let s = self.states[s as usize];
        let (_, e) = r.edge(s.road);
        let Some((at, came)) = r.end(s.road) else { return };
        let j = Junction::new(r, at);
        let first = r.road(at.0, at.1);
        // (who may pass such roads anyway never leaves them)
        let residents = !r.mode.keeps_out() || r.lane(s.road).destination_only;
        // whether the way back leads nowhere: then we are on our way out of such a street
        let leaves = j.block.edges[j.node.first as usize + came].not_thru;
        let mut onward = false;
        let count = j.node.count as usize;
        for slot in (0..count).filter(|&k| k != came).chain([came]) {
            // back only where there is no other way
            if slot == came && onward {
                break;
            }
            if slot != came && !r.mode.passable(j.node) {
                continue;
            }
            let road = first + slot as u32;
            if self.base(road) == NONE {
                continue;
            }
            if slot < 8 && e.restrictions >> slot & 1 == 1 && r.mode.heeds_signs() {
                self.banned += 1;
                continue;
            }
            let next = &j.block.edges[j.node.first as usize + slot];
            let onto = r.mode.lane(r.d.way(j.block, next.way), next.reversed);
            let Some(carry) = self.carry(&s, slot) else {
                self.banned += 1;
                continue;
            };
            let out = (!next.not_thru || e.not_thru) && (!onto.destination_only || residents);
            let opposite = || Some(self.r.opposite(road)).filter(|&o| o != NONE);
            let into = (!leaves || opposite().is_some_and(|o| r.edge(o).1.not_thru))
                && (!residents || !r.mode.keeps_out() || onto.destination_only);
            // where both phases go on, the first is the better one: it allows everything the second does
            let phase = match s.phase {
                Phase::Out if !out => Phase::In,
                Phase::In if into => Phase::In,
                _ => Phase::Out,
            };
            onward |= if s.phase == Phase::Out { out } else { into };
            let turn = j.turn(came, slot);
            let begun = r.mode.begins_u_turn(j.node, &onto, next, turn);
            let t = self.state(road, phase, begun, carry);
            each(t, &Leaving { node: j.node, came, turn, road, edge: next, onto, phase });
        }
    }

    /// Restrictions that go on after one more road, or nothing if one of them forbids it.
    fn carry(&mut self, s: &State, slot: usize) -> Option<u32> {
        let r = self.r;
        let (b, k) = r.place(s.road);
        let key = r.keys[b as usize];
        let longer = &r.blocks[b as usize].longer;
        // those that begin on the road we come from
        let from = longer.partition_point(|x| (x.backwards, x.edge) < (false, k));
        let begin = longer[from..]
            .iter()
            .zip(from as u32..)
            .take_while(|(x, _)| !x.backwards && x.edge == k)
            .filter(|(x, _)| holds(r.mode, r.d.rule(&r.blocks[b as usize], x.rule)))
            .map(|(_, n)| (key, n, 0));
        let going = self.carries[s.carry as usize].iter().copied().chain(begin);
        let mut now = Carry::new();
        for (b, n, done) in going {
            // a way through a block that isn't here is a way this search doesn't take
            let Some(x) = r.find(b).and_then(|b| r.blocks[b as usize].longer.get(n as usize)) else {
                continue;
            };
            if x.slots.get(usize::from(done)).is_some_and(|&s| usize::from(s) == slot) {
                if usize::from(done) + 1 == x.slots.len() {
                    return None;
                }
                now.push((b, n, done + 1));
            }
        }
        if now.is_empty() {
            return Some(0);
        }
        now.sort_unstable();
        Some(self.carried(now))
    }
}
