//! A layer of tiles in a file: an ordinary PMTiles archive, one with tiles packed by `map-pack`, or a pack of heights.

use crate::png;
use map_pack::tables::{self, TableFile};
use openwebmap_tiles::convert::Result;
use openwebmap_tiles::pmtiles::{Entry, Reader, tile_id};
use openwebmap_tiles::terrain;
use owm_heights::place::ZOOM;
use owm_heights::reader::{self, Heights};
use owm_heights::tile::{SIZE, terrarium};
use owm_store::{Dataset, Range, Root, Store, TRAILER, Trailer, drive, retry};
use std::collections::HashMap;
use std::fs::File;
use std::os::unix::fs::FileExt;
use std::path::Path;
use std::sync::{Arc, Mutex};

/// How a terrain tile is drawn.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Image {
    WebP { quality: u8, method: u8 },
    Png { level: u8 },
}

/// How hard to pack what is made on request.
#[derive(Clone, Copy, Debug)]
pub struct Effort {
    /// Deflate's level for map tiles, 1 to 12.
    pub gzip: u8,
    pub image: Image,
}

impl Image {
    pub fn kind(self) -> &'static str {
        match self {
            Image::WebP { .. } => "image/webp",
            Image::Png { .. } => "image/png",
        }
    }
}

/// A tile as it goes to the app.
#[derive(Debug, PartialEq)]
pub struct Answer {
    pub bytes: Vec<u8>,
    pub kind: &'static str,
    pub gzip: bool,
}

enum Source {
    Archive(Archive),
    Packed(Archive, Vec<TableFile>),
    Heights { file: File, length: u64, root: u64 },
}

/// The same for all threads.
pub struct Layer {
    /// Another for other tiles: it is in each tile's address, so that an app may keep them for good.
    pub build: String,
    pub zooms: (u8, u8),
    /// West, south, east, north, if the file says so.
    pub bounds: Option<[f64; 4]>,
    source: Source,
}

struct Archive {
    reader: Reader,
    /// The latest leaf directories, by where they start.
    directories: Mutex<Vec<(u64, Arc<Vec<Entry>>)>>,
}

/// Leaf directories to keep (4,000 to 16,000 tiles each).
const DIRECTORIES: usize = 64;
/// More than the root of any pack has.
const ROOT: u64 = 64 << 20;
/// Blocks of heights in memory, for each thread.
const BLOCKS: usize = 8 << 20;

/// FNV-1a.
pub fn hash(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |h, &b| (h ^ u64::from(b)).wrapping_mul(0x100_0000_01b3))
}

impl Archive {
    fn directory(&self, at: u64, length: usize) -> Result<Arc<Vec<Entry>>> {
        let mut kept = self.directories.lock().unwrap();
        if let Some(i) = kept.iter().position(|(a, _)| *a == at) {
            let hit = kept.remove(i);
            let directory = hit.1.clone();
            kept.push(hit);
            return Ok(directory);
        }
        drop(kept);
        let directory = Arc::new(self.reader.directory(at, length)?);
        let mut kept = self.directories.lock().unwrap();
        if kept.len() >= DIRECTORIES {
            kept.remove(0);
        }
        kept.push((at, directory.clone()));
        Ok(directory)
    }

    fn tile(&self, id: u64) -> Result<Option<Vec<u8>>> {
        let header = self.reader.header();
        let (mut at, mut length) = header.root();
        for _ in 0..4 {
            let directory = self.directory(at, length as usize)?;
            let Some(last) = directory.partition_point(|e| e.tile_id <= id).checked_sub(1) else {
                return Ok(None);
            };
            let e = directory[last];
            if e.run_length > 0 {
                let there = id - e.tile_id < u64::from(e.run_length);
                return there.then(|| self.reader.read(&e)).transpose();
            }
            (at, length) = (header.leaves().0 + e.offset, e.length.into());
        }
        Err("directories nested too deep".into())
    }
}

