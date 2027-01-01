//! The fastest way for a car, found by searching from both ends at once (Dijkstra). It reads only the blocks
//! it comes to and has no hierarchy: the yardstick for faster searches, and the test that the blocks hold all
<<<<<<< HEAD
//! a search needs. It follows Valhalla's `bidirectional_astar.cc` in what is allowed.

use crate::block::{ARMS, BORDER, Block, Dictionary, Edge, Node, Rule, arm};
use crate::car::{Lane, across, begins_u_turn, passable};
=======
//! a search needs. It follows Valhalla's `bidirectional_astar.cc` in what is allowed, but for turning round
//! ([`Search::allowed`]). Costs are in milliseconds; there is no way that costs 49 days or more.

use crate::block::{ARMS, BORDER, Block, Dictionary, Edge, Node, Rule, arm, side as side_of};
use crate::car::{Lane, across, begins_u_turn, in_a_junction, passable};
>>>>>>> t3/search-small-tables
use crate::turns::{Arm, Turn, turn};
use owm_store::cell::Key;
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};
use std::rc::Rc;

/// A junction or a road: its block and its number there.
pub type Id = (Key, u32);
const NONE: u32 = u32::MAX;

pub trait Blocks {
    type Miss;
    fn block(&self, b: Key) -> Result<Rc<Block>, Self::Miss>;
}

#[derive(Debug, Default)]
pub struct Found {
    pub cost: u32,
    pub roads: Vec<Id>,
}

#[derive(Debug, Default, Clone, Copy)]
pub struct Work {
    pub labels: usize,
    pub settled: usize,
    pub blocks: usize,
}

/// Progress in turn restrictions over several roads: (block, number there, roads done).
type Memory = Vec<(Key, u32, u8)>;

#[derive(Clone, Copy)]
struct Label {
    /// Forwards: up to the end of the road. Backwards: from the end of the road on.
    cost: u32,
    road: Id,
    parent: u32,
    memory: u32,
    /// Its number among the roads of the junction it starts from.
    slot: u8,
    settled: bool,
<<<<<<< HEAD
    destination_only: bool,
    /// It has been on through roads: no way back into streets that lead nowhere.
    through: bool,
    leads_nowhere: bool,
    /// This road is the short middle of a U-turn if the turn on its other side goes across too.
    u_turn_begun: bool,
=======
    state: State,
}

/// What a driver has to remember on a road, besides turn restrictions. The search from the end can't know it yet: it
/// has a label for each case that may be. So both look at the same graph of roads and states, and the usual rule for
/// when to stop holds.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Default)]
struct State {
    /// The way comes onto this road with the first half of a U-turn.
    u_turn_begun: bool,
    /// Streets for residents, and ones that lead nowhere, are for the start and the end of a way. False: out of those
    /// around the start and on, and from here not into others. True: into those around the destination, and from here
    /// not out of them.
    arriving: bool,
}

impl State {
    fn number(self) -> usize {
        usize::from(self.u_turn_begun) + 2 * usize::from(self.arriving)
    }
>>>>>>> t3/search-small-tables
}

struct Area {
    block: Rc<Block>,
<<<<<<< HEAD
    /// Per direction of the search and road: its label.
    labels: [Vec<u32>; 2],
=======
    /// Per direction of the search, road and state: its label.
    labels: [Vec<[u32; 4]>; 2],
>>>>>>> t3/search-small-tables
}

pub struct Search<'a, B: Blocks> {
    d: &'a Dictionary,
    blocks: &'a B,
    index: HashMap<Key, usize>,
    areas: Vec<Area>,
    labels: [Vec<Label>; 2],
    heaps: [BinaryHeap<Reverse<(u32, u32)>>; 2],
    /// Labels of roads reached with a memory.
<<<<<<< HEAD
    remembering: [HashMap<(Id, u32), u32>; 2],
=======
    remembering: [HashMap<(Id, u32, State), u32>; 2],
>>>>>>> t3/search-small-tables
    memories: Vec<Memory>,
    best: Option<(u32, u32, u32)>,
    /// The second try: "destination only" and streets that lead nowhere are open to everybody.
    relaxed: bool,
}

/// A junction with everything a turn there needs.
struct Junction {
    node: Node,
    block: Rc<Block>,
    id: Id,
    arms: [Arm; ARMS],
    count: usize,
}

impl Junction {
    fn turn(&self, from: usize, to: usize) -> Turn {
        if from >= ARMS || to >= ARMS {
            return Turn::default();
        }
        if let Ok(at) = self.block.odd_turns.binary_search_by_key(&self.id.1, |x| x.0) {
            let w = self.block.odd_turns[at].1[to];
            return Turn {
                kind: (w >> (3 * from)) as u8 & 7,
                left: w >> (24 + from) & 1 == 1,
                stop_impact: (w >> (32 + 3 * from)) as u8 & 7,
                right: w >> (56 + from) & 1 == 1,
            };
        }
        let f = self.node.flags;
        turn(&self.arms[..self.count.min(ARMS)], from, to, f >> 3 & 1 == 1, f & 1 == 1)
    }
}

