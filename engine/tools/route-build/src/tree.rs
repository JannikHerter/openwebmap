//! Writes the pack `hierarchy.<vehicle>` for the `graph` in the same folder.
//!
//! A large graph is worked on in parts ([`crate::split`]), one after the other, so that never more than one has to be
//! in memory. The roads between the parts are at the top of the hierarchy:
//! 1. [`names`]: which states these roads have.
//! 2. [`Piece::new`], for each part: its order and the shortcuts over its roads. Those that begin and end on roads
//!    between parts go to [`Top`], which works out the hierarchy of just these roads.
//! 3. Each part again, now with the right costs of the ways through other parts: which shortcuts are needed, and
//!    everything the files say about them ([`Out`]).
//!
//! A graph in one piece has no roads between parts and leaves out the first two steps.

use crate::cch::{self, Metric};
use crate::graph::{Cells, Crossings, add_cells};
use crate::hierarchy::{self, Hierarchy, Layout, Task, Ways, Weighted};
use crate::packs::{Files, close, describe, entry, hierarchy as name_of, keyed, open, section};
use crate::split::{Split, split};
use owm_graph::block::BORDER;
use owm_graph::shapes::Point;
use owm_route::cost::Live;
use owm_route::fast::{self, Fast, FastState, FastTurn};
use owm_route::files::{self, Around, Link, Links, Near, Parent, Part};
use owm_route::route::inner;
use owm_route::states::{BlockKey, Carry, Graph, INF, NONE, Phase, Roads, State, Turns};
use owm_route::vehicle::Vehicle;
use owm_store::retry;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::time::Instant;

pub mod live;

pub struct Options {
    /// Whose costs.
    pub vehicle: Vehicle,
    /// Most states of a part of the graph below the hierarchy.
    pub cell: u32,
    /// Size of a search block.
    pub kb: f32,
    /// Shortcuts from nodes with at least so many below them are made of fast roads.
    pub fast: u32,
    /// Most junctions of the parts that the work is divided into, dead ends and those with two roads not counted.
    pub part: usize,
}

impl Default for Options {
    fn default() -> Self {
        Options { vehicle: Vehicle::default(), cell: 512, kb: 32.0, fast: 65_536, part: usize::MAX }
    }
}

/// A state in words that hold for every part: the road's block (its place among all), its number there, and what a
/// driver there remembers.
type Name = (u32, u32, Phase, bool, Carry);

fn plain(n: &Name) -> bool {
    n.2 == Phase::Out && !n.3 && n.4.is_empty()
}

/// The blocks of one part and those next to them.
struct Area {
    /// Their places among all blocks, ascending.
    own: Vec<u32>,
    roads: Roads,
    /// Where their junctions are.
    positions: Vec<Vec<Point>>,
    /// Of each junction whether it belongs to the part.
    here: Vec<bool>,
}

impl Area {
    fn is_here(&self, at: (u32, u32)) -> bool {
        self.here[self.roads.junction(at) as usize]
    }

    /// Whether a road begins and whether it ends in the part. (Where the graph ends, it ends in no other one.)
    fn ends(&self, road: u32) -> [bool; 2] {
        let start = self.is_here(self.roads.start(road));
        [start, self.roads.end(road).map_or(start, |e| self.is_here(e.0))]
    }

    fn name(&self, states: &Graph, s: u32) -> Name {
        let State { road, phase, begun, .. } = states.states[s as usize];
        let (b, k) = self.roads.place(road);
        (self.own[b as usize], k, phase, begun, states.carry_of(s).clone())
    }

    /// The states of the part's roads and the turns at its junctions. `more`: states that ways from other parts bring.
    fn states(&self, more: &[Name]) -> (Graph<'_>, Turns) {
        let mut g = Graph::new(&self.roads);
        for road in 0..self.roads.count() as u32 {
            if self.ends(road) != [false; 2] {
                g.base(road);
            }
        }
        for (b, k, phase, begun, carry) in more {
            if let Ok(b) = self.own.binary_search(b) {
                let road = self.roads.edges[b] + k;
                if self.ends(road) != [false; 2] {
                    g.named(road, *phase, *begun, carry.clone());
                }
            }
        }
        let turns = g.turns_at(&|at| self.is_here(at));
        (g, turns)
    }
}

/// What the whole work needs to know.
struct Plan<'a> {
    o: &'a Options,
    folder: &'a str,
    keys: Vec<BlockKey>,
    split: Split,
    /// Of each part its blocks.
    blocks: Vec<Vec<u32>>,
    /// The states of the roads between parts, from the lowest to the highest place in the order.
    names: Vec<Name>,
    number: HashMap<Name, u32>,
    start: Instant,
}

