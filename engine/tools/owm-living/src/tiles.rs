//! The map's tiles as a view of the store: all of them for a new store, the touched ones after a change.

use std::collections::BTreeSet;
use std::io;
use std::ops::RangeInclusive;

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
    pub objects: usize,
}

fn draw(
    store: &mut Store,
    base: Option<&Base>,
    tiles: impl IntoIterator<Item = TileId>,
) -> io::Result<Drawn> {
    let mut drawn = Drawn::default();
    let mut order: Vec<TileId> = tiles.into_iter().collect();
    // what needs the same blocks after each other: the close zooms of a place together
    order.sort_by_key(|t| {
        let up = t.z.saturating_sub(far::NEAR);
        let above = TileId { z: t.z - up, x: t.x >> up, y: t.y >> up };
        (above.z, above.number(), t.z, t.number())
    });
    for part in order.chunks(1024) {
        let mut done = Vec::with_capacity(part.len());
        let mut reader = Reader::new(store, context());
        reader.base = base;
        for tile in part {
            done.push((tile.number(), pack(&render(&mut reader, *tile)?)));
        }
        for (number, data) in done {
            let key = (Section::Tiles, number);
            drawn.tiles += 1;
            drawn.changed += (store.kv.get(key)?.as_deref().unwrap_or(&[]) != data) as usize;
            store.kv.put(key, data)?;
        }
    }
    Ok(drawn)
}

/// After `far::build`. `base`: always the same one for a store. Another one means a new build.
pub fn build(store: &mut Store, base: Option<&Base>, zooms: RangeInclusive<u8>) -> io::Result<Drawn> {
    let tiles = candidates(store, zooms)?;
    draw(store, base, tiles)
}

/// After `apply` and `places::update`: draws the tiles that may look different.
pub fn update(store: &mut Store, base: Option<&Base>, delta: &Delta, min_zoom: u8) -> io::Result<Drawn> {
    let changed = {
        let mut now = Reader::new(store, context());
        let mut before = Reader::before(store, context(), delta);
        let objects = dirty::touched(&mut now, &mut before, delta)?;
        dirty::changed(&mut now, &mut before, &objects)?
    };
    far::update(store, &changed)?;
    let tiles = dirty::tiles(&changed);
    let drawn = draw(store, base, tiles.into_iter().filter(|t| t.z >= min_zoom))?;
    Ok(Drawn { objects: changed.len(), ..drawn })
}

/// A tile, uncompressed, for a test or a server.
pub fn read(store: &Store, tile: TileId) -> io::Result<Option<Vec<u8>>> {
    Ok(store.kv.get((Section::Tiles, tile.number()))?.map(|data| blocks::gunzip(&data)).transpose()?)
}
