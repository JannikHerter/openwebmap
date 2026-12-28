//! Divides the road map into parts that can be worked on one after the other, with few roads between them.
//!
//! It works on junctions, not on roads as [`crate::dissect`] does: that needs much less memory, so it can look at all
//! of Europe at once. A road whose ends lie in two parts belongs to neither.

use crate::dissect::{Part, components, halve};
use crate::packs::Files;
use owm_graph::block::BORDER;
use owm_route::states::{BlockKey, NONE};
use owm_route::vehicle::Mode;
use owm_store::retry;

type Pairs = Vec<(u32, u32)>;

pub struct Split {
    /// Before each block of the graph: how many junctions.
    pub nodes: Vec<u32>,
    /// Of each junction its part.
    pub part: Vec<u16>,
    pub parts: usize,
    /// The roads between parts, one direction of each, from the last to the first cut: pairs of junctions.
    pub cuts: Vec<Pairs>,
}

impl Split {
    pub fn keep(&self, path: &str) {
        let mut v: Vec<u32> = vec![self.parts as u32, self.nodes.len() as u32, self.part.len() as u32, self.cuts.len() as u32];
        v.extend(&self.nodes);
        v.extend(self.part.iter().map(|&p| u32::from(p)));
        for c in &self.cuts {
            v.push(c.len() as u32);
            v.extend(c.iter().flat_map(|p| [p.0, p.1]));
        }
        crate::util::write_vec(path, &v);
        println!("parts kept as {path}");
    }
    pub fn kept(path: &str) -> Self {
        let v: Vec<u32> = crate::util::read_vec(path);
        let (parts, mut rest) = (v[0] as usize, &v[4..]);
        let mut take = |n: usize| {
            let (a, b) = rest.split_at(n);
            rest = b;
            a
        };
        let nodes = take(v[1] as usize).to_vec();
        let part = take(v[2] as usize).iter().map(|&p| p as u16).collect();
        let cuts = (0..v[3])
            .map(|_| {
                let n = take(1)[0] as usize;
                take(2 * n).chunks(2).map(|p| (p[0], p[1])).collect()
            })
            .collect();
        println!("{parts} parts taken from {path}");
        Split { nodes, part, parts, cuts }
    }
}

/// The junctions and which of them have an open road between them, each pair once.
fn junctions(files: &mut Files, keys: &[BlockKey], mode: Mode) -> (Vec<u32>, Pairs, Vec<(i32, i32)>) {
    let (mut nodes, mut pairs, mut position) = (vec![0u32], Vec::new(), Vec::new());
    // a road into another block: both blocks, its place among those between them, our junction
    let mut crossings: Vec<(BlockKey, BlockKey, u32, u32)> = Vec::new();
    for &key in keys {
        let data = files.data.clone();
        let (d, b, s) = files
            .ask(&mut retry(move |s| Ok((data.shared(s)?.0, data.block(s, key)?, data.shapes(s, key)?))))
            .unwrap()
            .0;
        let base = *nodes.last().unwrap();
        // latitude first, in 1e-7 degrees
        position.extend(s.positions.iter().map(|p| (10 * p.1, 10 * p.0)));
        let open = |k: u32| {
            let way = d.way(&b, b.edges[k as usize].way);
            // (without the limits: what only this direction has could be otherwise in the other one)
            let any = |reversed| mode.usual(way, reversed).open;
            any(true) || any(false)
        };
        for (n, node) in (0..).zip(&b.nodes) {
            for k in (node.first..node.first + node.count).filter(|&k| open(k)) {
                let to = b.edges[k as usize].to;
                if to & BORDER == 0 {
                    if n < to {
                        pairs.push((base + n, base + to));
                    }
                } else {
                    let x = &b.border[(to & !BORDER) as usize];
                    if x.cell != 0 {
                        crossings.push((key.min(x.cell), key.max(x.cell), x.rank, base + n));
                    }
                }
            }
        }
        nodes.push(base + b.nodes.len() as u32);
    }
    crossings.sort_unstable();
    for x in crossings.windows(2).filter(|x| (x[0].0, x[0].1, x[0].2) == (x[1].0, x[1].1, x[1].2)) {
        pairs.push((x[0].3, x[1].3));
    }
    pairs.sort_unstable();
    pairs.dedup();
    (nodes, pairs, position)
}