<<<<<<< HEAD
=======
/// The states a car may be in on a road.
fn states(lane: &Lane, e: &Edge) -> impl Iterator<Item = State> {
    let short = in_a_junction(lane, e);
    [(false, false), (false, true), (true, false), (true, true)]
        .into_iter()
        .filter(move |x| short || !x.0)
        .map(|(u_turn_begun, arriving)| State { u_turn_begun, arriving })
}

>>>>>>> t3/search-small-tables
/// Whether the graph knows where a road leads.
fn leads_on(e: &Edge, b: &Block) -> bool {
    e.to & BORDER == 0 || b.border[(e.to & !BORDER) as usize].cell != 0
}

/// Whether a restriction holds for a car that says nothing about when it leaves.
fn holds(r: &Rule) -> bool {
    let (timed, kind) = (r[0] >> 46 & 1 == 1, r[2] & 15);
    let car = r[2] >> 4 & (1 | 1 << 7) != 0;
    let probability = r[2] >> 40 & 127;
    // kinds 10 and 11: probably restricted
    car && !timed && !(matches!(kind, 10 | 11) && probability < 100)
}

impl<'a, B: Blocks> Search<'a, B> {
    pub fn new(d: &'a Dictionary, blocks: &'a B, relaxed: bool) -> Self {
        Search {
            d,
            blocks,
            index: HashMap::new(),
            areas: Vec::new(),
            labels: Default::default(),
            heaps: Default::default(),
            remembering: Default::default(),
            memories: vec![Vec::new()],
            best: None,
            relaxed,
        }
    }

    pub fn work(&self) -> Work {
        Work {
            labels: self.labels[0].len() + self.labels[1].len(),
            settled: self.labels.iter().flatten().filter(|l| l.settled).count(),
            blocks: self.areas.len(),
        }
    }

    pub fn touched(&self) -> impl Iterator<Item = Key> {
        self.index.keys().copied()
    }

    /// The roads it has looked at.
    pub fn roads(&self) -> impl Iterator<Item = Id> {
        self.labels.iter().flatten().map(|l| l.road)
    }