impl Layer {
    pub fn open(path: &Path) -> Result<Layer> {
        let file = File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
        let mut start = [0; 7];
        file.read_exact_at(&mut start, 0)?;
        if &start != b"PMTiles" {
            let length = file.metadata()?.len();
            let mut end = [0; TRAILER];
            file.read_exact_at(&mut end, length.checked_sub(TRAILER as u64).ok_or("the pack is too short")?)?;
            let root = Trailer::parse(&end).ok_or("neither an archive nor a pack")?.root;
            // the root has a checksum of every directory, which have those of the blocks
            let size =
                length.checked_sub(root).filter(|s| *s <= ROOT).ok_or("a damaged pack: no root there")?;
            let mut bytes = vec![0; size as usize];
            file.read_exact_at(&mut bytes, root)?;
            let build = format!("{:016x}", hash(&bytes));
            let bounds = reader::bounds(&Root::parse(&bytes).ok_or("a damaged pack")?);
            let source = Source::Heights { file, length, root };
            return Ok(Layer { build, zooms: (0, ZOOM as u8 + 1), bounds, source });
        }
        let reader = Reader::open(path)?;
        let h = reader.header().clone();
        let degrees = |at: usize| f64::from(i32::from_le_bytes(h.0[at..at + 4].try_into().unwrap())) / 1e7;
        let bounds = Some([102, 106, 110, 114].map(degrees));
        let tables = match h.0[98..100] == map_pack::TILES {
            true => tables::beside(path, &reader)?,
            false => vec![],
        };
        // (nothing in an archive tells its tiles' content, and reading all of it takes too long: so its length and
        // when it was written. A copy with another date is another build, which only costs the caches)
        let all = [&h.0[..], reader.identity.as_bytes()].concat();
        let archive = Archive { reader, directories: Mutex::default() };
        let source = match tables.is_empty() {
            true => Source::Archive(archive),
            false => Source::Packed(archive, tables),
        };
        Ok(Layer { build: format!("{:016x}", hash(&all)), zooms: (h.0[100], h.0[101]), bounds, source })
    }

    /// Tiles with the same number come from the same block. The thread that made one of them still has it unpacked.
    pub fn neighbours(&self, (z, x, y): (u8, u32, u32)) -> u64 {
        match self.source {
            Source::Heights { .. } if z > 0 => tile_id(z - 1, x / 2, y / 2),
            _ => tile_id(z, x, y),
        }
    }

    /// Where a finished tile belongs on the shelf; `None` for a layer whose tiles are made as fast as read.
    pub fn shelf_name(&self, (z, x, y): (u8, u32, u32), effort: Effort) -> Option<String> {
        let Source::Heights { .. } = self.source else { return None };
        let image = match effort.image {
            Image::WebP { quality, method } => format!("webp-{quality}-{method}"),
            Image::Png { level } => format!("png-{level}"),
        };
        Some(format!("{}-{image}/{z}/{x}/{y}", self.build))
    }

    pub fn worker(&self) -> Worker<'_> {
        let state = match &self.source {
            Source::Archive(_) => State::None,
            Source::Packed(_, files) => {
                State::Map(files.iter().map(|f| (f.zooms, owm_map::Decoder::new(&f.tables))).collect())
            }
            Source::Heights { length, root, .. } => {
                let store = Store::new(BLOCKS);
                let heights = Heights::new(Dataset(vec![store.open(*length, *root)]));
                State::Heights(Box::new((store, heights)))
            }
        };
        Worker { layer: self, state }
    }
}

enum State<'a> {
    None,
    Map(Vec<((u8, u8), owm_map::Decoder<'a>)>),
    Heights(Box<(Store, Heights)>),
}

/// A layer in the hands of one thread.
pub struct Worker<'a> {
    pub layer: &'a Layer,
    state: State<'a>,
}

/// A tile before it is packed for the way.
pub enum Raw {
    /// As it was in the archive.
    Ready(Answer),
    Map(Vec<u8>),
    /// Colours of a terrain tile.
    Terrain(Vec<u8>),
}

