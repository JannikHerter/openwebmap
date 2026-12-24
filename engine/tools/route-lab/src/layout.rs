//! The file as blocks along the elimination tree, and what a query reads from it.
//! layout <dir> <block KB,…>
use crate::cch::*;
use crate::util::*;
use owm_route::states::INF;
use std::collections::BinaryHeap;

/// Children lists of the elimination tree, and the sizes that go with it.
pub struct Tree {
    pub size: Vec<u32>,
    pub depth: Vec<u32>,
    pub kf: Vec<u32>,
    pub kids: Vec<u32>,
}
pub fn tree(c: &Cch) -> Tree {
    let n = c.n;
    let mut size = vec![1u32; n];
    let mut kf = vec![0u32; n + 1];
    for v in 0..n {
        let p = c.parent[v];
        if p != NONE {
            size[p as usize] += size[v];
            kf[p as usize + 1] += 1;
        }
    }
    for i in 0..n {
        kf[i + 1] += kf[i];
    }
    let mut at = kf.clone();
    let mut kids = vec![0u32; kf[n] as usize];
    let mut depth = vec![0u32; n];
    for v in (0..n).rev() {
        let p = c.parent[v];
        if p != NONE {
            depth[v] = depth[p as usize] + 1;
            kids[at[p as usize] as usize] = v as u32;
            at[p as usize] += 1;
        }
    }
    Tree { size, depth, kf, kids }
}

pub struct Blocks {
    pub of: Vec<u32>,
    pub parent: Vec<u32>, // the block above
    pub nodes: Vec<Vec<u32>>, // from high to low
}

/// Packs nodes of `cost` bytes into blocks of about `max`: a block is a connected top part of a
/// subtree, or several small whole subtrees next to each other.
pub fn pack(c: &Cch, t: &Tree, cost: &[f32], max: f32, skip: Option<&[u32]>) -> Blocks {
    let inside = |v: u32| skip.is_none_or(|s| s[v as usize] == NONE);
    let n = c.n;
    let mut total: Vec<f32> = (0..n).map(|v| if inside(v as u32) { cost[v] } else { 0. }).collect();
    for v in 0..n {
        if c.parent[v] != NONE {
            total[c.parent[v] as usize] += total[v];
        }
    }
    let mut b = Blocks { of: vec![NONE; n], parent: vec![], nodes: vec![] };
    let roots: Vec<u32> = (0..n as u32).filter(|&v| c.parent[v as usize] == NONE).collect();
    let mut todo: Vec<(Vec<u32>, u32)> = vec![(roots, NONE)];
    while let Some((group, above)) = todo.pop() {
        let id = b.parent.len() as u32;
        let mut nodes = vec![];
        let mut heap: BinaryHeap<(u32, u32)> = group.iter().map(|&v| (total[v as usize] as u32, v)).collect();
        let mut used = 0.;
        while used < max {
            let Some((_, v)) = heap.pop() else { break };
            used += cost[v as usize];
            nodes.push(v);
            b.of[v as usize] = id;
            for k in t.kf[v as usize]..t.kf[v as usize + 1] {
                let u = t.kids[k as usize];
                if inside(u) {
                    heap.push((total[u as usize] as u32, u));
                }
            }
        }
        let mut rest: Vec<u32> = heap.into_iter().map(|x| x.1).collect();
        rest.sort_unstable();
        let mut pile = vec![];
        let mut sum = 0.;
        for v in rest {
            let x = total[v as usize];
            if x > max * 0.6 {
                todo.push((vec![v], id));
                continue;
            }
            if sum + x > max {
                todo.push((std::mem::take(&mut pile), id));
                sum = 0.;
            }
            pile.push(v);
            sum += x;
        }
        if !pile.is_empty() {
            todo.push((pile, id));
        }
        nodes.sort_unstable_by(|a, b| b.cmp(a));
        b.nodes.push(nodes);
        b.parent.push(above);
    }
    b
}

/// The arcs of a block's nodes in one direction, as columns of varints: arc counts, heads as
/// steps up the ancestor chain, weights as differences to the arc before.
pub fn encode(c: &Cch, depth: &[u32], nodes: &[u32], w: &[u32], keep: &[u8], bit: u8) -> [Vec<u8>; 4] {
    let mut o: [Vec<u8>; 4] = Default::default();
    let mut prev = nodes[0];
    for &v in nodes {
        // the tree: distance to the parent in this list is mostly one step
        put_varint(&mut o[0], prev - v);
        prev = v;
        let mut k = 0u32;
        let mut last = depth[v as usize];
        let mut lw = 0i32;
        for i in c.up(v as usize) {
            if keep[i] & bit == 0 {
                continue;
            }
            k += 1;
            let dh = depth[c.head[i] as usize];
            put_varint(&mut o[2], last - dh - 1);
            last = dh;
            put_varint(&mut o[3], zigzag(w[i] as i32 - lw));
            lw = w[i] as i32;
        }
        put_varint(&mut o[1], k);
    }
    o
}
/// What an unpacking needs on top: per arc the node in the middle (0 = a road).
pub fn encode_mid(c: &Cch, nodes: &[u32], mid: &[u32], keep: &[u8], bit: u8) -> Vec<u8> {
    let mut o = vec![];
    for &v in nodes {
        for i in c.up(v as usize) {
            if keep[i] & bit != 0 {
                put_varint(&mut o, if mid[i] == NONE { 0 } else { v - mid[i] });
            }
        }
    }
    o
}

