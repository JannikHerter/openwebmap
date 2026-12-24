//! Writes the blocks as sections of a pack, and reads them back for a search.
//!
//! - `shared`: 0 the dictionary and the tables of `roads`, 1 the tables of `shapes`
//! - `roads`, `shapes`, `guide`: by the key of the cell ([`owm_graph::cell`])

use crate::convert::{Converter, More};
use crate::valhalla::Archive;
use owm_graph::block::{self, Block, CONTEXTS, Dictionary};
use owm_graph::cell::Key;
use owm_graph::rans::{Counter, Tables};
use owm_graph::search::Blocks;
use owm_graph::shapes;
use owm_store::{Codec, Dataset, Kind, PackWriter, Stop};
use std::cell::RefCell;
use std::collections::HashMap;
use std::io;
use std::rc::Rc;

/// Of what is in the blocks: a reader that doesn't know it can't read them.
pub const VERSION: u16 = 2;

pub struct Trained {
    pub counters: [Counter; 2],
    pub roads: Tables,
    pub shapes: Tables,
}

/// How often each value occurs in all blocks.
pub fn train(a: &Archive, c: &Converter) -> Trained {
    let mut counters = [Counter::new(CONTEXTS), Counter::new(shapes::CONTEXTS)];
    c.d.count(&mut counters[0]);
    for b in 0..c.blocks() {
        let mut x = c.block(b);
        block::count(&c.d, &mut x, &mut counters[0]).unwrap();
        shapes::count(&x, &mut c.shapes(a, b, &x, &mut 0), &mut counters[1]).unwrap();
    }
    Trained { roads: Tables::train(&counters[0]), shapes: Tables::train(&counters[1]), counters }
}

/// Adds the graph's sections to a pack. `release`: a name for them, kept with the section `shared`.
pub fn write<W: io::Write>(
    p: &mut PackWriter<W>,
    a: &Archive,
    c: &Converter,
    more: &More,
    t: &Trained,
    release: &str,
) -> io::Result<()> {
    p.section("shared", VERSION, Kind::Dense, Codec::Deflate);
    p.meta(release.as_bytes().to_vec());
    p.block(0, &block::shared_to_bytes(&c.d, &t.roads))?;
    p.block(1, &t.shapes.to_bytes())?;
    let keyed = |b: usize| (c.key(b), c.block(b));
    p.section("roads", VERSION, Kind::Keyed, Codec::Raw);
    for (key, mut x) in (0..c.blocks()).map(keyed) {
        p.block(key, &block::encode(&c.d, &t.roads, &mut x).map_err(io::Error::other)?)?;
    }
    p.section("shapes", VERSION, Kind::Keyed, Codec::Raw);
    for (b, (key, x)) in (0..c.blocks()).map(keyed).enumerate() {
        let mut s = c.shapes(a, b, &x, &mut 0);
        p.block(key, &shapes::encode(&x, &t.shapes, &mut s).map_err(io::Error::other)?)?;
    }
    p.section("guide", VERSION, Kind::Keyed, Codec::Deflate);
    for (b, (key, x)) in (0..c.blocks()).map(keyed).enumerate() {
        p.block(key, &c.guide(a, more, b, &x).to_bytes())?;
    }
    Ok(())
}

/// A pack in memory, whose blocks stay unpacked once a search has come to them.
pub struct Reader<'a> {
    file: &'a [u8],
    store: owm_store::Store,
    data: Dataset,
    pub d: Dictionary,
    tables: Tables,
    open: RefCell<HashMap<Key, Rc<Block>>>,
}

impl<'a> Reader<'a> {
    pub fn new(file: &'a [u8], root: u64) -> Result<Self, Stop> {
        let store = owm_store::Store::new(1 << 30);
        let data = Dataset(vec![store.open(file.len() as u64, root)]);
        let shared = load(&store, file, &data, "shared", 0)?.ok_or(Stop::Damaged)?;
        let (d, tables) = block::shared_from_bytes(&shared).ok_or(Stop::Damaged)?;
        Ok(Reader { file, store, data, d, tables, open: RefCell::default() })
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
    let read = |r: owm_store::Range| Some(file.get(r.offset as usize..)?.get(..r.len as usize)?.to_vec());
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
