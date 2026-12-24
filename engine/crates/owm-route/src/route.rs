//! One route, from the files. In four steps, each of which can wait for blocks:
//!
//! 1. The roads next to both ends ([`snap`]), with all blocks around them and the hierarchy above them.
//! 2. An exact search in the blocks around each end until it reaches the hierarchy, and the hierarchy's own search
//!    between the two.
//! 3. Which blocks the arcs it found pass through.
//! 4. An exact search in just these blocks.
//!
//! So the hierarchy only says where to look. Every turn of the answer comes from the graph itself, and small
//! changes (a lower top speed, a slow road) are taken into account.

use crate::cost::{Car, Live};
use crate::data::{Data, gather};
use crate::files::{Around, Parent};
use crate::snap::{Snap, cell_of, metres, small_cell, snap};
use crate::states::{BlockKey, Graph, INF, NONE, Roads};
use owm_graph::shapes::{Point, Shapes};
use owm_store::{Job, Step, Stop, Store};
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap, HashMap};
use std::rc::Rc;

#[derive(Clone, Debug)]
pub struct Request {
    pub from: Point,
    pub to: Point,
    pub car: Car,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Route {
    /// What the driver minds, in milliseconds: the time and what makes some roads worse than others.
    pub cost: u32,
    /// Milliseconds.
    pub time: u32,
    /// Metres.
    pub length: u32,
    pub line: Vec<Point>,
    /// Block and number of each road, its part of `length` and, with the junction before it, of `time`.
    pub roads: Vec<((BlockKey, u32), u32, u32)>,
    pub work: Work,
}

/// What was looked at, for measuring.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Work {
    /// Nodes and arcs of the hierarchy.
    pub nodes: usize,
    pub arcs: usize,
    /// Blocks of the graph in the last search, and states it came to.
    pub blocks: usize,
    pub states: usize,
    /// What the hierarchy expects the route to cost, `u32::MAX` if it found none.
    pub expected: u32,
}

/// `None`: there is no road near one of the ends, or no way.
pub type Answer = Option<Route>;

/// A state's place in the hierarchy and what it costs to get there.
type Label = ((u32, u32), u32);
/// A road, by block and number, and what it costs to begin or end there.
type Side = ((BlockKey, u32), u32);

/// An end of the route, and the search around it.
struct End {
    snap: Snap,
    /// Where the route can begin or end: block and road, and what that costs as [`RouteJob::begin`] says.
    sides: Vec<Side>,
    /// Where the search met the hierarchy, with the state there.
    labels: Vec<(Label, u32)>,
    /// All states it came to: cost, the one before, block and road.
    reached: Reached,
    roads: Vec<(BlockKey, u32)>,
    /// The blocks both junctions of these roads are in.
    own: BTreeSet<BlockKey>,
}

impl End {
    /// The blocks on the way between a state and this end.
    fn way(&self, state: u32, out: &mut BTreeSet<BlockKey>) {
        let mut v = state;
        while v != NONE {
            out.insert(self.roads[v as usize].0);
            v = self.reached.by[v as usize];
        }
    }
}

/// Costs to the destination count to the end of its road, and the rest of that road is taken off again. So that
/// this never gets below zero, everything has this much more.
const ZERO: u32 = 1 << 28;

pub struct RouteJob {
    data: Rc<Data>,
    ask: Request,
    ends: Option<[Option<End>; 2]>,
    /// The blocks to search in.
    corridor: Option<BTreeSet<BlockKey>>,
    work: Work,
}

impl Job for RouteJob {
    type Out = Answer;
    fn step(&mut self, store: &Store) -> Step<Answer> {
        match self.run(store) {
            Ok(a) => Step::Done(a),
            Err(Stop::Miss) => Step::Load,
            Err(Stop::Damaged) => Step::Failed,
        }
    }
}

fn no_news(_: u32) -> Live {
    Live::Unknown
}

