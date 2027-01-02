//! The files with the tables: one for each group of zooms whose tiles are alike.

use openwebmap_tiles::convert::{Result, split_zooms};
use openwebmap_tiles::pmtiles::{Entry, Reader, gunzip, zoom_of};
use owm_map::Tables;
use serde_json::Value;
use std::path::Path;

const GROUPS: [(u8, u8); 4] = [(0, 12), (13, 13), (14, 14), (15, 15)];
/// Tiles to train a group with, about.
const SAMPLE: u64 = 4000;

pub struct TableFile {
    /// The first and the last.
    pub zooms: (u8, u8),
    /// With a hash of its bytes: another content is another name.
    pub name: String,
    bytes: Vec<u8>,
    pub tables: Tables,
}

pub fn of_zoom(files: &[TableFile], z: u8) -> Result<&TableFile> {
    let file = files.iter().find(|f| (f.zooms.0..=f.zooms.1).contains(&z));
    file.ok_or_else(|| format!("no tables for zoom {z}").into())
}

/// FNV-1a.
fn hash(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |h, &b| (h ^ u64::from(b)).wrapping_mul(0x100_0000_01b3))
}

impl TableFile {
    fn new(zooms: (u8, u8), bytes: Vec<u8>) -> Result<Self> {
        let tables = Tables::from_bytes(&bytes)?;
        Ok(TableFile {
            zooms,
            name: format!("z{}-{}.{:016x}.tables", zooms.0, zooms.1, hash(&bytes)),
            bytes,
            tables,
        })
    }

    pub fn size(&self) -> u64 {
        self.bytes.len() as u64
    }

    /// The zooms are in its name.
    pub fn read(path: &Path) -> Result<Self> {
        let bytes = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let zooms = name.strip_prefix('z').and_then(|n| n.split_once('.')?.0.split_once('-'));
        let zooms = zooms.and_then(|(a, b)| Some((a.parse().ok()?, b.parse().ok()?)));
        let file = TableFile::new(zooms.ok_or_else(|| format!("{name}: not a name of tables"))?, bytes)?;
        if file.name != name {
            Err(format!("{name}: other bytes than its name says").into())
        } else {
            Ok(file)
        }
    }

    pub fn write(&self, dir: &Path) -> Result<()> {
        // (complete or not there)
        let part = dir.join(format!("{}.part", self.name));
        std::fs::write(&part, &self.bytes)?;
        Ok(std::fs::rename(&part, dir.join(&self.name))?)
    }
}

/// The tables of a packed archive.
pub fn beside(archive: &Path, reader: &Reader) -> Result<Vec<TableFile>> {
    let metadata: Value = serde_json::from_slice(&reader.metadata()?)?;
    let ours = &metadata[crate::METADATA];
    if ours["format"] != crate::FORMAT || reader.header().0[98..100] != crate::TILES {
        return Err(format!("{}: not an archive of this version", archive.display()).into());
    }
    let files = ours["tables"].as_array().ok_or("no tables")?.iter().map(|t| {
        let name = Path::new(t["file"].as_str().ok_or("tables without a name")?);
        // (not a path to anywhere)
        let file =
            TableFile::read(&archive.with_file_name(name.file_name().ok_or("tables without a name")?))?;
        let zooms = [&t["minzoom"], &t["maxzoom"]].map(Value::as_u64);
        let same = zooms == [file.zooms.0, file.zooms.1].map(|z| Some(u64::from(z)));
        if same { Ok(file) } else { Err(format!("{}: for other zooms", file.name).into()) }
    });
    files.collect()
}

/// Trains tables for every group of zooms in the archive. The same archive gives the same tables.
pub fn train(reader: &Reader) -> Result<Vec<TableFile>> {
    let mut files = vec![];
    for zooms in GROUPS {
        let tiles = sample(reader, zooms)?;
        if tiles.is_empty() {
            continue;
        }
        let (tables, refused) = Tables::train(tiles.iter().map(|t| &t[..]));
        let file = TableFile::new(zooms, tables.to_bytes())?;
        println!(
            "{}: {} B, from {} tiles, {refused} more don't fit",
            file.name,
            file.bytes.len(),
            tiles.len() - refused
        );
        files.push(file);
    }
    Ok(files)
}

/// Half of the sample are tiles drawn alike, and half by their bytes: small tiles are many, large ones the
/// most of the archive.
fn sample(reader: &Reader, zooms: (u8, u8)) -> Result<Vec<Vec<u8>>> {
    // (bytes that many tiles share count once: they come after the first time they are stored. Once in each group:
    // one that has only bytes of the zooms above needs tables too)
    let tiles = || {
        let mut end = 0;
        split_zooms(reader).filter(move |e| {
            let Ok(e) = e else { return true };
            if !(zooms.0..=zooms.1).contains(&zoom_of(e.tile_id)) {
                return false;
            }
            let new = e.offset >= end;
            end = end.max(e.offset + u64::from(e.length));
            new
        })
    };
    let (mut count, mut bytes) = (0u64, 0u64);
    for e in tiles() {
        count += 1;
        bytes += u64::from(e?.length);
    }
    let mut out = vec![];
    let (mut i, mut at) = (0, 0);
    // every so many tiles, and every so many bytes; a spread that needs no random numbers
    let taken =
        |position: u64, of: u64| (u128::from(position) * u128::from(SAMPLE / 2)).div_ceil(of.max(1).into());
    for e in tiles() {
        let e: Entry = e?;
        let next = at + u64::from(e.length);
        if taken(i, count) < taken(i + 1, count) || taken(at, bytes) < taken(next, bytes) {
            out.push(gunzip(&reader.read(&e)?)?);
        }
        i += 1;
        at = next;
    }
    Ok(out)
}
