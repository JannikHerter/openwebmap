//! From Valhalla's records to the engine's blocks, and the check that nothing was lost.

use crate::order::Order;
use crate::valhalla::{Archive, Graph, NONE, bits, decode_shape, forward, length};
use owm_graph::block::{
<<<<<<< HEAD
    self, ARMS, BORDER, Block, Border, DEAD_END, Dictionary, Edge, Longer, MOST_WAYS, Node, Rule, TABLE, Way,
    mask, side,
=======
    self, ARMS, BORDER, Block, Border, DEAD_END, Dictionary, Edge, Limit, Longer, MOST_WAYS, Node, Rule,
    TABLE, Way, mask, side,
>>>>>>> t3/search-small-tables
};
use owm_graph::guide::{self, Guide, What};
use owm_graph::shapes::Shapes;
use owm_store::cell::Key;
use std::collections::{BTreeSet, HashMap};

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
    longer: HashMap<u32, Vec<(Longer, Rule)>>,
    pub cut_off: usize,
    /// Of each road into another block its place among the roads between the two.
    ranks: HashMap<u32, u32>,
<<<<<<< HEAD
=======
    limits: Limits,
}

/// Ends of shapes that Valhalla has somewhere else than the road's junction: they are moved onto it.
#[derive(Clone, Copy, Default, Debug)]
pub struct Moved {
    pub ends: usize,
    /// In millionths of a degree, of latitude or longitude.
    pub furthest: u32,
}

impl Moved {
    pub fn report(&self) -> String {
        let Moved { ends, furthest } = self;
        // (both at once, and a degree of longitude as long as one of latitude: further it can't be)
        let centimetres = (f64::from(*furthest) * 11.13 * 2f64.sqrt()).ceil();
        format!(
            "positions: junctions to a millionth of a degree (at most 8 cm away); {ends} ends of shapes moved onto their junction, by {furthest} millionths of latitude and longitude at most ({centimetres} cm)"
        )
    }
>>>>>>> t3/search-small-tables
}

/// The roads between two blocks, sorted by what both of them know and no edit elsewhere changes: where the road
/// ends in the first block and in the second, then its way and what else tells two such roads apart.
fn ranks(a: &Archive, g: &Graph, o: &Order) -> HashMap<u32, u32> {
    let mut roads = Vec::new();
    for (n, node) in g.nodes.iter().enumerate() {
        let cell = o.cell(n as u32);
        for (k, e) in (node.first..).zip(g.out(n)) {
            if e.to == NONE || e.opposite == NONE {
                continue;
            }
            let next = o.cell(e.to);
            // (where the own cell is one of the two, all roads between them are here)
            if cell < next && cell != 0 && (n < g.own || (e.to as usize) < g.own) {
                let end = &g.nodes[e.to as usize];
                let info = a.tiles[&e.tile].info(bits(e.w[1], 0, 25) as usize);
                let place = [node.lon, node.lat, end.lon, end.lat];
                roads.push(((cell, next), place, info.way, info.shape, [k, e.opposite]));
            }
        }
    }
    roads.sort_unstable();
    let mut out = HashMap::with_capacity(roads.len() * 2);
    for pair in roads.chunk_by(|x, y| x.0 == y.0) {
        for (rank, road) in (0..).zip(pair) {
            out.extend(road.4.map(|k| (k, rank)));
        }
    }
    out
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
    signs: Signs<'a>,
    /// By (tile, node).
    names: Signs<'a>,
    lanes: HashMap<(u32, u32), &'a [u8]>,
<<<<<<< HEAD
    limits: HashMap<(u32, u32), Vec<(u32, u64)>>,
=======
>>>>>>> t3/search-small-tables
}

type Signs<'a> = HashMap<(u32, u32), Vec<(u16, &'a [u8])>>;

