//! A hierarchy over any graph, its queries, and what it costs in bytes.

use crate::cch::{self, Cch, Metric};
use crate::cells::{Cells, cells};
use crate::layout::{Blocks, Tree, close_for_unpacking, encode, halves, pack, pack_columns, tree};
use crate::util::*;
use owm_route::states::{INF, NONE};
use std::cmp::Reverse;
use std::collections::{BTreeSet, BinaryHeap};

pub struct Task<'a> {
    pub count: usize,
    pub arcs: &'a [(u32, u32)],
    /// Nodes of one group get neighbouring places in the order.
    pub group: &'a [u32],
    pub position: &'a [(i32, i32)],
    /// Of a node that belongs to a road between two parts its number among all of those, else [`NONE`]. Empty for a
    /// whole graph.
    pub outer: &'a [u32],
}

pub struct Hierarchy {
    pub c: Cch,
    pub t: Tree,
    /// Node → its place in the order.
    pub rank: Vec<u32>,
    pub node: Vec<u32>,
    /// [`Task::outer`], by place in the order.
    pub outer: Vec<u32>,
}

pub struct Weighted {
    pub m: Metric,
    /// Which arcs a search needs: bit 0 up, bit 1 down.
    pub keep: Vec<u8>,
}

pub struct Found {
    pub cost: u32,
    pub source: u32,
    pub target: u32,
    /// (arc, is up) from the source to the target
    pub arcs: Vec<(u32, bool)>,
}

#[derive(Default)]
pub struct Work {
    pub nodes: usize,
    pub arcs: usize,
}

impl Hierarchy {
    pub fn new(task: &Task, cache: &str) -> Self {
        let outer = |s: usize| task.outer.get(s).copied().unwrap_or(NONE);
        let mut names: Vec<u32> =
            (0..task.count).filter(|&s| outer(s) == NONE).map(|s| task.group[s]).collect();
        names.sort_unstable();
        names.dedup();
        // `NONE`: between parts
        let of = |s: usize| {
            if outer(s) == NONE { names.binary_search(&task.group[s]).unwrap() as u32 } else { NONE }
        };
        let group: Vec<u32> = (0..task.count).map(of).collect();
        let mut position = vec![(0, 0); names.len()];
        for (g, p) in group.iter().zip(task.position).filter(|x| *x.0 != NONE) {
            position[*g as usize] = *p;
        }
        // an order belongs to exactly this numbering of the roads
        let print = position.iter().fold(position.len() as u64, |h, p| {
            (h ^ u64::from(p.0 as u32) << 32 ^ u64::from(p.1 as u32))
                .wrapping_mul(0x9E37_79B9_7F4A_7C15)
                .rotate_left(29)
        });
        let cache = &format!("{cache}-{print:016x}");
        let order: Vec<u32> = if exists(cache) {
            read_vec(cache)
        } else {
            let mut meet: Vec<(u32, u32)> = task
                .arcs
                .iter()
                .map(|a| (group[a.0 as usize], group[a.1 as usize]))
                .filter(|a| a.0 != a.1 && a.0 != NONE && a.1 != NONE)
                .map(|a| (a.0.min(a.1), a.0.max(a.1)))
                .collect();
            meet.sort_unstable();
            meet.dedup();
            let r = crate::dissect::nested_dissection(names.len(), meet, &position, crate::util::threads(), 4);
            write_vec(cache, &r);
            println!("order kept as {cache}");
            r
        };
        let mut nodes: Vec<u32> = (0..task.count as u32).collect();
        // those between parts last
        nodes.sort_by_key(|&s| match group[s as usize] {
            NONE => (NONE, outer(s as usize)),
            g => (order[g as usize], s),
        });
        let mut rank = vec![0; task.count];
        nodes.iter().enumerate().for_each(|(k, &s)| rank[s as usize] = k as u32);
        let (c, rank) = cch::build(task.arcs, rank);
        Self::made(c, rank, &outer)
    }

    /// Of the roads between parts: `arcs` as their numbers.
    pub fn between(count: usize, arcs: &[(u32, u32)]) -> Self {
        let (c, rank) = cch::build(arcs, (0..count as u32).collect());
        Self::made(c, rank, &|s| s as u32)
    }

