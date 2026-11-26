//! On-disk layout of an index directory. Everything except `meta.json` is memory-mapped by the
//! server, so its resident memory stays small and the kernel's page cache decides what's hot.
//!
//! - `tantivy/`   inverted index (terms → document ids). Document id = rank by importance.
//! - `docs.bin`   one fixed 32-byte [`DocRec`] per document id
//! - `info.bin`   one JSON [`Info`] per document (output fields + rescoring data)
//! - `parts.bin`/`parts.idx`  interned address parts (city, county … with their names per language)
//! - `strings.bin`/`strings.idx`  interned short strings (postcodes and long house numbers)
//! - `hn.bin`     32-byte [`Hn`] house numbers, grouped per street document
//! - `rev.bin`    16-byte [`Rev`] points sorted by z16 cell, for reverse geocoding
//! - `meta.json`  [`Meta`]: languages, country names, tag table, counts

use std::collections::BTreeMap;
use std::fs::File;
use std::io;
use std::path::Path;

use memmap2::Mmap;
use serde::{Deserialize, Serialize};

use crate::dump::Names;

/// 2: house parts (hnparts.*), merged-way points, house numbers of named places point to them
pub const VERSION: u32 = 2;

/// docs.bin record
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct DocRec {
    pub lon: i32,
    pub lat: i32,
    pub importance: f32,
    /// index into Meta.kv ("key=value")
    pub kv: u32,
    pub info_off: u64,
    pub info_len: u32,
    /// index into Meta.countries_order
    pub country: u16,
    /// index into KINDS
    pub kind: u8,
    pub flags: u8,
}

pub const DOC_SIZE: usize = 32;

/// Flags of a document
pub const F_STREET: u8 = 1;
/// a street only known from addr:street of its houses: found to look up house numbers, never
/// shown itself
pub const F_HIDDEN: u8 = 2;
pub const F_POSTCODE: u8 = 4;
pub const F_HAS_HN: u8 = 8;

pub const KINDS: [&str; 9] =
    ["house", "street", "locality", "district", "city", "county", "state", "country", "other"];

/// The type name of a kind index (KINDS), "other" for anything unknown.
pub fn kind_name(k: u8) -> &'static str {
    KINDS.get(k as usize).copied().unwrap_or("other")
}

pub fn kind_index(k: &str) -> u8 {
    KINDS.iter().position(|x| *x == k).unwrap_or(8) as u8
}

pub const COORD_SCALE: f64 = 1e7;

pub fn enc_coord(v: f64) -> i32 {
    (v * COORD_SCALE).round() as i32
}

pub fn dec_coord(v: i32) -> f64 {
    v as f64 / COORD_SCALE
}

impl DocRec {
    pub fn write(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.lon.to_le_bytes());
        out.extend_from_slice(&self.lat.to_le_bytes());
        out.extend_from_slice(&self.importance.to_le_bytes());
        out.extend_from_slice(&self.kv.to_le_bytes());
        out.extend_from_slice(&self.info_off.to_le_bytes());
        out.extend_from_slice(&self.info_len.to_le_bytes());
        out.extend_from_slice(&self.country.to_le_bytes());
        out.push(self.kind);
        out.push(self.flags);
    }

    pub fn read(b: &[u8]) -> DocRec {
        let i32_at = |o: usize| i32::from_le_bytes(b[o..o + 4].try_into().unwrap());
        let u32_at = |o: usize| u32::from_le_bytes(b[o..o + 4].try_into().unwrap());
        DocRec {
            lon: i32_at(0),
            lat: i32_at(4),
            importance: f32::from_le_bytes(b[8..12].try_into().unwrap()),
            kv: u32_at(12),
            info_off: u64::from_le_bytes(b[16..24].try_into().unwrap()),
            info_len: u32_at(24),
            country: u16::from_le_bytes(b[28..30].try_into().unwrap()),
            kind: b[30],
            flags: b[31],
        }
    }
}

/// Output fields of a document and what the rescoring needs, as JSON in info.bin.
#[derive(Serialize, Deserialize, Default, Debug, Clone)]
pub struct Info {
    /// "N123" / "W1" / "R7", empty if none
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub o: String,
    pub k: String,
    pub v: String,
    #[serde(default, skip_serializing_if = "Names::is_empty")]
    pub n: Names,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hn: Option<String>,
    /// street names (for POIs and addresses; a street's own name is in `n`)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub s: Option<Names>,
    /// part ids of locality, district, city, county, state (0 = none)
    #[serde(default)]
    pub a: [u32; 5],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pc: Option<String>,
    pub cc: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub x: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub e: Option<[f64; 4]>,
    /// house numbers: first index in hn.bin and count
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h: Option<(u64, u32)>,
    /// folded address terms for rescoring: names of city, district, locality, county, state in
    /// all languages, postcode (with and without space)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub r: Vec<String>,
    /// centroids of the other ways merged into this street (shown when nearer to the map)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pts: Vec<[f32; 2]>,
}

