//! The map's tiles as a view of the store: all of them for a new store, the touched ones after a change.

use std::collections::BTreeSet;
use std::io;
use std::ops::RangeInclusive;
use std::panic::resume_unwind;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

use crate::apply::Delta;
use crate::base::Base;
use crate::blocks;
use crate::cell::{Cell, DEEPEST};
use crate::dirty;
use crate::draw::{MAX_ZOOM, Reader};
use crate::far;
use crate::kv::Section;
use crate::places::reach;
use crate::schema::Context;
use crate::store::Store;
use crate::tile::{TileId, render};

/// Of the tiles and what they are drawn from (`Far`). A program that stores something else there, or draws something
/// differently, has another one: it can't go on with these tiles.
pub const FORMAT: u32 = 2;

/// How often a Wikidata item is looked up on Wikipedia. Not loaded yet: every place counts the same.
fn no_ranks(_: u64) -> u64 {
    0
}

pub fn context() -> Context<'static> {
    Context { qrank: &no_ranks }
}

/// A tile's bytes in the store: gzip, as every reader of vector tiles expects.
pub fn pack(tile: &[u8]) -> Vec<u8> {
    if tile.is_empty() {
        return Vec::new();
    }
    let mut packer = libdeflater::Compressor::new(libdeflater::CompressionLvl::default());
    let mut out = vec![0; packer.gzip_compress_bound(tile.len())];
    let size = packer.gzip_compress(tile, &mut out).unwrap_or_default();
    out.truncate(size);
    out.shrink_to_fit();
    out
}

/// Every tile that can have something in it.
fn candidates(store: &Store, zooms: RangeInclusive<u8>) -> io::Result<BTreeSet<TileId>> {
    let mut tiles = BTreeSet::new();
    let mut reader = Reader::new(store, context());
    let within =
        |range: RangeInclusive<u8>| *range.start().max(zooms.start())..=*range.end().min(zooms.end());
    for band in 0.. {
        let zooms = within(far::zooms(band));
        if !zooms.is_empty() {
            for block in far::blocks(store, band) {
                reader.far(block)?.values().for_each(|d| dirty::mark(d, &zooms, &mut tiles));
            }
        }
        if *far::zooms(band).end() + 1 == far::NEAR {
            break;
        }
    }
    let zooms = within(far::NEAR..=MAX_ZOOM);
    if zooms.is_empty() {
        return Ok(tiles);
    }
    let mut cells: BTreeSet<u64> = store.kv.numbers(Section::Objects, 0, u64::MAX).into_iter().collect();
    cells.extend(store.kv.numbers(Section::CellRelations, 0, u64::MAX));
    for cell in cells.into_iter().map(Cell) {
        // the few very large things: a box around them would have far too many tiles
        if cell.parts().0 < DEEPEST - 4 {
            let listing = reader.listing(cell)?;
            for item in &listing.items {
                let drawings = reader.item_drawings(&listing, item)?;
                drawings.iter().for_each(|d| dirty::mark(d, &zooms, &mut tiles));
            }
            continue;
        }
        // a cell's things reach into the next cells, and the widest buffer half a tile further
        let around = reach(cell);
        for z in zooms.clone() {
            let half = 1u32 << (31 - z);
            let at = |v: u32| v >> (32 - z);
            for y in at(around.min.y.saturating_sub(half))..=at(around.max.y.saturating_add(half)) {
                for x in at(around.min.x.saturating_sub(half))..=at(around.max.x.saturating_add(half)) {
                    tiles.insert(TileId { z, x, y });
                }
            }
        }
    }
    Ok(tiles)
}

/// How many tiles were drawn, and how many of them are different now.
#[derive(Default, Debug)]
pub struct Drawn {
    pub tiles: usize,
    pub changed: usize,
}