impl RouteJob {
    pub fn new(data: Rc<Data>, ask: Request) -> Self {
        let work = Work { expected: u32::MAX, ..Work::default() };
        RouteJob { data, ask, ends: None, corridor: None, work }
    }

    /// The search without the hierarchy, over all these roads: the truth, if they are all there are.
    pub fn truth(&mut self, s: &Store, roads: &Roads) -> Result<Answer, Stop> {
        self.find_ends(s)?;
        match &self.ends {
            Some([Some(from), Some(to)]) => {
                self.finish(roads, &|b| self.data.shapes(s, b), &from.snap, &to.snap)
            }
            _ => Ok(None),
        }
    }

    fn find_ends(&mut self, s: &Store) -> Result<(), Stop> {
        if self.ends.is_some() {
            return Ok(());
        }
        let snaps = [(self.ask.from, true), (self.ask.to, false)]
            .map(|(p, leaving)| snap(&self.data, s, p, leaving, &|n| self.ask_for(s, n, leaving)));
        let Ok([Some(mut from), Some(mut to)]) = <[_; 2]>::try_from(gather(snaps)?) else {
            self.ends = Some([None, None]);
            return Ok(());
        };
        if from.junction == to.junction {
            // a way from a junction to itself would lead around: only the roads next to the points count
            (from.junction, to.junction) = (None, None);
        }
        if from.junction.or(to.junction).is_none() && (from.block, from.edge) == (to.block, to.edge) {
            self.behind(s, &mut from, to.share)?;
        }
        let to = self.labels(s, to, &[], false)?;
        let from = self.labels(s, from, &to.sides, true)?;
        self.ends = Some([Some(from), Some(to)]);
        Ok(())
    }

    /// The destination is on the road of the start: in one direction it lies behind, and the way there begins at
    /// the junction this road leads to. Adds what a route from there needs.
    fn behind(&self, s: &Store, from: &mut Snap, to: u32) -> Result<(), Stop> {
        let mut keys = from.near.blocks.clone();
        keys.insert(from.block);
        let roads = self.data.roads(s, &keys)?;
        let road = roads.edges[roads.find(from.block).ok_or(Stop::Damaged)? as usize] + from.edge;
        let junction = if to < from.share { roads.end(road).map(|e| e.0) } else { Some(roads.start(road)) };
        let Some((block, n)) = junction else { return Ok(()) };
        let shapes = self.data.shapes(s, roads.keys[block as usize])?;
        let at = *shapes.positions.get(n as usize).ok_or(Stop::Damaged)?;
        let (cell, small) = cell_of(small_cell(at));
        if let Some((_, near)) = self.data.places(s, cell)? {
            near.add(small, &mut from.near);
        }
        self.ask_for(s, &from.near, true)
    }

    fn run(&mut self, s: &Store) -> Result<Answer, Stop> {
        self.data.prefetch(s);
        if self.ends.is_none() {
            self.data.prefetch_pages(s, self.ask.from, self.ask.to);
        }
        self.find_ends(s)?;
        let Some([Some(from), Some(to)]) = &self.ends else { return Ok(None) };
        if self.corridor.is_none() {
            let mut work = self.work;
            let mut near = BTreeSet::new();
            let direct = Self::direct(from, to);
            let found = self.hierarchy(s, from, to, &mut work)?;
            match (direct, found) {
                // over there, not farther than the hierarchy begins
                (Some((cost, state)), f) if f.as_ref().is_none_or(|f| cost <= f.cost) => {
                    from.way(state, &mut near);
                }
                (_, Some(f)) => {
                    let lists = f.arcs.iter().map(|&(up, block, arc)| self.data.way(s, up, block, arc));
                    near.extend(gather(lists)?.into_iter().flatten());
                    from.way(f.states[0], &mut near);
                    to.way(f.states[1], &mut near);
                }
                // there is no way
                _ => near.extend(from.snap.near.blocks.iter().chain(&to.snap.near.blocks)),
            }
            // the shapes of the roads at both ends are there
            near.extend(from.own.iter().chain(&to.own));
            self.corridor = Some(near);
            self.work = work;
        }
        let Some(corridor) = &self.corridor else { return Ok(None) };
        // asked for together with the roads, unpacked where the way goes
        self.data.prefetch_shapes(s, corridor);
        let roads = self.data.roads(s, corridor)?;
        self.finish(&roads, &|b| self.data.shapes(s, b), &from.snap, &to.snap)
    }

