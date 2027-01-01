//! Writes the blocks as sections of a pack, and reads them back for a search.
//!
//! - `shared`: 0 the dictionary and the tables of `roads`, 1 the tables of `shapes`
//! - `roads`, `shapes`, `guide`: by the key of the cell ([`owm_store::cell`])

<<<<<<< HEAD
use crate::convert::{Converter, More};
=======
use crate::convert::{Converter, More, Moved};
>>>>>>> t3/search-small-tables
use crate::valhalla::Archive;
use owm_graph::VERSION;
use owm_graph::block::{self, Block, CONTEXTS, Dictionary};
use owm_graph::guide::Guide;
use owm_graph::rans::{Counter, Tables};
use owm_graph::search::Blocks;
use owm_graph::shapes::{self, Shapes};
use owm_store::cell::Key;
use owm_store::{Codec, Dataset, Kind, PackWriter, Stop};
use std::cell::RefCell;
use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::rc::Rc;

/// One cell as it is stored, the guide not deflated yet.
pub struct Cell {
    pub key: Key,
    pub roads: Vec<u8>,
    pub shapes: Vec<u8>,
    pub guide: Vec<u8>,
}

pub struct Trained {
    /// What the tables were made from; empty if they are another pack's.
    pub counters: [Counter; 2],
    pub roads: Tables,
    pub shapes: Tables,
}

impl From<[Counter; 2]> for Trained {
    fn from(counters: [Counter; 2]) -> Self {
        Trained { roads: Tables::train(&counters[0]), shapes: Tables::train(&counters[1]), counters }
    }
}

/// How often each value occurs in all blocks, without the dictionary.
pub fn count(a: &Archive, c: &Converter) -> [Counter; 2] {
    let mut counters = [Counter::new(CONTEXTS), Counter::new(shapes::CONTEXTS)];
    for b in 0..c.blocks() {
        let mut x = c.block(b);
        block::count(&c.d, &mut x, &mut counters[0]).unwrap();
<<<<<<< HEAD
        shapes::count(&x, &mut c.shapes(a, b, &x, &mut 0), &mut counters[1]).unwrap();
=======
        shapes::count(&x, &mut c.shapes(a, b, &x, &mut Moved::default()), &mut counters[1]).unwrap();
>>>>>>> t3/search-small-tables
    }
    counters
}

/// Tables for all blocks and the dictionary.
pub fn train(a: &Archive, c: &Converter) -> Trained {
    let mut counters = count(a, c);
    c.d.count(&mut counters[0]);
    counters.into()
}

/// The cells of a graph, or of a part of one.
pub fn cells<'x>(
    a: &'x Archive,
    c: &'x Converter,
    more: &'x More,
    t: &'x Trained,
) -> impl Iterator<Item = io::Result<Cell>> + 'x {
    (0..c.blocks()).map(move |b| {
        let mut x = c.block(b);
<<<<<<< HEAD
        let mut s = c.shapes(a, b, &x, &mut 0);
=======
        let mut s = c.shapes(a, b, &x, &mut Moved::default());
>>>>>>> t3/search-small-tables
        let guide = c.guide(a, more, b, &x).to_bytes();
        let shapes = shapes::encode(&x, &t.shapes, &mut s).map_err(io::Error::other)?;
        let roads = block::encode(&c.d, &t.roads, &mut x).map_err(io::Error::other)?;
        Ok(Cell { key: c.key(b), roads, shapes, guide })
    })
}

/// Adds the graph's sections to a pack, from cells with ascending keys. `release`: a name for them, kept with the
/// section `shared`. `spill`: two empty files (or `Cursor`s) for what has to wait until the roads are written.
pub fn write<W: io::Write, S: io::Read + io::Write + io::Seek>(
    p: &mut PackWriter<W>,
    d: &Dictionary,
    t: &Trained,
    release: &str,
    cells: impl Iterator<Item = io::Result<Cell>>,
    spill: [S; 2],
) -> io::Result<()> {
    p.section("shared", VERSION, Kind::Dense, Codec::Deflate);
    p.meta(release.as_bytes().to_vec());
    p.block(0, &block::shared_to_bytes(d, &t.roads))?;
    p.block(1, &t.shapes.to_bytes())?;
    p.section("roads", VERSION, Kind::Keyed, Codec::Raw);
    let mut waiting = spill.map(|s| (io::BufWriter::with_capacity(1 << 20, s), Vec::new()));
    for cell in cells {
        let cell = cell?;
        p.block(cell.key, &cell.roads)?;
        for ((file, blocks), bytes) in waiting.iter_mut().zip([cell.shapes, cell.guide]) {
            file.write_all(&bytes)?;
            blocks.push((cell.key, bytes.len()));
        }
    }
    for ((file, blocks), (name, codec)) in
        waiting.into_iter().zip([("shapes", Codec::Raw), ("guide", Codec::Deflate)])
    {
        let mut file = file.into_inner().map_err(|e| e.into_error())?;
        file.rewind()?;
        let mut file = io::BufReader::with_capacity(1 << 20, file);
        p.section(name, VERSION, Kind::Keyed, codec);
        for (key, len) in blocks {
            let mut bytes = vec![0; len];
            file.read_exact(&mut bytes)?;
            p.block(key, &bytes)?;
        }
    }
    Ok(())
}