pub fn pack_columns(cols: &[Vec<u8>]) -> Vec<u8> {
    let mut all = vec![];
    for c in cols {
        put_varint(&mut all, c.len() as u32);
    }
    for c in cols {
        all.extend_from_slice(c);
    }
    all
}

/// Arcs that unpacking needs although no search does (ties): adds them to `keep`.
pub fn close_for_unpacking(c: &Cch, m: &Metric, keep: &mut [u8]) -> usize {
    let mut added = 0;
    for v in (0..c.n).rev() {
        for i in c.up(v) {
            let h = c.head[i];
            for (bit, mid) in [(1u8, m.mu[i]), (2, m.md[i])] {
                if keep[i] & bit != 0 && mid != NONE {
                    // up v→h = v→mid (down arc of mid) + mid→h (up arc of mid)
                    let (from, to) = if bit == 1 { (v as u32, h) } else { (h, v as u32) };
                    for (x, b) in [(c.arc(mid, from), 2u8), (c.arc(mid, to), 1)] {
                        if keep[x] & b == 0 {
                            keep[x] |= b;
                            added += 1;
                        }
                    }
                }
            }
        }
    }
    added
}

/// One found way: (arc, is up) from s to t, and counters.
pub struct Found {
    pub dist: u32,
    pub arcs: Vec<(u32, bool)>,
    pub nodes: u32,
    pub scanned: u32,
}

pub struct Search {
    ds: Vec<u32>,
    dt: Vec<u32>,
    ps: Vec<u32>,
    pt: Vec<u32>,
}
impl Search {
    pub fn new(n: usize) -> Self {
        Search { ds: vec![INF; n], dt: vec![INF; n], ps: vec![NONE; n], pt: vec![NONE; n] }
    }
    pub fn query(&mut self, c: &Cch, m: &Metric, keep: &[u8], s: u32, t: u32) -> Found {
        let (mut nodes, mut scanned) = (0, 0);
        self.ds[s as usize] = 0;
        self.dt[t as usize] = 0;
        for (from, d, p, w, bit) in [(s, &mut self.ds, &mut self.ps, &m.up, 1u8), (t, &mut self.dt, &mut self.pt, &m.dn, 2)] {
            let mut v = from;
            while v != NONE {
                let x = d[v as usize];
                if x < INF {
                    nodes += 1;
                    for i in c.up(v as usize) {
                        if keep[i] & bit != 0 {
                            scanned += 1;
                            let h = c.head[i] as usize;
                            if x + w[i] < d[h] {
                                d[h] = x + w[i];
                                p[h] = i as u32;
                            }
                        }
                    }
                }
                v = c.parent[v as usize];
            }
        }
        let (mut best, mut top) = (INF, NONE);
        let mut v = s;
        while v != NONE {
            let x = self.ds[v as usize].saturating_add(self.dt[v as usize]);
            if x < best {
                best = x;
                top = v;
            }
            v = c.parent[v as usize];
        }
        let mut arcs = vec![];
        if top != NONE {
            let tail = |a: u32| c.first.partition_point(|&f| f <= a) as u32 - 1;
            let mut v = top;
            while v != s {
                let a = self.ps[v as usize];
                arcs.push((a, true));
                v = tail(a);
            }
            arcs.reverse();
            let mut v = top;
            while v != t {
                let a = self.pt[v as usize];
                arcs.push((a, false));
                v = tail(a);
            }
        }
        for (from, d) in [(s, &mut self.ds), (t, &mut self.dt)] {
            let mut v = from;
            while v != NONE {
                d[v as usize] = INF;
                v = c.parent[v as usize];
            }
        }
        Found { dist: best, arcs, nodes, scanned }
    }
}

/// The two halves of a shortcut, in driving order.
pub fn halves(c: &Cch, m: &Metric, tail: u32, a: u32, up: bool) -> Option<(u32, [(u32, bool); 2])> {
    let mid = if up { m.mu[a as usize] } else { m.md[a as usize] };
    if mid == NONE {
        return None;
    }
    let h = c.head[a as usize];
    let (from, to) = if up { (tail, h) } else { (h, tail) };
    Some((mid, [(c.arc(mid, from) as u32, false), (c.arc(mid, to) as u32, true)]))
}