fn lists(n: usize, pairs: &[(u32, u32)]) -> (Vec<u32>, Vec<u32>) {
    let mut first = vec![0u32; n + 1];
    for &(a, b) in pairs {
        first[a as usize + 1] += 1;
        first[b as usize + 1] += 1;
    }
    for i in 0..n {
        first[i + 1] += first[i];
    }
    let mut at = first.clone();
    let mut head = vec![0u32; first[n] as usize];
    for &(a, b) in pairs {
        for (a, b) in [(a, b), (b, a)] {
            head[at[a as usize] as usize] = b;
            at[a as usize] += 1;
        }
    }
    (first, head)
}

/// Without dead ends and with one road for each chain of junctions: the graph that is left, and of each junction
/// the one of these it stays with (`NONE`: no road at all).
fn shrink(n: usize, pairs: Vec<(u32, u32)>) -> (Part, Vec<u32>) {
    let (first, head) = lists(n, &pairs);
    drop(pairs);
    let around = |v: u32| &head[first[v as usize] as usize..first[v as usize + 1] as usize];
    let mut degree: Vec<u32> = first.windows(2).map(|f| f[1] - f[0]).collect();
    // who stays with whom, `NONE`: nobody yet
    let mut with = vec![NONE; n];
    let mut todo: Vec<u32> = (0..n as u32).filter(|&v| degree[v as usize] == 1).collect();
    let mut leaves = Vec::new();
    while let Some(v) = todo.pop() {
        // the last one of a tree has lost its road to the one before it
        let Some(&u) = around(v).iter().find(|&&u| with[u as usize] == NONE) else { continue };
        with[v as usize] = u;
        leaves.push(v);
        degree[u as usize] -= 1;
        if degree[u as usize] == 1 {
            todo.push(u);
        }
    }
    let alone = |v: usize| first[v] == first[v + 1];
    let mut kept: Vec<bool> = (0..n).map(|v| with[v] == NONE && degree[v] != 2 && !alone(v)).collect();
    let mut out = Vec::new();
    let mut walk = |s: u32, kept: &[bool], with: &mut [u32]| {
        for &u in around(s) {
            let (mut before, mut v) = (s, u);
            while !kept[v as usize] && with[v as usize] == NONE {
                with[v as usize] = s;
                // the two that aren't dead ends: where we came from and one more
                let on = |x: u32| kept[x as usize] || with[x as usize] == NONE;
                let next = around(v).iter().copied().find(|&x| x != before && on(x));
                let Some(next) = next else { break };
                (before, v) = (v, next);
            }
            if kept[v as usize] && v != s {
                out.push((s.min(v), s.max(v)));
            }
        }
    };
    for s in 0..n as u32 {
        if kept[s as usize] {
            walk(s, &kept, &mut with);
        }
    }
    // rings
    for s in 0..n as u32 {
        if !kept[s as usize] && with[s as usize] == NONE && !alone(s as usize) {
            kept[s as usize] = true;
            walk(s, &kept, &mut with);
        }
    }
    // a leaf stays with what it hangs on: from the last one that was cut off to the first
    for &v in leaves.iter().rev() {
        let u = with[v as usize];
        if !kept[u as usize] {
            with[v as usize] = with[u as usize];
        }
    }
    let ids: Vec<u32> = (0..n as u32).filter(|&v| kept[v as usize]).collect();
    let mut number = vec![NONE; n];
    (0..).zip(&ids).for_each(|(i, &v)| number[v as usize] = i);
    out.iter_mut().for_each(|p| *p = (number[p.0 as usize], number[p.1 as usize]));
    out.sort_unstable();
    out.dedup();
    for v in 0..n {
        with[v] = if alone(v) { NONE } else { number[if kept[v] { v } else { with[v] as usize }] };
    }
    let (first, head) = lists(ids.len(), &out);
    (Part { ids, first, head, lo: 0 }, with)
}

