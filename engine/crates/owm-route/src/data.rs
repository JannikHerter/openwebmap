//! The files behind a route: unpacks their blocks and keeps those used last.

use crate::fast::{self, Fast};
use crate::files::{self, LISTS, Links, Near, PLACES_ZOOM, Part, Places};
use crate::route::End;
use crate::snap;
use crate::states::{BlockKey, Roads};
use crate::vehicle::{Mode, Vehicle};
use owm_graph::block::{self, Block, Dictionary};
use owm_graph::rans::Tables;
use owm_graph::shapes::{self, Point, Shapes};
use owm_store::cell;
use owm_store::{Dataset, PAGE, Stop, Store};
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

/// Something unpacked, and when it was used last.
type Kept<K, T> = RefCell<BTreeMap<K, (u64, Rc<T>)>>;

/// Up to so many blocks of the graph, and as many of the hierarchy, stay unpacked: 45 KB each on average.
const KEEP: usize = 256;

/// Map cells, 6 km each in Germany. Between points farther apart than this, a route doesn't guess where it will pass.
const FAR: i64 = 40;

/// One release of the graph and a hierarchy made for it.
pub struct Data {
    mode: Mode,
    pub graph: Dataset,
    pub tree: Dataset,
    clock: Cell<u64>,
    dictionary: RefCell<Option<(Rc<Dictionary>, Rc<Tables>)>>,
    shape_tables: RefCell<Option<Rc<Tables>>>,
    blocks: Kept<BlockKey, Block>,
    parts: Kept<(bool, u32), Part>,
    fast: Kept<BlockKey, Fast>,
    /// The searches around destinations that were asked about, `None` where there is no road.
    ends: Kept<(Point, Vehicle), Option<End>>,
}

/// All results, or what stopped them. Goes on after a miss, so that everything missing is asked for at once.
pub fn gather<T>(all: impl IntoIterator<Item = Result<T, Stop>>) -> Result<Vec<T>, Stop> {
    let mut out = Ok(Vec::new());
    for x in all {
        match (x, &mut out) {
            (Ok(x), Ok(v)) => v.push(x),
            (Err(Stop::Damaged), _) => out = Err(Stop::Damaged),
            (Err(Stop::Miss), Ok(_)) => out = Err(Stop::Miss),
            _ => {}
        }
    }
    out
}

/// Asks for the pages of a directory with the blocks in some map cells and those next to them.
fn pages(s: &Store, pack: &Dataset, section: &str, cells: &BTreeSet<(u32, u32)>) {
    // roads aren't straight: a cell more on each side
    let beside = cells.iter().flat_map(|&(x, y)| {
        (0..9).map(move |k| ((x + k % 3).saturating_sub(1), (y + k / 3).saturating_sub(1)))
    });
    let keys: BTreeSet<BlockKey> = beside.filter_map(|(x, y)| cell::from_place(x, y, PLACES_ZOOM)).collect();
    for inside in keys.into_iter().map(cell::inside) {
        // whether there is a block with these keys or not: the page is the same
        let _ = s.block_crc(pack, section, *inside.start());
        let _ = s.block_crc(pack, section, *inside.end());
    }
}

fn known<K: Ord + Copy, T>(kept: &Kept<K, T>, key: K, clock: &Cell<u64>) -> Option<Rc<T>> {
    let mut kept = kept.borrow_mut();
    let k = kept.get_mut(&key)?;
    clock.set(clock.get() + 1);
    k.0 = clock.get();
    Some(k.1.clone())
}

fn keep<K: Ord + Copy, T>(kept: &Kept<K, T>, key: K, value: T, clock: &Cell<u64>) -> Rc<T> {
    let mut kept = kept.borrow_mut();
    if kept.len() >= KEEP {
        let mut ages: Vec<u64> = kept.values().map(|k| k.0).collect();
        ages.sort_unstable();
        let old = ages[KEEP / 4];
        kept.retain(|_, k| k.0 > old);
    }
    let value = Rc::new(value);
    clock.set(clock.get() + 1);
    kept.insert(key, (clock.get(), value.clone()));
    value
}