impl<'a> More<'a> {
    pub fn new(a: &Archive<'a>, g: &Graph) -> Self {
<<<<<<< HEAD
        let mut m = More {
            signs: HashMap::new(),
            names: HashMap::new(),
            lanes: HashMap::new(),
            limits: HashMap::new(),
        };
        let tiles: std::collections::BTreeSet<u32> = g.edges.iter().map(|e| e.tile).collect();
        for t in tiles.iter().map(|k| &a.tiles[k]) {
=======
        let mut m = More { signs: HashMap::new(), names: HashMap::new(), lanes: HashMap::new() };
        for t in tiles(g).iter().map(|k| &a.tiles[k]) {
>>>>>>> t3/search-small-tables
            for (node, k, kind, x) in t.signs() {
                let signs = if node { &mut m.names } else { &mut m.signs };
                signs.entry((t.key, k)).or_default().push((kind, x));
            }
            t.lanes().for_each(|(e, x)| _ = m.lanes.insert((t.key, e), x));
<<<<<<< HEAD
            t.limits().for_each(|(e, k, v)| m.limits.entry((t.key, e)).or_default().push((k, v)));
=======
>>>>>>> t3/search-small-tables
        }
        m
    }
}

<<<<<<< HEAD
=======
/// The tiles that the graph's roads are in.
fn tiles(g: &Graph) -> BTreeSet<u32> {
    g.edges.iter().map(|e| e.tile).collect()
}

/// Limits for vehicles, by (tile, edge): kind and value.
type Limits = HashMap<(u32, u32), Vec<(u32, u64)>>;

fn limits(a: &Archive, g: &Graph) -> Limits {
    let mut out = Limits::new();
    for t in tiles(g).iter().map(|k| &a.tiles[k]) {
        t.limits().for_each(|(e, k, v)| out.entry((t.key, e)).or_default().push((k, v)));
    }
    out
}

>>>>>>> t3/search-small-tables
/// The restrictions over several roads, both ways round and by block, their rules not numbered yet.
fn longer(a: &Archive, g: &Graph, o: &Order) -> (HashMap<u32, Vec<(Longer, Rule)>>, usize) {
    let mut tiles: Vec<u32> = g.edges.iter().map(|e| e.tile).collect();
    tiles.sort_unstable();
    tiles.dedup();
    let wanted = a.paths(&tiles);
    let mut roads: HashMap<u64, u32> = wanted.iter().flat_map(|w| w.1.iter().map(|&id| (id, NONE))).collect();
    for (k, e) in g.edges.iter().enumerate() {
        if let Some(r) = roads.get_mut(&(u64::from(e.tile) | u64::from(e.index) << 25)) {
            *r = k as u32;
        }
    }
    let start_of = |e: u32| g.nodes.partition_point(|n| n.first <= e) - 1;
    let slot = |e: u32| (e - g.nodes[start_of(e)].first) as u8;
    let mut out: HashMap<u32, Vec<(Longer, Rule)>> = HashMap::new();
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
            // (another area's, if none of its roads begins or ends at a junction of this one)
            let ours =
                |&r: &u32| r != NONE && (start_of(r) < g.own || (g.edges[r as usize].to as usize) < g.own);
            cut_off += usize::from(path.iter().any(ours));
            continue;
        }
        let rule = [w[0] >> 46 << 46, w[1] >> 46 << 46, w[2] & !(31 << 16) & ((1 << 47) - 1)];
        let mut add = |backwards, first: u32, slots| {
            let n = start_of(first);
            if n >= g.own {
                return;
            }
            let block = o.block_of[o.position[n] as usize];
            let before = (o.blocks[block as usize]..o.position[n])
                .map(|p| g.nodes[o.nodes[p as usize] as usize].count)
                .sum::<u32>();
            let edge = before + u32::from(slot(first));
            out.entry(block).or_default().push((Longer { backwards, edge, slots, rule: 0 }, rule));
        };
        add(false, path[0], path[1..].iter().map(|&r| slot(r)).collect());
        let back = path[..path.len() - 1].iter().rev().map(|&r| slot(g.edges[r as usize].opposite)).collect();
        add(true, path[path.len() - 1], back);
    }
    out.values_mut().for_each(|v| v.sort());
    (out, cut_off)
}

