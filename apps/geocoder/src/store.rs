//! On-disk layout of an index directory. Everything except `meta.json` is memory-mapped by the
//! server, so its resident memory stays small and the kernel's page cache decides what's hot.
//!
//! - `tantivy/`   inverted index (terms → document ids). Document id = rank by importance.
//! - `docs.bin`   one fixed 32-byte [`DocRec`] per document id
//! - `info.bin`   one JSON [`Info`] per document (output fields + rescoring data), each
//!   compressed on its own with zstd and the dictionary `info.dict` (trained on the index's own
//!   records; ~4x smaller than the JSON, and a lookup decompresses ~250 bytes), without the
//!   frame's 4 magic bytes
//! - `parts.bin`/`parts.idx`  interned address parts (city, county … with their names per language)
//! - `terms.bin`/`terms.idx`  interned rescoring terms of an address (Info.t; the postcode's
//!   terms are added when read, see [`rescoring_terms`])
//! - `strings.bin`/`strings.idx`  interned short strings (postcodes and long house numbers)
//! - `hn.bin`     house numbers ([`HnRec`]), grouped per street document, in blocks of
//!   [`HN_BLOCK`] records coded as differences to the record before ([`pack_hn_block`]; ~11
//!   bytes per house instead of 23); `hnblocks.bin` holds each block's offset (u64, and the end)
//! - `hnstreets.bin`  8-byte (first house number, street document) per street with house numbers
//! - `hnparts.bin`/`hnparts.idx`  interned own locality and district of house numbers
//! - `rev.bin`    8-byte [`Rev`] points sorted by z16 cell, for reverse geocoding; their cells,
//!   first points and coordinate bases in `revcells.bin` (16 bytes per cell)
//! - `meta.json`  [`Meta`]: languages, country names, tag table, counts

use std::fs::File;
use std::io;
use std::ops::Deref;
use std::path::Path;

use memmap2::Mmap;

pub use owm_search::model::*;

use crate::wire::{get_varint, put_varint};

/// 2: house parts (hnparts.*), merged-way points, house numbers of named places point to them
/// 3: compressed info.bin (info.dict), rescoring terms interned (terms.*), 23-byte house numbers
///    with their street in hnstreets.bin, 8-byte reverse points with a cell table (revcells.bin)
pub const VERSION: u32 = 3;

/// docs.bin record: a document and where its details are in info.bin
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct DocRec {
    pub doc: Doc,
    pub info_off: u64,
    pub info_len: u32,
}

impl Deref for DocRec {
    type Target = Doc;
    fn deref(&self) -> &Doc {
        &self.doc
    }
}

pub const DOC_SIZE: usize = 32;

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
            doc: Doc {
                lon: i32_at(0),
                lat: i32_at(4),
                importance: f32::from_le_bytes(b[8..12].try_into().unwrap()),
                kv: u32_at(12),
                country: u16::from_le_bytes(b[28..30].try_into().unwrap()),
                kind: b[30],
                flags: b[31],
            },
            info_off: u64::from_le_bytes(b[16..24].try_into().unwrap()),
            info_len: u32_at(24),
        }
    }
}

/// A house number of a street (from hn.bin and hnstreets.bin).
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
    /// id + 1 in hnparts of the house's own [locality, district] (0 = none)
    pub parts: u32,
}

/// A house number as the build writes it to its temporary file (23 bytes, so that it can be
/// patched in place): lon, lat (i32), OSM id (40 bits, [`osm40`]), house number (4 bytes: inline,
/// zero padded, or 0xFF + strings id in 24 bits), postcode (strings id in 24 bits, 0xFFFFFF
/// none), parts (24 bits). hn.bin packs them in blocks ([`pack_hn_block`]); the street is in
/// hnstreets.bin.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct HnRec {
    pub lon: i32,
    pub lat: i32,
    /// Hn.osm (decoded)
    pub osm: u64,
    pub hn: [u8; 4],
    /// strings id, u32::MAX if none
    pub postcode: u32,
    pub parts: u32,
}

pub const HN_SIZE: usize = 23;
/// largest strings / hnparts id a house number record can hold
pub const HN_MAX_ID: u32 = 0xFF_FFFE;
const U24_NONE: u32 = 0xFF_FFFF;

