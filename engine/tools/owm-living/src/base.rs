//! What the map shows that isn't made from single OSM objects: the ocean and the land (put together from the
//! whole world's coastline), landcover (from satellites), and Natural Earth's lakes and borders on
//! the first zooms. It hardly changes, so it is taken from a finished archive of the same schema, Protomaps'
//! monthly one, and put into our tiles as it is.

use std::collections::HashMap;
use std::fs::File;
use std::io;
use std::os::unix::fs::FileExt;
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

use crate::blocks::gunzip;
use crate::bytes::Reader;
use crate::feature::{Attr, Layer, Value};
use crate::tile::TileId;

/// Up to this zoom lakes and borders are Natural Earth's (the schema has none from OSM there).
const NATURAL_EARTH: u8 = 5;

struct Entry {
    tile: u64,
    run: u64,
    offset: u64,
    len: u64,
}

pub struct Base {
    file: File,
    /// Of the header and the first directory, which know where everything else is: another archive has another one.
    pub fingerprint: u64,
    root: Arc<Vec<Entry>>,
    leaves_at: u64,
    tiles_at: u64,
    leaves: Mutex<HashMap<u64, Arc<Vec<Entry>>>>,
}

/// A feature out of the archive, its geometry still packed.
pub struct Ready {
    pub id: u64,
    pub attrs: Vec<Attr>,
    pub kind: u64,
    pub geometry: Vec<u8>,
}

fn broken() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "the archive with the ocean and the landcover is broken")
}

fn directory(data: &[u8]) -> io::Result<Vec<Entry>> {
    let data = gunzip(data)?;
    let mut r = Reader::new(&data);
    let n = r.count();
    let mut entries: Vec<Entry> = Vec::with_capacity(n);
    let mut tile = 0u64;
    for _ in 0..n {
        tile = tile.saturating_add(r.u());
        entries.push(Entry { tile, run: 0, offset: 0, len: 0 });
    }
    entries.iter_mut().for_each(|e| e.run = r.u());
    entries.iter_mut().for_each(|e| e.len = r.u());
    let mut end = 0u64;
    for e in &mut entries {
        // 0: right after the one before
        e.offset = match r.u() {
            0 => end,
            offset => offset - 1,
        };
        end = e.offset.saturating_add(e.len);
    }
    if r.ok() { Ok(entries) } else { Err(broken()) }
}

/// No tile and no directory is larger: a broken length isn't a reason to ask for all the memory there is.
const LARGEST: u64 = 64 << 20;

impl Base {
    pub fn open(path: &Path) -> io::Result<Base> {
        let file = File::open(path)?;
        let mut head = [0; 127];
        file.read_exact_at(&mut head, 0)?;
        let number = |at: usize| head[at..].first_chunk().map_or(0, |b| u64::from_le_bytes(*b));
        // version 3, directories and tiles in gzip
        if !head.starts_with(b"PMTiles\x03") || head[97] != 2 || head[98] != 2 {
            return Err(broken());
        }
        let base = Base {
            file,
            fingerprint: 0,
            root: Arc::new(Vec::new()),
            leaves_at: number(40),
            tiles_at: number(56),
            leaves: Mutex::default(),
        };
        let root = base.bytes(number(8), number(16))?;
        let fingerprint = (libdeflater::crc32(&head) as u64) << 32 | libdeflater::crc32(&root) as u64;
        Ok(Base { root: Arc::new(directory(&root)?), fingerprint, ..base })
    }

    fn bytes(&self, at: u64, len: u64) -> io::Result<Vec<u8>> {
        if len > LARGEST {
            return Err(broken());
        }
        let mut data = vec![0; len as usize];
        self.file.read_exact_at(&mut data, at)?;
        Ok(data)
    }

    fn tile(&self, tile: TileId) -> io::Result<Option<Vec<u8>>> {
        let Some((offset, len)) = self.find(tile.number())?.0 else { return Ok(None) };
        gunzip(&self.bytes(self.tiles_at.saturating_add(offset), len)?).map(Some)
    }

    /// Where a tile's bytes are, if it has any, and the first tile after it for which the answer can be another one.
    pub fn find(&self, number: u64) -> io::Result<(Option<(u64, u64)>, u64)> {
        let mut list = self.root.clone();
        let mut until = u64::MAX;
        for _ in 0..4 {
            let after = list.partition_point(|e| e.tile <= number);
            until = list.get(after).map_or(until, |e| e.tile.min(until));
            let Some(e) = after.checked_sub(1).map(|at| &list[at]) else { return Ok((None, until)) };
            if e.run > 0 {
                let end = e.tile.saturating_add(e.run);
                return Ok(if number < end { (Some((e.offset, e.len)), end) } else { (None, until) });
            }
            let leaves = || self.leaves.lock().unwrap_or_else(PoisonError::into_inner);
            let known = leaves().get(&e.offset).cloned();
            list = match known {
                Some(leaf) => leaf,
                None => {
                    let leaf = self.bytes(self.leaves_at.saturating_add(e.offset), e.len)?;
                    let leaf = Arc::new(directory(&leaf)?);
                    leaves().insert(e.offset, leaf.clone());
                    leaf
                }
            };
        }
        Err(broken())
    }

