//! From Valhalla's records to the engine's blocks, and the check that nothing was lost.

use crate::order::Order;
use crate::valhalla::{Archive, Graph, NONE, bits, decode_shape, forward, length};
use owm_graph::block::{
    self, ARMS, BORDER, Block, Border, DEAD_END, Dictionary, Edge, Longer, Node, Rule, Way, mask, side,
};
use owm_graph::guide::{self, Guide, What};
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
    /// Turn restrictions over several roads by block, and how many reach beyond the part that was read.
    longer: HashMap<u32, Vec<Longer>>,
    pub cut_off: usize,
}

/// Valhalla drives every road at the average of its class. Measured speeds follow the limit too where it is above
/// 50 km/h: the rule of scripts/data/valhalla-build/speed-limits.patch, for graphs that were built without it.
/// Counts the edges it changes.
pub fn use_limits(a: &Archive, g: &mut Graph) -> usize {
    let mut changed = 0;
    for e in &mut g.edges {
        let field = |word: usize, at, n| bits(e.w[word], at, n);
        let plain = field(2, 40, 6) == 0 && field(2, 61, 1) == 0 && field(2, 57, 3) < 2;
        let link = field(5, 63, 1) == 1;
        let tagged = a.tiles[&e.tile].info(field(1, 0, 25) as usize).speed_limit;
        if !plain || link || tagged == 0 {
            continue;
        }
        let limit = if tagged == 255 { 130 } else { tagged };
        // on small roads a high limit is only the general one of the countryside
        let limit = if field(2, 54, 3) > 4 { limit.min(60) } else { limit };
        let average = field(2, 0, 8) as u32;
        if limit <= 50 {
            continue;
        }
        let fitted = f64::from(limit).powf(0.7) * f64::from(average).powf(0.3);
        let speed = limit.min(average.max((fitted + 0.5) as u32));
        changed += usize::from(speed > average);
        e.w[2] = e.w[2] & !0xff | u64::from(speed);
    }
    changed
}

/// Things few roads have, by (tile, edge).
pub struct More<'a> {
    signs: HashMap<(u32, u32), Vec<(u16, &'a [u8])>>,
    lanes: HashMap<(u32, u32), &'a [u8]>,
    limits: HashMap<(u32, u32), Vec<(u32, u64)>>,
}

impl<'a> More<'a> {
    pub fn new(a: &Archive<'a>, g: &Graph) -> Self {
        let mut m = More { signs: HashMap::new(), lanes: HashMap::new(), limits: HashMap::new() };
        let tiles: std::collections::BTreeSet<u32> = g.edges.iter().map(|e| e.tile).collect();
        for t in tiles.iter().map(|k| &a.tiles[k]) {
            t.signs().for_each(|(e, kind, x)| m.signs.entry((t.key, e)).or_default().push((kind, x)));
            t.lanes().for_each(|(e, x)| _ = m.lanes.insert((t.key, e), x));
            t.limits().for_each(|(e, k, v)| m.limits.entry((t.key, e)).or_default().push((k, v)));
        }
        m
    }
}

