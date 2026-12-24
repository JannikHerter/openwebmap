//! The blocks of the files a route is found with, except the graph's own (`owm-graph`). All numbers are varints.
//!
//! **PROVISIONAL**: sections have version 0 until the graph's own pack is there.
//!
//! Pack `graph`, by block of the graph unless it says otherwise:
//! - `shared`: 0 = dictionary and tables of the roads, 1 = tables of the shapes ([`shared`])
//! - `roads`, `shapes`, `guide`: what `owm-graph` writes
//! - `borders`: the junctions its roads lead to in other blocks ([`put_border`])
//! - `places`, by map cell: which blocks have roads there ([`Places`])
//!
//! Pack `hierarchy.car`:
//! - `links`, by block of the graph: which of its states are in the hierarchy, and where ([`Links`])
//! - `near`, by map cell like `places`: what the ends of a route there need ([`Near`])
//! - `up`, `down`, by search block: the arcs a search from the start and from the destination follows ([`Part`])
//! - `ways-up`, `ways-down`: which blocks of the graph an arc passes through ([`ways_key`], [`put_lists`])

use crate::states::{BlockKey, Phase};
use owm_graph::block::{self, Block, Border, Dictionary};
use owm_graph::rans::Tables;
use std::collections::{BTreeMap, BTreeSet};

pub const VERSION: u16 = 0;

pub fn put(out: &mut Vec<u8>, mut v: u32) {
    while v >= 128 {
        out.push(v as u8 | 128);
        v >>= 7;
    }
    out.push(v as u8);
}

fn zigzag(v: i32) -> u32 {
    (v << 1 ^ v >> 31) as u32
}

pub struct Input<'a>(pub &'a [u8]);

impl<'a> Input<'a> {
    pub fn get(&mut self) -> Option<u32> {
        let mut v = 0u64;
        for shift in (0..35).step_by(7) {
            let (&b, rest) = self.0.split_first()?;
            self.0 = rest;
            v |= u64::from(b & 127) << shift;
            if b < 128 {
                return v.try_into().ok();
            }
        }
        None
    }

    /// A number written as its difference to another one.
    fn near(&mut self, to: u32) -> Option<u32> {
        let z = self.get()?;
        Some(to.wrapping_add((z >> 1) ^ (z & 1).wrapping_neg()))
    }

    /// How many of something follow: never more than there are bytes left.
    fn count(&mut self) -> Option<usize> {
        let n = self.get()? as usize;
        (n <= self.0.len()).then_some(n)
    }

    fn bytes(&mut self, n: usize) -> Option<&'a [u8]> {
        let (a, b) = self.0.split_at_checked(n)?;
        self.0 = b;
        Some(a)
    }
}

/// Puts a number as its difference to another one.
fn put_near(out: &mut Vec<u8>, v: u32, to: u32) {
    put(out, zigzag(v.wrapping_sub(to) as i32));
}

/// A list of ascending numbers.
fn put_set(out: &mut Vec<u8>, set: &[u32]) {
    put(out, set.len() as u32);
    let mut last = 0;
    for &v in set {
        put(out, v - last);
        last = v;
    }
}

fn get_set(b: &mut Input) -> Option<Vec<u32>> {
    let mut last = 0u32;
    (0..b.count()?)
        .map(|_| {
            last = last.checked_add(b.get()?)?;
            Some(last)
        })
        .collect()
}

pub fn put_shared(d: &Dictionary, t: &Tables) -> Vec<u8> {
    let t_bytes = t.to_bytes();
    let mut out = Vec::new();
    put(&mut out, t_bytes.len() as u32);
    out.extend(t_bytes);
    out.extend(d.to_bytes(t));
    out
}

pub fn shared(bytes: &[u8]) -> Option<(Dictionary, Tables)> {
    let mut b = Input(bytes);
    let n = b.get()? as usize;
    let t = Tables::from_bytes(b.bytes(n)?)?;
    Some((Dictionary::from_bytes(b.0, &t)?, t))
}

/// [`Block::border`] with what is needed to read it: how many junctions the blocks next to it have.
pub fn put_border(own: BlockKey, border: &[Border], sizes: impl Fn(BlockKey) -> u32) -> Vec<u8> {
    let mut near: Vec<BlockKey> = border.iter().map(|x| x.block).filter(|&b| b != u32::MAX).collect();
    near.sort_unstable();
    near.dedup();
    let mut out = Vec::new();
    put_set(&mut out, &near);
    for &n in &near {
        put(&mut out, sizes(n));
    }
    out.extend(block::encode_border(own, border, sizes));
    out
}