    /// The best way that doesn't touch the hierarchy: its cost, and its last state in the search around the start.
    fn direct(from: &End, to: &End) -> Option<(u32, u32)> {
        let all = from.reached.cost.iter().zip(&from.roads).zip(0..);
        let ways = all.filter_map(|((&cost, road), v)| {
            let rest = to.sides.iter().find(|x| x.0 == *road)?.1;
            let sum = cost.checked_add(rest).filter(|&x| (ZERO..INF).contains(&x))?;
            Some((sum - ZERO, v))
        });
        ways.min()
    }

    /// Loads what a search needs that begins or ends in a map cell.
    fn ask_for(&self, s: &Store, n: &Around, leaving: bool) -> Result<(), Stop> {
        let blocks = gather(n.blocks.iter().map(|&b| Ok((self.data.block(s, b), self.data.links(s, b)))));
        n.search.iter().for_each(|&b| self.data.prefetch_ways(s, leaving, b));
        let parts = gather(n.search.iter().map(|&b| self.data.part(s, leaving, b)));
        for (block, links) in blocks? {
            block?;
            links?;
        }
        parts.map(|_| ())
    }

    /// The states of a road at an end and what each costs: from the point to the end of the road, or, for the
    /// destination, minus what lies behind it.
    fn begin(&self, g: &mut Graph, sides: &[(u32, u32)], leaving: bool) -> Vec<(u32, u32)> {
        let mut out = Vec::new();
        for &(road, share) in sides {
            let along = self.ask.car.along(&g.r.lane(road), g.r.edge(road).1, Live::Unknown).min(ZERO / 2);
            let rest = ((u64::from(along) * u64::from(65536 - share)) >> 16) as u32;
            if leaving {
                out.push((g.base(road), rest));
            } else {
                g.base(road);
                out.extend(g.all(road).map(|s| (s, ZERO - rest)));
            }
        }
        out.retain(|x| x.0 != NONE);
        out
    }