/// The commonest first, at most so many.
fn by_frequency<T: Copy + Ord>(counts: &HashMap<T, u64>, most: usize) -> Vec<T> {
    let mut v: Vec<(T, u64)> = counts.iter().map(|(&t, &n)| (t, n)).collect();
    v.sort_by_key(|&(t, n)| (std::cmp::Reverse(n), t));
    v.into_iter().map(|x| x.0).take(most).collect()
}

/// A junction's number for its country, the same in all of a tile.
fn admin(n: &crate::valhalla::Node) -> (u32, u32) {
    (n.tile, bits(n.w[1], 28, 12) as u32)
}

/// How often everything occurs that a dictionary can have.
#[derive(Default)]
pub struct Kinds {
    pub ways: HashMap<Way, u64>,
    rare: HashMap<u64, u64>,
    access: HashMap<u16, u64>,
    rules: HashMap<Rule, u64>,
    admins: BTreeSet<Vec<u8>>,
}

impl Kinds {
    pub fn add(&mut self, other: Kinds) {
        fn sum<K: std::hash::Hash + Eq>(a: &mut HashMap<K, u64>, b: HashMap<K, u64>) {
            b.into_iter().for_each(|(k, n)| *a.entry(k).or_default() += n);
        }
        sum(&mut self.ways, other.ways);
        sum(&mut self.rare, other.rare);
        sum(&mut self.access, other.access);
        sum(&mut self.rules, other.rules);
        self.admins.extend(other.admins);
    }

    /// Countries and states that another graph's dictionary doesn't have: a block can't spell them out.
    pub fn foreign(&self, d: &Dictionary) -> Vec<String> {
        let missing = self.admins.iter().filter(|x| !d.admins.contains(x));
        missing.map(|x| String::from_utf8_lossy(x).replace('\0', " ")).collect()
    }

    pub fn dictionary(&self, known: usize) -> Dictionary {
        // (the first one is "nothing special", whatever a graph has)
        let mut rare = by_frequency(&self.rare, usize::MAX);
        rare.retain(|&x| x != 0);
        rare.insert(0, 0);
        rare.truncate(TABLE);
        Dictionary {
            rules: by_frequency(&self.rules, TABLE),
            rare,
            ways: by_frequency(&self.ways, known.min(MOST_WAYS)),
            access: by_frequency(&self.access, TABLE),
            admins: std::iter::once(vec![])
                .chain(self.admins.iter().filter(|x| !x.is_empty()).cloned())
                .collect(),
        }
    }
}

impl<'a> Converter<'a> {
    /// With tables made for this graph, `known` kinds of ways in them.
    pub fn new(a: &Archive, g: &'a Graph, o: &'a Order, known: usize) -> Self {
        let mut c = Self::with(a, g, o, Dictionary::default());
        let kinds = c.kinds(a);
        c.use_tables(a, kinds.dictionary(known));
        c.kinds = kinds.ways.len();
        c
    }

    /// What the graph's own part has, for a dictionary.
    pub fn kinds(&self, a: &Archive) -> Kinds {
        let g = self.g;
        let mut k = Kinds::default();
        for e in g.own_edges() {
            if forward(&e.w) == 1 || e.opposite == NONE {
                *k.ways.entry(way(g, e)).or_default() += 1;
            }
            *k.rare.entry(block::pack_rare(&e.w, false)).or_default() += 1;
        }
        for n in &g.nodes[..g.own] {
            *k.access.entry(bits(n.w[0], 52, 12) as u16).or_default() += 1;
        }
        let admins: BTreeSet<(u32, u32)> = g.nodes[..g.own].iter().map(admin).collect();
        k.admins = admins.into_iter().map(|(tile, k)| a.tiles[&tile].admin(k as usize)).collect();
        self.longer.values().flatten().for_each(|x| *k.rules.entry(x.1).or_default() += 1);
        k
    }

