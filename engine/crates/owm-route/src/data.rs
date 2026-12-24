//! The files behind a route: unpacks their blocks and keeps those used last.

use crate::files::{self, LISTS, Links, Near, Part, Places};
use crate::snap;
use crate::states::{BlockKey, Roads};
use owm_graph::block::{self, Block, Dictionary};
use owm_graph::rans::Tables;
use owm_graph::shapes::{self, Point, Shapes};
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
    pub graph: Dataset,
    pub tree: Dataset,
    clock: Cell<u64>,
    dictionary: RefCell<Option<(Rc<Dictionary>, Rc<Tables>)>>,
    shape_tables: RefCell<Option<Rc<Tables>>>,
    blocks: Kept<BlockKey, Block>,
    parts: Kept<(bool, u32), Part>,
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
    pub fn new(graph: Dataset, tree: Dataset) -> Self {
        Data {
            graph,
            tree,
            clock: Cell::new(0),
            dictionary: RefCell::default(),
            shape_tables: RefCell::default(),
            blocks: Kept::default(),
            parts: Kept::default(),
        }
    }

    pub fn shared(&self, s: &Store) -> Result<(Rc<Dictionary>, Rc<Tables>), Stop> {
        if let Some(x) = &*self.dictionary.borrow() {
            return Ok(x.clone());
        }
        let bytes = s.block(&self.graph, "shared", 0)?.ok_or(Stop::Damaged)?;
        let (d, t) = files::shared(&bytes).ok_or(Stop::Damaged)?;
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

    fn shape_tables(&self, s: &Store) -> Result<Rc<Tables>, Stop> {
        if let Some(t) = &*self.shape_tables.borrow() {
            return Ok(t.clone());
        }
        let bytes = s.block(&self.graph, "shared", 1)?.ok_or(Stop::Damaged)?;
        let t = Rc::new(Tables::from_bytes(&bytes).ok_or(Stop::Damaged)?);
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

    /// Asks for the pages of the directories that say where the blocks between two points are. Only a hint: a page
    /// it leaves out costs another round trip.
    pub fn prefetch_pages(&self, s: &Store, from: Point, to: Point) -> Result<(), Stop> {
        let root = s.root(*self.graph.0.last().ok_or(Stop::Damaged)?)?;
        let boxes = files::pages(&root.section("roads").ok_or(Stop::Damaged)?.meta).ok_or(Stop::Damaged)?;
        let near = |c: (u32, u32)| {
            let beside = |v: u32, from: u32, to: u32| v + 1 >= from && v <= to.saturating_add(1);
            let boxes = boxes.iter().zip(0u64..);
            boxes.filter(move |(b, _)| beside(c.0, b[0], b[2]) && beside(c.1, b[1], b[3])).map(|x| x.1)
        };
        let [a, b] = [from, to].map(snap::cell);
        let mut pages: BTreeSet<u64> = near(a).chain(near(b)).collect();
        let steps = i64::from(a.0.abs_diff(b.0).max(a.1.abs_diff(b.1)));
        if steps <= FAR {
            let at =
                |a: u32, b: u32, i: i64| (i64::from(a) + (i64::from(b) - i64::from(a)) * i / steps) as u32;
            pages.extend((1..steps).flat_map(|i| near((at(a.0, b.0, i), at(a.1, b.1, i)))));
        }
        let sections = ["roads", "borders", "shapes"].map(|n| (&self.graph, n));
        for (pack, section) in sections.into_iter().chain([(&self.tree, "links")]) {
            for &p in &pages {
                let _ = s.block_crc(pack, section, p * PAGE as u64);
            }
        }
        Ok(())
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
        let parts = [s.block(&self.graph, "roads", key.into()), s.block(&self.graph, "borders", key.into())];
        let shared = self.shared(s);
        let [Some(roads), Some(border)] = &gather(parts)?[..] else { return Err(Stop::Damaged) };
        let (d, t) = shared?;
        let mut b = block::decode(&d, &t, roads).map_err(|_| Stop::Damaged)?;
        files::border(key, border, &mut b).ok_or(Stop::Damaged)?;
        Ok(keep(&self.blocks, key, b, &self.clock))
    }

    pub fn shapes(&self, s: &Store, key: BlockKey) -> Result<Shapes, Stop> {
        let bytes = s.block(&self.graph, "shapes", key.into());
        let tables = self.shape_tables(s);
        let block = self.block(s, key)?;
        shapes::decode(&block, &*tables?, &bytes?.ok_or(Stop::Damaged)?).map_err(|_| Stop::Damaged)
    }

    /// Asks for shapes without unpacking them.
    pub fn prefetch_shapes(&self, s: &Store, keys: &BTreeSet<BlockKey>) {
        s.prefetch(&self.graph, "shapes", keys.iter().map(|&k| k.into()));
    }

    /// Some blocks as one graph.
    pub fn roads(&self, s: &Store, keys: &BTreeSet<BlockKey>) -> Result<Roads, Stop> {
        let blocks = gather(keys.iter().map(|&k| Ok((k, self.block(s, k)?))))?;
        Ok(Roads::new(self.shared(s)?.0, blocks))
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
        let bytes = s.block(&self.tree, "links", key.into())?.ok_or(Stop::Damaged)?;
        let links = Links::from_bytes(&bytes).ok_or(Stop::Damaged)?;
        // a hierarchy that was made for other roads than these
        if s.block_crc(&self.graph, "roads", key.into())? != Some(links.crc) {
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
        let part = Part::from_bytes(&bytes).ok_or(Stop::Damaged)?;
        Ok(keep(&self.parts, (up, block), part, &self.clock))
    }

    /// The blocks of the graph that an arc of the hierarchy passes through.
    pub fn way(&self, s: &Store, up: bool, block: u32, arc: u32) -> Result<Vec<BlockKey>, Stop> {
        let (key, which) = files::ways_key(block, arc);
        let section = if up { "ways-up" } else { "ways-down" };
        let bytes = s.block(&self.tree, section, key)?.ok_or(Stop::Damaged)?;
        files::list(&bytes, which).ok_or(Stop::Damaged)
    }
}