pub fn border(own: BlockKey, bytes: &[u8], b: &mut Block) -> Option<()> {
    let mut i = Input(bytes);
    let near = get_set(&mut i)?;
    let sizes: Vec<u32> = near.iter().map(|_| i.get()).collect::<Option<_>>()?;
    let size = |n: u32| near.binary_search(&n).ok().map(|k| sizes[k]);
    block::decode_border(own, i.0, size, &mut b.border).ok()
}

/// Web mercator at this zoom: the map cells of [`Places`]. Each is cut again into 16 × 16 small ones.
pub const PLACES_ZOOM: u32 = 12;

/// Where the blocks of each directory page lie, as corners in map cells: x and y from, x and y to. In the `meta`
/// of the section `roads`, so that the pages around a route are asked for before any block names them.
pub fn put_pages(pages: &[[u32; 4]]) -> Vec<u8> {
    let mut out = Vec::new();
    for p in pages {
        p.iter().for_each(|&v| put(&mut out, v));
    }
    out
}

pub fn pages(bytes: &[u8]) -> Option<Vec<[u32; 4]>> {
    let mut b = Input(bytes);
    let mut out = Vec::new();
    while !b.0.is_empty() {
        out.push([b.get()?, b.get()?, b.get()?, b.get()?]);
    }
    Some(out)
}

/// Which blocks have roads in a map cell, for finding the road next to a point.
#[derive(Default, Debug, PartialEq, Eq)]
pub struct Places {
    pub blocks: Vec<BlockKey>,
    /// Per small cell, row by row: places in `blocks`.
    pub cells: Vec<Vec<u32>>,
}

impl Places {
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::new();
        put_set(&mut out, &self.blocks);
        for c in &self.cells {
            put_set(&mut out, c);
        }
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let mut b = Input(bytes);
        let blocks = get_set(&mut b)?;
        let cells: Vec<Vec<u32>> = (0..256).map(|_| get_set(&mut b)).collect::<Option<_>>()?;
        let known = |c: &Vec<u32>| c.last().is_none_or(|&k| (k as usize) < blocks.len());
        cells.iter().all(known).then_some(Places { blocks, cells })
    }
}

/// What a search needs that begins or ends on a road in a map cell.
#[derive(Default, Debug, PartialEq, Eq)]
pub struct Near {
    pub blocks: Vec<BlockKey>,
    pub search: Vec<u32>,
    /// Per small cell as in [`Places`]: places in `blocks`, places in `search`.
    pub cells: Vec<(Vec<u32>, Vec<u32>)>,
}

#[derive(Default, Debug, Clone, PartialEq, Eq)]
pub struct Around {
    /// The blocks of the graph around these roads until the hierarchy is reached.
    pub blocks: BTreeSet<BlockKey>,
    /// The search blocks above that.
    pub search: BTreeSet<u32>,
}

impl Near {
    pub fn new(cells: &BTreeMap<usize, Around>) -> Self {
        let table = |f: &dyn Fn(&Around) -> &BTreeSet<u32>| -> Vec<u32> {
            cells.values().flat_map(f).copied().collect::<BTreeSet<_>>().into_iter().collect()
        };
        let (blocks, search) = (table(&|a| &a.blocks), table(&|a| &a.search));
        let places = |all: &[u32], set: &BTreeSet<u32>| -> Vec<u32> {
            set.iter().map(|b| all.binary_search(b).unwrap() as u32).collect()
        };
        let of = |k| cells.get(&k).map(|a| (places(&blocks, &a.blocks), places(&search, &a.search)));
        let cells = (0..256).map(|k| of(k).unwrap_or_default()).collect();
        Near { blocks, search, cells }
    }

    /// Adds what one small cell needs.
    pub fn add(&self, small: usize, to: &mut Around) {
        to.blocks.extend(self.cells[small].0.iter().map(|&k| self.blocks[k as usize]));
        to.search.extend(self.cells[small].1.iter().map(|&k| self.search[k as usize]));
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::new();
        put_set(&mut out, &self.blocks);
        put_set(&mut out, &self.search);
        for c in &self.cells {
            put_set(&mut out, &c.0);
        }
        for c in &self.cells {
            put_set(&mut out, &c.1);
        }
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let mut b = Input(bytes);
        let (blocks, search) = (get_set(&mut b)?, get_set(&mut b)?);
        let mut sets = |all: &[u32]| -> Option<Vec<Vec<u32>>> {
            let known = |c: &Vec<u32>| c.last().is_none_or(|&k| (k as usize) < all.len());
            (0..256).map(|_| get_set(&mut b).filter(known)).collect()
        };
        let cells = sets(&blocks)?.into_iter().zip(sets(&search)?).collect();
        Some(Near { blocks, search, cells })
    }
}