fn u24(b: &[u8]) -> u32 {
    u32::from_le_bytes([b[0], b[1], b[2], 0])
}

impl HnRec {
    /// Fails for an OSM id or string id the record has no room for.
    pub fn write(&self, out: &mut Vec<u8>) -> io::Result<()> {
        let pc = if self.postcode == u32::MAX { U24_NONE } else { self.postcode };
        if (self.postcode != u32::MAX && self.postcode > HN_MAX_ID) || self.parts > HN_MAX_ID {
            return Err(io::Error::other("more than 2^24 postcodes or house parts"));
        }
        out.extend_from_slice(&self.lon.to_le_bytes());
        out.extend_from_slice(&self.lat.to_le_bytes());
        out.extend_from_slice(&osm40(self.osm)?);
        out.extend_from_slice(&self.hn);
        out.extend_from_slice(&pc.to_le_bytes()[..3]);
        out.extend_from_slice(&self.parts.to_le_bytes()[..3]);
        Ok(())
    }

    pub fn read(b: &[u8]) -> HnRec {
        let pc = u24(&b[17..20]);
        HnRec {
            lon: i32::from_le_bytes(b[0..4].try_into().unwrap()),
            lat: i32::from_le_bytes(b[4..8].try_into().unwrap()),
            osm: osm64(b[8..13].try_into().unwrap()),
            hn: b[13..17].try_into().unwrap(),
            postcode: if pc == U24_NONE { u32::MAX } else { pc },
            parts: u24(&b[20..23]),
        }
    }
}

/// Hn.osm in 40 bits: type (2 bits), HN_DOC (1 bit), id (37 bits: OSM ids up to 137 billion;
/// in 2026 nodes are at 14 billion).
pub fn osm40(v: u64) -> io::Result<[u8; 5]> {
    let id = v & (HN_DOC - 1);
    if id >= 1 << 37 {
        return Err(io::Error::other(format!("OSM id {id} too large for a house number record")));
    }
    let x = (v >> 62) << 38 | ((v & HN_DOC != 0) as u64) << 37 | id;
    Ok(x.to_le_bytes()[..5].try_into().unwrap())
}

fn osm64(b: [u8; 5]) -> u64 {
    let x = u64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], 0, 0, 0]);
    (x >> 38) << 62 | ((x >> 37) & 1) << 61 | (x & ((1 << 37) - 1))
}

/// hnstreets.bin record: the first house number of a street and the street's document.
pub const HN_STREET_SIZE: usize = 8;

/// House numbers per block of hn.bin: a lookup decodes up to this many.
pub const HN_BLOCK: usize = 16;

// what a packed record's first byte says
/// lon and lat as i32 (else: differences to the previous record, zigzag varints)
const P_ABS: u8 = 1;
/// the OSM id in 5 bytes (else: the difference of the id, same type, zigzag varint)
const P_OSM: u8 = 2;
/// a postcode follows (u24), else the previous record's
const P_PC: u8 = 4;
/// parts follow (u24), else the previous record's
const P_PARTS: u8 = 8;

fn zigzag(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}

fn unzigzag(v: u64) -> i64 {
    (v >> 1) as i64 ^ -((v & 1) as i64)
}

fn varint_len(v: u64) -> usize {
    (64 - v.max(1).leading_zeros() as usize).div_ceil(7)
}

