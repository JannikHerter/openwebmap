//! The layout of a pack file.
//!
//! ```text
//! blocks            the stored bytes of every block, section by section
//! directories       of the large sections
//! root              the directories of the small sections, then the section table
//! trailer           32 bytes: magic, where the root and its table start, CRC of all from the root on
//! ```
//!
//! Everything from the root on is one read; the manifest says where it starts, a program with
//! the whole file finds it through the trailer. The root holds the CRC of every directory page
//! and those hold the CRC of every block: a pack is checked as it is read, and two packs with
//! the same root are the same. (Blocks without a directory hold their own, see below: only
//! `Built::id` covers them too, so a file must never change under its name.)
//!
//! A section's blocks are numbered 0..n (`Kind::Dense`) or have u64 keys in ascending order
//! (`Kind::Keyed`, map cells for example). A directory is a row of pages of [`PAGE`] entries, the
//! last one shorter. The section table has each page's stored length, CRC and first key:
//!
//! ```text
//! page              varint offset of the first block
//!                   per block: varint stored length
//!                   keyed: the keys ([`put_keys`]); the first one is in the section table
//!                   per block: u32 CRC of the stored bytes
//! ```
//!
//! Two kinds have no directory, which saves the round trip that loads its page:
<<<<<<< HEAD
//! - `Kind::Linked`: whoever refers to a block has a [`Link`] to it (place, length, CRC)
//! - `Kind::Sheets`: blocks of [`SHEET`] stored bytes, found by their number. They start with
//!   the CRC of the rest, exclusive-or their number.
=======
//! - `Kind::Linked`: whoever refers to a block has a [`Link`] to it (place, length)
//! - `Kind::Sheets`: blocks of [`SHEET`] stored bytes, found by their number
//!
//! Their blocks start with the CRC of the rest, mixed with their place in the file. It isn't in the
//! links: a reader loads many of them for each one it follows, and a CRC doesn't get smaller.
>>>>>>> t3/search-small-tables
//!
//! In memory a page is a row of entries of one size, so that a key is found by halving.
//!
//! A stored length of 0 says that there is no block with this key any more: in a delta pack
//! that hides the block of the packs below it.

use crate::bytes::Reader;
#[cfg(feature = "write")]
use crate::bytes::put_varint;
use crate::crc::crc32;

pub const MAGIC: [u8; 8] = *b"OWMPACK2";
/// blocks of one directory page
pub const PAGE: usize = 128;
/// more than a stored page can have (18 bytes an entry and 11 more)
const MAX_PAGE: usize = 4096;
/// stored size of a sheet (`Kind::Sheets`)
pub const SHEET: usize = 4096;
/// size of the trailer
pub const TRAILER: usize = 32;
/// largest stored block
pub(crate) const MAX_STORED: usize = (1 << 24) - 1;
/// largest block after unpacking: a damaged or hostile block must not fill the memory
pub(crate) const MAX_BLOCK: usize = 64 << 20;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Codec {
    Raw = 0,
    Deflate = 1,
    /// Only in packs on top of others: whole blocks, or patches against the block with the same section and key
    /// in the lowest pack (`patch.rs`). Never against another patch, so a reader needs one old block at most.
    Patch = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Dense = 0,
    Keyed = 1,
    Linked = 2,
    Sheets = 3,
}

impl Kind {
    /// Bytes of a block at most after unpacking: a reader's memory for what it reads from a block
    /// may be many times that, so where blocks are small by nature the limit is too.
    pub(crate) fn most(self) -> usize {
        match self {
            Kind::Dense | Kind::Keyed => MAX_BLOCK,
            Kind::Linked => 1 << 20,
            Kind::Sheets => 1 << 16,
        }
    }

