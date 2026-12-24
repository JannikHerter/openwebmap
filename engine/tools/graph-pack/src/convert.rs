//! From Valhalla's records to the engine's blocks, and the check that nothing was lost.

use crate::order::Order;
use crate::valhalla::{Archive, Graph, NONE, bits, decode_shape, forward, length};
use owm_graph::block::{
    self, ARMS, BORDER, Block, Border, DEAD_END, Dictionary, Edge, Node, Way, mask, side,
};
use owm_graph::shapes::Shapes;
use std::collections::HashMap;

/// A way's bits of one direction.
fn way_side(w: &[u64; 6]) -> [u64; 3] {
    [
        w[2] & mask::WAY_2,
        w[3] & mask::WAY_3,
        w[1] & mask::WAY_1 | w[5] & mask::WAY_5 | bits(w[1], mask::DESTINATION, 1),
    ]
}

fn way(g: &Graph, e: &crate::valhalla::Edge) -> Way {
    let here = way_side(&e.w);
    let there = if e.opposite == NONE { [0; 3] } else { way_side(&g.edges[e.opposite as usize].w) };
    let [a, b] = if forward(&e.w) == 1 { [here, there] } else { [there, here] };
    [a[0], a[1], a[2], b[0], b[1], b[2]]
}

pub struct Converter<'a> {
    g: &'a Graph,
    o: &'a Order,
    pub d: Dictionary,
    ways: HashMap<Way, u32>,
    /// Country and state of Valhalla's (tile, index) pairs
    admins: HashMap<(u32, u32), u16>,
    /// How many kinds of ways the graph has, most of them rare.
    pub kinds: usize,
}

fn by_frequency<T: Copy + Ord>(counts: HashMap<T, u64>) -> Vec<T> {
    let mut v: Vec<(T, u64)> = counts.into_iter().collect();
    v.sort_by_key(|&(t, n)| (std::cmp::Reverse(n), t));
    v.into_iter().map(|x| x.0).collect()
}

impl<'a> Converter<'a> {
    pub fn new(a: &Archive, g: &'a Graph, o: &'a Order, known: usize) -> Self {
        let mut ways: HashMap<Way, u64> = HashMap::new();
        let mut rare: HashMap<u64, u64> = HashMap::from([(0, 1 << 60)]);
        for e in &g.edges {
            if forward(&e.w) == 1 || e.opposite == NONE {
                *ways.entry(way(g, e)).or_default() += 1;
            }
            *rare.entry(block::pack_rare(&e.w, false)).or_default() += 1;
        }
        let ways = by_frequency(ways);
        let mut access: HashMap<u16, u64> = HashMap::new();
        for n in &g.nodes {
            *access.entry(bits(n.w[0], 52, 12) as u16).or_default() += 1;
        }
        let d = Dictionary {
            rare: by_frequency(rare),
            ways: ways[..known.min(ways.len())].to_vec(),
            access: by_frequency(access),
        };
        let mut names: Vec<Vec<u8>> = Vec::new();
        let mut admins = HashMap::new();
        for n in &g.nodes {
            let key = (n.tile, bits(n.w[1], 28, 12) as u32);
            admins.entry(key).or_insert_with(|| {
                let name = a.tiles[&key.0].admin(key.1 as usize);
                names.iter().position(|x| *x == name).unwrap_or_else(|| {
                    names.push(name);
                    names.len() - 1
                }) as u16
            });
        }
        let kinds = ways.len();
        let ways = d.ways.iter().copied().zip(0..).collect();
        Converter { g, o, d, ways, admins, kinds }
    }

    pub fn blocks(&self) -> usize {
        self.o.blocks.len() - 1
    }