impl Plan<'_> {
    fn say(&self, what: &str) {
        let (now, most) = (crate::util::now_mb(), crate::util::rss_mb());
        println!("[{:.0} s, {now} MB, at most {most} MB] {what}", self.start.elapsed().as_secs_f32())
    }

    fn area(&self, files: &mut Files, part: usize) -> Area {
        let place = |key: BlockKey| self.keys.binary_search(&key).ok().map(|b| b as u32);
        let mut own: BTreeSet<u32> = self.blocks[part].iter().copied().collect();
        // a restriction that begins in another part
        own.extend(self.names.iter().flat_map(|n| &n.4).filter_map(|c| place(c.0)));
        for &b in &self.blocks[part] {
            let (data, key) = (files.data.clone(), self.keys[b as usize]);
            let block = files.ask(&mut retry(move |s| data.block(s, key))).unwrap().0;
            own.extend(block.border.iter().filter_map(|x| place(x.cell)));
        }
        let (mut blocks, mut positions, mut here) = (Vec::new(), Vec::new(), Vec::new());
        for &b in &own {
            let (data, key) = (files.data.clone(), self.keys[b as usize]);
            let (block, shapes) =
                files.ask(&mut retry(move |s| Ok((data.block(s, key)?, data.shapes(s, key)?)))).unwrap().0;
            let first = self.split.nodes[b as usize] as usize;
            let parts = &self.split.part[first..first + block.nodes.len()];
            here.extend(parts.iter().map(|&p| usize::from(p) == part));
            positions.push(shapes.positions.clone());
            blocks.push((key, block));
        }
        let data = files.data.clone();
        let d = files.ask(&mut retry(move |s| data.shared(s))).unwrap().0.0;
        Area {
            own: own.into_iter().collect(),
            roads: Roads::new(self.o.vehicle.mode(), d, blocks),
            positions,
            here,
        }
    }

    /// Of the states of a part their numbers among those between parts, `NONE` for its own.
    fn outer(&self, a: &Area, states: &Graph) -> Vec<u32> {
        let of = |s: u32| {
            let [from, to] = a.ends(states.states[s as usize].road);
            if from && to { NONE } else { self.number[&a.name(states, s)] }
        };
        (0..states.states.len() as u32).map(of).collect()
    }
}

/// The states of all roads between parts. Which ones a road has depends on the ways that lead to it, through other
/// parts too: a part that gets a new one has to look again.
fn names(plan: &mut Plan, files: &mut Files) {
    let mut cut = HashMap::new();
    for (i, c) in plan.split.cuts.iter().enumerate() {
        cut.extend(c.iter().enumerate().map(|(k, &pair)| (pair, (i, k))));
    }
    let mut all: BTreeSet<((usize, usize), Name)> = BTreeSet::new();
    let mut todo: BTreeSet<usize> = (0..plan.split.parts).collect();
    let mut rounds = 0;
    while let Some(part) = todo.pop_first() {
        rounds += 1;
        plan.names = all.iter().map(|x| x.1.clone()).filter(|n| !plain(n)).collect();
        let a = plan.area(files, part);
        let (states, _) = a.states(&plan.names);
        for s in 0..states.states.len() as u32 {
            let road = states.states[s as usize].road;
            if a.ends(road) != [true, false] {
                continue;
            }
            let whole = |(b, n): (u32, u32)| plan.split.nodes[a.own[b as usize] as usize] + n;
            let ends = [a.roads.start(road), a.roads.end(road).unwrap().0].map(whole);
            let name = a.name(&states, s);
            let new = !plain(&name);
            if all.insert((cut[&(ends[0].min(ends[1]), ends[0].max(ends[1]))], name)) && new {
                todo.insert(plan.split.part[ends[1] as usize].into());
            }
        }
    }
    plan.names = all.into_iter().map(|x| x.1).collect();
    plan.number = plan.names.iter().cloned().zip(0..).collect();
    plan.say(&format!("{} states of roads between parts, parts looked at {rounds} times", plan.names.len()));
}

/// A part's hierarchy and the costs of its shortcuts.
struct Piece {
    h: Hierarchy,
    m: Metric,
    /// Of each state the road it belongs to, the same for both directions.
    group: Vec<u32>,
}

impl Piece {
    fn new(plan: &Plan, files: &mut Files, part: usize) -> Self {
        // the graph and the weights of all shortcuts aren't in memory at once
        let (turns, costs, group, position, outer) = {
            let a = plan.area(files, part);
            let (states, turns) = a.states(&plan.names);
            let count = states.states.len();
            let pair = |s: u32| {
                let r = states.states[s as usize].road;
                r.min(a.roads.opposite(r))
            };
            let position: Vec<(i32, i32)> = (0..count as u32)
                .map(|s| {
                    let r = states.states[s as usize].road;
                    let [p, q] = [r, a.roads.opposite(r)]
                        .map(|r| a.roads.start(r))
                        .map(|(b, n)| a.positions[b as usize][n as usize]);
                    // latitude first, in 1e-7 degrees
                    (5 * (p.1 + q.1), 5 * (p.0 + q.0))
                })
                .collect();
            let group: Vec<u32> = (0..count as u32).map(pair).collect();
            let mut costs = states.all_costs(&turns, &plan.o.vehicle, &|_| Live::Unknown);
            // in tenths of a second
            costs.iter_mut().filter(|w| **w < INF).for_each(|w| *w = (*w + 50) / 100);
            plan.say(&format!("part {part}: {count} states, {} turns", turns.head.len()));
            let outer = plan.outer(&a, &states);
            (turns, costs, group, position, outer)
        };
        let mut h = {
            let arcs: Vec<(u32, u32)> = all_turns(&turns).collect();
            let task =
                Task { count: group.len(), arcs: &arcs, group: &group, position: &position, outer: &outer };
            Hierarchy::new(&task, &format!("{}/order", plan.folder))
        };
        h.top_is_large();
        plan.say("the order is there");
        let m = h.weigh(all_turns(&turns), costs);
        Piece { h, m, group }
    }

    /// The shortcuts between roads that lead to other parts: from the lower to the higher one and back.
    fn exported(&self) -> Vec<(u32, u32, [u32; 2])> {
        let (h, m) = (&self.h, &self.m);
        let nodes = (0..h.c.n).filter(|&v| h.outer[v] != NONE);
        let arcs = nodes.flat_map(|v| h.c.up(v).map(move |i| (v, i)));
        arcs.map(|(v, i)| (h.outer[v], h.outer[h.c.head[i] as usize], [m.up[i], m.dn[i]])).collect()
    }
}

