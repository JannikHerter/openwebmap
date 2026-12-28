//! Writes the pack `graph` from blocks, or from a pack of `graph-pack`.

use crate::packs::{Files, Pack, close, describe, entry, keyed, open};
use graph_pack::pack::{self, Cell, Trained};
use owm_graph::block::{self, BORDER, Block, CONTEXTS, Dictionary};
use owm_graph::rans::Counter;
use owm_graph::shapes::{self, Point, Shapes};
use owm_route::files::Places;
use owm_route::snap::{cell_of, small_cell};
use owm_store::cell::Key;
use owm_store::retry;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::Cursor;

/// A graph as blocks, each made when it is asked for.
pub struct Source<'a> {
    pub d: &'a Dictionary,
    pub count: usize,
    /// By ascending keys.
    pub block: &'a dyn Fn(usize) -> Block,
    pub shapes: &'a dyn Fn(usize, &Block) -> Shapes,
    /// [`owm_graph::guide::Guide::to_bytes`]
    pub guide: &'a dyn Fn(usize, &Block) -> Vec<u8>,
}

/// By map cell and small cell: block (its place among all) and road.
pub type Cells = BTreeMap<u64, BTreeMap<usize, Vec<(u32, u32)>>>;

/// Where the roads between two blocks begin: by the block they begin in, the other one and their rank.
#[derive(Default)]
pub struct Crossings(HashMap<(Key, Key, u32), Point>);

impl Crossings {
    pub fn add(&mut self, b: &Block, positions: &[Point]) {
        for x in &b.border {
            let n = b.nodes.partition_point(|n| n.first <= x.edge) - 1;
            self.0.insert((b.key, x.cell, x.rank), positions[n]);
        }
    }
}

/// The small map cells a block's roads pass through: the map cell, which one in it, and the roads.
fn small_cells(
    b: &Block,
    s: &Shapes,
    crossings: &Crossings,
) -> impl Iterator<Item = (u64, usize, Vec<u32>)> + use<> {
    let far = |e: usize| {
        let to = b.edges[e].to;
        if to & BORDER == 0 {
            return Some(s.positions[to as usize]);
        }
        let x = b.border[(to & !BORDER) as usize];
        crossings.0.get(&(x.cell, b.key, x.rank)).copied()
    };
    cells_of(b, s, far).into_iter().map(|(cell, roads)| {
        let (key, which) = cell_of(cell);
        (key, which, roads)
    })
}

/// Adds the roads of a block to the small map cells they pass through.
pub fn add_cells(number: u32, b: &Block, s: &Shapes, crossings: &Crossings, to: &mut Cells) {
    for (key, which, roads) in small_cells(b, s, crossings) {
        let cell = to.entry(key).or_default().entry(which).or_default();
        cell.extend(roads.into_iter().map(|e| (number, e)));
    }
}

/// Which small map cells a block's roads pass through: only the roads whose shape it keeps.
fn cells_of(
    b: &Block,
    s: &Shapes,
    far: impl Fn(usize) -> Option<(i32, i32)>,
) -> BTreeMap<(u32, u32), Vec<u32>> {
    let mut out: BTreeMap<_, Vec<u32>> = BTreeMap::new();
    for (n, node) in b.nodes.iter().enumerate() {
        for e in node.first as usize..(node.first + node.count) as usize {
            if !Shapes::keeps(b, e) {
                continue;
            }
            let mut line = vec![s.positions[n]];
            line.extend(s.line(b, e).unwrap());
            line.extend(far(e));
            let mut cells = BTreeSet::from([small_cell(line[0])]);
            for w in line.windows(2) {
                let (p, q) = (small_cell(w[0]), small_cell(w[1]));
                cells.insert(q);
                let steps = 8 * p.0.abs_diff(q.0).max(p.1.abs_diff(q.1)) as i64;
                for i in 1..steps {
                    let at =
                        |a: i32, b: i32| (i64::from(a) + (i64::from(b) - i64::from(a)) * i / steps) as i32;
                    cells.insert(small_cell((at(w[0].0, w[1].0), at(w[0].1, w[1].1))));
                }
            }
            cells.into_iter().for_each(|c| out.entry(c).or_default().push(e as u32));
        }
    }
    out
}

