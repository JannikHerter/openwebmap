//! Writing packs. The same sections and blocks always give the same bytes.

use std::borrow::Cow;
use std::io::{self, Write};

use miniz_oxide::deflate::core::{CompressorOxide, create_comp_flags_from_zip_params};
use miniz_oxide::deflate::stream::deflate;
use miniz_oxide::{MZFlush, MZStatus};

use crate::bytes::put_varint;
<<<<<<< HEAD
use crate::crc::crc32;
use crate::pack::{Codec, Kind, Link, MAX_STORED, PAGE, SHEET, Trailer, put_keys};
=======
use crate::crc::{crc32, own_crc};
use crate::pack::{Codec, Kind, Link, MAX_BLOCK, MAX_STORED, PAGE, SHEET, Trailer, put_keys};
use crate::patch;
>>>>>>> t3/search-small-tables

/// Directories up to this size are read together with the root.
const INLINE_DIR: usize = 16 << 10;

struct Open {
    name: String,
    version: u16,
    codec: Codec,
    kind: Kind,
    meta: Vec<u8>,
    count: usize,
    /// where the first block is
    start: u64,
    /// the directory's finished pages, one after the other, and their lengths
    dir: Vec<u8>,
    pages: Vec<usize>,
    first_keys: Vec<u64>,
    last_key: Option<u64>,
    /// of the page that is being filled: where its first block is, then per block
    base: u64,
    lens: Vec<usize>,
    crcs: Vec<u32>,
    keys: Vec<u64>,
}

impl Open {
    fn end_page(&mut self) {
        if self.lens.is_empty() {
            return;
        }
        let start = self.dir.len();
        put_varint(&mut self.dir, self.base);
        self.lens.drain(..).for_each(|l| put_varint(&mut self.dir, l as u64));
        if self.kind == Kind::Keyed {
            self.first_keys.push(self.keys[0]);
            put_keys(&mut self.dir, &self.keys);
        }
        self.keys.clear();
        self.crcs.drain(..).for_each(|c| self.dir.extend_from_slice(&c.to_le_bytes()));
        self.pages.push(self.dir.len() - start);
    }
}

/// Four bytes for the CRC, then the block.
fn with_room(packed: &[u8]) -> Vec<u8> {
    [&[0; 4], packed].concat()
}

/// Deflate with new tables of codes at each border: letters and numbers need different ones. What was
/// before a border can still be repeated after it.
fn deflate_columns(data: &[u8], borders: &[usize], level: u8) -> Vec<u8> {
    let mut packer = CompressorOxide::new(create_comp_flags_from_zip_params(level.into(), 0, 0));
    // (what can't be packed grows by 5 bytes in 32 kB, a border takes up to 10)
    let mut out = vec![0; data.len() + data.len() / 1000 + 10 * borders.len() + 100];
    let (mut from, mut len) = (0, 0);
    for to in borders.iter().copied().chain([data.len()]) {
        let end = to == data.len();
        if to == from && !end {
            continue;
        }
        let flush = if end { MZFlush::Finish } else { MZFlush::Sync };
        let part = deflate(&mut packer, &data[from..to], &mut out[len..], flush);
        let done = if end { MZStatus::StreamEnd } else { MZStatus::Ok };
        assert_eq!((part.status, part.bytes_consumed), (Ok(done), to - from), "a column");
        len += part.bytes_written;
        if end {
            break;
        }
        from = to;
    }
    out.truncate(len);
    out
}

/// Writes a pack front to back.
pub struct PackWriter<W> {
    out: W,
    at: u64,
    sections: Vec<Open>,
    level: u8,
    /// hash of the CRCs that only stand in the blocks themselves
    own: u128,
}

/// What a manifest says about a pack.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Built {
    pub len: u64,
    /// where the root starts: a reader's first request is `root..len`
    pub root: u64,
    /// hash of everything in the pack, through its CRCs
    pub id: u128,
}

impl<W: Write> PackWriter<W> {
    pub fn new(out: W) -> Self {
        PackWriter { out, at: 0, sections: Vec::new(), level: 9, own: FNV }
    }

    /// Starts the next section; the blocks that follow belong to it.
    pub fn section(&mut self, name: &str, version: u16, kind: Kind, codec: Codec) {
        assert!(self.sections.iter().all(|s| s.name != name), "section {name} twice");
        assert!(codec != Codec::Patch || matches!(kind, Kind::Dense | Kind::Keyed), "patches need keys");
        self.sections.push(Open {
            name: name.into(),
            version,
            codec,
            kind,
            meta: Vec::new(),
            count: 0,
            start: self.at,
            dir: Vec::new(),
            pages: Vec::new(),
            first_keys: Vec::new(),
            last_key: None,
            base: 0,
            lens: Vec::new(),
            crcs: Vec::new(),
            keys: Vec::new(),
        });
    }

    /// The current section's `meta`.
    pub fn meta(&mut self, meta: Vec<u8>) {
        self.sections.last_mut().expect("a section").meta = meta;
    }