    fn made(c: Cch, rank: Vec<u32>, outer: &dyn Fn(usize) -> u32) -> Self {
        let t = tree(&c);
        let mut node = vec![0; c.n];
        rank.iter().enumerate().for_each(|(s, &r)| node[r as usize] = s as u32);
        let (mut depth, mut sum) = (0u64, 0u64);
        let mut above = vec![0u64; c.n];
        for v in (0..c.n).rev() {
            let p = c.parent[v];
            above[v] = c.up(v).len() as u64 + if p == NONE { 0 } else { above[p as usize] };
            depth += u64::from(t.depth[v]) + 1;
            sum += above[v];
        }
        println!(
            "hierarchy: {} nodes, {} arcs; above a node {} nodes, {} arcs on average",
            c.n,
            c.head.len(),
            depth / c.n as u64,
            sum / c.n as u64
        );
        let outer = node.iter().map(|&s| outer(s as usize)).collect();
        Hierarchy { c, t, rank, node, outer }
    }

    pub fn metric(&self, arcs: impl Iterator<Item = (u32, u32)>, w: Vec<u32>) -> Weighted {
        let m = self.weigh(arcs, w);
        let keep = cch::finite(&m);
        self.finish(m, keep)
    }

    /// The roads between parts are above everything, however little of it is here.
    pub fn top_is_large(&mut self) {
        let outer = self.outer.iter().zip(&mut self.t.size).filter(|x| *x.0 != NONE);
        outer.for_each(|(_, size)| *size = u32::MAX);
    }

    /// How far below the top everything is, when that is known (`depth`) of the roads between parts.
    pub fn hang(&mut self, depth: &dyn Fn(u32) -> u32) {
        for v in (0..self.c.n).rev() {
            self.t.depth[v] = match (self.outer[v], self.c.parent[v]) {
                (NONE, NONE) => 0,
                (NONE, p) => self.t.depth[p as usize] + 1,
                (o, _) => depth(o),
            };
        }
    }

    fn inner(&self, v: usize) -> bool {
        self.outer[v] == NONE
    }

    /// The weights of the shortcuts over nodes of this part.
    pub fn weigh(&self, arcs: impl Iterator<Item = (u32, u32)>, w: Vec<u32>) -> Metric {
        let by_rank = arcs.zip(&w).map(|(a, &w)| (self.rank[a.0 as usize], self.rank[a.1 as usize], w));
        let (up, dn) = cch::initial(&self.c, by_rank);
        drop(w);
        let (m, triangles) = cch::customize(&self.c, up, dn, &|v| self.inner(v));
        let real = m.up.iter().chain(&m.dn).filter(|&&w| w < INF).count();
        println!("weights: {triangles} triangles, {real} of {} directed arcs lead somewhere", 2 * m.up.len());
        m
    }

    /// Which shortcuts are needed: those between nodes of other parts too have to be right in `m` and `keep`.
    pub fn finish(&self, mut m: Metric, mut keep: Vec<u8>) -> Weighted {
        cch::needed(&self.c, &mut m, &mut keep, &|v| self.inner(v));
        close_for_unpacking(&self.c, &m, &mut keep);
        let kept: usize = keep.iter().map(|k| k.count_ones() as usize).sum();
        println!("{kept} arcs are needed");
        Weighted { m, keep }
    }

    fn tail(&self, arc: u32) -> u32 {
        self.c.first.partition_point(|&f| f <= arc) as u32 - 1
    }

    /// All nodes above some nodes, themselves included, from low to high.
    pub fn above(&self, from: impl Iterator<Item = u32>) -> Vec<u32> {
        let mut all = BTreeSet::new();
        for s in from {
            let mut v = self.rank[s as usize];
            while v != NONE && all.insert(v) {
                v = self.c.parent[v as usize];
            }
        }
        all.into_iter().collect()
    }

    pub fn query(&self, w: &Weighted, from: &[(u32, u32)], to: &[u32], work: &mut Work) -> Option<Found> {
        self.ways(w, from, to, work, 0.0, 1).pop()
    }