/// The hierarchy of the roads between parts. Its nodes are the numbers of [`Plan::names`].
struct Top {
    h: Hierarchy,
    w: Weighted,
    l: Layout,
    /// Of each node its place in its search block.
    index: Vec<u32>,
    /// Of each arc and direction the part that the way without another road between parts goes through.
    origin: Vec<[u16; 2]>,
    /// By number: which of them can be reached, and from which one can leave.
    main: Main,
    /// The blocks behind such ways and how long they take, by arc and whether it goes up.
    ways: HashMap<(u32, bool), (Vec<u32>, u32)>,
}

impl Top {
    fn new(plan: &Plan, parts: &[Vec<(u32, u32, [u32; 2])>]) -> Self {
        let count = plan.names.len();
        let mut arcs: Vec<(u32, u32)> = parts.iter().flatten().map(|a| (a.0, a.1)).collect();
        arcs.sort_unstable();
        arcs.dedup();
        let mut h = Hierarchy::between(count, &arcs);
        let n = h.c.head.len();
        let (mut cost, mut origin) = ([vec![INF; n], vec![INF; n]], vec![[u16::MAX; 2]; n]);
        for (part, arcs) in (0..).zip(parts) {
            for &(a, b, w) in arcs {
                let (a, b) = (h.rank[a as usize], h.rank[b as usize]);
                assert!(a < b, "parts and the roads between them have different orders");
                let i = h.c.arc(a, b);
                for k in 0..2 {
                    if w[k] < cost[k][i] {
                        cost[k][i] = w[k];
                        origin[i][k] = part;
                    }
                }
            }
        }
        let [up, dn] = cost;
        let (m, _) = cch::customize(&h.c, up, dn, &|_| true);
        let main = Main::new(&h, &m, None);
        // every one of these is above all parts
        h.top_is_large();
        let outer = std::mem::replace(&mut h.outer, vec![NONE; count]);
        let keep = cch::finite(&m);
        let w = h.finish(m, keep);
        h.outer = outer;
        let l = Layout::new(&h, &w, &(0..count as u32).collect::<Vec<_>>(), plan.o.cell, plan.o.kb, None);
        let index = l.index();
        Top { h, w, l, index, origin, main, ways: HashMap::new() }
    }

    /// The arc between two of its nodes.
    fn arc(&self, a: u32, b: u32) -> usize {
        self.h.c.arc(self.h.rank[a as usize], self.h.rank[b as usize])
    }
}

/// Which states can be reached from a well connected one, and which can reach it: by place in the order.
struct Main {
    entered: Vec<bool>,
    left: Vec<bool>,
}

impl Main {
    /// `known`: for the nodes of roads between parts, whose costs say how to get from one to the other.
    fn new(h: &Hierarchy, m: &Metric, known: Option<&Main>) -> Self {
        let c = &h.c;
        // which nodes reach a marked one by a way up
        let sweep = |mark: &mut [bool], w: &[u32], nodes: &mut dyn Iterator<Item = usize>| {
            for v in nodes {
                mark[v] = mark[v] || c.up(v).any(|i| w[i] < INF && mark[c.head[i] as usize]);
            }
        };
        let mut both = if let Some(known) = known {
            let of =
                |x: &[bool]| -> Vec<bool> { h.outer.iter().map(|&o| o != NONE && x[o as usize]).collect() };
            [of(&known.entered), of(&known.left)]
        } else {
            // down the largest tree: every node of this chain is above all that come after it
            let mut chain: Vec<usize> = Vec::new();
            let mut next = (0..c.n).filter(|&v| c.parent[v] == NONE).max_by_key(|&v| (h.t.size[v], v));
            while let Some(v) = next.filter(|_| chain.len() < 1024) {
                chain.push(v);
                let kids = &h.t.kids[h.t.kf[v] as usize..h.t.kf[v + 1] as usize];
                next = kids.iter().map(|&u| u as usize).max_by_key(|&u| (h.t.size[u], u));
            }
            // what a way that begins at a node of the chain comes to when it goes up
            let climb = |from: usize, w: &[u32]| {
                let mut mark = vec![false; c.n];
                mark[from] = true;
                for &v in chain.iter().rev() {
                    if mark[v] {
                        c.up(v).filter(|&i| w[i] < INF).for_each(|i| mark[c.head[i] as usize] = true);
                    }
                }
                mark
            };
            // the way to a node, turned round: up on the arcs that lead down
            let from = |v: usize| [climb(v, &m.up), climb(v, &m.dn)];
            let connected = |&k: &usize| {
                let mut marks = from(chain[k]);
                sweep(&mut marks[0], &m.dn, &mut chain.iter().copied());
                sweep(&mut marks[1], &m.up, &mut chain.iter().copied());
                chain.iter().filter(|&&v| marks[0][v] && marks[1][v]).count()
            };
            let best = (0..chain.len()).step_by(chain.len().div_ceil(16)).max_by_key(connected).unwrap();
            from(chain[best])
        };
        let mut inner = |k: usize, w: &[u32]| {
            let mut nodes = (0..c.n).rev().filter(|&v| known.is_none() || h.outer[v] == NONE);
            sweep(&mut both[k], w, &mut nodes)
        };
        inner(0, &m.dn);
        inner(1, &m.up);
        let [entered, left] = both;
        if known.is_some() || h.outer.iter().all(|&o| o == NONE) {
            return Main { entered, left };
        }
        let of = |x: Vec<bool>| h.rank.iter().map(|&r| x[r as usize]).collect();
        Main { entered: of(entered), left: of(left) }
    }
}

struct Tree<'a> {
    h: &'a Hierarchy,
    w: &'a Weighted,
    l: &'a Layout,
    /// Of each node its place in its search block.
    index: &'a [u32],
}