impl Data {
    /// `mode`: whose hierarchy `tree` is.
    pub fn new(graph: Dataset, tree: Dataset, mode: Mode) -> Self {
        Data {
            mode,
            graph,
            tree,
            clock: Cell::new(0),
            dictionary: RefCell::default(),
            shape_tables: RefCell::default(),
            blocks: Kept::default(),
            parts: Kept::default(),
            fast: Kept::default(),
            ends: Kept::default(),
        }
    }

    pub fn shared(&self, s: &Store) -> Result<(Rc<Dictionary>, Rc<Tables>), Stop> {
        if let Some(x) = &*self.dictionary.borrow() {
            return Ok(x.clone());
        }
        let root = s.root(*self.graph.0.last().ok_or(Stop::Damaged)?)?;
        // one of another version could be read, but its bits say other things
        root.section("shared").filter(|x| x.version == owm_graph::VERSION).ok_or(Stop::Damaged)?;
        let bytes = s.block(&self.graph, "shared", 0)?.ok_or(Stop::Damaged)?;
        let (d, t) = block::shared_from_bytes(&bytes).ok_or(Stop::Damaged)?;
        let x = (Rc::new(d), Rc::new(t));
        *self.dictionary.borrow_mut() = Some(x.clone());
        Ok(x)
    }

    /// The name of the release, as its builder wrote it: letters, digits, dots and dashes.
    pub fn release(&self, s: &Store) -> Result<String, Stop> {
        let root = s.root(*self.graph.0.last().ok_or(Stop::Damaged)?)?;
        let name = &root.section("shared").ok_or(Stop::Damaged)?.meta;
        Ok(name
            .iter()
            .map(|&b| char::from(b))
            .filter(|c| c.is_ascii_alphanumeric() || "-._".contains(*c))
            .collect())
    }

    /// Which hierarchy this is, for a file that belongs to it ([`crate::live`]).
    pub fn tree_crc(&self, s: &Store) -> Result<u32, Stop> {
        Ok(s.root(*self.tree.0.last().ok_or(Stop::Damaged)?)?.crc)
    }

    /// Which graph this is, for what is made from it.
    pub fn graph_crc(&self, s: &Store) -> Result<u32, Stop> {
        Ok(s.root(*self.graph.0.last().ok_or(Stop::Damaged)?)?.crc)
    }

    /// Whether the hierarchy was made from this graph. A search only notices around its ends if it wasn't.
    pub fn fits(&self, s: &Store) -> Result<bool, Stop> {
        let tree = s.root(*self.tree.0.last().ok_or(Stop::Damaged)?)?;
        let made_from = &tree.section("links").ok_or(Stop::Damaged)?.meta;
        Ok(made_from[..] == self.graph_crc(s)?.to_le_bytes())
    }

    fn shape_tables(&self, s: &Store) -> Result<Rc<Tables>, Stop> {
        if let Some(t) = &*self.shape_tables.borrow() {
            return Ok(t.clone());
        }
        let bytes = s.block(&self.graph, "shared", 1)?.ok_or(Stop::Damaged)?;
        let t = Rc::new(Tables::from_bytes(&bytes, shapes::CONTEXTS).ok_or(Stop::Damaged)?);
        *self.shape_tables.borrow_mut() = Some(t.clone());
        Ok(t)
    }

    /// Asks for what every route needs first.
    pub fn prefetch(&self, s: &Store) {
        let _ = (self.shared(s), self.shape_tables(s));
        for &p in &self.tree.0 {
            let _ = s.root(p);
        }
    }