    /// With the tables of an older graph, for blocks that go on top of it.
    pub fn with(a: &Archive, g: &'a Graph, o: &'a Order, d: Dictionary) -> Self {
        let (longer, cut_off) = longer(a, g, o);
        let mut c = Converter {
            g,
            o,
            d: Dictionary::default(),
            ways: HashMap::new(),
            admins: HashMap::new(),
            kinds: 0,
            longer,
            cut_off,
            ranks: ranks(a, g, o),
<<<<<<< HEAD
=======
            limits: limits(a, g),
>>>>>>> t3/search-small-tables
        };
        c.use_tables(a, d);
        c
    }

    fn use_tables(&mut self, a: &Archive, d: Dictionary) {
        self.ways = d.ways.iter().copied().zip(0..).collect();
        self.admins.clear();
        for key in self.g.nodes[..self.g.own].iter().map(admin) {
            self.admins.entry(key).or_insert_with(|| {
                let name = a.tiles[&key.0].admin(key.1 as usize);
                d.admins.iter().position(|x| *x == name).unwrap_or(0) as u16
            });
        }
        self.d = d;
    }

    pub fn key(&self, b: usize) -> Key {
        self.o.keys[b]
    }

    pub fn blocks(&self) -> usize {
        self.o.blocks.len() - 1
    }