/// The restrictions over several roads, both ways round.
fn longer(a: &Archive, g: &Graph, o: &Order) -> (HashMap<u32, Vec<Longer>>, Vec<Rule>, usize) {
    let mut wanted: Vec<([u64; 3], Vec<u64>)> = a.tiles.values().flat_map(|t| t.restrictions()).collect();
    wanted.sort_unstable();
    wanted.dedup();
    let mut roads: HashMap<u64, u32> = wanted.iter().flat_map(|w| w.1.iter().map(|&id| (id, NONE))).collect();
    for (k, e) in g.edges.iter().enumerate() {
        if let Some(r) = roads.get_mut(&(u64::from(e.tile) | u64::from(e.index) << 25)) {
            *r = k as u32;
        }
    }
    let start_of = |e: u32| g.nodes.partition_point(|n| n.first <= e) - 1;
    let slot = |e: u32| (e - g.nodes[start_of(e)].first) as u8;
    let mut found = Vec::new();
    let mut rules: HashMap<Rule, u64> = HashMap::new();
    let mut cut_off = 0;
    for (w, ids) in wanted {
        let path: Vec<u32> = ids.iter().map(|id| roads[id]).collect();
        if path.iter().all(|&r| r == NONE) {
            continue;
        }
        let joined = !path.contains(&NONE)
            && path.iter().all(|&r| g.edges[r as usize].opposite != NONE)
            && path.windows(2).all(|p| g.edges[p[0] as usize].to as usize == start_of(p[1]));
        if !joined {
            cut_off += 1;
            continue;
        }
        let rule = [w[0] >> 46 << 46, w[1] >> 46 << 46, w[2] & !(31 << 16) & ((1 << 47) - 1)];
        *rules.entry(rule).or_default() += 1;
        found.push((rule, path));
    }
    let rules = by_frequency(rules);
    let mut out: HashMap<u32, Vec<Longer>> = HashMap::new();
    for (rule, path) in found {
        let rule = rules.iter().position(|r| *r == rule).unwrap() as u16;
        let mut add = |backwards, first: u32, slots| {
            let n = start_of(first);
            let block = o.block_of[o.position[n] as usize];
            let before = (o.blocks[block as usize]..o.position[n])
                .map(|p| g.nodes[o.nodes[p as usize] as usize].count)
                .sum::<u32>();
            let edge = before + u32::from(slot(first));
            out.entry(block).or_default().push(Longer { backwards, edge, slots, rule });
        };
        add(false, path[0], path[1..].iter().map(|&r| slot(r)).collect());
        let back = path[..path.len() - 1].iter().rev().map(|&r| slot(g.edges[r as usize].opposite)).collect();
        add(true, path[path.len() - 1], back);
    }
    out.values_mut().for_each(|v| v.sort());
    (out, rules, cut_off)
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
        let mut d = Dictionary {
            rules: Vec::new(),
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
        let (longer, rules, cut_off) = longer(a, g, o);
        d.rules = rules;
        Converter { g, o, d, ways, admins, kinds, longer, cut_off }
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
                    let border = if q == NONE || e.opposite == NONE {
                        Border { block: NONE, ..Border::default() }
                    } else {
                        let block = o.block_of[q as usize];
                        let back = (e.opposite - g.nodes[e.to as usize].first) as u8;
                        Border { block, node: q - o.blocks[block as usize], back }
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
        out.longer = self.longer.get(&(b as u32)).cloned().unwrap_or_default();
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

    /// Names, signs, lanes and limits of a block's roads.
    pub fn guide(&self, a: &Archive, more: &More, b: usize, block: &Block) -> Guide {
        let (g, o) = (self.g, self.o);
        let mut out = Guide::default();
        let (mut texts, mut ways): (HashMap<Vec<u8>, u32>, HashMap<_, u32>) = Default::default();
        let mut number = |t: &[u8]| {
            let n = texts.len() as u32;
            *texts.entry(t.to_vec()).or_insert(n)
        };
        let mut k = 0;
        let edges = || (o.blocks[b]..o.blocks[b + 1]).flat_map(|p| g.out(o.nodes[p as usize] as usize));
        for e in edges() {
            k += 1;
            if !Shapes::keeps(block, k - 1) {
                continue;
            }
            let t = &a.tiles[&e.tile];
            let i = t.info(bits(e.w[1], 0, 25) as usize);
            let raw: Vec<(u8, &[u8])> = i
                .names
                .iter()
                .map(|&n| ((n >> 24) as u8, t.text_at(n as usize & 0xff_ffff, n >> 29 & 1 == 1)))
                .collect();
            let key = (i.way, i.speed_limit, i.bike_network, raw);
            let next = ways.len() as u32;
            let w = *ways.entry(key.clone()).or_insert(next);
            if w == next {
                let names = key.3.iter().map(|&(kind, t)| (kind, number(t))).collect();
                out.ways.push(guide::Way {
                    way: i.way,
                    speed_limit: i.speed_limit as u8,
                    bike_network: i.bike_network as u8,
                    names,
                });
            }
            out.roads.push(w);
        }
        for (k, e) in edges().enumerate() {
            let key = (e.tile, e.index);
            for &(kind, t) in more.signs.get(&key).into_iter().flatten() {
                out.more.push((k as u32, What::Sign(kind, number(t))));
            }
            if let Some(t) = more.lanes.get(&key) {
                out.more.push((k as u32, What::Lanes(number(t))));
            }
            for &(kind, value) in more.limits.get(&key).into_iter().flatten() {
                out.more.push((k as u32, What::Limit(kind, value)));
            }
        }
        out.texts = vec![Vec::new(); texts.len()];
        texts.into_iter().for_each(|(t, n)| out.texts[n as usize] = t);
        out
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
                    if there.block == NONE {
                        return Err(format!("block {b} junction {p} road {s} has no other direction"));
                    }
                    if o.nodes[(o.blocks[there.block as usize] + there.node) as usize] != was.to {
                        return Err(format!("block {b} junction {p} road {s} crosses to another junction"));
                    }
                }
            }
        }
        Ok(())
    }
}
