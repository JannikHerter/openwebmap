//! Reads a Valhalla 3.9 graph (`valhalla_tiles.tar`) into one flat graph: the nodes that Valhalla
//! repeats on each hierarchy level are one node again, and shortcuts are left out.
//! Record layouts: valhalla/baldr/{graphtileheader,nodeinfo,directededge,edgeinfo}.h.

use std::collections::HashMap;
use std::sync::OnceLock;

pub const LEVEL_SIZE: [f64; 3] = [4.0, 1.0, 0.25];
pub const NONE: u32 = u32::MAX;

pub fn u64_at(b: &[u8], p: usize) -> u64 {
    u64::from_le_bytes(b[p..p + 8].try_into().unwrap())
}
pub fn u32_at(b: &[u8], p: usize) -> u32 {
    u32::from_le_bytes(b[p..p + 4].try_into().unwrap())
}
pub fn bits(w: u64, at: u32, n: u32) -> u64 {
    (w >> at) & ((1u64 << n) - 1)
}

/// The tile part of a GraphId (level and tile), and the index inside the tile.
pub fn tile_of(id: u64) -> u32 {
    (id & 0x1ff_ffff) as u32
}
pub fn index_of(id: u64) -> usize {
    ((id >> 25) & 0x1f_ffff) as usize
}

#[derive(Clone, Copy)]
pub struct Tile<'a> {
    pub data: &'a [u8],
    pub key: u32,
    pub nodes: usize,
    pub edges: usize,
    pub transitions: usize,
    pub edge_info: usize,
    pub text: usize,
}

const HEADER: usize = 272;