/// Packs up to HN_BLOCK records: per record a flag byte (P_*), the coordinates, the OSM id, the
/// house number (a number without leading zero: varint n << 1; else varint len << 1 | 1 and its
/// 4-byte field's bytes), postcode and parts when they changed. The first record of a block
/// is complete.
pub fn pack_hn_block(recs: &[HnRec], out: &mut Vec<u8>) -> io::Result<()> {
    let mut prev: Option<&HnRec> = None;
    for r in recs {
        let mut flags = 0u8;
        let (dlon, dlat) = match prev {
            Some(p) => (zigzag(r.lon as i64 - p.lon as i64), zigzag(r.lat as i64 - p.lat as i64)),
            None => (u64::MAX, u64::MAX),
        };
        if prev.is_none() || varint_len(dlon) + varint_len(dlat) >= 8 {
            flags |= P_ABS;
        }
        let id = |v: u64| (v & (HN_DOC - 1)) as i64;
        let kind = |v: u64| v >> 61;
        let dosm = prev.filter(|p| kind(p.osm) == kind(r.osm)).map(|p| zigzag(id(r.osm) - id(p.osm)));
        if dosm.is_none_or(|d| varint_len(d) >= 5) {
            flags |= P_OSM;
        }
        if prev.is_none_or(|p| p.postcode != r.postcode) {
            flags |= P_PC;
        }
        if prev.is_none_or(|p| p.parts != r.parts) {
            flags |= P_PARTS;
        }
        out.push(flags);
        if flags & P_ABS != 0 {
            out.extend_from_slice(&r.lon.to_le_bytes());
            out.extend_from_slice(&r.lat.to_le_bytes());
        } else {
            put_varint(out, dlon);
            put_varint(out, dlat);
        }
        match dosm {
            Some(d) if flags & P_OSM == 0 => put_varint(out, d),
            _ => out.extend_from_slice(&osm40(r.osm)?),
        }
        let end = if r.hn[0] == 0xFF { 4 } else { r.hn.iter().position(|b| *b == 0).unwrap_or(4) };
        let text = &r.hn[..end];
        let number =
            (r.hn[0] != 0xFF && !text.is_empty() && text[0] != b'0' && text.iter().all(u8::is_ascii_digit))
                .then(|| text.iter().fold(0u64, |n, d| n * 10 + (d - b'0') as u64));
        match number {
            Some(n) => put_varint(out, n << 1),
            None => {
                put_varint(out, (text.len() as u64) << 1 | 1);
                out.extend_from_slice(text);
            }
        }
        let pc = if r.postcode == u32::MAX { U24_NONE } else { r.postcode };
        if (r.postcode != u32::MAX && r.postcode > HN_MAX_ID) || r.parts > HN_MAX_ID {
            return Err(io::Error::other("more than 2^24 postcodes or house parts"));
        }
        if flags & P_PC != 0 {
            out.extend_from_slice(&pc.to_le_bytes()[..3]);
        }
        if flags & P_PARTS != 0 {
            out.extend_from_slice(&r.parts.to_le_bytes()[..3]);
        }
        prev = Some(r);
    }
    Ok(())
}

/// The `j`th record of a block packed by [`pack_hn_block`]; None if the block is damaged.
pub fn unpack_hn(b: &[u8], j: usize) -> Option<HnRec> {
    let mut at = 0usize;
    let mut r = HnRec::default();
    for _ in 0..=j {
        let flags = *b.get(at)?;
        at += 1;
        if flags & P_ABS != 0 {
            let v = b.get(at..at + 8)?;
            r.lon = i32::from_le_bytes(v[0..4].try_into().ok()?);
            r.lat = i32::from_le_bytes(v[4..8].try_into().ok()?);
            at += 8;
        } else {
            r.lon = (r.lon as i64 + unzigzag(get_varint(b, &mut at)?)) as i32;
            r.lat = (r.lat as i64 + unzigzag(get_varint(b, &mut at)?)) as i32;
        }
        if flags & P_OSM != 0 {
            r.osm = osm64(b.get(at..at + 5)?.try_into().ok()?);
            at += 5;
        } else {
            let id = (r.osm & (HN_DOC - 1)) as i64 + unzigzag(get_varint(b, &mut at)?);
            r.osm = (r.osm & !(HN_DOC - 1)) | id as u64;
        }
        let code = get_varint(b, &mut at)?;
        r.hn = [0; 4];
        if code & 1 == 0 {
            let digits = (code >> 1).to_string();
            r.hn.get_mut(..digits.len())?.copy_from_slice(digits.as_bytes());
        } else {
            let len = (code >> 1) as usize;
            r.hn.get_mut(..len)?.copy_from_slice(b.get(at..at + len)?);
            at += len;
        }
        if flags & P_PC != 0 {
            let pc = u24(b.get(at..at + 3)?);
            r.postcode = if pc == U24_NONE { u32::MAX } else { pc };
            at += 3;
        }
        if flags & P_PARTS != 0 {
            r.parts = u24(b.get(at..at + 3)?);
            at += 3;
        }
    }
    Some(r)
}

