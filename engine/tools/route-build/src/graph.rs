//! Writes the pack `graph` from blocks, wherever they come from.

use crate::packs::{entry, keyed, open};
use graph_pack::pack::{self, Cell, Trained};
use owm_graph::block::{self, BORDER, Block, CONTEXTS, Dictionary};
use owm_graph::rans::Counter;
use owm_graph::shapes::{self, Point, Shapes};
use owm_route::files::Places;
use owm_route::snap::{cell_of, small_cell};
use owm_store::cell::Key;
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

/// The small map cells a block's roads pass through.
pub fn add_cells(number: u32, b: &Block, s: &Shapes, crossings: &Crossings, to: &mut Cells) {
    let far = |e: usize| {
        let to = b.edges[e].to;
        if to & BORDER == 0 {
            return Some(s.positions[to as usize]);
        }
        let x = b.border[(to & !BORDER) as usize];
        crossings.0.get(&(x.cell, b.key, x.rank)).copied()
    };
    for (cell, roads) in cells_of(b, s, far) {
        let (key, which) = cell_of(cell);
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
/// `release`: letters, digits, dots and dashes. `bbox`: for the manifest.
pub fn write(g: &Source, folder: &str, release: &str, bbox: &str) {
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
    let mut small = Cells::new();
    let cells = keys.iter().enumerate().map(|(b, &key)| {
        let mut x = (g.block)(b);
        let mut s = (g.shapes)(b, &x);
        add_cells(b as u32, &x, &s, &crossings, &mut small);
        let guide = (g.guide)(b, &x);
        let shapes = shapes::encode(&x, &t.shapes, &mut s).map_err(std::io::Error::other)?;
        let roads = block::encode(g.d, &t.roads, &mut x).map_err(std::io::Error::other)?;
        Ok(Cell { key, roads, shapes, guide })
    });
    let mut p = open(&format!("{folder}/graph.pack"));
    pack::write(&mut p, g.d, &t, release, cells, [Cursor::default(), Cursor::<Vec<u8>>::default()]).unwrap();
    let places = small.iter().map(|(&key, cells)| {
        let only = |roads: &Vec<(u32, u32)>| roads.iter().map(|r| r.0).collect::<BTreeSet<u32>>();
        let blocks: Vec<u32> = cells.values().flat_map(only).collect::<BTreeSet<_>>().into_iter().collect();
        let place = |b: u32| blocks.binary_search(&b).unwrap() as u32;
        let of = |k| cells.get(&k).map(|r| only(r).into_iter().map(place).collect()).unwrap_or_default();
        let cells = (0..256).map(of).collect();
        let blocks = blocks.iter().map(|&b| keys[b as usize]).collect();
        (key, Places { blocks, cells }.to_bytes())
    });
    keyed(&mut p, "places", places);
    let built = p.finish().unwrap();
    let manifest = format!("{{\"release\":\"{release}\",\"box\":[{bbox}],{}}}\n", entry("graph", &built));
    std::fs::write(format!("{folder}/manifest.json"), manifest).unwrap();
}