impl<'a> Tile<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        let counts = u64_at(data, 40);
        Tile {
            data,
            key: tile_of(u64_at(data, 0)),
            nodes: bits(counts, 0, 21) as usize,
            edges: bits(counts, 21, 21) as usize,
            transitions: (u32_at(data, 48) & 0x3f_ffff) as usize,
            edge_info: u32_at(data, 104) as usize,
            text: u32_at(data, 108) as usize,
        }
    }
    pub fn level(&self) -> usize {
        (self.key & 7) as usize
    }
    /// The south-west corner in 1e-7 degrees (lon, lat).
    pub fn corner(&self) -> (i64, i64) {
        let size = LEVEL_SIZE[self.level()];
        let columns = (360.0 / size) as u32;
        let id = self.key >> 3;
        let lon = -180.0 + f64::from(id % columns) * size;
        let lat = -90.0 + f64::from(id / columns) * size;
        ((lon * 1e7).round() as i64, (lat * 1e7).round() as i64)
    }
    pub fn node(&self, i: usize) -> [u64; 4] {
        let p = HEADER + i * 32;
        std::array::from_fn(|k| u64_at(self.data, p + 8 * k))
    }
    pub fn transition(&self, i: usize) -> u64 {
        u64_at(self.data, HEADER + self.nodes * 32 + i * 8) & ((1 << 46) - 1)
    }
    pub fn edge(&self, i: usize) -> [u64; 6] {
        let p = HEADER + self.nodes * 32 + self.transitions * 8 + i * 48;
        std::array::from_fn(|k| u64_at(self.data, p + 8 * k))
    }
    /// The id of the node a road starts at.
    fn start(&self, road: usize) -> u64 {
        let (mut low, mut high) = (0, self.nodes);
        while high - low > 1 {
            let middle = (low + high) / 2;
            let before = bits(self.node(middle)[1], 0, 21) as usize <= road;
            *(if before { &mut low } else { &mut high }) = middle;
        }
        u64::from(self.key) | (low as u64) << 25
    }
    /// Position of a node in 1e-7 degrees.
    pub fn position(&self, n: &[u64; 4]) -> (i32, i32) {
        let (lon, lat) = self.corner();
        let la = bits(n[0], 0, 22) * 10 + bits(n[0], 22, 4);
        let lo = bits(n[0], 26, 22) * 10 + bits(n[0], 48, 4);
        ((lon + lo as i64) as i32, (lat + la as i64) as i32)
    }
    pub fn info(&self, offset: usize) -> EdgeInfo<'a> {
        let p = self.edge_info + offset;
        let (w0, w1, w2) = (u32_at(self.data, p), u32_at(self.data, p + 4), u32_at(self.data, p + 8));
        let names = (w2 & 0xf) as usize;
        let shape = ((w2 >> 4) & 0xffff) as usize;
        let ext = ((w2 >> 28) & 3) as usize;
        let at = p + 12 + names * 4;
        let mut way = u64::from(w0) | u64::from(w1 >> 24) << 32 | u64::from((w2 >> 20) & 0xff) << 40;
        for k in 0..ext {
            way |= u64::from(self.data[at + shape + k]) << (48 + 8 * k);
        }
        EdgeInfo {
            way,
            bike_network: (w1 >> 12) & 0xf,
            speed_limit: (w1 >> 16) & 0xff,
            names: (0..names).map(|k| u32_at(self.data, p + 12 + 4 * k)).collect(),
            shape: &self.data[at..at + shape],
        }
    }
    /// Country and state: the 16 bytes of the record without the places of their names, and the names.
    pub fn admin(&self, i: usize) -> Vec<u8> {
        let counts = u64_at(self.data, 72);
        let (access, signs) = (bits(counts, 0, 24), bits(u64_at(self.data, 64), 24, 24));
        let lanes = u64::from(u32_at(self.data, 52) & 0x1f_ffff);
        let ext = self.data[7] >> 7;
        let at = HEADER + self.nodes * 32 + self.transitions * 8 + self.edges * (48 + 8 * ext as usize);
        let p = at + access as usize * 16 + (signs + lanes) as usize * 8 + i * 16;
        let mut out = self.data[p + 8..p + 16].to_vec();
        for k in 0..2 {
            out.extend_from_slice(self.name(u32_at(self.data, p + 4 * k)));
            out.push(0);
        }
        out
    }
    /// The tile's turn restrictions over several roads.
    pub fn restrictions(&self) -> Vec<Path> {
        let (mut p, end) = (u32_at(self.data, 96) as usize, u32_at(self.data, 100) as usize);
        let mut out = Vec::new();
        while p < end {
            let mut w: [u64; 3] = std::array::from_fn(|k| u64_at(self.data, p + 8 * k));
            if bits(w[0], 46, 1) == 0 {
                // holds at all times: Valhalla never sets the days and minutes then, and what was in its memory
                // is in the file (`ComplexRestriction`'s constructor)
                w[0] &= (1 << 46) - 1;
                w[1] &= (1 << 46) - 1;
                w[2] &= ((1 << 21) - 1) | (0x7f << 40);
            }
            let vias = bits(w[2], 16, 5) as usize;
            let id = |v: u64| v & ((1 << 46) - 1);
            let mut roads = vec![id(w[0])];
            // the last one comes first
            roads.extend((0..vias).rev().map(|k| id(u64_at(self.data, p + 24 + 8 * k))));
            roads.push(id(w[1]));
            out.push((w, roads));
            p += 24 + 8 * vias;
        }
        out
    }
    /// Where signs, turn lanes and limits begin, and how many there are.
    fn lists(&self) -> [(usize, usize); 3] {
        let counts = u64_at(self.data, 72);
        let ext = (self.data[7] >> 7) as usize;
        let limits = HEADER + self.nodes * 32 + self.transitions * 8 + self.edges * (48 + 8 * ext);
        let access = bits(counts, 0, 24) as usize;
        let signs = bits(u64_at(self.data, 64), 24, 24) as usize;
        let lanes = (u32_at(self.data, 52) & 0x1f_ffff) as usize;
        let at = limits + access * 16;
        [(at, signs), (at + signs * 8, lanes), (limits, access)]
    }
    /// Signs: (whether it is a node's; number of the edge or node; kind and flags; text).
    pub fn signs(&self) -> impl Iterator<Item = (bool, u32, u16, &'a [u8])> {
        let ((at, n), t) = (self.lists()[0], *self);
        (0..n).map(move |i| {
            let (a, b) = (u32_at(t.data, at + i * 8), u32_at(t.data, at + i * 8 + 4));
            // names of a junction and a toll booth, and how to say them (`GraphTile::GetSigns`)
            let node = matches!((bits(a.into(), 22, 8), a >> 30 & 1), (6 | 9, _) | (255, 1));
            (node, a & 0x3f_ffff, (a >> 22) as u16, t.text_at(b as usize, a >> 31 == 1))
        })
    }
    pub fn lanes(&self) -> impl Iterator<Item = (u32, &'a [u8])> {
        let ((at, n), t) = (self.lists()[1], *self);
        (0..n).map(move |i| {
            let (a, b) = (u32_at(t.data, at + i * 8), u32_at(t.data, at + i * 8 + 4));
            (a & 0x3f_ffff, t.text_at(b as usize, false))
        })
    }
    /// Limits for vehicles: (edge; type, vehicles, flag; value).
    pub fn limits(&self) -> impl Iterator<Item = (u32, u32, u64)> {
        let ((at, n), t) = (self.lists()[2], *self);
        (0..n).map(move |i| {
            let a = u64_at(t.data, at + i * 16);
            (bits(a, 0, 22) as u32, bits(a, 22, 42) as u32, u64_at(t.data, at + i * 16 + 8))
        })
    }
    /// A text, or the bytes of a tagged one.
    pub fn text_at(&self, offset: usize, tagged: bool) -> &'a [u8] {
        let t = &self.data[self.text + offset..];
        let zero = |from: usize| from + t[from..].iter().position(|&c| c == 0).unwrap();
        let end = match t[0] {
            2 if tagged => {
                let mut p = 1;
                while t[p] != 0 {
                    p += 3 + t[p + 1] as usize;
                }
                p
            }
            6 if tagged => zero(10),
            7 if tagged => 9,
            8 | 9 if tagged => {
                let (mut p, mut v, mut shift) = (1, 0usize, 0);
                loop {
                    v |= (t[p] as usize & 127) << shift;
                    shift += 7;
                    p += 1;
                    if t[p - 1] < 128 {
                        break;
                    }
                }
                p + (v >> 1)
            }
            _ => zero(0),
        };
        &t[..end]
    }
    pub fn name(&self, name_info: u32) -> &'a [u8] {
        let p = self.text + (name_info & 0xff_ffff) as usize;
        let n = self.data[p..].iter().position(|&c| c == 0).unwrap();
        &self.data[p..p + n]
    }
}

