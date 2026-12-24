//! The map's tiles as a view of the store: all of them for a new store, the touched ones after a change.

use std::collections::BTreeSet;
use std::io;

use crate::apply::Delta;
use crate::base::Base;
use crate::blocks;
use crate::cell::{Cell, DEEPEST};
use crate::dirty;
use crate::draw::{MAX_ZOOM, Reader};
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

/// Every tile that can have something in it, from the cells that have something.
fn candidates(store: &Store, min_zoom: u8) -> io::Result<BTreeSet<TileId>> {
    let mut tiles = BTreeSet::new();
    let mut reader = Reader::new(store, context());
    let used =
        store.kv.keys().into_iter().filter(|k| matches!(k.0, Section::Objects | Section::CellRelations));
    for (_, cell) in used {
        let cell = Cell(cell);
        // the few very large things: a box around them would have far too many tiles
        if cell.parts().0 < DEEPEST - 4 {
            let listing = reader.listing(cell)?;
            for item in &listing.items {
                reader.item_drawings(&listing, item)?.iter().for_each(|d| dirty::mark(d, &mut tiles));
            }
            continue;
        }
        // a cell's things reach into the next cells, and the widest buffer half a tile further
        let around = reach(cell);
        for z in min_zoom..=MAX_ZOOM {
            let half = 1u32 << (31 - z);
            // 64 bits: at zoom 0 all 32 go
            let at = |v: u32| (v as u64 >> (32 - z)) as u32;
            for y in at(around.min.y.saturating_sub(half))..=at(around.max.y.saturating_add(half)) {
                for x in at(around.min.x.saturating_sub(half))..=at(around.max.x.saturating_add(half)) {
                    tiles.insert(TileId { z, x, y });
                }
            }
        }
    }
    tiles.retain(|t| t.z >= min_zoom);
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
    // neighbours after each other: they need the same blocks
    order.sort_by_key(|t| (t.z, t.number()));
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

/// `base`: always the same one for a store. Another one means a new build.
pub fn build(store: &mut Store, base: Option<&Base>, min_zoom: u8) -> io::Result<Drawn> {
    let tiles = candidates(store, min_zoom)?;
    draw(store, base, tiles)
}

/// After `apply` and `places::update`: draws the tiles that may look different.
pub fn update(store: &mut Store, base: Option<&Base>, delta: &Delta, min_zoom: u8) -> io::Result<Drawn> {
    let (tiles, objects) = {
        let mut now = Reader::new(store, context());
        let mut before = Reader::before(store, context(), delta);
        let objects = dirty::touched(&mut now, &mut before, delta)?;
        (dirty::tiles(&mut now, &mut before, &objects)?, objects.len())
    };
    let drawn = draw(store, base, tiles.into_iter().filter(|t| t.z >= min_zoom))?;
    Ok(Drawn { objects, ..drawn })
}

/// A tile, uncompressed, for a test or a server.
pub fn read(store: &Store, tile: TileId) -> io::Result<Option<Vec<u8>>> {
    Ok(store.kv.get((Section::Tiles, tile.number()))?.map(|data| blocks::gunzip(&data)).transpose()?)
}
