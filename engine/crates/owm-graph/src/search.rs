//! The fastest way for a car, found by searching from both ends at once (Dijkstra). It reads only the blocks
//! it comes to and has no hierarchy: the yardstick for faster searches, and the test that the blocks hold all
//! a search needs. It follows Valhalla's `bidirectional_astar.cc` in what is allowed.

use crate::block::{ARMS, BORDER, Block, Dictionary, Edge, Node, Rule, arm, side as side_of};
use crate::car::{Lane, across, begins_u_turn, in_a_junction, passable};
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
    destination_only: bool,
    /// It has been on through roads: no way back into streets that lead nowhere.
    through: bool,
    leads_nowhere: bool,
    /// The way comes onto this road with the first half of a U-turn. The search from the end can't know that yet: it
    /// has a label for each case, with what the turn off this road costs then.
    u_turn_begun: bool,
}

struct Area {
    block: Rc<Block>,
    /// Per direction of the search, road, and whether a U-turn has begun: its label.
    labels: [Vec<[u32; 2]>; 2],
}

pub struct Search<'a, B: Blocks> {
    d: &'a Dictionary,
    blocks: &'a B,
    index: HashMap<Key, usize>,
    areas: Vec<Area>,
    labels: [Vec<Label>; 2],
    heaps: [BinaryHeap<Reverse<(u32, u32)>>; 2],
    /// Of those the ones that have only been in streets for residents, or in ones that lead nowhere, since their end
    /// of the way, and an end that is too narrow. The other search may not turn into these streets: this one has to
    /// find the way out by itself.
    inside: [BinaryHeap<Reverse<(u32, u32)>>; 2],
    /// Labels of roads reached with a memory: road, memory, whether a U-turn has begun.
    remembering: [HashMap<(Id, u32, bool), u32>; 2],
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
            inside: Default::default(),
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
        let (mut memory, mut begun) = (0, false);
        for (k, &road) in roads.iter().enumerate() {
            let b = self.get(road.0)?;
            let e = b.edges[road.1 as usize];
            let onto = Lane::new(self.d, &b, road.1);
            sum += onto.along(&e);
            let at = b.nodes.partition_point(|n| n.first <= road.1) as u32 - 1;
            let slot = (road.1 - b.nodes[at as usize].first) as usize;
            let end = k == 0 || k + 1 == roads.len();
            let mut fine = onto.open && (onto.fits || end);
            match self.remember(0, memory, &b, road, slot) {
                Some(m) => memory = m,
                None => (memory, fine) = (0, false),
            }
            if k > 0 {
                let before = roads[k - 1];
                let j = self.junction((road.0, at))?;
                let p = self.get(before.0)?;
                let f = p.edges[before.1 as usize];
                let lane = Lane::new(self.d, &p, before.1);
                let came = self.end(before.0, &f, &p)?.map_or(0, |x| x.1);
                let t = j.turn(came, slot);
                sum += across(&j.node, &lane, &onto, &e, came, t, begun);
                begun = begins_u_turn(&j.node, &onto, &e, t);
                fine &= passable(&j.node) || slot == came;
                fine &= slot > 7 || f.restrictions >> slot & 1 == 0;
                // (the searches meet on a road that a car fits on, if there is more than one)
                fine &= roads.len() > 2 || onto.fits || lane.fits;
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
        self.areas.push(Area { block, labels: [vec![[NONE; 2]; n], vec![[NONE; 2]; n]] });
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
        let j = self.junction(from)?;
        for s in 0..j.count {
            let k = j.node.first + s as u32;
            let e = j.block.edges[k as usize];
            let lane = Lane::new(self.d, &j.block, k);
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
            let lane = Lane::new(self.d, &other, r);
            if lane.open {
                let memory = self.remember(1, 0, &other, (start.0, r), 0);
                let e = other.edges[r as usize];
                for begun in [false, true].into_iter().take(1 + usize::from(in_a_junction(&lane, &e))) {
                    self.reach(1, 0, (start.0, r), slot, NONE, memory.unwrap(), &lane, back.not_thru, begun)?;
                }
            }
        }
        loop {
            let next = [0, 1].map(|k: usize| self.heaps[k].peek().map_or(u32::MAX, |x| x.0.0));
            let mut side = usize::from(next[1] < next[0]);
            if next[side] == u32::MAX {
                break;
            }
            // no road that neither search has settled can be part of a better way
            if let Some((best, ..)) = self.best.filter(|b| next[0].saturating_add(next[1]) >= b.0) {
                // but for those that only one of them may come to
                match [0, 1].into_iter().find(|&k| self.next_inside(k) < best) {
                    Some(k) => side = k,
                    None => break,
                }
            }
            let Reverse((cost, l)) = self.heaps[side].pop().unwrap();
            let label = &mut self.labels[side][l as usize];
            if label.settled || label.cost != cost {
                continue;
            }
            label.settled = true;
            let label = *label;
            // streets that lead nowhere only at the start and at the end
            if label.leads_nowhere && label.through && !self.relaxed {
                continue;
            }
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

    /// What the cheapest label costs that is still [inside](Self::inside).
    fn next_inside(&mut self, side: usize) -> u32 {
        while let Some(&Reverse((cost, l))) = self.inside[side].peek() {
            let label = &self.labels[side][l as usize];
            if !label.settled && label.cost == cost {
                return cost;
            }
            self.inside[side].pop();
        }
        u32::MAX
    }

    fn forwards(&mut self, l: u32, label: Label) -> Result<(), B::Miss> {
        let b = self.get(label.road.0)?;
        let e = b.edges[label.road.1 as usize];
        let lane = Lane::new(self.d, &b, label.road.1);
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
            let onto = Lane::new(self.d, &j.block, road.1);
            if !(onto.open && onto.fits)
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
        }
        Ok(())
    }

    fn backwards(&mut self, l: u32, label: Label) -> Result<(), B::Miss> {
        let b = self.get(label.road.0)?;
        let e = b.edges[label.road.1 as usize];
        let onto = Lane::new(self.d, &b, label.road.1);
        let slot = usize::from(label.slot);
        // the junction where the road starts
        let at = b.nodes.partition_point(|n| n.first <= label.road.1) as u32 - 1;
        let j = self.junction((label.road.0, at))?;
        let mut onward = false;
        for s in (0..j.count).filter(|&s| s != slot).chain([slot]) {
            if s == slot && onward {
                break;
            }
            if s != slot && !passable(&j.node) {
                continue;
            }
            let back = j.block.edges[j.node.first as usize + s];
            // (before the next block is read)
            if side_of(self.d.way(&b, back.way), !back.reversed)[1] & 1 == 0 {
                continue;
            }
            let Some((start, there)) = self.end(j.id.0, &back, &j.block)? else { continue };
            let other = self.get(start.0)?;
            let road = (start.0, other.nodes[start.1 as usize].first + there as u32);
            let before = other.edges[road.1 as usize];
            let lane = Lane::new(self.d, &other, road.1);
            if !(lane.open && lane.fits)
                || (slot < 8 && before.restrictions >> slot & 1 == 1)
                || (lane.destination_only && !label.destination_only && !self.relaxed)
            {
                continue;
            }
            let Some(memory) = self.remember(1, label.memory, &other, road, s) else { continue };
            onward |= !(label.through && back.not_thru) || self.relaxed;
            let t = j.turn(s, slot);
            if begins_u_turn(&j.node, &onto, &e, t) != label.u_turn_begun {
                continue;
            }
            for begun in [false, true].into_iter().take(1 + usize::from(in_a_junction(&lane, &before))) {
                let cost = label.cost + across(&j.node, &lane, &onto, &e, s, t, begun) + onto.along(&e);
                self.reach(1, cost, road, there, l, memory, &lane, back.not_thru, begun)?;
            }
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
        lane: &Lane,
        not_thru: bool,
        u_turn_begun: bool,
    ) -> Result<(), B::Miss> {
        let area = self.area(road.0)?;
        let known = if memory == 0 {
            self.areas[area].labels[side][road.1 as usize][usize::from(u_turn_begun)]
        } else {
            self.remembering[side].get(&(road, memory, u_turn_begun)).copied().unwrap_or(NONE)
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
        let l = if known == NONE {
            let l = self.labels[side].len() as u32;
            self.labels[side].push(label);
            if memory == 0 {
                self.areas[area].labels[side][road.1 as usize][usize::from(u_turn_begun)] = l;
            } else {
                self.remembering[side].insert((road, memory, u_turn_begun), l);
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
        if !lane.fits || (!self.relaxed && (label.destination_only || !label.through)) {
            self.inside[side].push(Reverse((cost, l)));
        }
        self.meet(side, l, area);
        Ok(())
    }

    /// Whether the other search knows this road too.
    fn meet(&mut self, side: usize, l: u32, area: usize) {
        let label = self.labels[side][l as usize];
        let begun = label.u_turn_begun;
        let plain = self.areas[area].labels[1 - side][label.road.1 as usize][usize::from(begun)];
        let mut others = vec![plain];
        if self.memories.len() > 1 {
            let same = |x: &(Id, u32, bool)| (x.0, x.2) == (label.road, begun);
            let more = self.remembering[1 - side].iter().filter(|x| same(x.0)).map(|x| *x.1);
            others.extend(more);
            others.sort_unstable();
        }
        for o in others.into_iter().filter(|&o| o != NONE) {
            let other = self.labels[1 - side][o as usize];
            let cost = label.cost.saturating_add(other.cost);
            if self.best.is_some_and(|b| b.0 <= cost) {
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

    /// A town of 3 by 3 junctions where every turn costs something else. Some streets are for residents only (way 1),
    /// some are inside of large junctions (way 2) and some are too narrow. Some turns are forbidden after another.
    fn town(random: &mut impl FnMut(u32) -> u32) -> (Dictionary, Block) {
        let way = |inside: u64, residents: u64| {
            let (access, limits) = (1 | 1 << 12 | inside << 48, residents | 1 << 25);
            [50, access, limits, 50, access, limits]
        };
        let d = Dictionary {
            ways: vec![way(0, 0), way(0, 1), way(1, 0)],
            rules: vec![[0, 0, 1 << 4]],
            ..Dictionary::default()
        };
        let mut b = Block { key: 1, ..Block::default() };
        let next = |n: u32| {
            let (x, y) = (n % SIDE, n / SIDE);
            [
                (x + 1 < SIDE, n + 1),
                (y + 1 < SIDE, n + SIDE),
                (x > 0, n.wrapping_sub(1)),
                (y > 0, n.wrapping_sub(SIDE)),
            ]
            .into_iter()
            .filter(|x| x.0)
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
                } else {
                    let other = b.edges[b.nodes[to as usize].first as usize + back];
                    (e.length, e.way, e.reversed) = (other.length, other.way, true);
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
            b.nodes.push(Node { first, count, access: 1, drivable: !0, density, flags, ..Node::default() });
            let turns = (0..count).map(|_| (0..4).fold(0, |w, _| w << 16 | u64::from(random(1 << 16))));
            b.odd_turns.push((n, turns.collect()));
        }
        for _ in 0..random(8) {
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

    /// Whether both searches may come to one of these roads in the first try.
    fn meet(d: &Dictionary, b: &Block, roads: &[Id]) -> bool {
        let lanes: Vec<Lane> = roads.iter().map(|r| Lane::new(d, b, r.1)).collect();
        let enters =
            |from: &Lane, onto: &Lane| onto.fits && (from.destination_only || !onto.destination_only);
        (0..lanes.len()).any(|k| {
            lanes[..=k].windows(2).all(|w| enters(&w[0], &w[1]))
                && lanes[k..].windows(2).all(|w| enters(&w[1], &w[0]))
        })
    }

    /// The cheapest of all ways that take no road twice and don't turn round, but only those cheaper than `best`.
    fn walk(s: &mut Search<One>, to: u32, roads: &mut Vec<Id>, best: &mut u32) {
        let (cost, forbidden) = s.price(roads).unwrap();
        // (what is wrong with the last road may only be that others follow)
        if cost >= *best || forbidden.is_some_and(|k| k + 1 < roads.len()) {
            return;
        }
        let b = s.blocks.0.clone();
        let e = b.edges[roads[roads.len() - 1].1 as usize];
        if e.to == to && forbidden.is_none() && (s.relaxed || meet(s.d, &b, roads)) {
            *best = cost;
        }
        let n = b.nodes[e.to as usize];
        for k in (n.first..n.first + n.count).filter(|&k| k != n.first + u32::from(e.back)) {
            if !roads.contains(&(1, k)) {
                roads.push((1, k));
                walk(s, to, roads, best);
                roads.pop();
            }
        }
    }

    #[test]
    fn no_way_is_cheaper_than_the_one_found() {
        let mut seed = 1u64;
        let mut random = move |n: u32| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 33) as u32 % n
        };
        let mut compared = 0;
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
            let mut s = Search::new(&d, &blocks, relaxed);
            if let Some(f) = &found {
                assert_eq!(s.price(&f.roads).unwrap(), (f.cost, None), "town {town_number}");
                compared += 1;
            }
            let cost = found.map_or(u32::MAX, |f| f.cost);
            let mut best = cost;
            let n = blocks.0.nodes[from as usize];
            for k in n.first..n.first + n.count {
                walk(&mut s, to, &mut vec![(1, k)], &mut best);
            }
            assert_eq!(best, cost, "town {town_number}");
        }
        assert!(compared > TOWNS / 2);
    }
}
