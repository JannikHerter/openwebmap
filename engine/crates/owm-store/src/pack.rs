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
//! the same root are the same.
//!
//! A section's blocks are numbered 0..n (`Kind::Dense`) or have u64 keys in ascending order
//! (`Kind::Keyed`, map cells for example). A directory is a row of pages of up to 512 entries,
//! all pages but the last of one size, so where a block's entry is can be computed:
//!
//! ```text
//! page              u64 offset of the first block, then per block:
//! entry             (keyed: u64 key) u24 stored length, u32 CRC of the stored bytes
//! ```
//!
//! Two kinds have no directory, which saves the round trip that loads its page:
//! - `Kind::Linked`: whoever refers to a block has a [`Link`] to it (place, length, CRC)
//! - `Kind::Sheets`: blocks of [`SHEET`] stored bytes, found by their number. They start with
//!   the CRC of the rest, exclusive-or their number.
//!
//! A stored length of 0 says that there is no block with this key any more: in a delta pack
//! that hides the block of the packs below it.

use crate::bytes::Reader;
use crate::crc::crc32;

pub const MAGIC: [u8; 8] = *b"OWMPACK1";
/// blocks of one directory page
pub const PAGE: usize = 512;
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

    pub(crate) fn entry(self) -> usize {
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
    /// version of what is in the blocks; its reader decides whether it knows it
    pub version: u16,
    pub codec: Codec,
    pub kind: Kind,
    /// number of blocks (0 for linked ones)
    pub count: usize,
    /// a few bytes for the section's reader (sizes, small tables)
    pub meta: Vec<u8>,
    /// where the directory starts, or the first block of a kind without one
    pub(crate) dir: u64,
    pub(crate) page_crcs: Vec<u32>,
    /// first key of each page (keyed sections)
    pub(crate) first_keys: Vec<u64>,
}

impl Section {
    /// Where its directory starts, or its first block if it has none.
    pub fn start(&self) -> u64 {
        self.dir
    }

    /// Where a directory page is in the file.
    pub(crate) fn page_range(&self, page: usize) -> (u64, usize) {
        let full = 8 + PAGE * self.kind.entry();
        let n = (self.count - page * PAGE).min(PAGE);
        (self.dir.wrapping_add((page * full) as u64), 8 + n * self.kind.entry())
    }

    /// The page that has the key, if one can.
    pub(crate) fn page_of(&self, key: u64) -> Option<usize> {
        match self.kind {
            Kind::Dense => (key < self.count as u64).then_some(key as usize / PAGE),
            Kind::Keyed => self.first_keys.partition_point(|k| *k <= key).checked_sub(1),
            Kind::Linked | Kind::Sheets => None,
        }
    }

    /// A block's place in the file and CRC, from its directory page.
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
    pub len: u32,
    pub crc: u32,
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
                _ => return None,
            };
            let kind = match r.u8()? {
                0 => Kind::Dense,
                1 => Kind::Keyed,
                2 => Kind::Linked,
                3 => Kind::Sheets,
                _ => return None,
            };
            let count = r.count()?;
            let dir = r.varint()?;
            let len = r.count()?;
            let meta = r.take(len)?.to_vec();
            let pages = if kind.entry() == 0 { 0 } else { count.div_ceil(PAGE) };
            if pages > r.0.len() / 4 {
                return None;
            }
            let page_crcs = (0..pages).map(|_| r.u32()).collect::<Option<_>>()?;
            let first_keys = match kind {
                Kind::Dense | Kind::Linked | Kind::Sheets => Vec::new(),
                Kind::Keyed => (0..pages).map(|_| r.u64()).collect::<Option<_>>()?,
            };
            sections.push(Section { name, version, codec, kind, count, meta, dir, page_crcs, first_keys });
        }
        r.0.is_empty().then_some(Root { sections })
    }

    pub fn section(&self, name: &str) -> Option<&Section> {
        self.sections.iter().find(|s| s.name == name)
    }
}