    /// Bytes of an entry in memory: keyed ones start with the u64 key, then u24 stored length
    /// and u32 CRC. 0 for the kinds without a directory.
    fn entry(self) -> usize {
        match self {
            Kind::Dense => 7,
            Kind::Keyed => 15,
            Kind::Linked | Kind::Sheets => 0,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Section {
    pub name: String,
    /// its place in the table
    pub(crate) number: usize,
    /// version of what is in the blocks; its reader decides whether it knows it
    pub version: u16,
    pub codec: Codec,
    pub kind: Kind,
    /// number of blocks (0 for linked ones)
    pub count: usize,
    /// a few bytes for the section's reader (sizes, small tables)
    pub meta: Vec<u8>,
    /// where the first block of a kind without a directory is
    pub(crate) start: u64,
    pub(crate) pages: Vec<Page>,
    /// first key of each page (keyed sections)
    pub(crate) first_keys: Vec<u64>,
}

/// Where a directory page is in the file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Page {
    pub offset: u64,
    pub len: usize,
    pub crc: u32,
}

impl Section {
    /// Where its directory starts, or its first block if it has none.
    pub fn start(&self) -> u64 {
        self.start
    }

    /// A stored directory page as [`Section::find`] reads it: u64 offset of the first block, then
    /// the entries.
    pub(crate) fn unpack_page(&self, page: usize, stored: &[u8]) -> Option<Vec<u8>> {
        let n = self.count.checked_sub(page * PAGE)?.min(PAGE);
        let mut r = Reader(stored);
        let base = r.varint()?;
        let lens = (0..n).map(|_| r.varint().filter(|l| *l < 1 << 24)).collect::<Option<Vec<_>>>()?;
        let keys = match self.kind {
            Kind::Linked | Kind::Sheets => return None,
            Kind::Dense => Vec::new(),
            Kind::Keyed => take_keys(&mut r, *self.first_keys.get(page)?, n)?,
        };
        let mut out = Vec::with_capacity(8 + n * self.kind.entry());
        out.extend_from_slice(&base.to_le_bytes());
        for (i, len) in lens.into_iter().enumerate() {
            if let Some(key) = keys.get(i) {
                out.extend_from_slice(&key.to_le_bytes());
            }
            out.extend_from_slice(&len.to_le_bytes()[..3]);
            out.extend_from_slice(r.take(4)?);
        }
        r.0.is_empty().then_some(out)
    }

    /// The page that has the key, if one can.
    pub(crate) fn page_of(&self, key: u64) -> Option<usize> {
        match self.kind {
            Kind::Dense => (key < self.count as u64).then_some(key as usize / PAGE),
            Kind::Keyed => self.first_keys.partition_point(|k| *k <= key).checked_sub(1),
            Kind::Linked | Kind::Sheets => None,
        }
    }

    /// The keys of an unpacked page and their blocks' stored lengths.
    pub(crate) fn keys(&self, page: usize, bytes: &[u8]) -> Vec<(u64, usize)> {
        let entries = bytes.get(8..).unwrap_or_default().chunks_exact(self.kind.entry());
        let first = (page * PAGE) as u64;
        entries
            .zip(first..)
            .map(|(e, place)| {
                let (key, rest) = e.split_at(e.len() - 7);
                let key = key.try_into().map_or(place, u64::from_le_bytes);
                (key, u32::from_le_bytes([rest[0], rest[1], rest[2], 0]) as usize)
            })
            .collect()
    }

    /// A block's place in the file and CRC, from its unpacked directory page.
    pub(crate) fn find(&self, page: &[u8], key: u64) -> Option<Entry> {
        let size = self.kind.entry();
        let base = u64::from_le_bytes(page.get(..8)?.try_into().ok()?);
        let entries = &page[8..];
        let n = entries.len() / size;
        let i = match self.kind {
            Kind::Dense => key as usize % PAGE,
            Kind::Keyed => {
                let key_at =
                    |i: usize| u64::from_le_bytes(entries[i * size..i * size + 8].try_into().unwrap());
                let (mut lo, mut hi) = (0, n);
                while lo < hi {
                    let mid = (lo + hi) / 2;
                    if key_at(mid) < key { lo = mid + 1 } else { hi = mid }
                }
                if lo == n || key_at(lo) != key {
                    return None;
                }
                lo
            }
            Kind::Linked | Kind::Sheets => return None,
        };
        let len_at = |i: usize| {
            let b = &entries[(i + 1) * size - 7..];
            u32::from_le_bytes([b[0], b[1], b[2], 0]) as usize
        };
        if i >= n {
            return None;
        }
        let offset = base.wrapping_add((0..i).map(|i| len_at(i) as u64).sum());
        let crc = &entries[(i + 1) * size - 4..(i + 1) * size];
        Some(Entry { offset, len: len_at(i), crc: u32::from_le_bytes(crc.try_into().unwrap()) })
    }
}

/// A block of a `Kind::Linked` section, as its parent refers to it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Link {
    /// from the section's first block
    pub at: u64,
<<<<<<< HEAD
    pub len: u32,
    pub crc: u32,
=======
    /// stored bytes, with the CRC they start with
    pub len: u32,
>>>>>>> t3/search-small-tables
}

/// Ascending keys, without the first: u8 number of zero bits all steps end with, then per key the
/// step from the one before as a varint without those bits. (The keys of map cells end in zeros.)
#[cfg(feature = "write")]
pub(crate) fn put_keys(out: &mut Vec<u8>, keys: &[u64]) {
    let steps = || keys.windows(2).map(|k| k[1] - k[0]);
    let zeros = steps().fold(0, |a, b| a | b).trailing_zeros() % 64;
    out.push(zeros as u8);
    steps().for_each(|s| put_varint(out, s >> zeros));
}

fn take_keys(r: &mut Reader, first: u64, n: usize) -> Option<Vec<u64>> {
    let zeros = u32::from(r.u8()?);
    let mut key = first;
    let mut keys = vec![first];
    for _ in 1..n {
        let step = r.varint()?;
        key = key.checked_add(step.checked_shl(zeros).filter(|s| s >> zeros == step && step > 0)?)?;
        keys.push(key);
    }
    Some(keys)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Entry {
    pub offset: u64,
    pub len: usize,
    pub crc: u32,
}

/// The last bytes of a pack: magic, u64 root, u64 table, 4 bytes of 0, u32 CRC of the bytes from
/// the root up to it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Trailer {
    /// where the root starts
    pub root: u64,
    pub(crate) table: u64,
}

impl Trailer {
    pub fn parse(tail: &[u8]) -> Option<Trailer> {
        let mut r = Reader(tail.get(tail.len().checked_sub(TRAILER)?..)?);
        if r.array::<8>()? != MAGIC {
            return None;
        }
        let t = Trailer { root: r.u64()?, table: r.u64()? };
        (t.table >= t.root).then_some(t)
    }