pub struct EdgeInfo<'a> {
    pub way: u64,
    pub bike_network: u32,
    pub speed_limit: u32,
    pub names: Vec<u32>,
    pub shape: &'a [u8],
}

/// Valhalla's shape: varints of zigzag differences, latitude first, in 1e-6 degrees. Gives (lon, lat).
pub fn decode_shape(mut s: &[u8]) -> Vec<(i32, i32)> {
    let mut out = Vec::with_capacity(s.len() / 4);
    let (mut lat, mut lon) = (0i32, 0i32);
    let varint = |s: &mut &[u8]| {
        let (mut v, mut shift) = (0u32, 0);
        loop {
            let b = s[0];
            *s = &s[1..];
            v |= u32::from(b & 0x7f) << shift;
            shift += 7;
            if b < 0x80 {
                return ((v >> 1) as i32) ^ -((v & 1) as i32);
            }
        }
    };
    while !s.is_empty() {
        lat = lat.wrapping_add(varint(&mut s));
        lon = lon.wrapping_add(varint(&mut s));
        out.push((lon, lat));
    }
    out
}

/// A turn restriction over several roads: Valhalla's three words and the ids of the roads.
pub type Path = ([u64; 3], Vec<u64>);

type Paths = (Vec<Path>, HashMap<u32, Vec<u32>>);

pub struct Archive<'a> {
    pub tiles: HashMap<u32, Tile<'a>>,
    /// The turn restrictions over several roads, and which of them have a road in a tile.
    paths: OnceLock<Paths>,
}