impl Tree<'_> {
    fn part(&self, block: usize, up: bool) -> Part {
        let (c, l) = (&self.h.c, self.l);
        let above = Some(l.blocks.parent[block]).filter(|&b| b != NONE);
        let mut p = Part { above, first: vec![0], ..Part::default() };
        let (weights, bit) = if up { (&self.w.m.up, 1) } else { (&self.w.m.dn, 2) };
        for &v in &l.blocks.nodes[block] {
            let v = v as usize;
            p.parent.push(match c.parent[v] {
                NONE => Parent::Top,
                q if l.blocks.of[q as usize] == l.blocks.base + block as u32 => {
                    Parent::Here(self.index[q as usize])
                }
                q => {
                    assert_eq!(Some(l.blocks.of[q as usize]), above);
                    Parent::Above(self.index[q as usize])
                }
            });
            p.depth.push(self.h.t.depth[v]);
            for i in c.up(v).filter(|&i| self.w.keep[i] & bit != 0) {
                p.arcs.push((self.h.t.depth[c.head[i] as usize], weights[i]));
            }
            p.first.push(p.arcs.len() as u32);
        }
        p
    }

    /// The blocks of `up` and `down`.
    fn blocks(&self) -> [Vec<Vec<u8>>; 2] {
        [true, false].map(|up| (0..self.l.blocks.nodes.len()).map(|b| self.part(b, up).to_bytes()).collect())
    }
}

/// Fewer junctions than these around a road are too few to begin or end there: Valhalla's `minimum_reachability`.
const FEW: usize = 50;

/// Whether one comes to only a few junctions from a road over some pairs of states, sorted. `junction`: the one a road
/// brings one to. `beyond`: states from which it goes on, nobody knows how far.
fn few(
    states: &Graph,
    road: u32,
    next: &[(u32, u32)],
    junction: &dyn Fn(u32) -> Option<(u32, u32)>,
    beyond: &dyn Fn(u32) -> bool,
) -> bool {
    let mut todo: Vec<u32> = states.all(road).collect();
    let mut seen: BTreeSet<u32> = todo.iter().copied().collect();
    let mut junctions = BTreeSet::new();
    while let Some(s) = todo.pop() {
        junctions.extend(junction(states.states[s as usize].road));
        if junctions.len() >= FEW || beyond(s) {
            return false;
        }
        let from = next.partition_point(|x| x.0 < s);
        let on = next[from..].iter().take_while(|x| x.0 == s).map(|x| x.1);
        todo.extend(on.filter(|&t| seen.insert(t)));
    }
    true
}

fn all_turns(t: &Turns) -> impl Iterator<Item = (u32, u32)> {
    (0..t.first.len() as u32 - 1).flat_map(|s| t.out(s).iter().map(move |&to| (s, to)))
}

/// By number, bytes.
type Pieces = Vec<(u64, Vec<u8>)>;

/// What goes into the files.
#[derive(Default)]
struct Out {
    /// Of each search block the one above it.
    above: Vec<u32>,
    /// By search block, up and down.
    parts: [Vec<Vec<u8>>; 2],
    times: [Vec<Vec<u8>>; 2],
    ways: [Vec<Pieces>; 2],
    /// By block of the graph.
    links: Vec<Links>,
    /// By map cell, one for each part.
    near: BTreeMap<u64, Vec<Vec<u8>>>,
    fast: FastRoads,
    /// Of each arc by how many milliseconds its time is more than the files can say.
    short: Vec<f64>,
    arcs: usize,
}

impl Out {
    /// The search blocks above a place in one of them, itself included.
    fn chain(&self, mut b: u32, out: &mut BTreeSet<u32>) {
        while b != NONE && out.insert(b) {
            b = self.above[b as usize];
        }
    }

    /// Adds some search blocks; their ways follow.
    fn add_blocks(&mut self, t: &Tree) {
        assert_eq!(self.above.len(), t.l.blocks.base as usize);
        self.above.extend(&t.l.blocks.parent);
        for (all, parts) in self.parts.iter_mut().zip(t.blocks()) {
            all.extend(parts);
        }
        let count = self.above.len();
        self.times.iter_mut().for_each(|x| x.resize(count, Vec::new()));
        self.ways.iter_mut().for_each(|x| x.resize(count, Vec::new()));
    }

    fn add_ways(&mut self, plan: &Plan, h: &Hierarchy, l: &Layout, ways: &Ways) {
        let whole = plan.o.vehicle.mode().shares();
        for (k, up) in [true, false].into_iter().enumerate() {
            for (i, nodes) in l.blocks.nodes.iter().enumerate() {
                let b = l.blocks.base as usize + i;
                let costs = Part::from_bytes(&self.parts[k][b]).unwrap().arcs.into_iter().map(|a| a.1);
                let times = ways.times(h, nodes, up);
                let shares = costs.zip(times).map(|(cost, time)| {
                    let most = files::time(cost.max(1), u8::MAX, whole);
                    self.arcs += 1;
                    if time > most {
                        self.short.push(f64::from(time - most) / 1000.0);
                    }
                    files::time_share(cost, time, whole)
                });
                self.times[k][b] = shares.collect();
                let lists = ways.of_block(h, nodes, up, plan.o.fast);
                let pieces = lists.chunks(files::LISTS as usize).enumerate();
                self.ways[k][b] = pieces
                    .map(|(i, x)| {
                        let key = files::ways_key(b as u32, i as u32 * files::LISTS).0;
                        (key, files::put_lists(x, &plan.keys))
                    })
                    .collect();
            }
        }
    }
}