    #[cfg(feature = "write")]
    pub(crate) fn append(root_bytes: &mut Vec<u8>, root: u64, table: u64) {
        root_bytes.extend_from_slice(&MAGIC);
        root_bytes.extend_from_slice(&root.to_le_bytes());
        root_bytes.extend_from_slice(&table.to_le_bytes());
        root_bytes.extend_from_slice(&[0; 4]);
        root_bytes.extend_from_slice(&crc32(root_bytes).to_le_bytes());
    }
}

/// The section table of a pack.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Root {
    pub sections: Vec<Section>,
}

impl Root {
    /// From a pack's bytes from the root to its end; `None` if they are damaged or of a format
    /// this reader doesn't know.
    pub fn parse(bytes: &[u8]) -> Option<Root> {
        let t = Trailer::parse(bytes)?;
        let (checked, crc) = bytes.split_last_chunk::<4>()?;
        if crc32(checked) != u32::from_le_bytes(*crc) {
            return None;
        }
        let table = bytes.get(usize::try_from(t.table - t.root).ok()?..bytes.len() - TRAILER)?;
        let mut r = Reader(table);
        let n = r.count()?;
        let mut sections = Vec::new();
        for _ in 0..n {
            let len = r.count()?;
            let name = String::from_utf8(r.take(len)?.to_vec()).ok()?;
            let version = r.u16()?;
            let codec = match r.u8()? {
                0 => Codec::Raw,
                1 => Codec::Deflate,
                2 => Codec::Patch,
                _ => return None,
            };
            let kind = match r.u8()? {
                0 => Kind::Dense,
                1 => Kind::Keyed,
                2 => Kind::Linked,
                3 => Kind::Sheets,
                _ => return None,
            };
            // (a patch is found by the key it shares with the old block)
            if codec == Codec::Patch && kind.entry() == 0 {
                return None;
            }
            let count = r.count()?;
            let start = r.varint()?;
            let mut offset = start;
            let len = r.count()?;
            let meta = r.take(len)?.to_vec();
            let pages = if kind.entry() == 0 { 0 } else { count.div_ceil(PAGE) };
            let pages = (0..pages)
                .map(|_| {
                    let len = r.count().filter(|l| *l <= MAX_PAGE)?;
                    let page = Page { offset, len, crc: r.u32()? };
                    offset = offset.checked_add(page.len as u64)?;
                    Some(page)
                })
                .collect::<Option<Vec<_>>>()?;
            let first_keys = match kind {
                Kind::Keyed if !pages.is_empty() => {
                    let first = r.u64()?;
                    take_keys(&mut r, first, pages.len())?
                }
                _ => Vec::new(),
            };
            let number = sections.len();
            sections.push(Section {
                name,
                number,
                version,
                codec,
                kind,
                count,
                meta,
                start,
                pages,
                first_keys,
            });
        }
        r.0.is_empty().then_some(Root { sections })
    }

    pub fn section(&self, name: &str) -> Option<&Section> {
        self.sections.iter().find(|s| s.name == name)
    }
}
