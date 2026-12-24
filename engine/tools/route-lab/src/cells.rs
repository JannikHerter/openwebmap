//! Cells: whole subtrees of up to S nodes under an "overlay" of the nodes above them.
use crate::cch::*;
use crate::layout::Tree;

pub struct Cells {
    pub of: Vec<u32>,         // cell of a node, NONE = overlay
    pub roots: Vec<Vec<u32>>, // the subtrees of a cell
    pub low: Vec<u32>,        // the lowest overlay node above the whole cell
    pub nodes: Vec<u32>,      // how many
}

pub fn cells(c: &Cch, t: &Tree, s: u32) -> Cells {
    let n = c.n;
    let mut of = vec![NONE; n];
    let mut out = Cells { of: vec![], roots: vec![], low: vec![], nodes: vec![] };
    // overlay chains: runs of overlay nodes without a branch into two overlay children
    let overlay = |v: usize| t.size[v] > s;
    let mut done = vec![false; n];
    for top in (0..n).rev() {
        if !overlay(top) || done[top] {
            continue;
        }
        // follow the chain down
        let mut chain = vec![];
        let mut v = top;
        loop {
            done[v] = true;
            chain.push(v as u32);
            let k: Vec<u32> = t.kids[t.kf[v] as usize..t.kf[v + 1] as usize].iter().copied().filter(|&u| overlay(u as usize)).collect();
            if k.len() != 1 {
                break;
            }
            v = k[0] as usize;
        }
        // the small subtrees on it, from the bottom, piled up to S nodes
        let mut pile: Vec<u32> = vec![];
        let mut sum = 0;
        let mut low = NONE;
        let mut flush = |pile: &mut Vec<u32>, sum: &mut u32, low: u32| {
            if !pile.is_empty() {
                out.roots.push(std::mem::take(pile));
                out.low.push(low);
                out.nodes.push(*sum);
                *sum = 0;
            }
        };
        for &v in chain.iter().rev() {
            for &u in &t.kids[t.kf[v as usize] as usize..t.kf[v as usize + 1] as usize] {
                if overlay(u as usize) {
                    continue;
                }
                if sum + t.size[u as usize] > s {
                    flush(&mut pile, &mut sum, low);
                }
                if pile.is_empty() {
                    low = v;
                }
                pile.push(u);
                sum += t.size[u as usize];
            }
        }
        flush(&mut pile, &mut sum, low);
    }
    for (i, r) in out.roots.iter().enumerate() {
        for &u in r {
            for x in u + 1 - t.size[u as usize]..=u {
                of[x as usize] = i as u32;
            }
        }
    }
    out.of = of;
    out
}

impl Cells {
    /// The overlay nodes next to a cell, ascending.
    pub fn border(&self, c: &Cch, i: u32) -> Vec<u32> {
        let mut b: Vec<u32> = self.roots[i as usize].iter().flat_map(|&r| c.head[c.up(r as usize)].iter().copied()).collect();
        b.sort_unstable();
        b.dedup();
        b
    }
    /// The cell's nodes, high to low.
    pub fn list(&self, t: &Tree, i: u32) -> Vec<u32> {
        let mut l: Vec<u32> = self.roots[i as usize].iter().flat_map(|&u| u + 1 - t.size[u as usize]..=u).collect();
        l.sort_unstable_by(|a, b| b.cmp(a));
        l
    }
}