    /// Adds a block to the current section. Dense sections take keys 0, 1, 2 …, keyed ones
    /// ascending keys.
    pub fn block(&mut self, key: u64, data: &[u8]) -> io::Result<()> {
        let packed = self.packed(data)?;
        if packed.is_empty() {
            // (a stored length of 0 is a removed block)
            return Err(io::Error::other("an empty block in a raw section"));
        }
        self.stored(key, &packed)
    }

<<<<<<< HEAD
    /// A block as the current section stores it.
=======
    /// A block as the current section stores it. (A linked one with room for its CRC, which also needs
    /// its place.)
>>>>>>> t3/search-small-tables
    pub fn packed<'a>(&self, data: &'a [u8]) -> io::Result<Cow<'a, [u8]>> {
        let s = self.sections.last().expect("a section");
        if data.len() > s.kind.most() {
            return Err(io::Error::other(format!("section {}: a block of {} bytes", s.name, data.len())));
        }
<<<<<<< HEAD
        Ok(match s.codec {
            Codec::Raw => data.into(),
            Codec::Deflate => miniz_oxide::deflate::compress_to_vec(data, self.level).into(),
        })
=======
        let packed: Cow<[u8]> = match s.codec {
            Codec::Raw => data.into(),
            Codec::Deflate => miniz_oxide::deflate::compress_to_vec(data, self.level).into(),
            Codec::Patch => self.tagged(&[patch::WHOLE], data).into(),
        };
        Ok(if s.kind == Kind::Linked { with_room(&packed).into() } else { packed })
    }

    /// The same, smaller for a block of several columns: `borders` are where they begin, ascending.
    pub fn packed_columns<'a>(&self, data: &'a [u8], borders: &[usize]) -> io::Result<Cow<'a, [u8]>> {
        let whole = self.packed(data)?;
        let s = self.sections.last().expect("a section");
        if s.codec != Codec::Deflate {
            return Ok(whole);
        }
        let mut columns = deflate_columns(data, borders, self.level);
        if s.kind == Kind::Linked {
            columns = with_room(&columns);
        }
        Ok(if columns.len() < whole.len() { columns.into() } else { whole })