/// rev.bin record: lon and lat as u16 above their cell's base (a z16 cell is at most 54,932
/// units of 1e-7° wide and high), the target (Rev.r)
pub const REV_SIZE: usize = 8;
/// revcells.bin record: cell, first point in rev.bin (u32), lon and lat base (i32); a last
/// record (u32::MAX, number of points, 0, 0) ends the table
pub const REV_CELL_SIZE: usize = 16;

/// One cell's points for rev.bin and its revcells.bin record; fails if they don't fit (more
/// than 2^32 points, or points farther apart than a cell).
pub fn write_rev_cell(points: &[Rev], first: u64, rev: &mut Vec<u8>, cells: &mut Vec<u8>) -> io::Result<()> {
    let Some(p0) = points.first() else { return Ok(()) };
    let lon0 = points.iter().map(|p| p.lon).min().unwrap_or(0);
    let lat0 = points.iter().map(|p| p.lat).min().unwrap_or(0);
    let first = u32::try_from(first).map_err(|_| io::Error::other("more than 2^32 reverse points"))?;
    cells.extend_from_slice(&p0.cell.to_le_bytes());
    cells.extend_from_slice(&first.to_le_bytes());
    cells.extend_from_slice(&lon0.to_le_bytes());
    cells.extend_from_slice(&lat0.to_le_bytes());
    for p in points {
        let off = |v: i32, base: i32| {
            u16::try_from(v as i64 - base as i64)
                .map_err(|_| io::Error::other(format!("reverse points of cell {} too far apart", p0.cell)))
        };
        rev.extend_from_slice(&off(p.lon, lon0)?.to_le_bytes());
        rev.extend_from_slice(&off(p.lat, lat0)?.to_le_bytes());
        rev.extend_from_slice(&p.r.to_le_bytes());
    }
    Ok(())
}

/// The end of revcells.bin.
pub fn write_rev_end(points: u64, cells: &mut Vec<u8>) -> io::Result<()> {
    let n = u32::try_from(points).map_err(|_| io::Error::other("more than 2^32 reverse points"))?;
    for v in [u32::MAX, n, 0, 0] {
        cells.extend_from_slice(&v.to_le_bytes());
    }
    Ok(())
}

/// A revcells.bin record: (cell, first point, lon base, lat base).
pub fn read_rev_cell(b: &[u8]) -> (u32, u32, i32, i32) {
    let u = |o: usize| u32::from_le_bytes(b[o..o + 4].try_into().unwrap());
    (u(0), u(4), u(8) as i32, u(12) as i32)
}

/// A rev.bin record in its cell.
pub fn read_rev(b: &[u8], cell: u32, lon0: i32, lat0: i32) -> Rev {
    Rev {
        cell,
        lon: lon0 + u16::from_le_bytes([b[0], b[1]]) as i32,
        lat: lat0 + u16::from_le_bytes([b[2], b[3]]) as i32,
        r: u32::from_le_bytes(b[4..8].try_into().unwrap()),
    }
}

/// Offline regions reuse this level of the text index's location grid (`CELL_LEVELS`, each with
/// an index term in the `g` field).
pub const OFFLINE_ZOOM: u32 = 12;
const _: () = assert!(CELL_LEVELS[3] == OFFLINE_ZOOM);

pub fn cell_term(z: u32, x: u32, y: u32) -> String {
    format!("{z}/{x}/{y}")
}