/// `memory`: about how many bytes of tiles to hold before they are written.
fn draw(
    store: &mut Store,
    base: Option<&Base>,
    tiles: impl IntoIterator<Item = TileId>,
    memory: usize,
) -> io::Result<Drawn> {
    let mut drawn = Drawn::default();
    let mut order: Vec<TileId> = tiles.into_iter().collect();
    // what needs the same blocks after each other: the close zooms of a place together, each tile before those in it
    let above = |t: &TileId| {
        let up = t.z.saturating_sub(far::NEAR);
        TileId { z: t.z - up, x: t.x >> up, y: t.y >> up }
    };
    let corner = |t: &TileId| Cell::new(MAX_ZOOM, t.x << (MAX_ZOOM - t.z), t.y << (MAX_ZOOM - t.z));
    order.sort_by_key(|t| (t.z.min(far::NEAR), above(t).number(), corner(t), t.z));
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get());
    let mut places = order.chunk_by(|a, b| above(a) == above(b)).peekable();
    while places.peek().is_some() {
        // shares of neighbours, so that two threads rarely read the same
        let (mut tiles, mut some) = (0, Vec::new());
        while let Some(place) = places.next_if(|_| tiles < 1024 * threads) {
            tiles += place.len();
            some.push(place);
        }
        let shares: Vec<_> = some.chunks(some.len().div_ceil(threads * 4)).collect();
        let next = AtomicUsize::new(0);
        let work = || -> io::Result<Vec<(u64, Vec<u8>)>> {
            let mut reader = Reader::new(store, context());
            reader.base = base;
            let mut done = Vec::new();
            while let Some(share) = shares.get(next.fetch_add(1, Relaxed)) {
                for tile in share.iter().copied().flatten() {
                    done.push((tile.number(), pack(&render(&mut reader, *tile)?)));
                }
            }
            Ok(done)
        };
        let done: Vec<_> = std::thread::scope(|scope| {
            let workers: Vec<_> = (1..threads.min(shares.len())).map(|_| scope.spawn(work)).collect();
            let mut done = vec![work()];
            // a panic goes on here
            done.extend(workers.into_iter().map(|w| w.join().unwrap_or_else(|e| resume_unwind(e))));
            done
        });
        for part in done {
            for (number, data) in part? {
                let key = (Section::Tiles, number);
                drawn.tiles += 1;
                drawn.changed += (store.kv.get(key)?.as_deref().unwrap_or(&[]) != data) as usize;
                store.kv.put(key, data)?;
            }
        }
        store.kv.relieve(memory)?;
    }
    Ok(drawn)
}

/// After `far::build`. `base`: always the same one for a store. Another one means a new build.
pub fn build(
    store: &mut Store,
    base: Option<&Base>,
    zooms: RangeInclusive<u8>,
    memory: usize,
) -> io::Result<Drawn> {
    let tiles = candidates(store, zooms)?;
    draw(store, base, tiles, memory)
}

/// After `apply` and `places::update`: brings what tiles are drawn from up to date, and gives the tiles that may look
/// different.
pub fn touched(store: &mut Store, delta: &Delta) -> io::Result<BTreeSet<TileId>> {
    let changed = {
        let mut now = Reader::new(store, context());
        let mut before = Reader::before(store, context(), delta);
        let objects = dirty::touched(&mut now, &mut before, delta)?;
        dirty::changed(&mut now, &mut before, &objects)?
    };
    far::update(store, &changed)?;
    Ok(dirty::tiles(&changed))
}

/// Draws those tiles again. After several changes once is enough.
pub fn update(
    store: &mut Store,
    base: Option<&Base>,
    tiles: BTreeSet<TileId>,
    min_zoom: u8,
    memory: usize,
) -> io::Result<Drawn> {
    draw(store, base, tiles.into_iter().filter(|t| t.z >= min_zoom), memory)
}

/// A tile, uncompressed, for a test or a server.
pub fn read(store: &Store, tile: TileId) -> io::Result<Option<Vec<u8>>> {
    store.kv.get((Section::Tiles, tile.number()))?.map(|data| blocks::gunzip(&data)).transpose()
}