    /// What a way costs by the same rules, and where they forbid it.
    pub fn price(&mut self, roads: &[Id]) -> Result<(u32, Option<usize>), B::Miss> {
        let mut forbidden = None;
        let mut sum = 0;
<<<<<<< HEAD
        let (mut memory, mut begun) = (0, false);
        for (k, &road) in roads.iter().enumerate() {
            let b = self.get(road.0)?;
            let e = b.edges[road.1 as usize];
            let onto = Lane::new(self.d.way(&b, e.way), e.reversed);
            sum += onto.along(&e);
            let at = b.nodes.partition_point(|n| n.first <= road.1) as u32 - 1;
            let slot = (road.1 - b.nodes[at as usize].first) as usize;
            let mut fine = onto.open;
=======
        let (mut memory, mut state) = (0, State::default());
        for (k, &road) in roads.iter().enumerate() {
            let b = self.get(road.0)?;
            let e = b.edges[road.1 as usize];
            let onto = Lane::new(self.d, &b, road.1);
            sum = onto.along(&e).saturating_add(sum);
            let at = b.nodes.partition_point(|n| n.first <= road.1) as u32 - 1;
            let slot = (road.1 - b.nodes[at as usize].first) as usize;
            let mut fine = onto.open && (onto.fits || k == 0 || k + 1 == roads.len());
>>>>>>> t3/search-small-tables
            match self.remember(0, memory, &b, road, slot) {
                Some(m) => memory = m,
                None => (memory, fine) = (0, false),
            }
            if k > 0 {
                let before = roads[k - 1];
                let j = self.junction((road.0, at))?;
                let p = self.get(before.0)?;
                let f = p.edges[before.1 as usize];
<<<<<<< HEAD
                let lane = Lane::new(self.d.way(&p, f.way), f.reversed);
                let came = self.end(before.0, &f, &p)?.map_or(0, |x| x.1);
                let t = j.turn(came, slot);
                sum += across(&j.node, &lane, &onto, &e, came, t, begun);
                begun = begins_u_turn(&j.node, &onto, &e, t);
                fine &= passable(&j.node) || slot == came;
                fine &= slot > 7 || f.restrictions >> slot & 1 == 0;
=======
                let lane = Lane::new(self.d, &p, before.1);
                let Some((_, came)) = self.end(before.0, &f, &p)?.filter(|x| x.0 == j.id) else {
                    // they don't meet
                    (state, forbidden) = (State::default(), forbidden.or(Some(k)));
                    continue;
                };
                let t = j.turn(came, slot);
                let turn = across(&j.node, &lane, &onto, &e, came, t, state.u_turn_begun);
                sum = turn.saturating_add(sum);
                state.u_turn_begun = begins_u_turn(&j.node, &onto, &e, t);
                match self.allowed(&j, came, &lane, &f, state.arriving, slot)? {
                    Some(arriving) => state.arriving = arriving,
                    None => fine = false,
                }
>>>>>>> t3/search-small-tables
            }
            if !fine {
                forbidden = forbidden.or(Some(k));
            }
        }
        Ok((sum, forbidden))
    }

    fn area(&mut self, b: Key) -> Result<usize, B::Miss> {
        if let Some(&i) = self.index.get(&b) {
            return Ok(i);
        }
        let block = self.blocks.block(b)?;
        let n = block.edges.len();
<<<<<<< HEAD
        self.areas.push(Area { block, labels: [vec![NONE; n], vec![NONE; n]] });
=======
        self.areas.push(Area { block, labels: [vec![[NONE; 4]; n], vec![[NONE; 4]; n]] });
>>>>>>> t3/search-small-tables
        self.index.insert(b, self.areas.len() - 1);
        Ok(self.areas.len() - 1)
    }

    fn get(&mut self, b: Key) -> Result<Rc<Block>, B::Miss> {
        let i = self.area(b)?;
        Ok(self.areas[i].block.clone())
    }

    /// The junction a road of block `own` leads to, and its number there.
    fn end(&mut self, own: Key, e: &Edge, b: &Block) -> Result<Option<(Id, usize)>, B::Miss> {
        if e.to & BORDER == 0 {
            return Ok(Some(((own, e.to), e.back.into())));
        }
        let x = b.border[(e.to & !BORDER) as usize];
        if x.cell == 0 {
            return Ok(None);
        }
        Ok(self.get(x.cell)?.crossing(own, x.rank).map(|(n, slot)| ((x.cell, n), slot)))
    }

    fn junction(&mut self, id: Id) -> Result<Junction, B::Miss> {
        let block = self.get(id.0)?;
        let node = block.nodes[id.1 as usize];
        let mut arms = [Arm::default(); ARMS];
        for (s, a) in arms.iter_mut().enumerate().take(node.count as usize) {
            *a = arm(self.d, &block, &node, s);
        }
        Ok(Junction { node, block, id, arms, count: node.count as usize })
    }

    /// From junction to junction.
    pub fn run(&mut self, from: Id, to: Id) -> Result<Option<Found>, B::Miss> {
<<<<<<< HEAD
=======
        if from == to {
            return Ok(Some(Found::default()));
        }
>>>>>>> t3/search-small-tables
        let j = self.junction(from)?;
        for s in 0..j.count {
            let k = j.node.first + s as u32;
            let e = j.block.edges[k as usize];
<<<<<<< HEAD
            let lane = Lane::new(self.d.way(&j.block, e.way), e.reversed);
            if lane.open && leads_on(&e, &j.block) {
                let memory = self.remember(0, 0, &j.block, (from.0, k), s);
                self.reach(
                    0,
                    lane.along(&e),
                    (from.0, k),
                    s,
                    NONE,
                    memory.unwrap(),
                    &lane,
                    e.not_thru,
                    false,
                )?;
=======
            let lane = Lane::new(self.d, &j.block, k);
            if lane.open && leads_on(&e, &j.block) {
                let memory = self.remember(0, 0, &j.block, (from.0, k), s);
                self.reach(0, lane.along(&e), (from.0, k), s, NONE, memory.unwrap(), State::default())?;
>>>>>>> t3/search-small-tables
            }
        }
        let j = self.junction(to)?;
        for s in 0..j.count {
            let k = j.node.first + s as u32;
            let back = j.block.edges[k as usize];
            // the road that comes in here is the other direction of this one
            let Some((start, slot)) = self.end(to.0, &back, &j.block)? else { continue };
            let other = self.get(start.0)?;
            let r = other.nodes[start.1 as usize].first + slot as u32;
<<<<<<< HEAD
            let e = other.edges[r as usize];
            let lane = Lane::new(self.d.way(&other, e.way), e.reversed);
            if lane.open {
                let memory = self.remember(1, 0, &other, (start.0, r), 0);
                self.reach(1, 0, (start.0, r), slot, NONE, memory.unwrap(), &lane, back.not_thru, false)?;
=======
            let lane = Lane::new(self.d, &other, r);
            if lane.open {
                let memory = self.remember(1, 0, &other, (start.0, r), 0);
                let e = other.edges[r as usize];
                for state in states(&lane, &e) {
                    self.reach(1, 0, (start.0, r), slot, NONE, memory.unwrap(), state)?;
                }
>>>>>>> t3/search-small-tables
            }
        }
        loop {
            let next = [0, 1].map(|k: usize| self.heaps[k].peek().map_or(u32::MAX, |x| x.0.0));
<<<<<<< HEAD
            let side = usize::from(next[1] < next[0]);
            // no road that neither search has settled can be part of a better way
            if next[side] == u32::MAX
                || self.best.is_some_and(|b| next[0].saturating_add(next[1]) >= b.0)
                || (self.best.is_none() && next[0].min(next[1]) == u32::MAX)
            {
                break;
            }
=======
            // no road that neither search has settled can be part of a better way, and one that is through has seen all
            if next.contains(&u32::MAX) || self.best.is_some_and(|b| next[0].saturating_add(next[1]) >= b.0) {
                break;
            }
            let side = usize::from(next[1] < next[0]);
>>>>>>> t3/search-small-tables
            let Reverse((cost, l)) = self.heaps[side].pop().unwrap();
            let label = &mut self.labels[side][l as usize];
            if label.settled || label.cost != cost {
                continue;
            }
            label.settled = true;
            let label = *label;
<<<<<<< HEAD
            // streets that lead nowhere only at the start and at the end
            if label.leads_nowhere && label.through && !self.relaxed {
                continue;
            }
=======
>>>>>>> t3/search-small-tables
            if side == 0 { self.forwards(l, label)? } else { self.backwards(l, label)? }
        }
        Ok(self.best.map(|(cost, f, r)| {
            let mut roads = Vec::new();
            let mut l = f;
            while l != NONE {
                roads.push(self.labels[0][l as usize].road);
                l = self.labels[0][l as usize].parent;
            }
            roads.reverse();
            l = self.labels[1][r as usize].parent;
            while l != NONE {
                roads.push(self.labels[1][l as usize].road);
                l = self.labels[1][l as usize].parent;
            }
            Found { cost, roads }
        }))
    }

<<<<<<< HEAD
    fn forwards(&mut self, l: u32, label: Label) -> Result<(), B::Miss> {
        let b = self.get(label.road.0)?;
        let e = b.edges[label.road.1 as usize];
        let lane = Lane::new(self.d.way(&b, e.way), e.reversed);
        let Some((id, came)) = self.end(label.road.0, &e, &b)? else { return Ok(()) };
        let j = self.junction(id)?;
        let mut onward = false;
        for s in (0..j.count).filter(|&s| s != came).chain([came]) {
            if s == came && onward {
                break;
            }
            if s != came && !passable(&j.node) {
                continue;
            }
            let road = (id.0, j.node.first + s as u32);
            let next = j.block.edges[road.1 as usize];
            let onto = Lane::new(self.d.way(&j.block, next.way), next.reversed);
            if !onto.open
                || (s < 8 && e.restrictions >> s & 1 == 1)
                || (onto.destination_only && !label.destination_only && !self.relaxed)
                || !leads_on(&next, &j.block)
            {
                continue;
            }
            let Some(memory) = self.remember(0, label.memory, &j.block, road, s) else { continue };
            onward |= !(label.through && next.not_thru) || self.relaxed;
            let t = j.turn(came, s);
            let cost = label.cost
                + across(&j.node, &lane, &onto, &next, came, t, label.u_turn_begun)
                + onto.along(&next);
            let begun = begins_u_turn(&j.node, &onto, &next, t);
            self.reach(0, cost, road, s, l, memory, &onto, next.not_thru, begun)?;
=======
    /// Whether a car on the road `e` that comes to a junction as its road `came` may go on over road `s`, and if so,
    /// whether it is arriving then.
    fn allowed(
        &mut self,
        j: &Junction,
        came: usize,
        lane: &Lane,
        e: &Edge,
        arriving: bool,
        s: usize,
    ) -> Result<Option<bool>, B::Miss> {
        let after = self.after(j, came, lane, e, arriving, s)?;
        if after.is_none() || (s != came && !passable(&j.node)) {
            return Ok(None);
        }
        // Turning round only where no other road leads on, whether the car is arriving or not. (A restriction over
        // several roads doesn't count, though it does for Valhalla: the search from the end can't know whether one has
        // begun. So where such a one forbids the only road on, there is no way back either.)
        if s == came && passable(&j.node) {
            for other in (0..j.count).filter(|&x| x != came) {
                if self.after(j, came, lane, e, false, other)? == Some(false) {
                    return Ok(None);
                }
            }
        }
        Ok(after)
    }

    /// [`Search::allowed`] for one road alone.
    fn after(
        &mut self,
        j: &Junction,
        came: usize,
        lane: &Lane,
        e: &Edge,
        arriving: bool,
        s: usize,
    ) -> Result<Option<bool>, B::Miss> {
        let k = j.node.first + s as u32;
        let next = j.block.edges[k as usize];
        let onto = Lane::new(self.d, &j.block, k);
        if !onto.open || (s < 8 && e.restrictions >> s & 1 == 1) || !leads_on(&next, &j.block) {
            return Ok(None);
        }
        if !arriving {
            let into_others = next.not_thru && !e.not_thru || onto.destination_only && !lane.destination_only;
            return Ok(if onto.fits && (self.relaxed || !into_others) {
                Some(false)
            } else {
                (onto.fits || lane.fits).then_some(true)
            });
        }
        // a road leaves a street that leads nowhere if its other direction leads into one
        let out_of = lane.destination_only && !onto.destination_only
            || j.block.edges.get(j.node.first as usize + came).is_some_and(|x| x.not_thru)
                && !self.other_direction_nowhere(j, &next)?;
        Ok((lane.fits && (self.relaxed || !out_of)).then_some(true))
    }

    fn other_direction_nowhere(&mut self, j: &Junction, next: &Edge) -> Result<bool, B::Miss> {
        let Some((id, slot)) = self.end(j.id.0, next, &j.block)? else { return Ok(false) };
        let b = self.get(id.0)?;
        Ok(b.edges.get(b.nodes[id.1 as usize].first as usize + slot).is_some_and(|x| x.not_thru))
    }

    fn forwards(&mut self, l: u32, label: Label) -> Result<(), B::Miss> {
        let b = self.get(label.road.0)?;
        let e = b.edges[label.road.1 as usize];
        let lane = Lane::new(self.d, &b, label.road.1);
        let Some((id, came)) = self.end(label.road.0, &e, &b)? else { return Ok(()) };
        let j = self.junction(id)?;
        for s in 0..j.count {
            let Some(arriving) = self.allowed(&j, came, &lane, &e, label.state.arriving, s)? else {
                continue;
            };
            let road = (id.0, j.node.first + s as u32);
            let next = j.block.edges[road.1 as usize];
            let onto = Lane::new(self.d, &j.block, road.1);
            let Some(memory) = self.remember(0, label.memory, &j.block, road, s) else { continue };
            let t = j.turn(came, s);
            let turn = across(&j.node, &lane, &onto, &next, came, t, label.state.u_turn_begun);
            let cost = label.cost.saturating_add(turn).saturating_add(onto.along(&next));
            let state = State { u_turn_begun: begins_u_turn(&j.node, &onto, &next, t), arriving };
            self.reach(0, cost, road, s, l, memory, state)?;
>>>>>>> t3/search-small-tables
        }
        Ok(())
    }

    fn backwards(&mut self, l: u32, label: Label) -> Result<(), B::Miss> {
        let b = self.get(label.road.0)?;
        let e = b.edges[label.road.1 as usize];
<<<<<<< HEAD
        let onto = Lane::new(self.d.way(&b, e.way), e.reversed);
=======
        let onto = Lane::new(self.d, &b, label.road.1);
>>>>>>> t3/search-small-tables
        let slot = usize::from(label.slot);
        // the junction where the road starts
        let at = b.nodes.partition_point(|n| n.first <= label.road.1) as u32 - 1;
        let j = self.junction((label.road.0, at))?;
<<<<<<< HEAD
        let mut onward = false;
        for s in (0..j.count).filter(|&s| s != slot).chain([slot]) {
            if s == slot && onward {
                break;
            }
=======
        for s in 0..j.count {
>>>>>>> t3/search-small-tables
            if s != slot && !passable(&j.node) {
                continue;
            }
            let back = j.block.edges[j.node.first as usize + s];
<<<<<<< HEAD
            if !Lane::new(self.d.way(&b, back.way), !back.reversed).open {
=======
            // (before the next block is read)
            if side_of(self.d.way(&b, back.way), !back.reversed)[1] & 1 == 0 {
                continue;
            }
            let t = j.turn(s, slot);
            if begins_u_turn(&j.node, &onto, &e, t) != label.state.u_turn_begun {
>>>>>>> t3/search-small-tables
                continue;
            }
            let Some((start, there)) = self.end(j.id.0, &back, &j.block)? else { continue };
            let other = self.get(start.0)?;
            let road = (start.0, other.nodes[start.1 as usize].first + there as u32);
            let before = other.edges[road.1 as usize];
<<<<<<< HEAD
            let lane = Lane::new(self.d.way(&other, before.way), before.reversed);
            if (slot < 8 && before.restrictions >> slot & 1 == 1)
                || (lane.destination_only && !label.destination_only && !self.relaxed)
            {
                continue;
            }
            let Some(memory) = self.remember(1, label.memory, &other, road, s) else { continue };
            onward |= !(label.through && back.not_thru) || self.relaxed;
            let t = j.turn(s, slot);
            let cost =
                label.cost + across(&j.node, &lane, &onto, &e, s, t, label.u_turn_begun) + onto.along(&e);
            let begun = begins_u_turn(&j.node, &lane, &before, t);
            self.reach(1, cost, road, there, l, memory, &lane, back.not_thru, begun)?;
=======
            let lane = Lane::new(self.d, &other, road.1);
            if !lane.open {
                continue;
            }
            let Some(memory) = self.remember(1, label.memory, &other, road, s) else { continue };
            for state in states(&lane, &before) {
                if self.allowed(&j, s, &lane, &before, state.arriving, slot)? == Some(label.state.arriving) {
                    let turn = across(&j.node, &lane, &onto, &e, s, t, state.u_turn_begun);
                    let cost = label.cost.saturating_add(turn).saturating_add(onto.along(&e));
                    self.reach(1, cost, road, there, l, memory, state)?;
                }
            }
>>>>>>> t3/search-small-tables
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn reach(
        &mut self,
        side: usize,
        cost: u32,
        road: Id,
        slot: usize,
        parent: u32,
        memory: u32,
<<<<<<< HEAD
        lane: &Lane,
        not_thru: bool,
        u_turn_begun: bool,
    ) -> Result<(), B::Miss> {
        let area = self.area(road.0)?;
        let known = if memory == 0 {
            self.areas[area].labels[side][road.1 as usize]
        } else {
            self.remembering[side].get(&(road, memory)).copied().unwrap_or(NONE)
        };
        let label = Label {
            cost,
            road,
            parent,
            memory,
            slot: slot as u8,
            settled: false,
            destination_only: lane.destination_only,
            through: !not_thru || (parent != NONE && self.labels[side][parent as usize].through),
            // a start in such a street may lead out of it
            leads_nowhere: not_thru && parent != NONE,
            u_turn_begun,
        };
=======
        state: State,
    ) -> Result<(), B::Miss> {
        if cost == u32::MAX {
            return Ok(());
        }
        let area = self.area(road.0)?;
        let known = if memory == 0 {
            self.areas[area].labels[side][road.1 as usize][state.number()]
        } else {
            self.remembering[side].get(&(road, memory, state)).copied().unwrap_or(NONE)
        };
        let label = Label { cost, road, parent, memory, slot: slot as u8, settled: false, state };
>>>>>>> t3/search-small-tables
        let l = if known == NONE {
            let l = self.labels[side].len() as u32;
            self.labels[side].push(label);
            if memory == 0 {
<<<<<<< HEAD
                self.areas[area].labels[side][road.1 as usize] = l;
            } else {
                self.remembering[side].insert((road, memory), l);
=======
                self.areas[area].labels[side][road.1 as usize][state.number()] = l;
            } else {
                self.remembering[side].insert((road, memory, state), l);
>>>>>>> t3/search-small-tables
            }
            l
        } else {
            let old = &mut self.labels[side][known as usize];
            if old.settled || old.cost <= cost {
                return Ok(());
            }
            *old = label;
            known
        };
        self.heaps[side].push(Reverse((cost, l)));
        self.meet(side, l, area);
        Ok(())
    }

    /// Whether the other search knows this road too.
    fn meet(&mut self, side: usize, l: u32, area: usize) {
        let label = self.labels[side][l as usize];
<<<<<<< HEAD
        let plain = self.areas[area].labels[1 - side][label.road.1 as usize];
        let mut others = vec![plain];
        if self.memories.len() > 1 {
            let more = self.remembering[1 - side].iter().filter(|x| x.0.0 == label.road).map(|x| *x.1);
=======
        let plain = self.areas[area].labels[1 - side][label.road.1 as usize][label.state.number()];
        let mut others = vec![plain];
        if self.memories.len() > 1 {
            let same = |x: &(Id, u32, State)| (x.0, x.2) == (label.road, label.state);
            let more = self.remembering[1 - side].iter().filter(|x| same(x.0)).map(|x| *x.1);
>>>>>>> t3/search-small-tables
            others.extend(more);
            others.sort_unstable();
        }
        for o in others.into_iter().filter(|&o| o != NONE) {
            let other = self.labels[1 - side][o as usize];
            let cost = label.cost.saturating_add(other.cost);
<<<<<<< HEAD
            if self.best.is_some_and(|b| b.0 <= cost) || label.u_turn_begun || other.u_turn_begun {
=======
            if cost == u32::MAX || self.best.is_some_and(|b| b.0 <= cost) {
>>>>>>> t3/search-small-tables
                continue;
            }
            let (f, r) = if side == 0 { (l, o) } else { (o, l) };
            if !self.restricted(f, r) {
                self.best = Some((cost, f, r));
            }
        }
    }

    /// The memory after one more road, or nothing if a restriction forbids it.
    fn remember(&mut self, side: usize, memory: u32, b: &Block, road: Id, slot: usize) -> Option<u32> {
        let mut now = Memory::new();
        for &(block, k, done) in &self.memories[memory as usize] {
            let r = &self.areas[self.index[&block]].block.longer[k as usize];
            if usize::from(r.slots[usize::from(done)]) == slot {
                if usize::from(done) + 1 == r.slots.len() {
                    return None;
                }
                now.push((block, k, done + 1));
            }
        }
        let from = b.longer.partition_point(|r| (r.backwards, r.edge) < (side == 1, road.1));
        for (k, r) in b.longer.iter().enumerate().skip(from) {
            if (r.backwards, r.edge) != (side == 1, road.1) {
                break;
            }
            if holds(self.d.rule(b, r.rule)) {
                now.push((road.0, k as u32, 0));
            }
        }
        if now.is_empty() {
            return Some(0);
        }
        let _ = self.area(road.0);
        let found = self.memories.iter().position(|m| *m == now);
        Some(found.unwrap_or_else(|| {
            self.memories.push(now);
            self.memories.len() - 1
        }) as u32)
    }

    /// Whether a restriction begins before the road where the searches meet and ends after it.
    fn restricted(&self, f: u32, r: u32) -> bool {
        let (memory, other) = (self.labels[0][f as usize].memory, self.labels[1][r as usize].memory);
        memory != 0
            && other != 0
            && self.memories[memory as usize].iter().any(|&(block, k, done)| {
                let longer = &self.areas[self.index[&block]].block.longer[k as usize];
                let mut l = self.labels[1][r as usize].parent;
                longer.slots[usize::from(done)..].iter().all(|&s| {
                    let Some(next) = self.labels[1].get(l as usize) else { return false };
                    l = next.parent;
                    next.slot == s
                })
            })
    }
}
<<<<<<< HEAD
=======

#[cfg(test)]
mod tests {
    use super::*;
    use crate::block::Longer;

    /// How many made-up towns.
    const TOWNS: u32 = 10_000;

    struct One(Rc<Block>);

    impl Blocks for One {
        type Miss = ();
        fn block(&self, _: Key) -> Result<Rc<Block>, ()> {
            Ok(self.0.clone())
        }
    }

    const SIDE: u32 = 3;

    /// A town of 3 by 3 junctions where every turn costs something else. Some streets are missing, some are for one
    /// direction, for residents only (way 1), inside of large junctions (way 2), too narrow, or lead nowhere. Some
    /// junctions are closed, some turns forbidden, some of them only after another.
    fn town(random: &mut impl FnMut(u32) -> u32) -> (Dictionary, Block) {
        let way = |inside: u64, residents: u64, one: u64, other: u64| {
            let (access, limits) = (inside << 48, residents | 1 << 25);
            [50, access | one | other << 12, limits, 50, access | other | one << 12, limits]
        };
        let ways = |(one, other)| [way(0, 0, one, other), way(0, 1, one, other), way(1, 0, one, other)];
        let d = Dictionary {
            ways: [(1, 1), (1, 0), (0, 1)].into_iter().flat_map(ways).collect(),
            rules: vec![[0, 0, 1 << 4]],
            ..Dictionary::default()
        };
        let mut b = Block { key: 1, ..Block::default() };
        let missing: Vec<bool> = (0..2 * SIDE * SIDE).map(|_| random(5) == 0).collect();
        let next = |n: u32| {
            let (x, y) = (n % SIDE, n / SIDE);
            let missing = &missing;
            [
                (x + 1 < SIDE, n + 1),
                (y + 1 < SIDE, n + SIDE),
                (x > 0, n.wrapping_sub(1)),
                (y > 0, n.wrapping_sub(SIDE)),
            ]
            .into_iter()
            .filter(move |&(there, to)| {
                there && !missing[(2 * n.min(to) + u32::from(n.abs_diff(to) > 1)) as usize]
            })
            .map(|x| x.1)
        };
        for n in 0..SIDE * SIDE {
            let first = b.edges.len() as u32;
            for (s, to) in next(n).enumerate() {
                let back = next(to).position(|m| m == n).unwrap();
                let mut e = Edge { to, back: back as u8, same_name: 1 << s, ..Edge::default() };
                if to > n {
                    e.way = [0, 0, 1, 2, 2][random(5) as usize];
                    e.length = if e.way == 2 { 5 + random(6) } else { 20 + random(400) };
                    e.way += [0, 0, 0, 0, 3, 6][random(6) as usize];
                } else {
                    let other = b.edges[b.nodes[to as usize].first as usize + back];
                    (e.length, e.way, e.reversed) = (other.length, other.way, true);
                }
                if random(8) == 0 {
                    e.restrictions = 1 << random(4);
                }
                if random(8) == 0 {
                    b.limits.push(crate::block::Limit {
                        edge: b.edges.len() as u32,
                        kind: 1 << 6 | 2,
                        value: 120,
                    });
                }
                b.edges.push(e);
            }
            let count = b.edges.len() as u32 - first;
            let (density, flags) = (random(16) as u8, (random(2) << 3) as _);
            let access = u16::from(random(12) > 0);
            b.nodes.push(Node { first, count, access, drivable: !0, density, flags, ..Node::default() });
            let turns = (0..count).map(|_| (0..4).fold(0, |w, _| w << 16 | u64::from(random(1 << 16))));
            b.odd_turns.push((n, turns.collect()));
        }
        // the smaller side of a street that is the only one between two parts of the town
        let reached = |from: u32, without: Option<(u32, u32)>| {
            let mut seen = vec![from];
            let mut k = 0;
            while let Some(&n) = seen.get(k) {
                for to in next(n) {
                    if !seen.contains(&to) && without != Some((n, to)) && without != Some((to, n)) {
                        seen.push(to);
                    }
                }
                k += 1;
            }
            seen
        };
        for n in 0..SIDE * SIDE {
            for k in 0..b.nodes[n as usize].count {
                let e = &mut b.edges[(b.nodes[n as usize].first + k) as usize];
                let there = reached(e.to, Some((n, e.to)));
                e.not_thru = !there.contains(&n) && 2 * there.len() < reached(n, None).len();
            }
        }
        for _ in 0..if b.edges.is_empty() { 0 } else { random(8) } {
            // three roads, one after the other
            let first = random(b.edges.len() as u32);
            let step = |e: Edge, turn: u32| (turn % b.nodes[e.to as usize].count) as u8;
            let after = |e: Edge, s: u8| b.nodes[e.to as usize].first + u32::from(s);
            let one = b.edges[first as usize];
            let s = step(one, random(4));
            let two = b.edges[after(one, s) as usize];
            let t = step(two, random(4));
            b.longer.push(Longer { backwards: false, edge: first, slots: vec![s, t], rule: 0 });
            let (slots, edge) = (vec![two.back, one.back], after(two, t));
            b.longer.push(Longer { backwards: true, edge, slots, rule: 0 });
        }
        b.longer.sort();
        (d, b)
    }

    /// The cheapest way by the rules as a driver would tell them, from its start on only, and with all of the way before
    /// that a rule asks for: no two halves that have to agree.
    fn driver(d: &Dictionary, blocks: &One, relaxed: bool, from: u32, to: u32) -> Option<u32> {
        /// The road before and this one, and whether a U-turn has begun.
        #[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
        struct At {
            before: Option<u32>,
            road: u32,
            begun: bool,
            /// Has turned into a street for residents, or one that leads nowhere, or could have.
            arriving: bool,
        }
        let b = &blocks.0;
        let mut s = Search::new(d, blocks, relaxed);
        let junctions: Vec<Junction> =
            (0..b.nodes.len() as u32).map(|n| s.junction((1, n)).unwrap()).collect();
        let lanes: Vec<Lane> = (0..b.edges.len() as u32).map(|k| Lane::new(d, b, k)).collect();
        let opposite = |k: u32| {
            let e = b.edges[k as usize];
            b.edges[(b.nodes[e.to as usize].first + u32::from(e.back)) as usize]
        };
        let after = |k: u32, slot: u8| b.nodes[b.edges[k as usize].to as usize].first + u32::from(slot);
        let longer: Vec<[u32; 3]> = b
            .longer
            .iter()
            .filter(|l| !l.backwards)
            .map(|l| {
                let two = after(l.edge, l.slots[0]);
                [l.edge, two, after(two, l.slots[1])]
            })
            .collect();
        let mut heap = BinaryHeap::new();
        let n = b.nodes[from as usize];
        for road in (n.first..n.first + n.count).filter(|&k| lanes[k as usize].open) {
            let e = b.edges[road as usize];
            let at = At { before: None, road, begun: false, arriving: false };
            heap.push(Reverse((lanes[road as usize].along(&e), at)));
        }
        let mut seen = std::collections::HashSet::new();
        while let Some(Reverse((cost, at))) = heap.pop() {
            if !seen.insert(at) {
                continue;
            }
            let (e, lane) = (b.edges[at.road as usize], lanes[at.road as usize]);
            if e.to == to {
                return Some(cost);
            }
            let j = &junctions[e.to as usize];
            let came = usize::from(e.back);
            let roads = (0..j.count).map(|s| (s, j.node.first + s as u32));
            let open = |s: usize, road: u32| lanes[road as usize].open && e.restrictions >> s & 1 == 0;
            // out of the streets around the start, and into those around the destination
            let out = |road: u32| {
                let (next, onto) = (b.edges[road as usize], lanes[road as usize]);
                let others = onto.destination_only && !lane.destination_only || next.not_thru && !e.not_thru;
                onto.fits && (relaxed || !others)
            };
            let into = |road: u32| {
                let leaves = lane.destination_only && !lanes[road as usize].destination_only
                    || opposite(at.road).not_thru && !opposite(road).not_thru;
                lane.fits && (relaxed || !leaves)
            };
            let way_out = roads.clone().any(|(s, road)| s != came && open(s, road) && out(road));
            for (s, road) in roads {
                let closed = !passable(&j.node);
                let turn = if s == came { closed || !way_out } else { !closed };
                if !turn
                    || !open(s, road)
                    || longer.iter().any(|l| (Some(l[0]), l[1], l[2]) == (at.before, at.road, road))
                {
                    continue;
                }
                let (next, onto) = (b.edges[road as usize], lanes[road as usize]);
                let t = j.turn(came, s);
                let cost = cost + across(&j.node, &lane, &onto, &next, came, t, at.begun) + onto.along(&next);
                let begun = begins_u_turn(&j.node, &onto, &next, t);
                let onward = |arriving| Reverse((cost, At { before: Some(at.road), road, begun, arriving }));
                if at.arriving {
                    heap.extend(into(road).then(|| onward(true)));
                } else {
                    heap.extend(out(road).then(|| onward(false)));
                    heap.extend((onto.fits || lane.fits).then(|| onward(true)));
                }
            }
        }
        None
    }

    #[test]
    fn no_way_is_cheaper_than_the_one_found() {
        let mut seed = 1u64;
        let mut random = move |n: u32| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 33) as u32 % n
        };
        let (mut compared, mut round) = (0, 0);
        for town_number in 0..TOWNS {
            let (d, b) = town(&mut random);
            // the second try too, where residents' streets are open
            let relaxed = random(3) == 0;
            let (from, to) = (random(SIDE * SIDE), random(SIDE * SIDE));
            if from == to {
                continue;
            }
            let blocks = One(Rc::new(b));
            let found = Search::new(&d, &blocks, relaxed).run((1, from), (1, to)).unwrap();
            if let Some(f) = &found {
                let price = Search::new(&d, &blocks, relaxed).price(&f.roads).unwrap();
                assert_eq!(price, (f.cost, None), "town {town_number}");
                compared += 1;
                // with a road in the middle that is too narrow it is named as the one that forbids the way
                if let [first, middle, .., last] = f.roads[..]
                    && middle != first
                    && middle != last
                {
                    let mut b = (*blocks.0).clone();
                    b.limits.retain(|l| l.edge != middle.1);
                    let at = b.limits.partition_point(|l| l.edge < middle.1);
                    b.limits.insert(at, crate::block::Limit { edge: middle.1, kind: 1 << 6 | 2, value: 120 });
                    let b = One(Rc::new(b));
                    let price = Search::new(&d, &b, relaxed).price(&f.roads).unwrap();
                    assert_eq!(price.1, Some(1), "town {town_number}");
                }
                round += usize::from(f.roads.windows(2).any(|w| {
                    let e = blocks.0.edges[w[0].1 as usize];
                    w[1].1 == blocks.0.nodes[e.to as usize].first + u32::from(e.back)
                }));
            }
            let best = driver(&d, &blocks, relaxed, from, to);
            assert_eq!(found.map(|f| f.cost), best, "town {town_number}");
        }
        assert!(compared > TOWNS / 3 && round > 50, "{compared} ways, {round} turn round");
    }
}
>>>>>>> t3/search-small-tables