/// What a check has seen.
#[derive(Clone, Copy, Default, Debug)]
pub struct Checked {
    pub odd_turns: usize,
<<<<<<< HEAD
    /// Roads whose shape doesn't end at their junctions.
    pub odd_shapes: usize,
=======
    pub moved: Moved,
>>>>>>> t3/search-small-tables
    pub points: usize,
    /// Roads that lead to no block.
    pub nowhere: usize,
    /// Bytes: a block unpacked, its guide, the guide's text.
    pub memory: usize,
    pub guide: usize,
    pub text: usize,
    pub ways: usize,
<<<<<<< HEAD
    /// Signs, lanes, limits
=======
    /// Signs, lanes
>>>>>>> t3/search-small-tables
    pub things: usize,
}

impl std::ops::AddAssign for Checked {
    fn add_assign(&mut self, x: Self) {
        self.odd_turns += x.odd_turns;
<<<<<<< HEAD
        self.odd_shapes += x.odd_shapes;
=======
        self.moved.ends += x.moved.ends;
        self.moved.furthest = self.moved.furthest.max(x.moved.furthest);
>>>>>>> t3/search-small-tables
        self.points += x.points;
        self.nowhere += x.nowhere;
        self.memory += x.memory;
        self.guide += x.guide;
        self.text += x.text;
        self.ways += x.ways;
        self.things += x.things;
    }
}

/// A pack in memory, whose blocks stay unpacked once a search has come to them.
pub struct Reader<'a> {
    file: &'a [u8],
    store: owm_store::Store,
    data: Dataset,
    pub d: Dictionary,
    tables: Tables,
    shapes: Tables,
    open: RefCell<HashMap<Key, Rc<Block>>>,
}

impl<'a> Reader<'a> {
    pub fn new(file: &'a [u8], root: u64) -> Result<Self, Stop> {
        let store = owm_store::Store::new(1 << 30);
        let data = Dataset(vec![store.open(file.len() as u64, root)]);
        let shared = load(&store, file, &data, "shared", 0)?.ok_or(Stop::Damaged)?;
        let root = store.root(data.0[0])?;
        let known = |name: &&str| root.section(name).is_some_and(|s| s.version == VERSION);
        if !["shared", "roads", "shapes", "guide"].iter().all(known) {
            return Err(Stop::Damaged);
        }
        let (d, tables) = block::shared_from_bytes(&shared).ok_or(Stop::Damaged)?;
        let shapes = load(&store, file, &data, "shared", 1)?.ok_or(Stop::Damaged)?;
        let shapes = Tables::from_bytes(&shapes, shapes::CONTEXTS).ok_or(Stop::Damaged)?;
        Ok(Reader { file, store, data, d, tables, shapes, open: RefCell::default() })
    }

    pub fn shapes(&self, x: &Block) -> Result<Shapes, String> {
        let bytes = self.stored("shapes", x.key).ok().flatten().ok_or("no shapes")?;
        shapes::decode(x, &self.shapes, &bytes).map_err(|e| e.to_string())
    }