    pub fn block(&self, b: usize) -> Block {
        let (g, o) = (self.g, self.o);
        let (from, to) = (o.blocks[b], o.blocks[b + 1]);
        let mut out = Block { key: o.keys[b], ..Block::default() };
        for p in from..to {
            let n = &g.nodes[o.nodes[p as usize] as usize];
            let first = out.edges.len() as u32;
            for (s, e) in g.out(o.nodes[p as usize] as usize).iter().enumerate() {
<<<<<<< HEAD
=======
                let edge = first + s as u32;
                let limits = self.limits.get(&(e.tile, e.index)).into_iter().flatten();
                out.limits.extend(limits.map(|&(kind, value)| Limit { edge, kind, value }));
>>>>>>> t3/search-small-tables
                let q = if e.to == NONE { NONE } else { o.position[e.to as usize] };
                let (to, back) = if q >= from && q < to && e.opposite != NONE {
                    (q - from, (e.opposite - g.nodes[e.to as usize].first) as u8)
                } else {
                    let cell = if e.to == NONE || e.opposite == NONE { 0 } else { o.cell(e.to) };
                    let rank = if cell == 0 { 0 } else { self.ranks[&(n.first + s as u32)] };
<<<<<<< HEAD
                    out.border.push(Border { cell, rank, edge: first + s as u32 });
=======
                    out.border.push(Border { cell, rank, edge });
>>>>>>> t3/search-small-tables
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
                admin: self.admins[&admin(n)],
                drivable: bits(n.w[2], 24, 16) as u16,
            });
        }
        for (r, rule) in self.longer.get(&(b as u32)).into_iter().flatten() {
            let known = self.d.rules.iter().chain(&out.extra_rules).position(|x| x == rule);
            let number = known.unwrap_or_else(|| {
                out.extra_rules.push(*rule);
                self.d.rules.len() + out.extra_rules.len() - 1
            });
            out.longer.push(Longer { rule: number as u16, ..r.clone() });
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

<<<<<<< HEAD
    /// Positions and shapes of a block. Counts the roads whose shape doesn't begin and end at its junctions.
    pub fn shapes(&self, a: &Archive, b: usize, block: &Block, odd: &mut usize) -> Shapes {
=======
    /// Positions and shapes of a block, in millionths of a degree as Valhalla's shapes; its junctions have one more
    /// digit, which is rounded.
    pub fn shapes(&self, a: &Archive, b: usize, block: &Block, moved: &mut Moved) -> Shapes {
>>>>>>> t3/search-small-tables
        let (g, o) = (self.g, self.o);
        let from = o.blocks[b];
        let node = |p: u32| &g.nodes[o.nodes[p as usize] as usize];
        let round = |n: &crate::valhalla::Node| {
            let r = |v: i32| (v + if v < 0 { -5 } else { 5 }) / 10;
            (r(n.lon), r(n.lat))
        };
        let positions = (from..o.blocks[b + 1]).map(|p| round(node(p))).collect();
        let mut s = Shapes { positions, ..Shapes::default() };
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
<<<<<<< HEAD
                        *odd += usize::from(end.is_some_and(|n| round(n) != at));
=======
                        let to = end.map_or(at, round);
                        let far = to.0.abs_diff(at.0).max(to.1.abs_diff(at.1));
                        moved.ends += usize::from(far > 0);
                        moved.furthest = moved.furthest.max(far);
>>>>>>> t3/search-small-tables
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

<<<<<<< HEAD
    /// Names, signs, lanes and limits of a block's roads.
=======
    /// Names, signs and lanes of a block's roads.
>>>>>>> t3/search-small-tables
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
        let first =
            (o.blocks[b]..o.blocks[b + 1]).map(|p| &g.nodes[o.nodes[p as usize] as usize]).flat_map(|n| {
                (0..n.count).map(|s| (s == 0).then(|| more.names.get(&(n.tile, n.index))).flatten())
            });
        for ((k, e), names) in edges().enumerate().zip(first) {
            let key = (e.tile, e.index);
            for &(kind, t) in [names, more.signs.get(&key)].into_iter().flatten().flatten() {
                out.more.push((k as u32, What::Sign(kind, number(t))));
            }
            if let Some(t) = more.lanes.get(&key) {
                out.more.push((k as u32, What::Lanes(number(t))));
            }
<<<<<<< HEAD
            for &(kind, value) in more.limits.get(&key).into_iter().flatten() {
                out.more.push((k as u32, What::Limit(kind, value)));
            }
=======
>>>>>>> t3/search-small-tables
        }
        out.texts = vec![Vec::new(); texts.len()];
        texts.into_iter().for_each(|(t, n)| out.texts[n as usize] = t);
        out
    }

    /// Puts Valhalla's words together again from a decoded block and compares them, bit by bit. Left out are
    /// the elevation of junctions and roads (their slopes are there), and what has a meaning in Valhalla's files
    /// alone: positions of records and shortcuts.
    pub fn check(&self, a: &Archive, b: usize, got: &Block) -> Result<(), String> {
        let (g, o) = (self.g, self.o);
        let from = o.blocks[b];
        let mut turns = Vec::new();
        for (p, n) in got.nodes.iter().enumerate() {
            let id = o.nodes[from as usize + p] as usize;
            let was = &g.nodes[id];
            let (tile, country) = admin(was);
            if self.d.admins.get(usize::from(n.admin)) != Some(&a.tiles[&tile].admin(country as usize)) {
                return Err(format!("block {b} junction {p} is in another country"));
            }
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
<<<<<<< HEAD
=======
                let limits = got.limits_of(n.first + s as u32).iter().map(|x| (x.kind, x.value));
                if !limits.eq(self.limits.get(&(was.tile, was.index)).into_iter().flatten().copied()) {
                    return Err(format!("block {b} junction {p} road {s} has other limits"));
                }
>>>>>>> t3/search-small-tables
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
                w[0] &= !(((1 << 46) - 1) | (0x7f << 54) | 1 << 62);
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
                    // both directions of a road have one rank, and no other road between the two blocks has it
                    let rank = |k: u32| self.ranks.get(&k) == Some(&there.rank);
                    let edge = g.nodes[id].first + s as u32;
                    // (0: the end isn't in any block, or the road has no other direction)
                    let cell = if was.opposite == NONE { 0 } else { o.cell(was.to) };
                    if there.cell != cell || cell != 0 && !(rank(edge) && rank(was.opposite)) {
                        return Err(format!("block {b} junction {p} road {s} crosses to another junction"));
                    }
                }
            }
        }
        Ok(())
    }
}