    /// Asks for the pages of the directories that say where the blocks around some points are. Only a hint: a page
    /// it leaves out costs another round trip.
    pub fn prefetch_ends(&self, s: &Store, points: &[Point]) {
        let cells = points.iter().map(|&p| snap::cell(p)).collect();
        for (pack, section) in [(&self.graph, "roads"), (&self.graph, "shapes"), (&self.tree, "links")] {
            pages(s, pack, section, &cells);
        }
    }

    /// The same for the fast roads on the line between two points.
    pub fn prefetch_line(&self, s: &Store, from: Point, to: Point) {
        let [a, b] = [from, to].map(snap::cell);
        let steps = i64::from(a.0.abs_diff(b.0).max(a.1.abs_diff(b.1)));
        if steps <= FAR {
            let at =
                |a: u32, b: u32, i: i64| (i64::from(a) + (i64::from(b) - i64::from(a)) * i / steps) as u32;
            let line = (1..steps).map(|i| (at(a.0, b.0, i), at(a.1, b.1, i))).collect();
            pages(s, &self.tree, "fast", &line);
            pages(s, &self.tree, "fast-shapes", &line);
        }
    }

    /// The search around a destination, if it has been made: `None` in it means that there is no road.
    pub(crate) fn end(&self, at: Point, vehicle: Vehicle) -> Option<Rc<Option<End>>> {
        known(&self.ends, (at, vehicle), &self.clock)
    }

    pub(crate) fn keep_end(&self, at: Point, vehicle: Vehicle, end: Option<End>) -> Rc<Option<End>> {
        keep(&self.ends, (at, vehicle), end, &self.clock)
    }

    /// How long an arc of the hierarchy takes, in milliseconds.
    pub fn time(&self, s: &Store, up: bool, block: u32, arc: u32) -> Result<u32, Stop> {
        let part = self.part(s, up, block)?;
        let shares = s.block(&self.tree, if up { "times-up" } else { "times-down" }, block.into())?;
        let shares = shares.ok_or(Stop::Damaged)?;
        let (Some(a), Some(&share)) = (part.arcs.get(arc as usize), shares.get(arc as usize)) else {
            return Err(Stop::Damaged);
        };
        Ok(files::time(a.1, share, self.mode.shares()))
    }

    /// Asks for what [`Data::time`] reads.
    pub fn prefetch_times(&self, s: &Store, up: bool, blocks: impl Iterator<Item = u32>) {
        s.prefetch(&self.tree, if up { "times-up" } else { "times-down" }, blocks.map(u64::from));
    }

    /// Asks for the pages that say where the lists of a search block's arcs are.
    pub fn prefetch_ways(&self, s: &Store, up: bool, block: u32) {
        let section = if up { "ways-up" } else { "ways-down" };
        // more than two pages are rare
        for arc in [0, LISTS * PAGE as u32] {
            let _ = s.block_crc(&self.tree, section, files::ways_key(block, arc).0);
        }
    }

    pub fn block(&self, s: &Store, key: BlockKey) -> Result<Rc<Block>, Stop> {
        if let Some(b) = known(&self.blocks, key, &self.clock) {
            return Ok(b);
        }
        let roads = s.block(&self.graph, "roads", key);
        let (d, t) = self.shared(s)?;
        let b = block::decode(&d, &t, key, &roads?.ok_or(Stop::Damaged)?).map_err(|_| Stop::Damaged)?;
        Ok(keep(&self.blocks, key, b, &self.clock))
    }

    pub fn shapes(&self, s: &Store, key: BlockKey) -> Result<Shapes, Stop> {
        let bytes = s.block(&self.graph, "shapes", key);
        let tables = self.shape_tables(s);
        let block = self.block(s, key)?;
        shapes::decode(&block, &*tables?, &bytes?.ok_or(Stop::Damaged)?).map_err(|_| Stop::Damaged)
    }

    /// Asks for shapes without unpacking them.
    pub fn prefetch_shapes(&self, s: &Store, keys: &BTreeSet<BlockKey>) {
        s.prefetch(&self.graph, "shapes", keys.iter().copied());
    }