    pub fn block(&self, b: usize) -> Block {
        let (g, o) = (self.g, self.o);
        let (from, to) = (o.blocks[b], o.blocks[b + 1]);
        let mut out = Block::default();
        for p in from..to {
            let n = &g.nodes[o.nodes[p as usize] as usize];
            let first = out.edges.len() as u32;
            for (s, e) in g.out(o.nodes[p as usize] as usize).iter().enumerate() {
                let q = if e.to == NONE { NONE } else { o.position[e.to as usize] };
                let (to, back) = if q >= from && q < to && e.opposite != NONE {
                    (q - from, (e.opposite - g.nodes[e.to as usize].first) as u8)
                } else {
                    let border = if q == NONE {
                        Border::default()
                    } else {
                        let block = o.block_of[q as usize];
                        Border { block, node: q - o.blocks[block as usize] }
                    };
                    out.border.push(border);
                    (BORDER | (out.border.len() - 1) as u32, 0)
                };
                let dead_end = to & BORDER == 0 && bits(g.nodes[e.to as usize].w[1], 49, 4) as u8 == DEAD_END;
                // both directions of a loop name the lower slot
                let named = if to == p - from { back.min(s as u8) } else { back };
                let says = bits(e.w[5], 39, 7);
                let odd_back = if to & BORDER == 0 && says != u64::from(named) { says + 1 } else { 0 };
                let odd_dead_end = (bits(e.w[3], 53, 1) == 1) != dead_end;
                let kind = way(g, e);
                let way = self.ways.get(&kind).copied().unwrap_or_else(|| {
                    let k = out.extra_ways.iter().position(|w| *w == kind).unwrap_or_else(|| {
                        out.extra_ways.push(kind);
                        out.extra_ways.len() - 1
                    });
                    (self.d.ways.len() + k) as u32
                });
                out.edges.push(Edge {
                    to,
                    back,
                    reversed: forward(&e.w) == 0,
                    not_thru: bits(e.w[1], 63, 1) == 1,
                    way,
                    length: length(&e.w) as u32,
                    grade: bits(e.w[4], 56, 4) as u8,
                    up: bits(e.w[3], 24, 5) as u8,
                    down: bits(e.w[3], 29, 5) as u8,
                    curvature: bits(e.w[4], 60, 4) as u8,
                    density: bits(e.w[2], 50, 4) as u8,
                    restrictions: bits(e.w[0], 46, 8) as u8,
                    heading: if s < ARMS { (n.w[3] >> (8 * s)) as u8 } else { 0 },
                    same_name: bits(e.w[2], 32, 8) as u8,
                    rare: block::pack_rare(&e.w, odd_dead_end) | odd_back << 38,
                });
            }
            out.nodes.push(Node {
                first,
                count: out.edges.len() as u32 - first,
                access: bits(n.w[0], 52, 12) as u16,
                kind: bits(n.w[1], 53, 4) as u8,
                intersection: bits(n.w[1], 49, 4) as u8,
                density: bits(n.w[1], 57, 4) as u8,
                flags: (bits(n.w[1], 61, 3) | bits(n.w[2], 43, 4) << 3) as u8,
                time_zone: (bits(n.w[1], 40, 9) | bits(n.w[2], 62, 1) << 9) as u16,
                admin: self.admins[&(n.tile, bits(n.w[1], 28, 12) as u32)],
                drivable: bits(n.w[2], 24, 16) as u16,
            });
        }
        // the turns that the rules don't give
        let mut computed = Vec::new();
        for p in 0..out.nodes.len() {
            computed.clear();
            block::computed_turns(&self.d, &out, p, &mut computed);
            let stored: Vec<u64> = g
                .out(o.nodes[from as usize + p] as usize)
                .iter()
                .map(|e| e.w[4] & 0xffff_ffff | (e.w[5] & 0xffff_ffff) << 32)
                .collect();
            if stored != computed {
                out.odd_turns.push((p as u32, stored));
            }
        }
        out
    }

    /// Positions and shapes of a block. Counts the roads whose shape doesn't begin and end at its junctions.
    pub fn shapes(&self, a: &Archive, b: usize, block: &Block, odd: &mut usize) -> Shapes {
        let (g, o) = (self.g, self.o);
        let from = o.blocks[b];
        let node = |p: u32| &g.nodes[o.nodes[p as usize] as usize];
        let round = |n: &crate::valhalla::Node| {
            let r = |v: i32| (v + if v < 0 { -5 } else { 5 }) / 10;
            (r(n.lon), r(n.lat))
        };
        let mut s = Shapes::default();
        s.positions = (from..o.blocks[b + 1]).map(|p| round(node(p))).collect();
        for p in from..o.blocks[b + 1] {
            for e in g.out(o.nodes[p as usize] as usize) {
                let mut line_at = (0, 0);
                if Shapes::keeps(block, s.lines.len()) {
                    let info = a.tiles[&e.tile].info(bits(e.w[1], 0, 25) as usize);
                    let mut line = decode_shape(info.shape);
                    if forward(&e.w) == 0 {
                        line.reverse();
                    }
                    let ends = [Some(node(p)), (e.to != NONE).then(|| &g.nodes[e.to as usize])];
                    for (end, at) in ends.iter().zip([line[0], line[line.len() - 1]]) {
                        *odd += usize::from(end.is_some_and(|n| round(n) != at));
                    }
                    let start = s.points.len() as u32;
                    s.points.extend_from_slice(&line[1..line.len() - 1]);
                    line_at = (start, s.points.len() as u32);
                }
                s.lines.push(line_at);
            }
        }
        s
    }