/// hn.bin record: one house number of a street
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Hn {
    pub lon: i32,
    pub lat: i32,
    /// OSM id; type in the top two bits (1 node, 2 way, 3 relation, 0 none)
    pub osm: u64,
    /// up to 8 bytes inline (zero padded); longer: [0xFF, string id (u32 LE), 0, 0, 0]
    pub hn: [u8; 8],
    /// strings id of the postcode, u32::MAX if none
    pub postcode: u32,
    /// the street document
    pub street: u32,
}

pub const HN_SIZE: usize = 32;

impl Hn {
    pub fn write(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.lon.to_le_bytes());
        out.extend_from_slice(&self.lat.to_le_bytes());
        out.extend_from_slice(&self.osm.to_le_bytes());
        out.extend_from_slice(&self.hn);
        out.extend_from_slice(&self.postcode.to_le_bytes());
        out.extend_from_slice(&self.street.to_le_bytes());
    }

    pub fn read(b: &[u8]) -> Hn {
        Hn {
            lon: i32::from_le_bytes(b[0..4].try_into().unwrap()),
            lat: i32::from_le_bytes(b[4..8].try_into().unwrap()),
            osm: u64::from_le_bytes(b[8..16].try_into().unwrap()),
            hn: b[16..24].try_into().unwrap(),
            postcode: u32::from_le_bytes(b[24..28].try_into().unwrap()),
            street: u32::from_le_bytes(b[28..32].try_into().unwrap()),
        }
    }
}

pub fn enc_osm(osm: &str) -> u64 {
    let t = match osm.as_bytes().first() {
        Some(b'N') => 1u64,
        Some(b'W') => 2,
        Some(b'R') => 3,
        _ => return 0,
    };
    match osm[1..].parse::<u64>() {
        Ok(id) if id < (1 << 62) => (t << 62) | id,
        _ => 0,
    }
}

/// Hn.osm of a house number that belongs to a named place: no OSM id of its own, but the
/// place's document id (type bits 0, this bit set).
pub const HN_DOC: u64 = 1 << 61;

/// Written by the builder until the place's document id is known; never a document id.
pub const HN_DOC_UNLINKED: u64 = HN_DOC | u32::MAX as u64;

pub fn hn_doc(osm: u64) -> Option<u32> {
    let id = (osm & 0xFFFF_FFFF) as u32;
    (osm >> 62 == 0 && osm & HN_DOC != 0 && id != u32::MAX).then_some(id)
}

pub fn dec_osm(v: u64) -> Option<(&'static str, u64)> {
    let t = match v >> 62 {
        1 => "N",
        2 => "W",
        3 => "R",
        _ => return None,
    };
    Some((t, v & ((1 << 62) - 1)))
}

/// rev.bin record
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rev {
    pub cell: u32,
    pub lon: i32,
    pub lat: i32,
    /// document id, or (with REV_HN set) index into hn.bin
    pub r: u32,
}

pub const REV_SIZE: usize = 16;
pub const REV_HN: u32 = 1 << 31;
pub const REV_ZOOM: u32 = 16;

impl Rev {
    pub fn write(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.cell.to_le_bytes());
        out.extend_from_slice(&self.lon.to_le_bytes());
        out.extend_from_slice(&self.lat.to_le_bytes());
        out.extend_from_slice(&self.r.to_le_bytes());
    }

    pub fn read(b: &[u8]) -> Rev {
        Rev {
            cell: u32::from_le_bytes(b[0..4].try_into().unwrap()),
            lon: i32::from_le_bytes(b[4..8].try_into().unwrap()),
            lat: i32::from_le_bytes(b[8..12].try_into().unwrap()),
            r: u32::from_le_bytes(b[12..16].try_into().unwrap()),
        }
    }
}