impl Worker<'_> {
    /// What the file has of this tile, unpacked.
    pub fn raw(&mut self, z: u8, x: u32, y: u32) -> Result<Option<Raw>> {
        if z > self.layer.zooms.1 || u64::from(x.max(y)) >> z > 0 {
            return Ok(None);
        }
        match (&self.layer.source, &mut self.state) {
            (Source::Archive(a), _) => {
                let header = a.reader.header();
                let kind = match header.0[99] {
                    1 => "application/vnd.mapbox-vector-tile",
                    2 => "image/png",
                    4 => "image/webp",
                    _ => "application/octet-stream",
                };
                let answer = |bytes| Raw::Ready(Answer { bytes, kind, gzip: header.0[98] == 2 });
                Ok(a.tile(tile_id(z, x, y))?.map(answer))
            }
            (Source::Packed(a, _), State::Map(decoders)) => {
                let Some(bytes) = a.tile(tile_id(z, x, y))? else { return Ok(None) };
                let decoder = decoders.iter_mut().find(|d| (d.0.0..=d.0.1).contains(&z));
                Ok(Some(Raw::Map(decoder.ok_or("no tables for this zoom")?.1.decode(&bytes)?)))
            }
            (Source::Heights { file, .. }, State::Heights(state)) => {
                let (store, heights) = &**state;
                let read = |r: Range| {
                    let mut bytes = vec![0; r.len];
                    file.read_exact_at(&mut bytes, r.offset).ok()?;
                    Some(bytes)
                };
                let job = &mut retry(|s: &Store| heights.tile(s, z.into(), x, y));
                let tile = drive(store, job, 0, read).ok_or("the pack is damaged")?.0;
                Ok(tile.map(|h| Raw::Terrain(terrarium(&h))))
            }
            _ => unreachable!("a worker has its layer's state"),
        }
    }

    /// The tile as the app gets it; `None` if there is none.
    pub fn tile(&mut self, (z, x, y): (u8, u32, u32), effort: Effort) -> Result<Option<Answer>> {
        self.raw(z, x, y)?.map(|raw| pack(raw, effort)).transpose()
    }

    /// The tiles of an archive, one after the other; none of a pack.
    pub fn all(&self) -> Result<Vec<(u8, u32, u32)>> {
        let (Source::Archive(a) | Source::Packed(a, _)) = &self.layer.source else { return Ok(vec![]) };
        let mut out = vec![];
        for e in a.reader.entries() {
            let e = e?;
            out.extend((e.tile_id..e.tile_id + u64::from(e.run_length)).map(openwebmap_tiles::pmtiles::zxy));
        }
        Ok(out)
    }
}

/// Packs a tile for the way to the app.
pub fn pack(raw: Raw, effort: Effort) -> Result<Answer> {
    Ok(match raw {
        Raw::Ready(answer) => answer,
        Raw::Map(mvt) => {
            Answer { bytes: gzip(&mvt, effort.gzip)?, kind: "application/vnd.mapbox-vector-tile", gzip: true }
        }
        Raw::Terrain(rgb) => {
            let bytes = match effort.image {
                Image::WebP { quality, method } => {
                    terrain::image(&rgb, SIZE as i32, SIZE as i32, quality.into(), method.into())?
                }
                Image::Png { level } => png::encode(&rgb, SIZE, level.into())?,
            };
            Answer { bytes, kind: effort.image.kind(), gzip: false }
        }
    })
}

fn gzip(bytes: &[u8], level: u8) -> Result<Vec<u8>> {
    let level = libdeflater::CompressionLvl::new(level.into()).map_err(|_| "no such level")?;
    let mut c = libdeflater::Compressor::new(level);
    let mut out = vec![0; c.gzip_compress_bound(bytes.len())];
    let n = c.gzip_compress(bytes, &mut out).map_err(|e| format!("gzip: {e:?}"))?;
    out.truncate(n);
    Ok(out)
}

/// The layers by name.
pub type Layers = HashMap<String, Layer>;