    /// Compares a cell with what it was made from, bit by bit.
    pub fn check(&self, a: &Archive, c: &Converter, more: &More, b: usize) -> Result<Checked, String> {
        let key = c.key(b);
        let failed = |what: &str| format!("cell {key:x}: {what}");
        let x = self.block(key).map_err(|_| failed("isn't there"))?;
        c.check(a, b, &x)?;
        if *x != c.block(b) {
            return Err(failed("another block"));
        }
        let mut n = Checked { odd_turns: x.odd_turns.len(), memory: x.size(), ..Checked::default() };
        let s = self.shapes(&x)?;
<<<<<<< HEAD
        if s != c.shapes(a, b, &x, &mut n.odd_shapes) {
=======
        if s != c.shapes(a, b, &x, &mut n.moved) {
>>>>>>> t3/search-small-tables
            return Err(failed("other shapes"));
        }
        let guide = self.stored("guide", key).ok().flatten().ok_or_else(|| failed("no guide"))?;
        let g = c.guide(a, more, b, &x);
        if Guide::from_bytes(&guide).as_ref() != Some(&g) {
            return Err(failed("another guide"));
        }
        n.points = s.points.len();
        n.nowhere = x.border.iter().filter(|b| b.cell == 0).count();
        n.guide = guide.len();
        n.text = g.texts.iter().map(Vec::len).sum();
        n.ways = g.ways.len();
        n.things = g.more.len();
        Ok(n)
    }

    /// Whether the roads from a cell into those that `other` says lead back from there, by what the pack has.
    /// How many there are.
    pub fn check_crossings(&self, key: Key, other: impl Fn(Key) -> bool) -> Result<usize, String> {
        let failed = |what: &str| format!("cell {key:x}: {what}");
        let x = self.block(key).map_err(|_| failed("isn't there"))?;
        let mut positions: HashMap<Key, Vec<shapes::Point>> = HashMap::new();
        let mut number = 0;
        for border in x.border.iter().filter(|b| b.cell != 0 && other(b.cell)) {
            let next = self.block(border.cell).map_err(|_| failed("a road into a cell that isn't there"))?;
            let (n, slot) = next.crossing(key, border.rank).ok_or_else(|| failed("nothing leads back"))?;
            let e = x.edges[border.edge as usize];
            let f = next.edges[next.nodes[n as usize].first as usize + slot];
            if self.d.way(&x, e.way) != self.d.way(&next, f.way)
                || e.reversed == f.reversed
                || e.length != f.length
            {
                return Err(failed("another road leads back"));
            }
            for block in [&x, &next] {
                if let std::collections::hash_map::Entry::Vacant(e) = positions.entry(block.key) {
                    e.insert(self.shapes(block)?.positions);
                }
            }
            let here = x.nodes.partition_point(|n| n.first <= border.edge) - 1;
            // never further away than the road is long, on a sphere (ferries lead to Iceland)
            let ends = [positions[&key][here], positions[&border.cell][n as usize]];
            let [p, q] = ends.map(|p| [p.0, p.1].map(|v| (f64::from(v) * 1e-6).to_radians()));
            let half = |a: f64, b: f64| ((a - b) / 2.0).sin().powi(2);
            let sine = (half(p[1], q[1]) + p[1].cos() * q[1].cos() * half(p[0], q[0])).sqrt();
            if 2.0 * 6_378_137.0 * sine.min(1.0).asin() > f64::from(e.length) * 1.02 + 20.0 {
                return Err(failed("a road ends too far away"));
            }
            number += 1;
        }
        Ok(number)
    }

    /// The keys of all cells.
    pub fn keys(&self, section: &str) -> Result<Vec<Key>, Stop> {
        let mut job = owm_store::retry(|s| s.keys(&self.data, section));
        let read = |r: owm_store::Range| Some(self.file.get(r.offset as usize..)?.get(..r.len)?.to_vec());
        owm_store::drive(&self.store, &mut job, 0, read).map(|x| x.0).ok_or(Stop::Damaged)
    }

    /// The pack's dictionary and tables, for more cells that go with it.
    pub fn into_tables(self) -> (Dictionary, Trained) {
        let counters = [Counter::new(0), Counter::new(0)];
        (self.d, Trained { counters, roads: self.tables, shapes: self.shapes })
    }

    pub fn stored(&self, section: &str, key: Key) -> Result<Option<owm_store::Block>, Stop> {
        load(&self.store, self.file, &self.data, section, key)
    }
}

fn load(
    store: &owm_store::Store,
    file: &[u8],
    data: &Dataset,
    section: &str,
    key: u64,
) -> Result<Option<owm_store::Block>, Stop> {
    let mut job = owm_store::retry(|s| s.block(data, section, key));
    let read = |r: owm_store::Range| Some(file.get(r.offset as usize..)?.get(..r.len)?.to_vec());
    owm_store::drive(store, &mut job, 0, read).map(|x| x.0).ok_or(Stop::Damaged)
}

impl Blocks for Reader<'_> {
    type Miss = Stop;
    fn block(&self, key: Key) -> Result<Rc<Block>, Stop> {
        if let Some(x) = self.open.borrow().get(&key) {
            return Ok(x.clone());
        }
        let bytes = self.stored("roads", key)?.ok_or(Stop::Damaged)?;
        let x = Rc::new(block::decode(&self.d, &self.tables, key, &bytes).map_err(|_| Stop::Damaged)?);
        self.open.borrow_mut().insert(key, x.clone());
        Ok(x)
    }
}