    /// Searches around an end until the hierarchy is reached. `goal`: from the start, where the route can end.
    fn labels(&self, s: &Store, snap: Snap, goal: &[Side], leaving: bool) -> Result<End, Stop> {
        let mut keys = snap.near.blocks.clone();
        keys.insert(snap.block);
        let links: BTreeMap<_, _> =
            gather(keys.iter().map(|&k| Ok((k, self.data.links(s, k)?))))?.into_iter().collect();
        let roads = self.data.roads(s, &keys)?;
        let mut g = Graph::new(&roads);
        let mut above: HashMap<u32, (u32, u32)> = HashMap::new();
        for (i, l) in links.values().enumerate() {
            for l in &l.links {
                if l.road >= roads.edges[i + 1] - roads.edges[i] {
                    return Err(Stop::Damaged);
                }
                let state = g.named(roads.edges[i] + l.road, l.phase, l.begun, l.carry.clone());
                if state != NONE {
                    above.insert(state, l.at);
                }
            }
        }
        let sides = snap.sides(&roads, &links, leaving)?;
        let place = |road: u32| {
            let (b, k) = roads.place(road);
            (roads.keys[b as usize], k)
        };
        let own = sides.iter().flat_map(|&(r, _)| [r, roads.opposite(r)]);
        let own = own.filter(|&r| r != NONE).map(|r| place(r).0).collect();
        let mut labels = Vec::new();
        let mut reached = Reached::default();
        let ends = self.begin(&mut g, &sides, leaving);
        if leaving {
            let mut next = Vec::new();
            for &(s, x) in &ends {
                let road = place(g.states[s as usize].road);
                if goal.iter().any(|&(r, rest)| r == road && x + rest < ZERO) {
                    // behind us: only what comes after this road is a place we have reached
                    g.expand(s, &self.ask.car, &no_news, &mut next);
                    next.drain(..).for_each(|(t, w)| reached.offer(t, x.saturating_add(w), NONE));
                } else {
                    reached.offer(s, x, NONE);
                }
            }
            while let Some((d, v)) = reached.next() {
                if let Some(&at) = above.get(&v) {
                    labels.push(((at, d), v));
                    continue;
                }
                next.clear();
                g.expand(v, &self.ask.car, &no_news, &mut next);
                for &(t, w) in &next {
                    reached.offer(t, d.saturating_add(w), v);
                }
            }
        } else {
            let turns = g.complete();
            let costs = g.all_costs(&turns, &self.ask.car, &no_news);
            // the same turns by where they lead
            let mut first = vec![0u32; g.states.len() + 1];
            for &t in &turns.head {
                first[t as usize + 1] += 1;
            }
            for i in 0..g.states.len() {
                first[i + 1] += first[i];
            }
            let mut at = first.clone();
            let mut back = vec![(0, 0); turns.head.len()];
            for v in 0..g.states.len() as u32 {
                for i in turns.first[v as usize]..turns.first[v as usize + 1] {
                    let k = &mut at[turns.head[i as usize] as usize];
                    back[*k as usize] = (v, costs[i as usize]);
                    *k += 1;
                }
            }
            for (s, x) in self.begin(&mut g, &sides, false) {
                reached.offer(s, x, NONE);
            }
            while let Some((d, v)) = reached.next() {
                if let Some(&at) = above.get(&v) {
                    labels.push(((at, d), v));
                    continue;
                }
                for &(u, w) in &back[first[v as usize] as usize..first[v as usize + 1] as usize] {
                    reached.offer(u, d.saturating_add(w), v);
                }
            }
        }
        // the search in the hierarchy counts tenths of seconds
        let labels = labels.into_iter().map(|((at, x), v)| ((at, (x + 50) / 100), v)).collect();
        let place = |s: u32| place(g.states[s as usize].road);
        let mut sides: Vec<_> = ends.iter().map(|&(s, x)| (place(s), x)).collect();
        sides.dedup();
        reached.fill(g.states.len());
        let all = (0..g.states.len() as u32).map(place).collect();
        Ok(End { snap, sides, labels, reached, roads: all, own })
    }

    /// The best way between two ends over the hierarchy.
    fn hierarchy(&self, s: &Store, from: &End, to: &End, work: &mut Work) -> Result<Option<Found>, Stop> {
        let labels = [from, to].map(|e| e.labels.iter().map(|l| l.0).collect::<Vec<_>>());
        let sides = gather([self.climb(s, &labels[0], true, work), self.climb(s, &labels[1], false, work)])?;
        let [up, down] = &sides[..] else { return Err(Stop::Damaged) };
        let mut best = (u32::MAX, (0, 0));
        for (at, &i) in &up.place {
            if let Some(&j) = down.place.get(at) {
                let cost = up.nodes[i].cost.saturating_add(down.nodes[j].cost);
                best = best.min((cost, *at));
            }
        }
        if best.0 >= INF {
            return Ok(None);
        }
        // rounding can take a few metres below zero
        work.expected = best.0.saturating_sub(ZERO / 100).saturating_mul(100);
        let mut arcs = Vec::new();
        let mut states = [NONE; 2];
        for (k, (side, upwards)) in [(up, true), (down, false)].into_iter().enumerate() {
            let mut at = side.place[&best.1];
            while let Some((before, block, arc)) = side.nodes[at].by {
                arcs.push((upwards, block, arc));
                at = before;
            }
            let end = [from, to][k].labels.iter().find(|l| l.0.0 == side.nodes[at].at);
            states[k] = end.ok_or(Stop::Damaged)?.1;
        }
        Ok(Some(Found { cost: work.expected, arcs, states }))
    }