>>>>>>> t3/search-small-tables
    }

    /// Adds a block to a `Kind::Linked` section; the link is all there is to find it again.
    pub fn linked(&mut self, data: &[u8]) -> io::Result<Link> {
        let packed = self.packed(data)?;
        self.linked_packed(&packed)
    }

    /// The same for a block that is [`PackWriter::packed`] already.
    pub fn linked_packed(&mut self, bytes: &[u8]) -> io::Result<Link> {
        let s = self.sections.last().expect("a section");
        assert_eq!(s.kind, Kind::Linked);
        if bytes.len() > MAX_STORED {
            return Err(io::Error::other(format!("a stored block of {} bytes", bytes.len())));
        }
<<<<<<< HEAD
        let len = bytes.len() as u32;
        let link = Link { at: self.at - s.start, len, crc: crc32(bytes) };
        self.out.write_all(bytes)?;
        self.at += bytes.len() as u64;
=======
        let link = Link { at: self.at - s.start, len: bytes.len() as u32 };
        let rest = bytes.get(4..).ok_or_else(|| io::Error::other("a block without room for its CRC"))?;
        self.with_crc(rest)?;
>>>>>>> t3/search-small-tables
        Ok(link)
    }

    /// A sheet as the current section stores it (without its CRC), or None if the data doesn't fit.
    pub fn packed_sheet(&self, data: &[u8]) -> io::Result<Option<Vec<u8>>> {
        if data.len() > Kind::Sheets.most() {
            return Ok(None);
        }
        let mut rest = self.packed(data)?.into_owned();
        let fits = rest.len() <= SHEET - 4;
        rest.resize(SHEET - 4, 0);
        Ok(fits.then_some(rest))
    }

    /// Adds a sheet to a `Kind::Sheets` section: its number, or None if the data doesn't fit.
    pub fn sheet(&mut self, data: &[u8]) -> io::Result<Option<u32>> {
        let Some(rest) = self.packed_sheet(data)? else { return Ok(None) };
        let s = self.sections.last_mut().expect("a section");
        assert_eq!(s.kind, Kind::Sheets);
        let number = u32::try_from(s.count).map_err(io::Error::other)?;
        s.count += 1;
<<<<<<< HEAD
        self.out.write_all(&(crc32(&rest) ^ number).to_le_bytes())?;
        self.out.write_all(&rest)?;
        self.at += SHEET as u64;
        Ok(Some(number))
=======
        self.with_crc(&rest)?;
        Ok(Some(number))
    }

    fn with_crc(&mut self, rest: &[u8]) -> io::Result<()> {
        let crc = own_crc(rest, self.at);
        self.own = fnv128(self.own, &crc.to_le_bytes());
        self.out.write_all(&crc.to_le_bytes())?;
        self.out.write_all(rest)?;
        self.at += 4 + rest.len() as u64;
        Ok(())
    }

    /// The same in a `Codec::Patch` section for a block that replaces `old` of the lowest pack, whose
    /// [`Store::block_crc`](crate::Store::block_crc) is `crc`: as a patch if that is smaller.
    pub fn block_against(&mut self, key: u64, data: &[u8], old: &[u8], crc: u32) -> io::Result<()> {
        let codec = self.sections.last().expect("a section").codec;
        if codec != Codec::Patch || data.len() > MAX_BLOCK || old.len() > MAX_BLOCK {
            return self.block(key, data);
        }
        let whole = self.tagged(&[patch::WHOLE], data);
        let [a, b, c, d] = crc.to_le_bytes();
        // with little in common a patch is longer than the block: readers take no more than `MAX_BLOCK`
        let patch = Some(patch::make(old, data)).filter(|p| p.len() <= MAX_BLOCK);
        let patched = patch.map(|p| self.tagged(&[patch::PATCHED, a, b, c, d], &p));
        self.stored(key, patched.as_ref().filter(|p| p.len() < whole.len()).unwrap_or(&whole))
    }

    fn tagged(&self, tag: &[u8], data: &[u8]) -> Vec<u8> {
        [tag, &miniz_oxide::deflate::compress_to_vec(data, self.level)].concat()
>>>>>>> t3/search-small-tables
    }

    /// Says that a key has no block (any more): hides the one of the packs below.
    pub fn removed(&mut self, key: u64) -> io::Result<()> {
        self.stored(key, &[])
    }

    fn stored(&mut self, key: u64, bytes: &[u8]) -> io::Result<()> {
        let s = self.sections.last_mut().expect("a section");
        if bytes.len() > MAX_STORED {
            return Err(io::Error::other(format!("a stored block of {} bytes", bytes.len())));
        }
        let in_order = match s.kind {
            Kind::Dense => key == s.count as u64,
            Kind::Keyed => s.last_key.is_none_or(|last| key > last),
            Kind::Linked | Kind::Sheets => panic!("section {} takes no keys", s.name),
        };
        if !in_order {
            return Err(io::Error::other(format!("section {}: key {key} is out of order", s.name)));
        }
        if s.lens.is_empty() {
            s.base = self.at;
        }
        s.lens.push(bytes.len());
        s.crcs.push(crc32(bytes));
        s.keys.push(key);
        s.count += 1;
        if s.lens.len() == PAGE {
            s.end_page();
        }
        s.last_key = Some(key);
        self.out.write_all(bytes)?;
        self.at += bytes.len() as u64;
        Ok(())
    }

    pub fn finish(mut self) -> io::Result<Built> {
        self.sections.iter_mut().for_each(Open::end_page);
        // the large directories before the root, the small ones as its first part
        let mut places = Vec::new();
        let mut root_bytes = Vec::new();
        let without = |s: &&Open| matches!(s.kind, Kind::Linked | Kind::Sheets);
        places.extend(self.sections.iter().filter(without).map(|s| (s.name.clone(), s.start)));
        for s in self.sections.iter().filter(|s| s.dir.len() > INLINE_DIR) {
            places.push((s.name.clone(), self.at));
            self.out.write_all(&s.dir)?;
            self.at += s.dir.len() as u64;
        }
        for s in self.sections.iter().filter(|s| s.dir.len() <= INLINE_DIR && !without(s)) {
            places.push((s.name.clone(), self.at + root_bytes.len() as u64));
            root_bytes.extend_from_slice(&s.dir);
        }
        let table_at = root_bytes.len();
        put_varint(&mut root_bytes, self.sections.len() as u64);
        for s in &self.sections {
            let place = places.iter().find(|p| p.0 == s.name).expect("every section has a place").1;
            let table = &mut root_bytes;
            put_varint(table, s.name.len() as u64);
            table.extend_from_slice(s.name.as_bytes());
            table.extend_from_slice(&s.version.to_le_bytes());
            table.extend_from_slice(&[s.codec as u8, s.kind as u8]);
            put_varint(table, s.count as u64);
            put_varint(table, place);
            put_varint(table, s.meta.len() as u64);
            table.extend_from_slice(&s.meta);
            let mut rest = &s.dir[..];
            for len in &s.pages {
                let (page, after) = rest.split_at(*len);
                put_varint(table, *len as u64);
                table.extend_from_slice(&crc32(page).to_le_bytes());
                rest = after;
            }
            if let Some(first) = s.first_keys.first() {
                table.extend_from_slice(&first.to_le_bytes());
                put_keys(table, &s.first_keys);
            }
        }
        let id = fnv128(self.own, &root_bytes[table_at..]);
        Trailer::append(&mut root_bytes, self.at, self.at + table_at as u64);
        self.out.write_all(&root_bytes)?;
        self.out.flush()?;
        Ok(Built { len: self.at + root_bytes.len() as u64, root: self.at, id })
    }
}

const FNV: u128 = 0x6c62272e07bb014262b821756295c58d;

/// Goes on with a hash that began as [`FNV`].
fn fnv128(hash: u128, data: &[u8]) -> u128 {
    data.iter().fold(hash, |h, b| (h ^ *b as u128).wrapping_mul(0x0000000001000000000000000000013B))
}
