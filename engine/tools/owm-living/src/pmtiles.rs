//! Writes the store's tiles as a PMTiles archive, the file the apps and the server read today.
//! https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufWriter, Seek, SeekFrom, Write};
use std::path::Path;

use crate::base::Base;
use crate::bytes::Writer;
use crate::cell::{Bounds, World};
use crate::draw::MAX_ZOOM;
use crate::kv::Section;
use crate::model::Pos;
use crate::store::Store;
use crate::tile::{TileId, without_objects};
use crate::tiles::pack;

struct Entry {
    tile: u64,
    /// So many tiles in a row are this one. 0: not a tile but a directory.
    run: u64,
    offset: u64,
    len: u64,
}

fn directory(entries: &[Entry]) -> Vec<u8> {
    let mut w = Writer::default();
    w.u(entries.len() as u64);
    let mut last = 0;
    for e in entries {
        w.u(e.tile - last);
        last = e.tile;
    }
    entries.iter().for_each(|e| w.u(e.run));
    entries.iter().for_each(|e| w.u(e.len));
    let mut end = None;
    for e in entries {
        w.u(if end == Some(e.offset) { 0 } else { e.offset + 1 });
        end = Some(e.offset + e.len);
    }
    pack(&w.0)
}

const HEADER: u64 = 127;
/// Readers fetch this much first, and expect the root directory in it.
const FIRST_FETCH: usize = 16_384;

/// Tiles in a row that the store doesn't have and the base has, all with the same content.
struct FromBase<'a> {
    base: &'a Base,
    bounds: Bounds,
    /// The store's.
    tiles: &'a [u64],
    runs: Vec<(u64, u64)>,
}

impl FromBase<'_> {
    /// Those of a zoom in a tile. Most of an ocean is one run: it isn't looked at tile by tile.
    fn add(&mut self, tile: TileId, z: u8) -> io::Result<()> {
        let area = tile.window(0).bounds();
        if !area.meets(self.bounds) {
            return Ok(());
        }
        // what lies in a tile is one piece of the curve, and starts where this one's first corner on it is
        let below = 2 * (z - tile.z);
        let level = |z: u8| ((1u64 << (2 * z)) - 1) / 3;
        let first = level(z) + ((tile.number() - level(tile.z)) << below);
        let end = first + (1 << below);
        let (found, until) = self.base.find(first)?;
        let inside = self.bounds.with(area) == self.bounds;
        if tile.z < z && (until < end || !inside) {
            return tile.children().into_iter().try_for_each(|child| self.add(child, z));
        }
        if found.is_none() {
            return Ok(());
        }
        // around the store's own
        let mut at = first;
        let own = self.tiles.partition_point(|t| *t < first);
        for next in self.tiles[own..].iter().copied().take_while(|t| *t < end).chain([end]) {
            if at < next {
                self.runs.push((at, next - at));
            }
            at = next + 1;
        }
        Ok(())
    }
}

