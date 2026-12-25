//! Blocks along the elimination tree.
use crate::cch::*;
use crate::util::*;
use std::collections::{BTreeMap, BinaryHeap};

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
    pub parent: Vec<u32>,     // the block above
    pub nodes: Vec<Vec<u32>>, // from high to low
    /// The number of the first of these blocks.
    pub base: u32,
}

/// Packs nodes of `cost` bytes into blocks of about `max`: a block is a connected top part of a
/// subtree, or several small whole subtrees next to each other. `placed`: of each node the block it is in already, and
/// how many of those blocks there are.
pub fn pack(
    c: &Cch,
    t: &Tree,
    cost: &[f32],
    max: f32,
    skip: &[u32],
    placed: Option<(&[u32], u32)>,
) -> Blocks {
    let block = |v: u32| placed.map_or(NONE, |p| p.0[v as usize]);
    let inside = |v: u32| skip[v as usize] == NONE && block(v) == NONE;
    let n = c.n;
    let mut total: Vec<f32> = (0..n).map(|v| if inside(v as u32) { cost[v] } else { 0. }).collect();
    for v in 0..n {
        if c.parent[v] != NONE {
            total[c.parent[v] as usize] += total[v];
        }
    }
    let base = placed.map_or(0, |p| p.1);
    let of = placed.map_or_else(|| vec![NONE; n], |p| p.0.to_vec());
    let mut b = Blocks { of, parent: vec![], nodes: vec![], base };
    // small whole subtrees next to each other
    let pile_up = |rest: Vec<u32>, id: u32, todo: &mut Vec<(Vec<u32>, u32)>| {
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
    };
    // what hangs on nothing here, by the block above
    let mut roots: BTreeMap<u32, Vec<u32>> = BTreeMap::new();
    for v in (0..n as u32).filter(|&v| block(v) == NONE && (placed.is_none() || inside(v))) {
        let p = c.parent[v as usize];
        if p == NONE || block(p) != NONE {
            roots.entry(if p == NONE { NONE } else { block(p) }).or_default().push(v);
        }
    }
    let mut todo: Vec<(Vec<u32>, u32)> = vec![];
    for (above, roots) in roots {
        if above == NONE {
            todo.push((roots, NONE));
        } else {
            pile_up(roots, above, &mut todo);
        }
    }
    while let Some((group, above)) = todo.pop() {
        let id = base + b.parent.len() as u32;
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
        pile_up(rest, id, &mut todo);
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