    /// The best way and others by way of another highest node that cost at most `more` (a share) more.
    pub fn ways(
        &self,
        w: &Weighted,
        from: &[(u32, u32)],
        to: &[u32],
        work: &mut Work,
        more: f64,
        most: usize,
    ) -> Vec<Found> {
        let c = &self.c;
        let sides = [(true, &w.m.up, 1u8), (false, &w.m.dn, 2)].map(|(forwards, weight, bit)| {
            let ends: Vec<(u32, u32)> =
                if forwards { from.to_vec() } else { to.iter().map(|&t| (t, 0)).collect() };
            let nodes = self.above(ends.iter().map(|x| x.0));
            let mut label = vec![(INF, NONE); nodes.len()];
            let at = |v: u32| nodes.binary_search(&v).unwrap();
            for (s, x) in ends {
                let l = &mut label[at(self.rank[s as usize])];
                l.0 = l.0.min(x);
            }
            for k in 0..nodes.len() {
                let d = label[k].0;
                if d >= INF {
                    continue;
                }
                work.nodes += 1;
                for i in c.up(nodes[k] as usize) {
                    if w.keep[i] & bit != 0 {
                        work.arcs += 1;
                        let l = &mut label[at(c.head[i])];
                        if d + weight[i] < l.0 {
                            *l = (d + weight[i], i as u32);
                        }
                    }
                }
            }
            (nodes, label)
        });
        let mut tops = Vec::new();
        let mut j = 0;
        let down = &sides[1];
        for (k, v) in sides[0].0.iter().enumerate() {
            while j < down.0.len() && down.0[j] < *v {
                j += 1;
            }
            if j < down.0.len() && down.0[j] == *v && sides[0].1[k].0 + down.1[j].0 < INF {
                tops.push((sides[0].1[k].0 + down.1[j].0, *v));
            }
        }
        tops.sort_unstable();
        let Some(&(best, _)) = tops.first() else { return Vec::new() };
        let limit = best + (f64::from(best) * more) as u32;
        let mut out = Vec::new();
        for &(cost, top) in tops.iter().filter(|x| x.0 <= limit).take(most) {
            let mut ends = [0; 2];
            let mut arcs = Vec::new();
            for (side, (nodes, label)) in sides.iter().enumerate() {
                let mut v = top;
                loop {
                    let i = label[nodes.binary_search(&v).unwrap()].1;
                    if i == NONE {
                        break;
                    }
                    arcs.push((i, side == 0));
                    v = self.tail(i);
                }
                ends[side] = self.node[v as usize];
                if side == 0 {
                    arcs.reverse();
                }
            }
            out.push(Found { cost, source: ends[0], target: ends[1], arcs });
        }
        out.reverse();
        out
    }

    /// The states a way goes through, from its first to its last.
    pub fn unpack(&self, w: &Weighted, f: &Found) -> Vec<u32> {
        let mut open: Vec<(u32, bool, u32)> =
            f.arcs.iter().rev().map(|&(i, up)| (i, up, self.tail(i))).collect();
        let mut out = vec![f.source];
        while let Some((i, up, tail)) = open.pop() {
            match halves(&self.c, &w.m, tail, i, up) {
                Some((middle, h)) => {
                    open.push((h[1].0, h[1].1, middle));
                    open.push((h[0].0, h[0].1, middle));
                }
                None => out.push(self.node[if up { self.c.head[i as usize] } else { tail } as usize]),
            }
        }
        out
    }

    /// Adds a way up again, turn by turn, in the graph's own costs.
    pub fn price(
        &self,
        w: &Weighted,
        arcs: &[(u32, u32)],
        first: &[u32],
        costs: &[u32],
        f: &Found,
        from: &[(u32, u32)],
    ) -> u32 {
        let way = self.unpack(w, f);
        assert_eq!(*way.last().unwrap(), f.target);
        let mut sum = from.iter().filter(|x| x.0 == way[0]).map(|x| x.1).min().unwrap();
        for p in way.windows(2) {
            let range = first[p[0] as usize] as usize..first[p[0] as usize + 1] as usize;
            sum += range
                .filter(|&k| arcs[k].1 == p[1])
                .map(|k| costs[k])
                .min()
                .expect("a turn that isn't there");
        }
        sum
    }
}