impl<'a> Archive<'a> {
    /// All `.gph` files of a tar that is in memory (or mapped).
    pub fn new(tar: &'a [u8]) -> Self {
        let mut tiles = HashMap::new();
        let mut p = 0;
        while p + 512 <= tar.len() {
            let name = &tar[p..p + 100];
            if name[0] == 0 {
                break;
            }
            let end = name.iter().position(|&c| c == 0).unwrap_or(100);
            let field = &tar[p + 124..p + 136];
            let size = if field[0] & 0x80 != 0 {
                field[4..].iter().fold(0usize, |a, &b| a << 8 | b as usize)
            } else {
                field
                    .iter()
                    .filter(|c| (b'0'..=b'7').contains(c))
                    .fold(0usize, |a, &c| a * 8 + (c - b'0') as usize)
            };
            if name[..end].ends_with(b".gph") {
                let t = Tile::new(&tar[p + 512..p + 512 + size]);
                tiles.insert(t.key, t);
            }
            p += 512 + size.div_ceil(512) * 512;
        }
        Archive { tiles, paths: OnceLock::new() }
    }

    /// The turn restrictions over several roads that have a road in one of these tiles.
    pub fn paths(&self, tiles: &[u32]) -> Vec<&Path> {
        let (all, by_tile) = self.paths.get_or_init(|| {
            let mut all: Vec<Path> = self.tiles.values().flat_map(|t| t.restrictions()).collect();
            all.sort_unstable();
            all.dedup();
            let mut by_tile: HashMap<u32, Vec<u32>> = HashMap::new();
            for (k, path) in (0..).zip(&all) {
                let mut tiles: Vec<u32> = path.1.iter().map(|&id| tile_of(id)).collect();
                tiles.sort_unstable();
                tiles.dedup();
                tiles.into_iter().for_each(|t| by_tile.entry(t).or_default().push(k));
            }
            (all, by_tile)
        });
        let mut found: Vec<u32> = tiles.iter().filter_map(|t| by_tile.get(t)).flatten().copied().collect();
        found.sort_unstable();
        found.dedup();
        found.into_iter().map(|k| &all[k as usize]).collect()
    }

    /// The levels above and below a node.
    fn elsewhere(&self, t: &Tile, w: &[u64; 4]) -> impl Iterator<Item = u64> {
        let first = bits(w[2], 0, 21) as usize;
        let t = *t;
        (first..first + bits(w[2], 21, 3) as usize)
            .map(move |k| t.transition(k))
            .filter(|&id| self.tiles.contains_key(&tile_of(id)))
    }

    /// A tile's junctions: number, record and position. Valhalla repeats a junction on each level that has roads
    /// there; it belongs to the lowest one.
    pub fn junctions(&self, t: &Tile<'a>) -> impl Iterator<Item = (u32, [u64; 4], (i32, i32))> {
        let t = *t;
        (0..t.nodes)
            .map(move |i| (i as u32, t.node(i)))
            .filter(move |(_, w)| self.elsewhere(&t, w).all(|id| id & 7 < u64::from(t.key & 7)))
            .map(move |(i, w)| (i, w, t.position(&w)))
    }

    /// All ids of a junction, the lowest level first. `None` outside the archive.
    pub fn members(&self, id: u64) -> Option<Vec<u64>> {
        let t = self.tiles.get(&tile_of(id))?;
        let mut all = vec![id];
        all.extend(self.elsewhere(t, &t.node(index_of(id))));
        all.sort_unstable_by_key(|id| std::cmp::Reverse(id & 7));
        Some(all)
    }

    /// The roads at a node on its level, shortcuts too: number and record.
    fn roads(&self, id: u64) -> impl Iterator<Item = (usize, [u64; 6])> {
        let t = self.tiles[&tile_of(id)];
        let w = t.node(index_of(id))[1];
        let first = bits(w, 0, 21) as usize;
        (first..first + bits(w, 21, 7) as usize).map(move |e| (e, t.edge(e)))
    }
}

/// The junctions of a graph while it is read.
#[derive(Default)]
struct Junctions {
    nodes: Vec<Node>,
    /// All ids of each.
    members: Vec<Vec<u64>>,
    index: HashMap<u64, u32>,
    /// Levels of a junction at another place.
    lonely: usize,
}