/// Writes `graph.pack` in the format of `graph-pack`, with the section `places`, and the manifest.
/// `release`: letters, digits, dots and dashes. `notes`: more fields for the manifest.
pub fn write(g: &Source, folder: &str, release: &str, notes: &str) {
    let mut counters = [Counter::new(CONTEXTS), Counter::new(shapes::CONTEXTS)];
    g.d.count(&mut counters[0]);
    let mut crossings = Crossings::default();
    let mut keys = Vec::new();
    for b in 0..g.count {
        let mut x = (g.block)(b);
        let mut s = (g.shapes)(b, &x);
        block::count(g.d, &mut x, &mut counters[0]).unwrap();
        shapes::count(&x, &mut s, &mut counters[1]).unwrap();
        crossings.add(&x, &s.positions);
        keys.push(x.key);
    }
    let t = Trained::from(counters);
    let mut places = Nearby::default();
    let cells = keys.iter().enumerate().map(|(b, &key)| {
        let mut x = (g.block)(b);
        let mut s = (g.shapes)(b, &x);
        places.add(b as u32, &x, &s, &crossings);
        let guide = (g.guide)(b, &x);
        let shapes = shapes::encode(&x, &t.shapes, &mut s).map_err(std::io::Error::other)?;
        let roads = block::encode(g.d, &t.roads, &mut x).map_err(std::io::Error::other)?;
        Ok(Cell { key, roads, shapes, guide })
    });
    let mut p = open(&format!("{folder}/graph.pack"));
    pack::write(&mut p, g.d, &t, release, cells, [Cursor::default(), Cursor::<Vec<u8>>::default()]).unwrap();
    places.finish(p, &keys, folder, release, notes);
}

/// The same from a finished pack of `graph-pack`: only what it doesn't have is worked out.
pub fn copy(pack: &str, folder: &str, notes: &str) {
    let to = format!("{folder}/graph.pack");
    let same = std::fs::canonicalize(&to).is_ok_and(|to| to == std::fs::canonicalize(pack).unwrap());
    if same {
        // for another vehicle
        assert!(!notes.contains("\"tiles\""), "--tiles is for a new folder: this one has its manifest");
        return;
    }
    let mut files = Files::graph(pack);
    let mut p = open(&to);
    let data = files.data.clone();
    let root = files.ask(&mut retry(move |s| s.root(data.graph.0[0]))).unwrap().0;
    for part in root.sections.iter().filter(|s| s.name != "places") {
        let (data, name) = (files.data.clone(), part.name.clone());
        let keys = files.ask(&mut retry(move |s| s.keys(&data.graph, &name))).unwrap().0;
        p.section(&part.name, part.version, part.kind, part.codec);
        p.meta(part.meta.clone());
        for key in keys {
            let (data, name) = (files.data.clone(), part.name.clone());
            let block = files.ask(&mut retry(move |s| s.block(&data.graph, &name, key))).unwrap().0;
            p.block(key, &block.unwrap()).unwrap();
        }
    }
    let keys = files.keys();
    let mut block = |key| {
        let data = files.data.clone();
        files.ask(&mut retry(move |s| Ok((data.block(s, key)?, data.shapes(s, key)?)))).unwrap().0
    };
    let mut crossings = Crossings::default();
    for &key in &keys {
        let (b, s) = block(key);
        crossings.add(&b, &s.positions);
    }
    let mut places = Nearby::default();
    for (n, &key) in (0..).zip(&keys) {
        let (b, s) = block(key);
        places.add(n, &b, &s, &crossings);
    }
    let data = files.data.clone();
    let release = files.ask(&mut retry(move |s| data.release(s))).unwrap().0;
    places.finish(p, &keys, folder, &release, notes);
}

/// By map cell and small cell the blocks whose roads pass through (their places among all).
#[derive(Default)]
struct Nearby(BTreeMap<u64, BTreeMap<usize, Vec<u32>>>);

impl Nearby {
    fn add(&mut self, number: u32, b: &Block, s: &Shapes, crossings: &Crossings) {
        for (key, which, _) in small_cells(b, s, crossings) {
            self.0.entry(key).or_default().entry(which).or_default().push(number);
        }
    }

    /// Writes the section `places`, the last one of the pack, and the manifest.
    fn finish(self, mut p: Pack, keys: &[Key], folder: &str, release: &str, notes: &str) {
        let places = self.0.into_iter().map(|(key, cells)| {
            let blocks: BTreeSet<u32> = cells.values().flatten().copied().collect();
            let blocks: Vec<u32> = blocks.into_iter().collect();
            let place = |b: &u32| blocks.binary_search(b).unwrap() as u32;
            let of = |k| cells.get(&k).map(|r| r.iter().map(place).collect()).unwrap_or_default();
            let cells = (0..256).map(of).collect();
            let blocks = blocks.iter().map(|&b| keys[b as usize]).collect();
            (key, Places { blocks, cells }.to_bytes())
        });
        keyed(&mut p, "places", places);
        let built = close(p, &format!("{folder}/graph.pack"));
        describe(folder, &format!("{{\"release\":\"{release}\",{notes},{}}}\n", entry("graph", &built)));
    }
}