/// Dijkstra, the truth.
pub struct Plain<'a> {
    first: &'a [u32],
    head: &'a [u32],
    cost: Vec<u32>,
    touched: Vec<u32>,
}

impl<'a> Plain<'a> {
    pub fn new(first: &'a [u32], head: &'a [u32]) -> Self {
        Plain { first, head, cost: vec![INF; first.len() - 1], touched: Vec::new() }
    }

    pub fn run(&mut self, w: &[u32], from: &[(u32, u32)], to: &[u32]) -> Option<u32> {
        self.within(w, from, to, &|_| true)
    }

    /// Only over some of the nodes.
    pub fn within(
        &mut self,
        w: &[u32],
        from: &[(u32, u32)],
        to: &[u32],
        open: &dyn Fn(u32) -> bool,
    ) -> Option<u32> {
        for v in self.touched.drain(..) {
            self.cost[v as usize] = INF;
        }
        let mut heap = BinaryHeap::new();
        for &(s, x) in from {
            if x < self.cost[s as usize] {
                self.cost[s as usize] = x;
                self.touched.push(s);
                heap.push(Reverse((x, s)));
            }
        }
        while let Some(Reverse((d, v))) = heap.pop() {
            if d > self.cost[v as usize] {
                continue;
            }
            if d >= INF {
                return None;
            }
            if to.contains(&v) {
                return Some(d);
            }
            for a in self.first[v as usize] as usize..self.first[v as usize + 1] as usize {
                let (u, x) = (self.head[a], d.saturating_add(w[a]));
                if x < self.cost[u as usize] && open(u) {
                    self.cost[u as usize] = x;
                    self.touched.push(u);
                    heap.push(Reverse((x, u)));
                }
            }
        }
        None
    }
}

/// The hierarchy as files: cells at the bottom, blocks along the tree above them.
pub struct Layout {
    pub cells: Cells,
    pub blocks: Blocks,
    /// Stored bytes per block, upwards and downwards.
    pub size: Vec<[u32; 2]>,
    level: Vec<u32>,
}

impl Layout {
    /// `group`: of each state. A group is above the cells as a whole or not at all.
    /// `placed`: as for [`pack`].
    pub fn new(
        h: &Hierarchy,
        w: &Weighted,
        group: &[u32],
        cell: u32,
        kb: f32,
        placed: Option<(&[u32], u32)>,
    ) -> Self {
        let c = &h.c;
        let mut cells = cells(c, &h.t, cell);
        let groups = group.iter().max().map_or(0, |&g| g as usize + 1);
        cells.whole_groups(c, groups, &|v| group[h.node[v as usize] as usize]);
        let cost: Vec<f32> = (0..c.n)
            .map(|v| 1.5 + c.up(v).map(|i| w.keep[i].count_ones() as f32 * 1.35).sum::<f32>())
            .collect();
        let blocks = pack(c, &h.t, &cost, kb * 1024.0, &cells.of, placed);
        let size: Vec<[u32; 2]> = blocks.nodes.iter().map(|n| Self::stored(h, w, n)).collect();
        let mut level = vec![0; blocks.nodes.len()];
        for i in 0..level.len() {
            if blocks.parent[i] != NONE {
                level[i] = blocks.parent[i].checked_sub(blocks.base).map_or(0, |b| level[b as usize]) + 1;
            }
        }
        let above: usize = blocks.nodes.iter().map(Vec::len).sum();
        println!(
            "{} cells of up to {cell}; {above} nodes above them in {} blocks: {:.2} MB",
            cells.roots.len(),
            blocks.nodes.len(),
            size.iter().flatten().map(|&x| f64::from(x)).sum::<f64>() / 1e6
        );
        Layout { cells, blocks, size, level }
    }

    /// Of each node its place in its block.
    pub fn index(&self) -> Vec<u32> {
        let mut index = vec![NONE; self.blocks.of.len()];
        for nodes in &self.blocks.nodes {
            (0..).zip(nodes).for_each(|(i, &v)| index[v as usize] = i);
        }
        index
    }