/// A state of the hierarchy and its place there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    /// The road's number in its block.
    pub road: u32,
    pub phase: Phase,
    pub begun: bool,
    /// [`crate::states::Carry`]
    pub carry: Vec<(BlockKey, u32, u8)>,
    /// Search block, place in it.
    pub at: (u32, u32),
}

/// How the hierarchy hangs on one block of the graph.
#[derive(Default, Debug, PartialEq, Eq)]
pub struct Links {
    /// Checksum of the block's `roads` this was made for.
    pub crc: u32,
    /// By road.
    pub links: Vec<Link>,
    /// Roads one can't get away from, and roads one can't get to: islands in the graph.
    pub no_exit: Vec<u32>,
    pub no_entry: Vec<u32>,
}

impl Links {
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = self.crc.to_le_bytes().to_vec();
        put_set(&mut out, &self.no_exit);
        put_set(&mut out, &self.no_entry);
        put(&mut out, self.links.len() as u32);
        let (mut road, mut at) = (0, (0, 0));
        for l in &self.links {
            let phase = [Phase::Out, Phase::In].iter().position(|p| *p == l.phase).unwrap();
            let same = l.at.0 == at.0;
            let flags = phase
                | usize::from(l.begun) << 2
                | usize::from(l.carry.is_empty()) << 3
                | usize::from(same) << 4;
            out.push(flags as u8);
            put(&mut out, l.road - road);
            if !l.carry.is_empty() {
                put(&mut out, l.carry.len() as u32);
                for &(b, n, done) in &l.carry {
                    put(&mut out, b);
                    put(&mut out, n);
                    out.push(done);
                }
            }
            if !same {
                put_near(&mut out, l.at.0, at.0);
            }
            put_near(&mut out, l.at.1, at.1);
            (road, at) = (l.road, l.at);
        }
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let mut b = Input(bytes);
        let crc = u32::from_le_bytes(b.bytes(4)?.try_into().ok()?);
        let (no_exit, no_entry) = (get_set(&mut b)?, get_set(&mut b)?);
        let mut links = Vec::new();
        let (mut road, mut at) = (0u32, (0, 0));
        for _ in 0..b.count()? {
            let flags = b.bytes(1)?[0];
            let phase = *[Phase::Out, Phase::In].get(usize::from(flags & 3))?;
            road = road.checked_add(b.get()?)?;
            let mut carry = Vec::new();
            if flags & 8 == 0 {
                for _ in 0..b.count()? {
                    carry.push((b.get()?, b.get()?, b.bytes(1)?[0]));
                }
            }
            if flags & 16 == 0 {
                at.0 = b.near(at.0)?;
            }
            at.1 = b.near(at.1)?;
            links.push(Link { road, phase, begun: flags & 4 != 0, carry, at });
        }
        Some(Links { crc, links, no_exit, no_entry })
    }
}

/// The place of a node's parent in the hierarchy's tree.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Parent {
    /// In the same block, before it.
    Here(u32),
    /// In the block above.
    Above(u32),
    Top,
}

/// One block of the hierarchy, for one of the two directions. A node's arcs lead to nodes above it in the tree.
#[derive(Default, Debug, PartialEq, Eq)]
pub struct Part {
    /// The block above, if there is one.
    pub above: Option<u32>,
    pub parent: Vec<Parent>,
    /// Steps to the top of the tree.
    pub depth: Vec<u32>,
    /// The arcs of node i: `first[i]..first[i + 1]`.
    pub first: Vec<u32>,
    /// Depth of the node it leads to, and its cost in tenths of a second. From far to near the top.
    pub arcs: Vec<(u32, u32)>,
}

impl Part {
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut o: [Vec<u8>; 4] = Default::default();
        for (i, p) in self.parent.iter().enumerate() {
            match *p {
                Parent::Here(k) => put(&mut o[0], i as u32 - k + 1),
                Parent::Above(k) => {
                    o[0].push(1);
                    put(&mut o[0], k);
                    put(&mut o[0], self.depth[i]);
                }
                Parent::Top => o[0].push(0),
            }
            let arcs = &self.arcs[self.first[i] as usize..self.first[i + 1] as usize];
            put(&mut o[1], arcs.len() as u32);
            let (mut depth, mut cost) = (self.depth[i], 0);
            for a in arcs {
                put(&mut o[2], depth - a.0 - 1);
                put_near(&mut o[3], a.1, cost);
                (depth, cost) = *a;
            }
        }
        let mut out = Vec::new();
        put(&mut out, self.above.map_or(0, |b| b + 1));
        put(&mut out, self.parent.len() as u32);
        for c in &o[..3] {
            put(&mut out, c.len() as u32);
        }
        out.extend(o.concat());
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let mut b = Input(bytes);
        let above = b.get()?.checked_sub(1);
        let n = b.count()?;
        let sizes = [b.get()?, b.get()?, b.get()?];
        let mut columns = Vec::new();
        for s in sizes {
            columns.push(Input(b.bytes(s as usize)?));
        }
        let [tree, counts, steps] = &mut columns[..] else { return None };
        let mut p = Part { above, first: vec![0], ..Part::default() };
        p.arcs.reserve(steps.0.len());
        for i in 0..n as u32 {
            let (parent, depth) = match tree.get()? {
                0 => (Parent::Top, 0),
                1 => (Parent::Above(tree.get()?), tree.get()?),
                k => {
                    let k = i.checked_sub(k - 1).filter(|&k| k < i)?;
                    (Parent::Here(k), p.depth[k as usize] + 1)
                }
            };
            p.parent.push(parent);
            p.depth.push(depth);
            let (mut to, mut cost) = (depth, 0);
            for _ in 0..counts.get()? {
                to = to.checked_sub(steps.get()?.checked_add(1)?)?;
                cost = b.near(cost)?;
                p.arcs.push((to, cost));
            }
            p.first.push(p.arcs.len() as u32);
        }
        Some(p)
    }

    pub fn size(&self) -> usize {
        self.parent.len() * 16 + self.arcs.len() * 8
    }
}