    /// From some nodes of the hierarchy to all above them.
    fn climb(&self, s: &Store, from: &[Label], up: bool, work: &mut Work) -> Result<Climb, Stop> {
        // the blocks from here to the top
        let mut parts = BTreeMap::new();
        let mut missing = Ok(());
        let mut next: BTreeSet<u32> = from.iter().map(|l| l.0.0).collect();
        while let Some(b) = next.pop_first() {
            match self.data.part(s, up, b) {
                Ok(p) => {
                    next.extend(p.above.filter(|a| !parts.contains_key(a)));
                    parts.insert(b, p);
                }
                Err(e) => missing = Err(e),
            }
        }
        missing?;
        // the nodes above, each once
        let mut c = Climb::default();
        for &(at, cost) in from {
            let (mut at, mut child) = (at, None);
            loop {
                let known = c.place.get(&at).copied();
                let part = &parts[&at.0];
                let depth = *part.depth.get(at.1 as usize).ok_or(Stop::Damaged)?;
                let i = known.unwrap_or(c.nodes.len());
                if known.is_none() {
                    c.place.insert(at, i);
                    c.nodes.push(Climbed { at, depth, cost: INF, above: usize::MAX, by: None });
                }
                match child {
                    Some(k) => c.nodes[k as usize].above = i,
                    None => c.nodes[i].cost = c.nodes[i].cost.min(cost),
                }
                if known.is_some() {
                    break;
                }
                child = Some(i as u32);
                at = match part.parent[at.1 as usize] {
                    Parent::Here(k) => (at.0, k),
                    Parent::Above(k) => (part.above.ok_or(Stop::Damaged)?, k),
                    Parent::Top => break,
                };
            }
        }
        // from the lowest to the top
        let mut order: Vec<usize> = (0..c.nodes.len()).collect();
        order.sort_by_key(|&i| (Reverse(c.nodes[i].depth), c.nodes[i].at));
        for i in order {
            let n = &c.nodes[i];
            let (at, cost) = (n.at, n.cost);
            if cost >= INF {
                continue;
            }
            work.nodes += 1;
            let part = &parts[&at.0];
            let arcs = part.first[at.1 as usize]..part.first[at.1 as usize + 1];
            let mut to = i;
            for a in arcs {
                let (depth, w) = part.arcs[a as usize];
                while c.nodes[to].depth > depth {
                    to = c.nodes[to].above;
                    if to == usize::MAX {
                        return Err(Stop::Damaged);
                    }
                }
                work.arcs += 1;
                let x = cost.saturating_add(w).min(INF);
                if x < c.nodes[to].cost {
                    c.nodes[to].cost = x;
                    c.nodes[to].by = Some((i, at.0, a));
                }
            }
        }
        Ok(c)
    }