    fn stored(h: &Hierarchy, w: &Weighted, nodes: &[u32]) -> [u32; 2] {
        [(&w.m.up, 1u8), (&w.m.dn, 2)].map(|(x, bit)| {
            deflate(&pack_columns(&encode(&h.c, &h.t.depth, nodes, x, &w.keep, bit))).len() as u32
        })
    }

    /// What routes between random places read above the cells.
    pub fn routes(&self, h: &Hierarchy, n: usize, rng: &mut Rng, place: &dyn Fn(u32) -> Vec<u32>) {
        let mut kb = Vec::new();
        let mut ranges = Vec::new();
        let mut without_top = Vec::new();
        for _ in 0..n {
            let mut got = BTreeSet::new();
            for side in 0..2 {
                let nodes = h.above(place(rng.below(h.c.n) as u32).into_iter());
                got.extend(
                    nodes
                        .iter()
                        .map(|&v| self.blocks.of[v as usize])
                        .filter(|&b| b != NONE)
                        .map(|b| (b, side)),
                );
            }
            let sum = |from: u32| {
                let blocks = got.iter().filter(|b| self.level[b.0 as usize] >= from);
                blocks.map(|b| f64::from(self.size[b.0 as usize][b.1])).sum::<f64>() / 1024.0
            };
            kb.push(sum(0));
            without_top.push(sum(1));
            ranges.push(got.len() as f64);
        }
        let (a, b, r) = (pct(&kb), pct(&without_top), pct(&ranges));
        println!(
            "search blocks of a route: {:.0} / {:.0} / {:.0} KB (middle / 95 % / most), {:.0} ranges, {:.0} KB with the top block kept",
            a.0, a.1, a.2, r.0, b.0
        );
    }

    /// Other weights on the same hierarchy: as files of their own, and as a list of what is different.
    pub fn changes(&self, h: &Hierarchy, usual: &Weighted, now: &Weighted) {
        let c = &h.c;
        let delta = |nodes: &[u32]| -> Vec<u8> {
            let mut o: [Vec<u8>; 3] = Default::default();
            for (bit, w0, w1) in [(1u8, &usual.m.up, &now.m.up), (2, &usual.m.dn, &now.m.dn)] {
                let mut gap = 0;
                for &v in nodes {
                    for i in c.up(v as usize) {
                        let (x, y) = (usual.keep[i] & bit != 0, now.keep[i] & bit != 0);
                        if x == y && (!x || w0[i] == w1[i]) {
                            gap += 1;
                            continue;
                        }
                        put_varint(&mut o[0], gap);
                        gap = 0;
                        o[1].push(u8::from(x) | u8::from(y) << 1);
                        if y {
                            put_varint(&mut o[2], zigzag(w1[i] as i32 - w0[i].min(1 << 24) as i32));
                        }
                    }
                }
            }
            if o[0].is_empty() { vec![] } else { pack_columns(&o) }
        };
        let (mut whole, mut parts, mut full) = (Vec::new(), Vec::new(), 0);
        for nodes in &self.blocks.nodes {
            let d = delta(nodes);
            if !d.is_empty() {
                parts.push(deflate(&d).len() as f64 / 1024.0);
            }
            whole.extend(d);
            full += Self::stored(h, now, nodes).iter().sum::<u32>();
        }
        let (mut arcs, mut other) = (0u64, 0u64);
        for v in (0..c.n).filter(|&v| self.cells.of[v] == NONE) {
            for i in c.up(v) {
                for (bit, w0, w1) in [(1u8, &usual.m.up, &now.m.up), (2, &usual.m.dn, &now.m.dn)] {
                    if now.keep[i] & bit != 0 {
                        arcs += 1;
                        other += u64::from(usual.keep[i] & bit == 0 || w0[i] != w1[i]);
                    }
                }
            }
        }
        let p = pct(&parts);
        println!(
            "above the cells: {other} of {arcs} arcs are different; the difference as one file {:.3} MB, per block {:.1} / {:.1} / {:.1} KB in {} of {}; the blocks with these weights {:.2} MB",
            deflate(&whole).len() as f64 / 1e6,
            p.0,
            p.1,
            p.2,
            parts.len(),
            self.blocks.nodes.len(),
            f64::from(full) / 1e6
        );
    }
}