/// `most`: junctions of a part, dead ends and those with two roads not counted.
pub fn split(files: &mut Files, keys: &[BlockKey], mode: Mode, most: usize, threads: usize) -> Split {
    let (nodes, pairs, position) = junctions(files, keys, mode);
    println!("{} junctions, {} roads, now {} MB", position.len(), pairs.len(), crate::util::now_mb());
    let (g, with) = shrink(position.len(), pairs.clone());
    println!("{} of them between {} roads, now {} MB", g.ids.len(), g.head.len() / 2, crate::util::now_mb());
    let place: Vec<(i32, i32)> = g.ids.iter().map(|&v| position[v as usize]).collect();
    drop(position);
    let count = g.ids.len();
    let g = Part { ids: (0..count as u32).collect(), ..g };
    let mut open = components(&g, &[], 0);
    drop(g);
    let mut small: Vec<Vec<u32>> = Vec::new();
    // of each cut one of its sides
    let mut sides: Vec<Vec<u32>> = Vec::new();
    while let Some(p) = open.pop() {
        if p.ids.len() <= most {
            small.push(p.ids);
            continue;
        }
        let start = std::time::Instant::now();
        let side = halve(&p, &place, 8, threads).expect("a cut");
        let pieces =
            |s: bool| -> Vec<u32> { (0..p.ids.len() as u32).filter(|&v| side[v as usize] == s).collect() };
        let [a, b] = [true, false].map(pieces);
        let crossing =
            a.iter().flat_map(|&v| &p.head[p.first[v as usize] as usize..p.first[v as usize + 1] as usize]);
        println!(
            "  {} junctions: {} and {}, {} roads between them, {:.0} s, now {} MB",
            p.ids.len(),
            a.len(),
            b.len(),
            crossing.filter(|&&u| !side[u as usize]).count(),
            start.elapsed().as_secs_f32(),
            crate::util::now_mb()
        );
        sides.push(a.iter().map(|&v| p.ids[v as usize]).collect());
        open.extend(components(&p, &b, 0));
        open.extend(components(&p, &a, 0));
    }
    // small pieces that lie next to each other in the files become one part
    small.sort_by_key(|p| p.iter().min().copied());
    let mut part = vec![0u16; count];
    let (mut parts, mut sum) = (0, 0);
    // without a cut there are no roads between parts, which the top of the hierarchy is made of
    let most = if sides.is_empty() { usize::MAX } else { most };
    for p in &small {
        if sum > 0 && sum + p.len() > most {
            parts += 1;
            sum = 0;
        }
        sum += p.len();
        p.iter().for_each(|&v| part[v as usize] = parts);
    }
    // a road belongs to the first cut that it crosses
    let mut side = vec![false; count];
    let mut left: Vec<(u32, u32)> = pairs
        .into_iter()
        .filter(|&(a, b)| part[with[a as usize] as usize] != part[with[b as usize] as usize])
        .collect();
    let mut cuts = Vec::new();
    for s in &sides {
        s.iter().for_each(|&v| side[v as usize] = true);
        let across = |p: &(u32, u32)| side[with[p.0 as usize] as usize] != side[with[p.1 as usize] as usize];
        cuts.push(left.iter().copied().filter(across).collect());
        left.retain(|p| !across(p));
        s.iter().for_each(|&v| side[v as usize] = false);
    }
    assert!(left.is_empty(), "a road between two parts that no cut crosses");
    cuts.reverse();
    // one without a road to another stays with the one before it
    let mut last = 0;
    let part = with
        .iter()
        .map(|&v| {
            last = if v == NONE { last } else { part[v as usize] };
            last
        })
        .collect();
    Split { nodes, part, parts: usize::from(parts) + 1, cuts }
}