    /// The best way over the roads that are here.
    fn finish(
        &self,
        roads: &Roads,
        shapes_of: &dyn Fn(BlockKey) -> Result<Shapes, Stop>,
        from: &Snap,
        to: &Snap,
    ) -> Result<Answer, Stop> {
        let mut g = Graph::new(roads);
        let none = BTreeMap::new();
        let (first, last) = (from.sides(roads, &none, true)?, to.sides(roads, &none, false)?);
        let ends = self.begin(&mut g, &last, false);
        let goal: HashMap<u32, u32> = ends.iter().map(|&(s, x)| (g.states[s as usize].road, x)).collect();
        let least = goal.values().copied().min().unwrap_or(0);
        let starts = self.begin(&mut g, &first, true);
        let mut reached = Reached::default();
        let mut best = (u32::MAX, NONE);
        let mut next = Vec::new();
        let mut go = |g: &mut Graph, reached: &mut Reached, v: u32, d: u32, by: u32| {
            next.clear();
            g.expand(v, &self.ask.car, &no_news, &mut next);
            for &(t, w) in &next {
                reached.offer(t, d.saturating_add(w), by);
            }
        };
        // Where the destination lies behind us on the same road the way leads around: then the first road isn't
        // a place we have reached, only what comes after it.
        let mut around = Vec::new();
        for (s, x) in starts {
            let road = g.states[s as usize].road;
            match goal.get(&road) {
                Some(&rest) if x + rest < ZERO => around.push((s, x)),
                _ => reached.offer(s, x, NONE),
            }
        }
        for (k, &(s, x)) in around.iter().enumerate() {
            go(&mut g, &mut reached, s, x, NONE - 1 - k as u32);
        }
        while let Some((d, v)) = reached.next() {
            if d.saturating_add(least) >= best.0 || d >= INF {
                break;
            }
            if let Some(&rest) = goal.get(&g.states[v as usize].road) {
                best = best.min((d + rest, v));
            }
            go(&mut g, &mut reached, v, d, v);
        }
        if best.1 == NONE {
            return Ok(None);
        }
        let mut way = vec![g.states[best.1 as usize].road];
        let mut v = best.1;
        loop {
            v = reached.by[v as usize];
            if v == NONE {
                break;
            }
            if let Some(&(s, _)) = around.get((NONE - 1 - v) as usize) {
                way.push(g.states[s as usize].road);
                break;
            }
            way.push(g.states[v as usize].road);
        }
        way.reverse();

        // how much of the first and the last road is driven
        let share = |sides: &[(u32, u32)], road: u32| sides.iter().find(|x| x.0 == road).map(|x| x.1);
        let begin = share(&first, way[0]).ok_or(Stop::Damaged)?;
        let end = share(&last, way[way.len() - 1]).ok_or(Stop::Damaged)?;
        let (waits, mut times): (Vec<_>, Vec<_>) =
            roads.time(&self.ask.car, &no_news, &way).into_iter().unzip();
        let mut lengths: Vec<u32> = way.iter().map(|&r| roads.edge(r).1.length).collect();
        let last = way.len() - 1;
        let part = |v: u32, share: u32| ((u64::from(v) * u64::from(share)) >> 16) as u32;
        for v in [&mut times, &mut lengths] {
            let (first, whole) = (part(v[0], begin), v[last]);
            v[last] -= whole - part(whole, end).min(whole);
            v[0] = v[0].saturating_sub(first);
        }
        // whoever drives only a part of the last road still waits at the junction before it
        times.iter_mut().zip(waits).for_each(|(t, wait)| *t += wait);
        let mut keys: BTreeSet<BlockKey> =
            way.iter().map(|&r| roads.keys[roads.place(r).0 as usize]).collect();
        // a road's shape may be with its other direction
        keys.extend(way.iter().filter_map(|&r| roads.end(r)).map(|(j, _)| roads.keys[j.0 as usize]));
        let shapes: BTreeMap<_, _> =
            keys.iter().copied().zip(gather(keys.iter().map(|&b| shapes_of(b)))?).collect();
        let place = |s: &Snap| match s.junction {
            Some((b, n)) => {
                shapes.get(&b).and_then(|x| x.positions.get(n as usize)).copied().ok_or(Stop::Damaged)
            }
            None => Ok(s.at),
        };
        let line = draw(roads, &shapes, &way, place(from)?, place(to)?, (begin, end))?;
        let mut work = self.work;
        work.blocks = roads.blocks.len();
        work.states = reached.cost.iter().filter(|&&x| x < u32::MAX).count();
        Ok(Some(Route {
            cost: best.0 - ZERO,
            time: times.iter().sum(),
            length: lengths.iter().sum(),
            line,
            roads: way
                .iter()
                .zip(lengths.iter().zip(&times))
                .map(|(&r, (&l, &t))| {
                    let (b, k) = roads.place(r);
                    ((roads.keys[b as usize], k), l, t)
                })
                .collect(),
            work,
        }))
    }
}