/// The turns behind the shortcuts of the upper nodes, those with at least so many nodes below them: pairs of
/// states, sorted. Long ways use no others in their middle.
pub fn fast(h: &Hierarchy, w: &Weighted, l: &Layout, least: u32) -> Vec<(u32, u32)> {
    let c = &h.c;
    // two bits for each arc
    let mut seen = vec![0u64; c.head.len().div_ceil(32)];
    let mut out = Vec::new();
    for v in (0..c.n).filter(|&v| l.cells.of[v] == NONE && h.t.size[v] >= least) {
        for i in c.up(v) {
            let mut open: Vec<(u32, bool, u32)> =
                (0..2).filter(|k| w.keep[i] & 1 << k != 0).map(|k| (i as u32, k == 0, v as u32)).collect();
            while let Some((i, up, tail)) = open.pop() {
                let (word, bit) = (&mut seen[i as usize / 32], 1 << (i % 32 * 2 + u32::from(up)));
                if *word & bit != 0 {
                    continue;
                }
                *word |= bit;
                match halves(c, &w.m, tail, i, up) {
                    Some((middle, x)) => open.extend(x.map(|(i, up)| (i, up, middle))),
                    None => {
                        let (a, b) = (h.node[tail as usize], h.node[c.head[i as usize] as usize]);
                        out.push(if up { (a, b) } else { (b, a) });
                    }
                }
            }
        }
    }
    out.sort_unstable();
    out
}

/// The blocks of roads behind every shortcut above the cells, in driving order.
pub struct Ways {
    /// Of each node above the cells the place of its first arc in the next two lists, minus the arc's number.
    first: Vec<u32>,
    /// Per arc and direction where its list begins in `all`; `NONE` = no search needs the arc.
    at: Vec<[u32; 2]>,
    length: Vec<[u32; 2]>,
    /// How long it takes, in milliseconds.
    time: Vec<[u32; 2]>,
    all: Vec<u32>,
}

/// From one node to the next: tells the blocks it comes to and says how long it takes.
pub type Step<'a> = dyn Fn(u32, u32, &mut dyn FnMut(u32)) -> u32 + 'a;

impl Ways {
    pub fn new(h: &Hierarchy, w: &Weighted, l: &Layout, step: &Step) -> Self {
        let c = &h.c;
        let mut n = 0;
        let first = (0..c.n)
            .map(|v| {
                let r = c.up(v);
                let first = (n as u32).wrapping_sub(r.start as u32);
                n += if l.cells.of[v] == NONE { r.len() } else { 0 };
                first
            })
            .collect();
        let mut ways = Ways {
            first,
            at: vec![[NONE; 2]; n],
            length: vec![[0; 2]; n],
            time: vec![[0; 2]; n],
            all: Vec::new(),
        };
        let push = |all: &mut Vec<u32>, from: usize, b: u32| {
            if all.len() == from || *all.last().unwrap() != b {
                all.push(b);
            }
        };
        for v in (0..c.n).filter(|&v| l.cells.of[v] == NONE) {
            for i in c.up(v) {
                for k in 0..2 {
                    if w.keep[i] & 1 << k == 0 {
                        continue;
                    }
                    let from = ways.all.len();
                    let mut sum = 0u32;
                    // without its first node: that belongs to the arc before
                    let mut open = vec![(i as u32, k == 0, v as u32)];
                    while let Some((i, up, tail)) = open.pop() {
                        // of the nodes in the cells nothing is kept
                        let at = (l.cells.of[tail as usize] == NONE).then(|| ways.arc(tail, i as usize));
                        let known = at.map_or(NONE, |at| ways.at[at][usize::from(!up)]);
                        if let Some(at) = at.filter(|_| known != NONE) {
                            let len = ways.length[at][usize::from(!up)];
                            sum = sum.saturating_add(ways.time[at][usize::from(!up)]);
                            for x in known..known + len {
                                let b = ways.all[x as usize];
                                push(&mut ways.all, from, b);
                            }
                            continue;
                        }
                        match halves(c, &w.m, tail, i, up) {
                            Some((middle, x)) => {
                                open.push((x[1].0, x[1].1, middle));
                                open.push((x[0].0, x[0].1, middle));
                            }
                            None => {
                                let (tail, head) =
                                    (h.node[tail as usize], h.node[c.head[i as usize] as usize]);
                                let (from_node, to) = if up { (tail, head) } else { (head, tail) };
                                let all = &mut ways.all;
                                sum = sum.saturating_add(step(from_node, to, &mut |b| push(all, from, b)));
                            }
                        }
                    }
                    let at = ways.arc(v as u32, i);
                    ways.at[at][k] = from as u32;
                    ways.length[at][k] = (ways.all.len() - from) as u32;
                    ways.time[at][k] = sum;
                }
            }
        }
        ways
    }