/// Web-mercator tile of a point.
pub fn tile(lon: f64, lat: f64, z: u32) -> (u32, u32) {
    let n = (1u64 << z) as f64;
    let lat = lat.clamp(-85.0511, 85.0511);
    let x = ((lon + 180.0) / 360.0 * n).floor().clamp(0.0, n - 1.0);
    let y =
        ((1.0 - lat.to_radians().tan().asinh() / std::f64::consts::PI) / 2.0 * n).floor().clamp(0.0, n - 1.0);
    (x as u32, y as u32)
}

pub fn rev_cell(x: u32, y: u32) -> u32 {
    (x << REV_ZOOM) | y
}

/// Cell levels with an index term (`g` field) for location-biased candidate retrieval.
pub const CELL_LEVELS: [u32; 5] = [4, 7, 10, 12, 14];

pub fn cell_term(z: u32, x: u32, y: u32) -> String {
    format!("{z}/{x}/{y}")
}

#[derive(Serialize, Deserialize, Default, Debug)]
pub struct Meta {
    pub version: u32,
    pub languages: Vec<String>,
    /// country code → names
    pub countries: BTreeMap<String, Names>,
    /// DocRec.country → country code
    pub country_codes: Vec<String>,
    /// DocRec.kv → "key=value"
    pub kv: Vec<String>,
    pub docs: u64,
    pub housenumbers: u64,
    pub rev_points: u64,
    pub parts: u64,
    pub strings: u64,
    #[serde(default)]
    pub data_timestamp: String,
    #[serde(default)]
    pub built: String,
}

/// A file of variable-length records with a u64 offset index (n + 1 offsets).
pub struct Table {
    data: Option<Mmap>,
    idx: Option<Mmap>,
}

fn map(path: &Path) -> io::Result<Option<Mmap>> {
    let f = File::open(path)?;
    if f.metadata()?.len() == 0 {
        return Ok(None);
    }
    // SAFETY: the index files are written once by the builder and swapped in atomically; they
    // are never modified while mapped.
    let m = unsafe { Mmap::map(&f)? };
    // lookups are random: without this the kernel reads ~128 KB around every page fault,
    // which wastes the page cache (measured: 12 MB read per query instead of a few hundred KB)
    let _ = m.advise(memmap2::Advice::Random);
    Ok(Some(m))
}

pub fn map_file(path: &Path) -> io::Result<Option<Mmap>> {
    map(path)
}

impl Table {
    pub fn empty() -> Table {
        Table { data: None, idx: None }
    }

    pub fn open(dir: &Path, name: &str) -> io::Result<Table> {
        Ok(Table {
            data: map(&dir.join(format!("{name}.bin")))?,
            idx: map(&dir.join(format!("{name}.idx")))?,
        })
    }

    pub fn get(&self, i: usize) -> Option<&[u8]> {
        let idx = self.idx.as_ref()?;
        let data = self.data.as_ref()?;
        if i + 1 >= idx.len() / 8 {
            return None;
        }
        let at = |j: usize| u64::from_le_bytes(idx[j * 8..j * 8 + 8].try_into().unwrap()) as usize;
        data.get(at(i)..at(i + 1))
    }

    pub fn get_str(&self, i: usize) -> Option<&str> {
        self.get(i).and_then(|b| std::str::from_utf8(b).ok())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_roundtrip() {
        let d = DocRec {
            lon: -1,
            lat: 2,
            importance: 0.5,
            kv: 7,
            info_off: 1 << 40,
            info_len: 99,
            country: 3,
            kind: 4,
            flags: 9,
        };
        let mut b = Vec::new();
        d.write(&mut b);
        assert_eq!(b.len(), DOC_SIZE);
        assert_eq!(DocRec::read(&b), d);
        let h = Hn { lon: 1, lat: 2, osm: enc_osm("W12"), hn: *b"12a\0\0\0\0\0", postcode: 5, street: 6 };
        b.clear();
        h.write(&mut b);
        assert_eq!(b.len(), HN_SIZE);
        assert_eq!(Hn::read(&b), h);
        assert_eq!(dec_osm(h.osm), Some(("W", 12)));
        let r = Rev { cell: 5, lon: -3, lat: 4, r: REV_HN | 2 };
        b.clear();
        r.write(&mut b);
        assert_eq!(b.len(), REV_SIZE);
        assert_eq!(Rev::read(&b), r);
    }

    #[test]
    fn tiles() {
        assert_eq!(tile(0.0, 0.0, 1), (1, 1));
        assert_eq!(tile(-180.0, 85.0, 2), (0, 0));
        let (x, y) = tile(6.95, 50.94, 16);
        assert_eq!((x / 2, y / 2), tile(6.95, 50.94, 15));
        assert_eq!(x, 34033);
    }
}