    /// Puts Valhalla's words together again from a decoded block and compares them, bit by bit. Left out is only
    /// what has a meaning in Valhalla's files alone: positions of records and shortcuts.
    pub fn check(&self, b: usize, got: &Block) -> Result<(), String> {
        let (g, o) = (self.g, self.o);
        let from = o.blocks[b];
        let mut turns = Vec::new();
        for (p, n) in got.nodes.iter().enumerate() {
            let id = o.nodes[from as usize + p] as usize;
            let was = &g.nodes[id];
            let mut w = was.w;
            let edges = &got.edges[n.first as usize..(n.first + n.count) as usize];
            let mut headings = 0u64;
            for (s, e) in edges.iter().enumerate().take(ARMS) {
                headings |= u64::from(e.heading) << (8 * s);
            }
            // the rest of the node: position (stored with the shapes), record numbers, elevation
            let node = [
                bits(was.w[0], 0, 52) | u64::from(n.access) << 52,
                was.w[1] & ((1 << 40) - 1)
                    | u64::from(n.time_zone & 0x1ff) << 40
                    | u64::from(n.intersection) << 49
                    | u64::from(n.kind) << 53
                    | u64::from(n.density) << 57
                    | u64::from(n.flags & 7) << 61,
                was.w[2] & (0xff_ffff | 1 << 63 | 0x7fff << 47)
                    | u64::from(n.drivable) << 24
                    | u64::from(n.count.min(8) - 1) << 40
                    | u64::from(n.flags >> 3) << 43
                    | u64::from(n.time_zone >> 9) << 62,
                headings,
            ];
            // a node's local edge count has 3 bits
            w[2] = w[2] & !(7 << 40) | node[2] & (7 << 40);
            if node != w {
                return Err(format!("block {b} junction {p}: {node:x?} instead of {w:x?}"));
            }
            block::turns(&self.d, got, p, &mut turns);
            for (s, (e, was)) in edges.iter().zip(g.out(id)).enumerate() {
                let common = side(self.d.way(got, e.way), e.reversed);
                let mut x = block::unpack_rare(e.rare);
                let to = if e.to & BORDER != 0 { NONE } else { o.nodes[(from + e.to) as usize] };
                let dead_end = to != NONE && got.nodes[e.to as usize].intersection == DEAD_END;
                x[0] |= u64::from(e.restrictions) << 46 | u64::from(!e.reversed) << 61;
                x[1] |= common[2] & mask::WAY_1
                    | (common[2] & 1) << mask::DESTINATION
                    | u64::from(e.not_thru) << 63;
                x[2] = common[0] | u64::from(e.same_name) << 32 | u64::from(e.density) << 50;
                x[3] |= common[1]
                    | u64::from(e.up) << 24
                    | u64::from(e.down) << 29
                    | u64::from(dead_end != (e.rare >> 37 & 1 == 1)) << 53;
                x[4] = turns[s] & 0xffff_ffff
                    | u64::from(e.length) << 32
                    | u64::from(e.grade) << 56
                    | u64::from(e.curvature) << 60;
                // both directions of a loop name the lower slot
                let back = if e.to == p as u32 { e.back.min(s as u8) } else { e.back };
                let odd = e.rare >> 38;
                let mut slots = (s as u64) << 32 | if odd > 0 { odd - 1 } else { u64::from(back) } << 39;
                if to == NONE {
                    slots = was.w[5] & (0x3fff << 32); // the neighbouring block knows it
                }
                x[5] = turns[s] >> 32 | common[2] & mask::WAY_5 | slots;
                let mut w = was.w;
                w[0] &= !((1 << 46) - 1 | 0x7f << 54 | 1 << 62);
                w[1] &= !0x1ff_ffff;
                w[5] &= !(0x7fff << 46);
                if x != w {
                    return Err(format!("block {b} junction {p} road {s}: {x:x?} instead of {w:x?}"));
                }
                if to != NONE {
                    let end = &g.nodes[was.to as usize];
                    let back = if was.opposite == NONE { NONE } else { was.opposite - end.first };
                    if to != was.to || u32::from(e.back) != back {
                        return Err(format!("block {b} junction {p} road {s} leads elsewhere"));
                    }
                } else if was.to != NONE {
                    let there = got.border[(e.to & !BORDER) as usize];
                    if o.nodes[(o.blocks[there.block as usize] + there.node) as usize] != was.to {
                        return Err(format!("block {b} junction {p} road {s} crosses to another junction"));
                    }
                }
            }
        }
        Ok(())
    }
}