/// The fast roads of all parts. A state is a number here: block, road, what a driver there remembers.
#[derive(Default)]
struct FastRoads {
    carries: BTreeMap<Carry, u64>,
    /// From, to, and what the turn costs, how long it takes and what a measured speed before it takes off.
    turns: Vec<(u64, u64, [u32; 3])>,
    /// Length, speed and factor of the road, the factor with a measured speed, and [`FastState::hours`].
    states: Vec<(u64, [u32; 5])>,
}

impl FastRoads {
    fn add(&mut self, a: &Area, states: &Graph, turns: &[(u32, u32)], vehicle: &Vehicle) {
        let roads = &a.roads;
        let mut number = |s: u32| {
            let (b, k, phase, begun, carry) = a.name(states, s);
            let known = self.carries.len() as u64 + 1;
            let carry = if carry.is_empty() { 0 } else { *self.carries.entry(carry).or_insert(known) };
            assert!(b < 1 << 20 && k < 1 << 20 && carry < 1 << 22);
            let what = u64::from(phase == Phase::In) | u64::from(begun) << 1;
            u64::from(b) << 44 | u64::from(k) << 24 | carry << 2 | what
        };
        let mut costs = Vec::new();
        for &(s, t) in turns {
            let [from, to] = [s, t].map(|s| states.states[s as usize].road);
            costs.clear();
            states.costs(s, &[t], vehicle, &|_| Live::Unknown, &mut costs);
            let measured = |r: u32| if r == from { Live::Speed(1) } else { Live::Unknown };
            states.costs(s, &[t], vehicle, &measured, &mut costs);
            let along = vehicle.along(&roads.lane(to), roads.edge(to).1, Live::Unknown);
            let wait = roads.time(vehicle, &|_| Live::Unknown, &[from, to])[1].0;
            self.turns.push((number(s), number(t), [costs[0] - along, wait, costs[0] - costs[1]]));
        }
        let all: BTreeSet<u32> = turns.iter().flat_map(|t| [t.0, t.1]).collect();
        for s in all {
            let road = states.states[s as usize].road;
            let (lane, e) = (roads.lane(road), roads.edge(road).1);
            let factors = [Live::Unknown, Live::Speed(1)].map(|live| vehicle.factor(&lane, e, live));
            let speed = vehicle.speed(&lane, e);
            self.states
                .push((number(s), [e.length, speed, factors[0], factors[1], roads.hours(road).into()]));
        }
    }

    /// By block: the roads as the file has them, and their numbers.
    fn blocks(mut self, keys: &[BlockKey]) -> Vec<(BlockKey, Vec<u8>, BTreeSet<u32>)> {
        self.turns.sort_unstable();
        // a road between parts is in both
        self.states.sort_unstable();
        self.states.dedup();
        let carries: BTreeMap<u64, Carry> = self.carries.into_iter().map(|(c, n)| (n, c)).collect();
        let (turns, states) = (&self.turns, &self.states);
        let block = |s: u64| (s >> 44) as u32;
        let out = |s: u64| {
            let from = turns.partition_point(|t| t.0 < s);
            turns[from..].iter().take_while(move |t| t.0 == s)
        };
        let place = |s: u64| states.binary_search_by_key(&s, |x| x.0).unwrap();
        // along the roads: first from where a way comes into the block
        let mut entered = vec![false; states.len()];
        turns.iter().filter(|t| block(t.0) == block(t.1)).for_each(|t| entered[place(t.1)] = true);
        let mut index = vec![NONE; states.len()];
        let mut orders: Vec<Vec<usize>> = Vec::new();
        for own in states.chunk_by(|a, b| block(a.0) == block(b.0)) {
            let first = place(own[0].0);
            let own = first..first + own.len();
            let mut order = Vec::new();
            for i in own.clone().filter(|&i| !entered[i]).chain(own.clone()) {
                let mut next = Some(i);
                while let Some(i) = next.filter(|&i| index[i] == NONE) {
                    index[i] = order.len() as u32;
                    order.push(i);
                    let inside = out(states[i].0).filter(|t| block(t.1) == block(t.0)).map(|t| place(t.1));
                    next = inside.into_iter().find(|&t| index[t] == NONE);
                }
            }
            orders.push(order);
        }
        let make = |order: Vec<usize>| {
            let b = block(states[order[0]].0);
            let leads = order.iter().flat_map(|&i| out(states[i].0)).map(|t| block(t.1));
            let others: Vec<u32> = leads.filter(|&o| o != b).collect::<BTreeSet<_>>().into_iter().collect();
            let mut f = Fast {
                others: others.iter().map(|&o| keys[o as usize]).collect(),
                first: vec![0],
                ..Fast::default()
            };
            for &i in &order {
                let (s, [length, speed, factor, measured, hours]) = states[i];
                f.states.push(FastState {
                    edge: (s >> 24) as u32 & 0xf_ffff,
                    phase: if s & 1 == 1 { Phase::In } else { Phase::Out },
                    begun: s >> 1 & 1 == 1,
                    carry: carries.get(&(s >> 2 & 0x3f_ffff)).cloned().unwrap_or_default(),
                    length,
                    speed,
                    factor,
                    measured: Some(measured).filter(|&m| m != factor),
                    hours: hours == 1,
                });
                for &(_, t, [cost, wait, less]) in out(s) {
                    f.turns.push(FastTurn {
                        block: others.binary_search(&block(t)).ok().map(|k| k as u32),
                        state: index[place(t)],
                        cost,
                        wait,
                        less,
                    });
                }
                f.first.push(f.turns.len() as u32);
            }
            let roads = f.states.iter().map(|s| s.edge).collect();
            (keys[b as usize], f.to_bytes(), roads)
        };
        orders.into_iter().map(make).collect()
    }
}