impl Junctions {
    /// Adds a junction by one of its ids, if the archive has it and it isn't there yet.
    fn add(&mut self, a: &Archive, id: u64) {
        if self.index.contains_key(&id) {
            return;
        }
        let Some(ids) = a.members(id) else { return };
        let record = |id: u64| {
            let t = &a.tiles[&tile_of(id)];
            let w = t.node(index_of(id));
            (w, t.position(&w))
        };
        let (w, (lon, lat)) = record(ids[0]);
        self.lonely += ids.iter().filter(|&&id| record(id).1 != (lon, lat)).count();
        self.index.extend(ids.iter().map(|&id| (id, self.nodes.len() as u32)));
        let (tile, index) = (tile_of(ids[0]), index_of(ids[0]) as u32);
        self.nodes.push(Node { lon, lat, w, tile, index, first: 0, count: 0 });
        self.members.push(ids);
    }
}

#[derive(Clone, Copy)]
pub struct Node {
    /// 1e-7 degrees
    pub lon: i32,
    pub lat: i32,
    pub w: [u64; 4],
    pub tile: u32,
    /// Its number in the tile.
    pub index: u32,
    pub first: u32,
    pub count: u32,
}

#[derive(Clone, Copy)]
pub struct Edge {
    pub w: [u64; 6],
    /// Index of the end node, `NONE` outside the part that was read.
    pub to: u32,
    /// Index of the same road in the other direction, `NONE` with `to`.
    pub opposite: u32,
    pub tile: u32,
    /// Its number in the tile.
    pub index: u32,
}

pub struct Graph {
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    /// The junctions from here on are only there because roads lead to them ([`Graph::area`]).
    pub own: usize,
    pub shortcuts: usize,
    /// Checks of what we assume about Valhalla's graph: how often each did not hold.
    pub oddities: Vec<(&'static str, usize)>,
}

impl Graph {
    /// The nodes inside a box (west, south, east, north in degrees) and their edges.
    pub fn read(a: &Archive, bbox: [f64; 4]) -> Graph {
        let b = bbox.map(|d| (d * 1e7) as i64);
        let inside =
            |p: (i32, i32)| (b[0]..b[2]).contains(&i64::from(p.0)) && (b[1]..b[3]).contains(&i64::from(p.1));
        let mut keys: Vec<u32> = a
            .tiles
            .values()
            .filter(|t| {
                let (lon, lat) = t.corner();
                let s = (LEVEL_SIZE[t.level()] * 1e7) as i64;
                lon < b[2] && lon + s > b[0] && lat < b[3] && lat + s > b[1]
            })
            .map(|t| t.key)
            .collect();
        // local roads first: a node's own number is that of its lowest level
        keys.sort_by_key(|k| (std::cmp::Reverse(k & 7), k >> 3));
        Self::build(a, &keys, inside, false)
    }

    /// The junctions of these tiles that are inside an area, and all their roads, with the junctions that these
    /// lead to: what an area's cells need, whatever is next to it.
    pub fn area(a: &Archive, tiles: &[u32], inside: impl Fn((i32, i32)) -> bool) -> Graph {
        let mut keys = tiles.to_vec();
        keys.sort_by_key(|k| (std::cmp::Reverse(k & 7), k >> 3));
        Self::build(a, &keys, inside, true)
    }