/// A street has house numbers in this cell, but its own point lies elsewhere.
/// A different prefix keeps them out of online search's location bias.
pub fn house_cell_term(x: u32, y: u32) -> String {
    format!("h{OFFLINE_ZOOM}/{x}/{y}")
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

    /// Where record `i` is, in the .idx file.
    pub fn place(&self, i: usize) -> Option<&[u8]> {
        self.idx.as_ref()?.get(i * 8..i * 8 + 16)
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
        let doc = Doc { lon: -1, lat: 2, importance: 0.5, kv: 7, country: 3, kind: 4, flags: 9 };
        let d = DocRec { doc, info_off: 1 << 40, info_len: 99 };
        let mut b = Vec::new();
        d.write(&mut b);
        assert_eq!(b.len(), DOC_SIZE);
        assert_eq!(DocRec::read(&b), d);
        for osm in [enc_osm("W12"), enc_osm("N13999999999"), enc_osm("R1"), 0, HN_ON_LINE, HN_DOC | 7, HN_DOC_UNLINKED] {
            let h = HnRec { lon: 1, lat: -2, osm, hn: *b"12a\0", postcode: 5, parts: 0xAB_CDEF };
            b.clear();
            h.write(&mut b).unwrap();
            assert_eq!(b.len(), HN_SIZE);
            assert_eq!(HnRec::read(&b), h);
        }
        assert_eq!(dec_osm(HnRec::read(&b).osm), None);
        let h = HnRec { postcode: u32::MAX, ..Default::default() };
        b.clear();
        h.write(&mut b).unwrap();
        assert_eq!(HnRec::read(&b).postcode, u32::MAX);
        assert!(HnRec { osm: enc_osm("N137438953472"), ..h }.write(&mut b).is_err());
        assert!(HnRec { postcode: 1 << 24, ..h }.write(&mut b).is_err());
        assert!(HnRec { postcode: 0xFF_FFFF, ..h }.write(&mut b).is_err());
        let pts =
            [Rev { cell: 5, lon: -3, lat: 4, r: REV_HN | 2 }, Rev { cell: 5, lon: 54_929, lat: -10, r: 9 }];
        let (mut rev, mut cells) = (Vec::new(), Vec::new());
        write_rev_cell(&pts, 7, &mut rev, &mut cells).unwrap();
        write_rev_end(9, &mut cells).unwrap();
        assert_eq!((rev.len(), cells.len()), (2 * REV_SIZE, 2 * REV_CELL_SIZE));
        let (cell, first, lon0, lat0) = read_rev_cell(&cells);
        assert_eq!((cell, first), (5, 7));
        assert_eq!(read_rev(&rev[..8], cell, lon0, lat0), pts[0]);
        assert_eq!(read_rev(&rev[8..], cell, lon0, lat0), pts[1]);
        assert_eq!(read_rev_cell(&cells[16..]), (u32::MAX, 9, 0, 0));
        let far = [pts[0], Rev { lon: 70_000, ..pts[1] }];
        assert!(write_rev_cell(&far, 0, &mut rev, &mut cells).is_err());
    }

    #[test]
    fn hn_blocks_roundtrip() {
        let osm =
            [enc_osm("N13999999999"), enc_osm("N13999999990"), enc_osm("W5"), HN_DOC | 3, HN_DOC_UNLINKED, 0];
        let hns: [&[u8; 4]; 7] =
            [b"12\0\0", b"1\0\0\0", b"9999", b"12a\0", b"0\0\0\0", b"\xFF\x01\x02\x03", b"1/2a"];
        let mut recs = Vec::new();
        for i in 0..40u32 {
            recs.push(HnRec {
                lon: 69_500_000 + (i as i32 % 7) * 1000 - if i == 9 { 300_000_000 } else { 0 },
                lat: -10 + i as i32 * 37,
                osm: osm[i as usize % osm.len()],
                hn: *hns[i as usize % hns.len()],
                postcode: if i % 3 == 0 { u32::MAX } else { i / 4 },
                parts: if i < 20 { 0 } else { HN_MAX_ID },
            });
        }
        for block in recs.chunks(HN_BLOCK) {
            let mut b = Vec::new();
            pack_hn_block(block, &mut b).unwrap();
            for (j, r) in block.iter().enumerate() {
                assert_eq!(unpack_hn(&b, j).as_ref(), Some(r), "record {j}");
            }
            assert_eq!(unpack_hn(&b, block.len()), None);
        }
        let big = HnRec { postcode: 0xFF_FFFF, ..HnRec::default() };
        assert!(pack_hn_block(&[big], &mut Vec::new()).is_err());
    }
}