    /// The features a tile takes from here.
    pub fn features(&self, tile: TileId) -> io::Result<Vec<(Layer, Vec<Ready>)>> {
        let Some(data) = self.tile(tile)? else { return Ok(Vec::new()) };
        let mut out = Vec::new();
        let mut r = Reader::new(&data);
        while !r.is_empty() {
            match (r.u(), r.bytes()) {
                (0x1a, layer) => out.extend(features_of(layer, tile.z)?),
                _ => return Err(broken()),
            }
        }
        if r.ok() { Ok(out) } else { Err(broken()) }
    }
}

fn wanted(layer: Layer, z: u8, kind: Option<&str>, polygon: bool) -> bool {
    match layer {
        Layer::Landcover => true,
        Layer::Earth => polygon && kind == Some("earth"),
        Layer::Water => polygon && (kind == Some("ocean") || z <= NATURAL_EARTH),
        Layer::Boundaries => z <= NATURAL_EARTH,
        _ => false,
    }
}

fn features_of(data: &[u8], z: u8) -> io::Result<Option<(Layer, Vec<Ready>)>> {
    let (mut layer, mut features, mut keys, mut values) = (None, Vec::new(), Vec::new(), Vec::new());
    let mut r = Reader::new(data);
    while !r.is_empty() {
        match r.u() {
            0x0a => {
                layer = match r.bytes() {
                    b"boundaries" => Some(Layer::Boundaries),
                    b"earth" => Some(Layer::Earth),
                    b"landcover" => Some(Layer::Landcover),
                    b"water" => Some(Layer::Water),
                    _ => return Ok(None),
                }
            }
            0x12 => features.push(r.bytes()),
            0x1a => keys.push(String::from_utf8_lossy(r.bytes()).into_owned()),
            0x22 => values.push(value(r.bytes())),
            // the size of the grid: only ours can go into our tiles
            0x28 if r.u() == crate::mvt::EXTENT as u64 => {}
            0x78 => drop(r.u()),
            _ => return Err(broken()),
        }
    }
    let Some(layer) = layer.filter(|_| r.ok()) else { return Err(broken()) };
    let mut out = Vec::new();
    for data in features {
        let mut ready = Ready { id: 0, attrs: Vec::new(), kind: 0, geometry: Vec::new() };
        let mut r = Reader::new(data);
        while !r.is_empty() {
            match r.u() {
                0x08 => ready.id = r.u(),
                0x12 => {
                    let mut tags = Reader::new(r.bytes());
                    while !tags.is_empty() {
                        let (key, value) = (keys.get(tags.u() as usize), values.get(tags.u() as usize));
                        let (Some(key), Some(Some(value))) = (key, value) else { return Err(broken()) };
                        let (key, value) = (key.clone().into(), value.clone());
                        ready.attrs.push(Attr { key, value, min_zoom: 0 });
                    }
                }
                0x18 => ready.kind = r.u(),
                0x22 => ready.geometry = r.bytes().to_vec(),
                _ => return Err(broken()),
            }
        }
        if !r.ok() {
            return Err(broken());
        }
        let kind = ready.attrs.iter().find(|a| a.key == "kind").and_then(|a| match &a.value {
            Value::Str(s) => Some(s.as_str()),
            _ => None,
        });
        if wanted(layer, z, kind, ready.kind == 3) {
            out.push(ready);
        }
    }
    Ok((!out.is_empty()).then_some((layer, out)))
}

fn value(data: &[u8]) -> Option<Value> {
    let mut r = Reader::new(data);
    let value = match r.u() {
        0x0a => Value::Str(String::from_utf8_lossy(r.bytes()).into_owned()),
        0x15 => Value::Double(f32::from_le_bytes(*r.take(4).first_chunk()?) as f64),
        0x19 => Value::Double(f64::from_le_bytes(*r.take(8).first_chunk()?)),
        0x20 | 0x28 => Value::Int(r.u() as i64),
        0x30 => Value::Int(r.i()),
        0x38 => Value::Bool(r.u() != 0),
        _ => return None,
    };
    r.ok().then_some(value)
}