/// The lines of some roads of a block.
fn lines(files: &mut Files, key: BlockKey, own: &BTreeSet<u32>) -> Vec<u8> {
    let data = files.data.clone();
    let wanted = own.clone();
    let (roads, shapes) = files
        .ask(&mut retry(move |s| {
            // where their other directions are
            let mut blocks = BTreeSet::from([key]);
            let b = data.block(s, key)?;
            let far = wanted.iter().map(|&k| b.edges[k as usize].to).filter(|to| to & BORDER != 0);
            blocks.extend(far.map(|to| b.border[(to & !BORDER) as usize].cell));
            let shapes = blocks.iter().map(|&b| Ok((b, data.shapes(s, b)?))).collect::<Result<_, _>>()?;
            Ok((data.roads(s, &blocks)?, shapes))
        }))
        .unwrap()
        .0;
    let shapes: BTreeMap<_, _> = shapes;
    let first = roads.edges[roads.find(key).unwrap() as usize];
    let line = |&k: &u32| {
        let r = first + k;
        let (_, n) = roads.start(r);
        let mut l = vec![shapes[&key].positions[n as usize]];
        l.extend(inner(&roads, &shapes, r).unwrap());
        let other = own.range(..k).position(|&o| first + o == roads.opposite(r));
        (l, other.map(|o| o as u32))
    };
    fast::put_lines(&own.iter().map(line).collect::<Vec<_>>())
}

/// Works out all that the files need to know of a part.
fn finish(plan: &Plan, files: &mut Files, part: usize, piece: Piece, top: &mut Option<Top>, out: &mut Out) {
    let Piece { mut h, mut m, group } = piece;
    let count = h.rank.len();
    let mut keep = cch::finite(&m);
    let outer = |h: &Hierarchy| (0..count).filter(|&v| h.outer[v] != NONE).collect::<Vec<_>>();
    // of an arc between roads that lead to other parts its place in the hierarchy of these
    let arc_above =
        |h: &Hierarchy, top: &Top, v: usize, i: usize| top.arc(h.outer[v], h.outer[h.c.head[i] as usize]);
    if let Some(top) = &*top {
        for v in outer(&h) {
            for i in h.c.up(v) {
                let at = arc_above(&h, top, v, i);
                (m.up[i], m.dn[i]) = (top.w.m.up[at], top.w.m.dn[at]);
                let ours = |k: usize| {
                    let direct = [&top.w.m.mu, &top.w.m.md][k][at] == NONE;
                    top.w.keep[at] & 1 << k != 0 && direct && usize::from(top.origin[at][k]) == part
                };
                keep[i] = u8::from(ours(0)) | u8::from(ours(1)) << 1;
            }
        }
        h.hang(&|o| top.h.t.depth[top.h.rank[o as usize] as usize]);
    }
    let main = Main::new(&h, &m, top.as_ref().map(|t| &t.main));
    let mut w = h.finish(m, keep);
    let l = {
        let above =
            |top: &Top, x: &[u32], o: u32| if o == NONE { NONE } else { x[top.h.rank[o as usize] as usize] };
        let placed: Option<Vec<u32>> =
            top.as_ref().map(|t| h.outer.iter().map(|&o| above(t, &t.l.blocks.of, o)).collect());
        let placed = placed.as_ref().map(|p| (&p[..], out.above.len() as u32));
        Layout::new(&h, &w, &group, plan.o.cell, plan.o.kb, placed)
    };
    drop(group);
    let mut index = l.index();
    if let Some(top) = &*top {
        for v in outer(&h) {
            index[v] = top.index[top.h.rank[h.outer[v] as usize] as usize];
        }
    }
    out.add_blocks(&Tree { h: &h, w: &w, l: &l, index: &index });
    (w.m.up, w.m.dn) = Default::default();
    plan.say("weights are there");

    // what connects them with the graph, whose states get the same numbers again
    let a = plan.area(files, part);
    let roads = &a.roads;
    let (states, turns) = a.states(&plan.names);
    assert_eq!(states.states.len(), count);
    // Islands, from which no road leads to the others or back. On a large one people still drive around.
    let (away, there) = {
        let of = |s: u32| h.rank[s as usize] as usize;
        let mut away: Vec<_> = all_turns(&turns).filter(|t| !main.left[of(t.0)]).collect();
        let mut there: Vec<_> =
            all_turns(&turns).filter(|t| !main.entered[of(t.1)]).map(|(s, t)| (t, s)).collect();
        away.sort_unstable();
        there.sort_unstable();
        (away, there)
    };
    drop(turns);
    // (where an island goes on in another part nobody counts on)
    let beyond = |s: u32| h.outer[h.rank[s as usize] as usize] != NONE;
    let ways = Ways::new(&h, &w, &l, &|s, t, to| {
        let [r, t] = [s, t].map(|s| states.states[s as usize].road);
        to(a.own[roads.place(t).0 as usize]);
        let (wait, along) = roads.time(&plan.o.vehicle, &|_| Live::Unknown, &[r, t])[1];
        wait + along
    });
    if let Some(top) = &mut *top {
        for v in outer(&h) {
            for i in h.c.up(v) {
                let at = arc_above(&h, top, v, i) as u32;
                for (bit, up) in [(1, true), (2, false)] {
                    if w.keep[i] & bit != 0 {
                        let (list, time) = ways.of_arc(v as u32, i, up);
                        top.ways.insert((at, up), (list.to_vec(), time));
                    }
                }
            }
        }
    }
    out.fast.add(&a, &states, &hierarchy::fast(&h, &w, &l, plan.o.fast), &plan.o.vehicle);
    drop(w);
    out.add_ways(plan, &h, &l, &ways);
    drop(ways);
    plan.say("ways are there");

    let cell_of = |road: u32| roads.keys[roads.place(road).0 as usize];
    // a restriction that has begun is described in the block where it did
    let begun_in = |state: u32| states.carry_of(state).iter().map(|c| c.0);
    // Below the hierarchy the graph falls into pieces. Around each: its roads, the junctions they lead to, the
    // roads by which one leaves and enters it, and the search blocks above it.
    let mut below = vec![NONE; count];
    let mut around: Vec<Around> = Vec::new();
    for v in (0..count).rev().filter(|&v| l.cells.of[v] != NONE) {
        let p = h.c.parent[v];
        below[v] = if p != NONE { below[p as usize] } else { NONE };
        if below[v] == NONE {
            below[v] = around.len() as u32;
            let mut x = Around::default();
            for i in h.c.up(v) {
                let state = h.node[h.c.head[i] as usize];
                x.blocks.insert(cell_of(states.states[state as usize].road));
                x.blocks.extend(begun_in(state));
                out.chain(l.blocks.of[h.c.head[i] as usize], &mut x.search);
            }
            around.push(x);
        }
        let road = states.states[h.node[v] as usize].road;
        let blocks = &mut around[below[v] as usize].blocks;
        blocks.extend([road, roads.opposite(road)].map(cell_of));
        blocks.extend(begun_in(h.node[v]));
    }
    let starts_here = |road: u32| a.ends(road)[0];
    for b in 0..roads.keys.len() as u32 {
        let x = &mut out.links[a.own[b as usize] as usize];
        for road in (roads.edges[b as usize]..roads.edges[b as usize + 1]).filter(|&r| starts_here(r)) {
            let k = road - roads.edges[b as usize];
            let all: Vec<u32> = states.all(road).map(|s| h.rank[s as usize]).collect();
            if all.is_empty() {
                continue;
            }
            if !all.iter().any(|&v| main.left[v as usize]) {
                x.no_exit.push(k);
                if !few(&states, road, &away, &|r| roads.end(r).map(|e| e.0), &beyond) {
                    x.large_exit.push(k);
                }
            }
            if !all.iter().any(|&v| main.entered[v as usize]) {
                x.no_entry.push(k);
                if !few(&states, road, &there, &|r| Some(roads.start(r)), &beyond) {
                    x.large_entry.push(k);
                }
            }
            for v in all {
                if l.cells.of[v as usize] != NONE {
                    continue;
                }
                let s = h.node[v as usize];
                let state = states.states[s as usize];
                x.links.push(Link {
                    road: k,
                    phase: state.phase,
                    begun: state.begun,
                    carry: states.carry_of(s).clone(),
                    at: (l.blocks.of[v as usize], index[v as usize]),
                });
            }
        }
    }
    // what is needed around the roads of a small map cell
    let small = small_cells(files, &a, &plan.blocks[part]);
    let of_cell = |list: &[(u32, u32)]| {
        let mut x = Around::default();
        let mut parts = BTreeSet::new();
        for road in list.iter().map(|&(b, e)| roads.edges[b as usize] + e).filter(|&r| starts_here(r)) {
            for r in [road, roads.opposite(road)].into_iter().filter(|&r| r != NONE) {
                // the junction behind a one-way road too, which has no states there
                x.blocks.insert(cell_of(r));
                for v in states.all(r).map(|s| h.rank[s as usize] as usize) {
                    match below[v] {
                        NONE => out.chain(l.blocks.of[v], &mut x.search),
                        p => {
                            parts.insert(p);
                        }
                    }
                }
            }
        }
        for p in parts {
            x.blocks.extend(&around[p as usize].blocks);
            x.search.extend(&around[p as usize].search);
        }
        x
    };
    let mut near = Vec::new();
    for (&key, cells) in &small {
        let cells: BTreeMap<usize, Around> = cells
            .iter()
            .map(|(&k, list)| (k, of_cell(list)))
            .filter(|x| top.is_none() || !x.1.blocks.is_empty())
            .collect();
        if !cells.is_empty() {
            near.push((key, Near::new(&cells).to_bytes()));
        }
    }
    near.into_iter().for_each(|(key, n)| out.near.entry(key).or_default().push(n));
    plan.say(&format!("part {part} is done"));
}