    /// Some blocks as one graph.
    pub fn roads(&self, s: &Store, keys: &BTreeSet<BlockKey>) -> Result<Roads, Stop> {
        let blocks = gather(keys.iter().map(|&k| Ok((k, self.block(s, k)?))))?;
        Ok(Roads::new(self.mode, self.shared(s)?.0, blocks))
    }

    /// `None`: the graph has nothing in this map cell.
    pub fn places(&self, s: &Store, cell: u64) -> Result<Option<(Places, Near)>, Stop> {
        let both = [s.block(&self.graph, "places", cell), s.block(&self.tree, "near", cell)];
        let [Some(places), Some(near)] = &gather(both)?[..] else { return Ok(None) };
        let both = (Places::from_bytes(places), Near::from_bytes(near));
        match both {
            (Some(p), Some(n)) => Ok(Some((p, n))),
            _ => Err(Stop::Damaged),
        }
    }

    pub fn links(&self, s: &Store, key: BlockKey) -> Result<Links, Stop> {
        let bytes = s.block(&self.tree, "links", key)?.ok_or(Stop::Damaged)?;
        let links = Links::from_bytes(&bytes).ok_or(Stop::Damaged)?;
        // a hierarchy that was made for other roads than these
        if s.block_crc(&self.graph, "roads", key)? != Some(links.crc) {
            return Err(Stop::Damaged);
        }
        Ok(links)
    }

    /// `up`: for a search from the start.
    pub fn part(&self, s: &Store, up: bool, block: u32) -> Result<Rc<Part>, Stop> {
        if let Some(p) = known(&self.parts, (up, block), &self.clock) {
            return Ok(p);
        }
        let section = if up { "up" } else { "down" };
        let bytes = s.block(&self.tree, section, block.into())?.ok_or(Stop::Damaged)?;
        // a block above has a lower number: otherwise the way up could go round in circles
        let sound = |p: &Part| p.above.is_none_or(|a| a < block);
        let part = Part::from_bytes(&bytes).filter(sound).ok_or(Stop::Damaged)?;
        Ok(keep(&self.parts, (up, block), part, &self.clock))
    }

    /// The roads of a block that long ways use.
    pub fn fast(&self, s: &Store, key: BlockKey) -> Result<Rc<Fast>, Stop> {
        if let Some(f) = known(&self.fast, key, &self.clock) {
            return Ok(f);
        }
        let bytes = s.block(&self.tree, "fast", key)?.ok_or(Stop::Damaged)?;
        let f = Fast::from_bytes(&bytes).ok_or(Stop::Damaged)?;
        Ok(keep(&self.fast, key, f, &self.clock))
    }

    /// Their lines, in the order of [`Fast::edges`].
    pub fn fast_lines(&self, s: &Store, key: BlockKey) -> Result<Vec<Vec<Point>>, Stop> {
        let bytes = s.block(&self.tree, "fast-shapes", key)?.ok_or(Stop::Damaged)?;
        fast::lines(&bytes).ok_or(Stop::Damaged)
    }

    /// Asks for these lines without unpacking them.
    pub fn prefetch_fast_lines(&self, s: &Store, keys: &BTreeSet<BlockKey>) {
        s.prefetch(&self.tree, "fast-shapes", keys.iter().copied());
    }

    /// The blocks of the graph that an arc of the hierarchy passes through after its first road, and whether their
    /// fast roads are enough.
    pub fn way(&self, s: &Store, up: bool, block: u32, arc: u32) -> Result<(Vec<BlockKey>, bool), Stop> {
        let (key, which) = files::ways_key(block, arc);
        let section = if up { "ways-up" } else { "ways-down" };
        let bytes = s.block(&self.tree, section, key)?.ok_or(Stop::Damaged)?;
        files::list(&bytes, which).ok_or(Stop::Damaged)
    }
}