/// So many arcs' lists are in one block of `ways-up` and `ways-down`.
pub const LISTS: u32 = 256;

/// Where the list of an arc is: the block's key, and the place in it.
pub fn ways_key(block: u32, arc: u32) -> (u64, usize) {
    (u64::from(block) << 24 | u64::from(arc / LISTS), (arc % LISTS) as usize)
}

/// Lists of blocks, each in driving order.
pub fn put_lists<'a>(lists: impl Iterator<Item = &'a [BlockKey]>) -> Vec<u8> {
    let mut out = Vec::new();
    let mut last = 0;
    for l in lists {
        put(&mut out, l.len() as u32);
        for &b in l {
            put_near(&mut out, b, last);
            last = b;
        }
    }
    out
}

pub fn list(bytes: &[u8], which: usize) -> Option<Vec<BlockKey>> {
    let mut b = Input(bytes);
    let mut last = 0;
    for _ in 0..which {
        for _ in 0..b.count()? {
            last = b.near(last)?;
        }
    }
    (0..b.count()?)
        .map(|_| {
            last = b.near(last)?;
            Some(last)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_and_near_come_back() {
        let link =
            |road, phase, begun, carry: &[_], at| Link { road, phase, begun, carry: carry.to_vec(), at };
        let l = Links {
            crc: 0xdead_beef,
            links: vec![
                link(3, Phase::Out, false, &[], (7, 900)),
                link(3, Phase::In, true, &[(12, 0, 1), (12, 4, 2)], (7, 20)),
                link(900, Phase::In, false, &[], (2, 21)),
            ],
            no_exit: vec![1, 2, 80],
            no_entry: vec![],
        };
        assert_eq!(Links::from_bytes(&l.to_bytes()).as_ref(), Some(&l));
        let one = Around { blocks: [1, 500].into(), search: [0, 3].into() };
        let other = Around { blocks: [2, 500].into(), search: [3].into() };
        let n = Near::new(&[(4, one.clone()), (255, other)].into());
        assert_eq!(Near::from_bytes(&n.to_bytes()).as_ref(), Some(&n));
        let mut found = Around::default();
        n.add(4, &mut found);
        assert_eq!(found, one);
        let mut cells = vec![vec![]; 256];
        cells[17] = vec![0, 2];
        let p = Places { blocks: vec![4, 5, 90], cells };
        assert_eq!(Places::from_bytes(&p.to_bytes()).as_ref(), Some(&p));
    }

    #[test]
    fn search_blocks_come_back_and_cut_ones_are_refused() {
        let p = Part {
            above: Some(0),
            parent: vec![Parent::Above(5), Parent::Here(0), Parent::Here(0), Parent::Here(2)],
            depth: vec![9, 10, 10, 11],
            first: vec![0, 2, 2, 3, 5],
            arcs: vec![(8, 100), (0, 90), (9, 1), (10, 700_000), (3, 0)],
        };
        let bytes = p.to_bytes();
        assert_eq!(Part::from_bytes(&bytes).as_ref(), Some(&p));
        for n in 0..bytes.len() {
            assert_eq!(Part::from_bytes(&bytes[..n]), None);
        }
    }

    #[test]
    fn a_list_is_found_among_others() {
        let lists: [&[u32]; 4] = [&[5, 6, 7], &[], &[900], &[1, 2, 1]];
        let bytes = put_lists(lists.into_iter());
        for (i, l) in lists.iter().enumerate() {
            assert_eq!(list(&bytes, i).as_deref(), Some(*l));
        }
        assert_eq!(list(&bytes, 4), None);
    }
}