/// The roads of every small map cell, by block (its place in the area) and number.
fn small_cells(files: &mut Files, a: &Area, own: &[u32]) -> Cells {
    let mut crossings = Crossings::default();
    a.roads.blocks.iter().zip(&a.positions).for_each(|(b, p)| crossings.add(b, p));
    let mut small = Cells::new();
    for b in own {
        let i = a.own.binary_search(b).unwrap();
        let (data, key) = (files.data.clone(), a.roads.keys[i]);
        let shapes = files.ask(&mut retry(move |s| data.shapes(s, key))).unwrap().0;
        add_cells(i as u32, &a.roads.blocks[i], &shapes, &crossings, &mut small);
    }
    small
}

pub fn write(folder: &str, o: &Options) {
    let start = Instant::now();
    let mut files = Files::of(folder, &o.vehicle);
    let keys = files.keys();
    // only for this trial: a run that goes on after another one takes its parts
    let kept = format!("{folder}/split-{}-{}", o.vehicle.name(), o.part);
    let split = if crate::util::exists(&kept) {
        crate::split::Split::kept(&kept)
    } else {
        let s = split(&mut files, &keys, o.vehicle.mode(), o.part, 2);
        s.keep(&kept);
        s
    };
    let mut blocks: Vec<Vec<u32>> = vec![Vec::new(); split.parts];
    for (b, x) in (0..).zip(split.nodes.windows(2)) {
        let parts: BTreeSet<u16> = split.part[x[0] as usize..x[1] as usize].iter().copied().collect();
        parts.into_iter().for_each(|p| blocks[usize::from(p)].push(b));
    }
    let parts = split.parts;
    let mut plan = Plan { o, folder, keys, split, blocks, names: Vec::new(), number: HashMap::new(), start };
    let mut out = Out::default();
    for &key in &plan.keys {
        let data = files.data.clone();
        let crc = files.ask(&mut retry(move |s| s.block_crc(&data.graph, "roads", key))).unwrap().0;
        out.links.push(Links { crc: crc.unwrap(), ..Links::default() });
    }
    let mut top = None;
    if parts > 1 {
        names(&mut plan, &mut files);
        let exported: Vec<_> = (0..parts).map(|p| Piece::new(&plan, &mut files, p).exported()).collect();
        let t = Top::new(&plan, &exported);
        out.add_blocks(&Tree { h: &t.h, w: &t.w, l: &t.l, index: &t.index });
        top = Some(t);
        plan.say("the parts are joined");
    }
    for part in 0..parts {
        let piece = Piece::new(&plan, &mut files, part);
        finish(&plan, &mut files, part, piece, &mut top, &mut out);
    }
    if let Some(t) = &top {
        let ways = Ways::new(&t.h, &t.w, &t.l, &|a, b, to| {
            let up = t.h.rank[a as usize] < t.h.rank[b as usize];
            let (list, time) = &t.ways[&(if up { t.arc(a, b) } else { t.arc(b, a) } as u32, up)];
            list.iter().for_each(|&b| to(b));
            *time
        });
        out.add_ways(&plan, &t.h, &t.l, &ways);
    }
    let sum = |of: &dyn Fn(&Links) -> usize| out.links.iter().map(of).sum::<usize>();
    let lost = [sum(&|x| x.no_exit.len()), sum(&|x| x.no_entry.len())];
    let large = [sum(&|x| x.large_exit.len()), sum(&|x| x.large_entry.len())];
    println!(
        "roads one can't leave: {}, {} of them on large islands; can't get to: {}, {}",
        lost[0], large[0], lost[1], large[1]
    );
    println!(
        "{} of {} arcs take longer than their time can say, by {:?} s (middle, 95 %, most)",
        out.short.len(),
        out.arcs,
        crate::util::pct(&out.short)
    );
    let near = out.near.into_iter().map(|(key, parts)| match &parts[..] {
        [one] => (key, one.clone()),
        _ => {
            // a map cell with roads of several parts
            let mut cells: BTreeMap<usize, Around> = BTreeMap::new();
            for n in parts.iter().map(|n| Near::from_bytes(n).unwrap()) {
                (0..256).for_each(|k| n.add(k, cells.entry(k).or_default()));
            }
            cells.retain(|_, x| !x.blocks.is_empty());
            (key, Near::new(&cells).to_bytes())
        }
    });
    let near: Vec<(u64, Vec<u8>)> = near.collect();
    type Needs = (Vec<u32>, Vec<u32>);
    let middle = |f: &dyn Fn(&Needs) -> usize| {
        let all = near.iter().map(|n| Near::from_bytes(&n.1).unwrap());
        let v: Vec<f64> =
            all.flat_map(|n| n.cells.iter().map(f).collect::<Vec<_>>()).map(|n| n as f64).collect();
        crate::util::pct(&v.into_iter().filter(|&n| n > 0.0).collect::<Vec<_>>())
    };
    println!(
        "an end of a route needs {:?} blocks of the graph, {:?} search blocks (middle, 95 %, most)",
        middle(&|x| x.0.len()),
        middle(&|x| x.1.len())
    );
    let turns = out.fast.turns.len();
    let fast = out.fast.blocks(&plan.keys);
    let pack = name_of(&o.vehicle);
    let path = format!("{folder}/{pack}.pack");
    let mut p = open(&path);
    for (name, parts) in ["up", "down"].into_iter().zip(out.parts) {
        section(&mut p, name, parts);
    }
    let links = out.links.into_iter().map(|mut x| {
        x.links.sort_by_key(|l| l.road);
        x.no_exit.sort_unstable();
        x.no_entry.sort_unstable();
        x.large_exit.sort_unstable();
        x.large_entry.sort_unstable();
        x.to_bytes()
    });
    let data = files.data.clone();
    let graph = files.ask(&mut retry(move |s| data.graph_crc(s))).unwrap().0;
    keyed(&mut p, "links", plan.keys.iter().copied().zip(links));
    p.meta(graph.to_le_bytes().to_vec());
    keyed(&mut p, "near", near);
    for (name, ways) in ["ways-up", "ways-down"].into_iter().zip(out.ways) {
        keyed(&mut p, name, ways.into_iter().flatten());
    }
    for (name, times) in ["times-up", "times-down"].into_iter().zip(out.times) {
        section(&mut p, name, times);
    }
    plan.say(&format!("{turns} fast turns in {} of {} blocks", fast.len(), plan.keys.len()));
    keyed(&mut p, "fast", fast.iter().map(|(k, f, own)| (*k, fast::join(f, &lines(&mut files, *k, own)))));
    let built = close(p, &path);
    let manifest = std::fs::read_to_string(format!("{folder}/manifest.json")).unwrap();
    // in place of the one there was
    let entries = manifest.trim_end().strip_suffix("}}").unwrap().split("},");
    let own = format!("\"{pack}\":");
    let mut entries: Vec<String> = entries.filter(|e| !e.starts_with(&own)).map(String::from).collect();
    entries.push(entry(&pack, &built).trim_end_matches('}').into());
    let manifest = format!("{}}}}}\n", entries.join("},"));
    describe(folder, &manifest);
    plan.say(&format!("hierarchy {:.2} MB", built.len as f64 / 1e6));
}