/// `base`: the archive the tiles were drawn with. Where the store has no tile, only the ocean and the landcover are,
/// and come from there. `bounds`: west, south, east, north in degrees.
pub fn export(store: &Store, base: Option<&Base>, file: &Path, bounds: [f64; 4]) -> io::Result<u64> {
    let own: Vec<u64> = store.kv.keys().iter().filter(|k| k.0 == Section::Tiles).map(|k| k.1).collect();
    let mut tiles: Vec<(u64, u64, bool)> = own.iter().map(|t| (*t, 1, true)).collect();
    if let Some(base) = base {
        let corner = |lon: f64, lat: f64| {
            World::from(Pos { lon: (lon * 1e7).round() as i32, lat: (lat * 1e7).round() as i32 })
        };
        let bounds = [corner(bounds[0], bounds[3]), corner(bounds[2], bounds[1])];
        let bounds = Bounds { min: bounds[0], max: bounds[1] };
        let mut from = FromBase { base, bounds, tiles: &own, runs: Vec::new() };
        for z in store.kv.tiles.as_ref().map_or(0, |t| t.first_zoom)..=MAX_ZOOM {
            from.add(TileId { z: 0, x: 0, y: 0 }, z)?;
        }
        tiles.extend(from.runs.iter().map(|(tile, run)| (*tile, *run, false)));
        tiles.sort_unstable();
    }
    let mut out = BufWriter::with_capacity(1 << 20, File::create(file)?);
    // the tiles come first in the file after the space for the root directory: their size isn't known before
    let start = FIRST_FETCH as u64;
    out.write_all(&vec![0; FIRST_FETCH])?;
    let mut entries: Vec<Entry> = Vec::new();
    let mut known: HashMap<std::sync::Arc<[u8]>, u64> = HashMap::new();
    let (mut size, mut all, mut contents) = (0, 0, 0u64);
    for &(tile, run, is_own) in &tiles {
        let data = match base.filter(|_| !is_own) {
            Some(base) => Some(pack(&without_objects(base, TileId::from_number(tile))?).into()),
            None => store.kv.get((Section::Tiles, tile))?,
        };
        let Some(data) = data.filter(|data| !data.is_empty()) else { continue };
        all += run;
        let len = data.len() as u64;
        // only small tiles are the same as others: the middle of a lake
        let offset = known.get(&data).copied();
        if let (Some(last), Some(offset)) = (entries.last_mut(), offset)
            && last.offset == offset
            && last.tile + last.run == tile
        {
            last.run += run;
            continue;
        }
        let offset = match offset {
            Some(offset) => offset,
            None => {
                out.write_all(&data)?;
                contents += 1;
                if len < 1000 {
                    known.insert(data, size);
                }
                size += len;
                size - len
            }
        };
        entries.push(Entry { tile, run, offset, len });
    }
    let mut leaves = Vec::new();
    let mut root = directory(&entries);
    let mut per_leaf = 4096;
    while root.len() > FIRST_FETCH - HEADER as usize {
        leaves.clear();
        let mut list = Vec::new();
        for part in entries.chunks(per_leaf) {
            let leaf = directory(part);
            list.push(Entry {
                tile: part[0].tile,
                run: 0,
                offset: leaves.len() as u64,
                len: leaf.len() as u64,
            });
            leaves.extend(leaf);
        }
        root = directory(&list);
        per_leaf *= 2;
    }
    let names =
        ["boundaries", "buildings", "earth", "landcover", "landuse", "places", "pois", "roads", "water"];
    let layers: Vec<String> = names.iter().map(|n| format!(r#"{{"id":"{n}","fields":{{}}}}"#)).collect();
    let metadata = pack(
        format!(
            r#"{{"name":"OpenWebMap","type":"baselayer","version":"4.15.2","attribution":"© OpenStreetMap","planetiler:osm:osmosisreplicationseq":"{}","vector_layers":[{}]}}"#,
            store.kv.sequence,
            layers.join(",")
        )
        .as_bytes(),
    );
    out.write_all(&leaves)?;
    out.write_all(&metadata)?;
    // a run can go on in the next zoom
    let zoom = |tile: Option<u64>| tile.map_or(0, |t| TileId::from_number(t).z);
    let (first, last) = (entries.first().map(|e| e.tile), entries.last().map(|e| e.tile + e.run - 1));
    let mut head: Vec<u8> = b"PMTiles\x03".to_vec();
    let leaves_at = start + size;
    let metadata_at = leaves_at + leaves.len() as u64;
    let numbers = [
        (HEADER, root.len() as u64),
        (metadata_at, metadata.len() as u64),
        (leaves_at, leaves.len() as u64),
        (start, size),
        (all, entries.len() as u64),
    ];
    for n in numbers.iter().flat_map(|n| [n.0, n.1]).chain([contents]) {
        head.extend(n.to_le_bytes());
    }
    // sorted by number, gzip for the directories and the tiles, vector tiles
    head.extend([1, 2, 2, 1, zoom(first), zoom(last)]);
    let degrees = |v: f64| ((v * 1e7) as i32).to_le_bytes();
    bounds.iter().for_each(|v| head.extend(degrees(*v)));
    head.push(10);
    head.extend(degrees((bounds[0] + bounds[2]) / 2.0));
    head.extend(degrees((bounds[1] + bounds[3]) / 2.0));
    out.seek(SeekFrom::Start(0))?;
    out.write_all(&head)?;
    out.write_all(&root)?;
    out.flush()?;
    Ok(metadata_at + metadata.len() as u64)
}