    fn build(a: &Archive, keys: &[u32], inside: impl Fn((i32, i32)) -> bool, beyond: bool) -> Graph {
        let (mut slots_odd, mut no_opposite, mut opp_slot, mut lone_loops) = (0, 0, 0, 0);
        let mut found = Junctions::default();
        for &k in keys {
            for (i, _, _) in a.junctions(&a.tiles[&k]).filter(|x| inside(x.2)) {
                found.add(a, u64::from(k) | u64::from(i) << 25);
            }
        }
        let own = found.nodes.len();
        if beyond {
            let ends: Vec<u64> = found
                .members
                .iter()
                .flatten()
                .flat_map(|&id| a.roads(id))
                .filter(|e| bits(e.1[5], 60, 1) == 0)
                .map(|e| e.1[0])
                .collect();
            ends.into_iter().for_each(|w| found.add(a, bits(w, 0, 46)));
            for path in a.paths(keys) {
                for &road in &path.1 {
                    let Some(t) = a.tiles.get(&tile_of(road)) else { continue };
                    found.add(a, t.start(index_of(road)));
                    found.add(a, bits(t.edge(index_of(road))[0], 0, 46));
                }
            }
        }
        let Junctions { index, members, mut nodes, lonely } = found;
        let mut edges: Vec<Edge> = Vec::new();
        let mut shortcuts = 0;
        for (n, ids) in members.iter().enumerate() {
            let first = edges.len();
            for &id in ids {
                for (e, w) in a.roads(id) {
                    if bits(w[5], 60, 1) == 1 {
                        shortcuts += usize::from(n < own);
                        continue;
                    }
                    let to = index.get(&bits(w[0], 0, 46)).copied().unwrap_or(NONE);
                    edges.push(Edge { w, to, opposite: NONE, tile: tile_of(id), index: e as u32 });
                }
            }
            edges[first..].sort_by_key(|e| bits(e.w[5], 32, 7));
            for (slot, e) in edges[first..].iter().enumerate() {
                slots_odd += usize::from(bits(e.w[5], 32, 7) as usize != slot);
            }
            nodes[n].first = first as u32;
            nodes[n].count = (edges.len() - first) as u32;
        }
        // The other direction: at the slot the edge names, or (loops, twin roads) the one that fits.
        // In the same order whatever was read, so that both sides of an area's edge decide alike.
        let mut order: Vec<usize> = (0..nodes.len()).collect();
        order[..].sort_by_key(|&n| (std::cmp::Reverse(nodes[n].tile & 7), nodes[n].tile, nodes[n].index));
        for n in order {
            for e in nodes[n].first..nodes[n].first + nodes[n].count {
                let edge = edges[e as usize];
                if edge.to == NONE || edge.opposite != NONE {
                    continue;
                }
                let v = &nodes[edge.to as usize];
                let info = |x: &Edge| (x.tile, bits(x.w[1], 0, 25));
                let fits = |o: u32| {
                    let x = &edges[o as usize];
                    o != e
                        && x.opposite == NONE
                        && x.to == n as u32
                        && length(&x.w) == length(&edge.w)
                        && forward(&x.w) != forward(&edge.w)
                };
                let named = v.first + bits(edge.w[5], 39, 7) as u32;
                let all = || v.first..v.first + v.count;
                let twin = all().find(|&o| fits(o) && info(&edges[o as usize]) == info(&edge));
                let found = twin
                    .or((all().contains(&named) && fits(named)).then_some(named))
                    .or_else(|| all().find(|&o| fits(o)));
                match found {
                    Some(o) => {
                        opp_slot += usize::from(o != named);
                        edges[e as usize].opposite = o;
                        edges[o as usize].opposite = e;
                    }
                    // a loop with a single record is its own other direction
                    None if edge.to == n as u32 => {
                        lone_loops += 1;
                        edges[e as usize].opposite = e;
                    }
                    None => no_opposite += 1,
                }
            }
        }
        Graph {
            nodes,
            edges,
            own,
            shortcuts,
            oddities: vec![
                ("levels of a node at different places", lonely),
                ("edge not at its local index", slots_odd),
                ("opposite not at its local index", opp_slot),
                ("no opposite edge", no_opposite),
                ("loop with a single record", lone_loops),
            ],
        }
    }
    /// The roads that start at the graph's own junctions.
    pub fn own_edges(&self) -> &[Edge] {
        let end = self.nodes.get(self.own).map_or(self.edges.len(), |n| n.first as usize);
        &self.edges[..end]
    }
    pub fn out(&self, n: usize) -> &[Edge] {
        let n = &self.nodes[n];
        &self.edges[n.first as usize..(n.first + n.count) as usize]
    }
}

pub fn length(w: &[u64; 6]) -> u64 {
    bits(w[4], 32, 24)
}
pub fn forward(w: &[u64; 6]) -> u64 {
    bits(w[0], 61, 1)
}