    /// The place of an arc of node `v`.
    fn arc(&self, v: u32, i: usize) -> usize {
        self.first[v as usize].wrapping_add(i as u32) as usize
    }

    /// The lists of a search block's arcs, in the order a search finds them, and whether they are [`fast`] ones.
    pub fn of_block(&self, h: &Hierarchy, nodes: &[u32], up: bool, least: u32) -> Vec<(&[u32], bool)> {
        let k = usize::from(!up);
        let arcs = nodes.iter().flat_map(|&v| h.c.up(v as usize).map(move |i| (v, self.arc(v, i))));
        arcs.filter(|&(_, i)| self.at[i][k] != NONE)
            .map(|(v, i)| {
                let from = self.at[i][k] as usize;
                let list = &self.all[from..from + self.length[i][k] as usize];
                (list, h.t.size[v as usize] >= least)
            })
            .collect()
    }

    /// The blocks behind one arc of node `v`, and how long it takes.
    pub fn of_arc(&self, v: u32, i: usize, up: bool) -> (&[u32], u32) {
        let (at, k) = (self.arc(v, i), usize::from(!up));
        let from = self.at[at][k] as usize;
        (&self.all[from..from + self.length[at][k] as usize], self.time[at][k])
    }

    /// How long the same arcs take, in the same order.
    pub fn times(&self, h: &Hierarchy, nodes: &[u32], up: bool) -> Vec<u32> {
        let k = usize::from(!up);
        let arcs = nodes.iter().flat_map(|&v| h.c.up(v as usize).map(move |i| self.arc(v, i)));
        arcs.filter(|&i| self.at[i][k] != NONE).map(|i| self.time[i][k]).collect()
    }

    pub fn report(&self, h: &Hierarchy, l: &Layout) {
        let mut lists = [Vec::new(), Vec::new()];
        let mut stored = 0;
        let mut distinct = std::collections::HashSet::new();
        let mut distinct_bytes = 0;
        for nodes in &l.blocks.nodes {
            let mut bytes = Vec::new();
            for &v in nodes {
                for i in h.c.up(v as usize).map(|i| self.arc(v, i)) {
                    for k in 0..2 {
                        if self.at[i][k] == NONE {
                            continue;
                        }
                        let a = self.at[i][k] as usize;
                        let list = &self.all[a..a + self.length[i][k] as usize];
                        lists[0].push(list.len() as f64);
                        let from = bytes.len();
                        put_varint(&mut bytes, list.len() as u32);
                        let mut last = list.first().copied().unwrap_or(0) as i32;
                        put_varint(&mut bytes, last as u32);
                        for &b in list.iter().skip(1) {
                            put_varint(&mut bytes, zigzag(b as i32 - last));
                            last = b as i32;
                        }
                        if distinct.insert(list) {
                            distinct_bytes += bytes.len() - from;
                        }
                    }
                }
            }
            let z = deflate(&bytes).len();
            stored += z;
            lists[1].push(z as f64 / 1024.0);
        }
        let (a, z) = (pct(&lists[0]), pct(&lists[1]));
        println!(
            "blocks behind {} shortcuts: {:.0} / {:.0} / {:.0} each, all lists {:.1} MB deflated ({:.0} / {:.0} KB per search block); {} distinct lists, {:.1} MB raw",
            lists[0].len(),
            a.0,
            a.1,
            a.2,
            stored as f64 / 1e6,
            z.0,
            z.2,
            distinct.len(),
            distinct_bytes as f64 / 1e6
        );
    }
}