/// A way over the hierarchy.
struct Found {
    cost: u32,
    /// Upwards, search block, arc.
    arcs: Vec<(bool, u32, u32)>,
    /// Where it leaves the search around the start and enters that around the destination.
    states: [u32; 2],
}

struct Climbed {
    at: (u32, u32),
    depth: u32,
    cost: u32,
    /// The node above.
    above: usize,
    /// The node before, and the search block and number of the arc from there.
    by: Option<(usize, u32, u32)>,
}

#[derive(Default)]
struct Climb {
    nodes: Vec<Climbed>,
    place: BTreeMap<(u32, u32), usize>,
}

/// Dijkstra's list: the cheapest first, equal ones by their number.
#[derive(Default)]
struct Reached {
    /// By state; `u32::MAX` = not yet.
    cost: Vec<u32>,
    by: Vec<u32>,
    open: BinaryHeap<Reverse<(u32, u32)>>,
}

impl Reached {
    /// Room for so many states.
    fn fill(&mut self, count: usize) {
        if count > self.cost.len() {
            self.cost.resize(count, u32::MAX);
            self.by.resize(count, NONE);
        }
    }

    fn offer(&mut self, s: u32, cost: u32, by: u32) {
        let i = s as usize;
        self.fill(i + 1);
        if cost < self.cost[i].min(INF) {
            self.cost[i] = cost;
            self.by[i] = by;
            self.open.push(Reverse((cost, s)));
        }
    }

    fn next(&mut self) -> Option<(u32, u32)> {
        while let Some(Reverse((d, s))) = self.open.pop() {
            if d == self.cost[s as usize] {
                return Some((d, s));
            }
        }
        None
    }
}

/// The line of a way from one point on its first road to another on its last.
fn draw(
    roads: &Roads,
    shapes: &BTreeMap<BlockKey, Shapes>,
    way: &[u32],
    from: Point,
    to: Point,
    (begin, end): (u32, u32),
) -> Result<Vec<Point>, Stop> {
    let mut out = vec![from];
    for (i, &road) in way.iter().enumerate() {
        let (first, last) = (i == 0, i + 1 == way.len());
        let mut line = inner(roads, shapes, road).ok_or(Stop::Damaged)?;
        let place =
            |j: (u32, u32)| shapes.get(&roads.keys[j.0 as usize])?.positions.get(j.1 as usize).copied();
        if first || last {
            // only the part between the two points
            let mut whole = vec![place(roads.start(road)).ok_or(Stop::Damaged)?];
            whole.append(&mut line);
            whole.extend(roads.end(road).and_then(|e| place(e.0)));
            let steps: Vec<u64> = whole.windows(2).map(|w| metres(w[0], w[1]).max(1)).collect();
            let sum: u64 = steps.iter().sum();
            let (low, high) = (if first { begin } else { 0 }, if last { end } else { 65536 });
            let mut at = 0u64;
            for (k, p) in whole.iter().enumerate() {
                let share = (at * 65536).checked_div(sum).unwrap_or(0) as u32;
                let inside = share > low && share < high || k == 0 && !first || k + 1 == whole.len() && !last;
                if inside {
                    line.push(*p);
                }
                at += steps.get(k).copied().unwrap_or(0);
            }
        } else {
            line.insert(0, place(roads.start(road)).ok_or(Stop::Damaged)?);
        }
        out.append(&mut line);
    }
    out.push(to);
    out.dedup();
    Ok(out)
}

/// The points of a road between its ends.
fn inner(roads: &Roads, shapes: &BTreeMap<BlockKey, Shapes>, road: u32) -> Option<Vec<Point>> {
    let of = |road: u32| {
        let (b, k) = roads.place(road);
        shapes.get(&roads.keys[b as usize])?.line(&roads.blocks[b as usize], k as usize)
    };
    of(road).or_else(|| {
        let mut l = of(Some(roads.opposite(road)).filter(|&o| o != NONE)?)?;
        l.reverse();
        Some(l)
    })
}
