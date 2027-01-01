//! The blocks in memory, and the list of those still to load.

use std::cell::{Cell, RefCell};
use std::collections::BTreeSet;
use std::sync::Arc;

<<<<<<< HEAD
use crate::crc::crc32;
use crate::pack::{Codec, Entry, Kind, Link, MAX_BLOCK, MAX_STORED, Root, SHEET, Section};
=======
use crate::crc::{crc32, own_crc};
use crate::map::HashMap;
use crate::pack::{Codec, Entry, Kind, Link, MAX_BLOCK, MAX_STORED, Root, SHEET, Section};
use crate::patch;
use crate::sort::sort;
>>>>>>> t3/search-small-tables

/// An unpacked block.
pub type Block = Arc<[u8]>;

/// Why something couldn't be answered.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stop {
    /// Blocks are missing: load [`Store::take_wants`] and ask again.
    Miss,
    /// The data doesn't fit its checksum or isn't in a format this reader knows.
    Damaged,
}

/// A pack in a [`Store`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct PackId(pub u32);

/// Bytes of a pack's file.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Range {
    pub pack: PackId,
    pub offset: u64,
    pub len: usize,
}

/// One version of some data: packs on top of each other, the newest first. A block comes from
/// the first pack that has its key.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Dataset(pub Vec<PackId>);

struct Pack {
    /// where the root starts, and the file's length
    root_at: u64,
    len: u64,
    root: Option<Arc<Root>>,
    /// the pages of the small directories, which come with the root, by their section and number
    near: HashMap<(usize, usize), Block>,
}

/// What a wanted range is.
#[derive(Clone, Copy, PartialEq)]
enum What {
    Root,
    /// a directory page: which one of which section
    Page(usize, usize),
    /// how it is packed, its CRC, bytes at most after unpacking
    Stored(Codec, u32, usize),
<<<<<<< HEAD
    Sheet(Codec, u32),
=======
    /// how it is packed, bytes at most after unpacking; starts with its CRC (`own_crc`)
    Own(Codec, usize),
>>>>>>> t3/search-small-tables
}

struct Kept {
    data: Block,
    /// what it was read as
    what: What,
    /// came as a patch: the CRC of the stored block that it belongs to
    against: Option<u32>,
    /// `data` is the new block, not the patch any more
    applied: bool,
    /// `Store.clock` when it was used last
    used: u64,
}

/// Bytes of blocks that the running jobs may need above the budget. None needs nearly that many: a
/// small damaged pack can name many blocks that get a thousand times larger when unpacked.
const JOBS: usize = 256 << 20;

/// Unpacked blocks, up to a number of bytes. Blocks used since the oldest running job began are
/// never dropped, so a job that starts again after each load always gets further.
pub struct Store {
    packs: RefCell<Vec<Pack>>,
    kept: RefCell<HashMap<(PackId, u64), Kept>>,
    bytes: Cell<usize>,
    budget: usize,
    /// bytes of blocks at most, the running jobs' own included
    most: usize,
    /// jobs begun so far
    clock: Cell<u64>,
    /// how often something was missing
    missed: Cell<u64>,
    /// the jobs that aren't over, ascending
    running: RefCell<Vec<u64>>,
    /// missing since the last `take_wants`, ascending. (No sets: their code is large, the lists are short)
    wants: RefCell<Vec<Range>>,
    /// asked for and not provided yet
    asked: RefCell<HashMap<Range, What>>,
    /// loaded, but not what their checksum says
    damaged: RefCell<Vec<Range>>,
}

impl Store {
    /// `budget`: bytes of unpacked blocks to keep.
    pub fn new(budget: usize) -> Store {
        Store {
            packs: RefCell::default(),
            kept: RefCell::default(),
            bytes: Cell::new(0),
            budget,
            most: budget.saturating_add(JOBS),
            clock: Cell::new(0),
            missed: Cell::new(0),
            running: RefCell::default(),
            wants: RefCell::default(),
            asked: RefCell::default(),
            damaged: RefCell::default(),
        }
    }

    /// Another limit for all blocks, those that running jobs need included.
    pub fn at_most(self, most: usize) -> Store {
        Store { most, budget: self.budget.min(most), ..self }
    }

    /// Adds a pack: its file's length and where its root starts, as the manifest says.
    pub fn open(&self, len: u64, root_at: u64) -> PackId {
        let mut packs = self.packs.borrow_mut();
        packs.push(Pack { root_at, len, root: None, near: HashMap::new() });
        PackId(packs.len() as u32 - 1)
    }

    /// A job starts: from now on nothing it uses is dropped, until [`Store::end`]. What was
    /// damaged may be loaded again.
    pub fn begin(&self) -> u64 {
        self.clock.set(self.clock.get() + 1);
        self.running.borrow_mut().push(self.clock.get());
        self.damaged.borrow_mut().clear();
        self.clock.get()
    }

    /// The job of this `begin` is over.
    pub fn end(&self, job: u64) {
        self.running.borrow_mut().retain(|j| *j != job);
        self.shrink();
    }

    /// Bytes of unpacked blocks held.
    pub fn held(&self) -> usize {
        self.bytes.get()
    }

    /// How often something wasn't there yet. A job that finds damage while it waits for something else can't
    /// know yet whether it needs what is damaged.
    pub fn missed(&self) -> u64 {
        self.missed.get()
    }

    /// The ranges missed since the last call, in the order of the file. One may be on its way
    /// for another job: the host loads it once.
    pub fn take_wants(&self) -> Vec<Range> {
        self.wants.take()
    }

    /// Takes loaded bytes of a pack: a wanted range or a larger one that covers several.
    pub fn provide(&self, pack: PackId, offset: u64, bytes: &[u8]) {
        let end = offset + bytes.len() as u64;
        let inside = |r: &Range| r.pack == pack && r.offset >= offset && r.offset + r.len as u64 <= end;
        let found: Vec<(Range, What)> =
            self.asked.borrow().iter().filter(|(r, _)| inside(r)).map(|(r, w)| (*r, *w)).collect();
        for (r, what) in found {
            self.asked.borrow_mut().remove(&r);
            let at = (r.offset - offset) as usize;
            if self.take_in(r, what, &bytes[at..at + r.len]).is_none() {
                self.damaged.borrow_mut().push(r);
            }
        }
    }

    fn take_in(&self, r: Range, what: What, bytes: &[u8]) -> Option<()> {
        let mut against = None;
        let data: Block = match what {
            What::Root => {
                let root = Root::parse(bytes)?;
                let pack = &mut self.packs.borrow_mut()[r.pack.0 as usize];
                // the pages lie next to each other: no root names more than it has
                let mut rest = bytes.len();
                for s in &root.sections {
                    for (i, page) in s.pages.iter().enumerate() {
                        let Some(at) = page.offset.checked_sub(r.offset) else { continue };
                        rest = rest.checked_sub(page.len)?;
                        let stored = bytes.get(usize::try_from(at).ok()?..)?.get(..page.len)?;
                        pack.near.insert((s.number, i), s.unpack_page(i, stored)?.into());
                    }
                }
                pack.root = Some(Arc::new(root));
                return Some(());
            }
            What::Page(section, page) => {
                let root = self.packs.borrow()[r.pack.0 as usize].root.clone()?;
                let s = &root.sections[section];
                (crc32(bytes) == s.pages[page].crc).then(|| s.unpack_page(page, bytes))??.into()
            }
<<<<<<< HEAD
            What::Stored(_, crc, _) if crc32(bytes) != crc => return None,
            What::Stored(codec, _, most) => unpack_to(codec, bytes, most)?,
            What::Sheet(codec, number) => {
                let (crc, rest) = bytes.split_first_chunk::<4>()?;
                if crc32(rest) ^ number != u32::from_le_bytes(*crc) {
                    return None;
                }
                unpack_to(codec, rest, Kind::Sheets.most())?
=======
            What::Own(codec, most) => {
                let (crc, rest) = bytes.split_first_chunk::<4>()?;
                if own_crc(rest, r.offset) != u32::from_le_bytes(*crc) {
                    return None;
                }
                unpack_to(codec, rest, most)?
>>>>>>> t3/search-small-tables
            }
            What::Stored(_, crc, _) if crc32(bytes) != crc => return None,
            What::Stored(Codec::Patch, _, most) => match bytes.split_first()? {
                (&patch::WHOLE, whole) => unpack_to(Codec::Deflate, whole, most)?,
                (&patch::PATCHED, rest) => {
                    let (crc, rest) = rest.split_first_chunk()?;
                    against = Some(u32::from_le_bytes(*crc));
                    unpack_to(Codec::Deflate, rest, most)?
                }
                _ => return None,
            },
            What::Stored(codec, _, most) => unpack_to(codec, bytes, most)?,
        };
        self.keep((r.pack, r.offset), Kept { data, what, against, applied: false, used: self.clock.get() })
    }

    /// Holds a block, instead of what was held there before; `None` if the running jobs need too much.
    fn keep(&self, at: (PackId, u64), new: Kept) -> Option<()> {
        self.bytes.set(self.bytes.get() + new.data.len());
        let old = self.kept.borrow_mut().insert(at, new);
        self.bytes.set(self.bytes.get() - old.map_or(0, |k| k.data.len()));
        self.shrink();
        if self.bytes.get() <= self.most {
            return Some(());
        }
        if let Some(k) = self.kept.borrow_mut().remove(&at) {
            self.bytes.set(self.bytes.get() - k.data.len());
        }
        None
    }

    fn shrink(&self) {
        if self.bytes.get() <= self.budget {
            return;
        }
        let mut kept = self.kept.borrow_mut();
        let now = self.running.borrow().first().copied().unwrap_or(u64::MAX);
        let mut old: Vec<(u64, (PackId, u64))> =
            kept.iter().filter(|(_, k)| k.used < now).map(|(id, k)| (k.used, *id)).collect();
        sort(&mut old);
        // a bit more than needed, so that this doesn't run for every block
        let goal = self.budget - self.budget / 8;
        for (_, id) in old {
            if self.bytes.get() <= goal {
                break;
            }
            if let Some(k) = kept.remove(&id) {
                self.bytes.set(self.bytes.get() - k.data.len());
            }
        }
    }

    fn want(&self, pack: PackId, offset: u64, len: usize, what: What) -> Stop {
        let range = Range { pack, offset, len };
        let inside =
            offset.checked_add(len as u64).is_some_and(|end| end <= self.packs.borrow()[pack.0 as usize].len);
        if !inside || self.damaged.borrow().contains(&range) {
            return Stop::Damaged;
        }
        let mut wants = self.wants.borrow_mut();
        if let Err(at) = wants.binary_search(&range) {
            wants.insert(at, range);
        }
        self.asked.borrow_mut().insert(range, what);
        self.missed.set(self.missed.get() + 1);
        Stop::Miss
    }

    /// A loaded range. Two that begin at the same byte and aren't the same thing (a sheet and a
    /// page of a directory) are in no sound pack.
    fn cached(&self, pack: PackId, offset: u64, what: What) -> Result<Option<Block>, Stop> {
        let mut kept = self.kept.borrow_mut();
        let Some(k) = kept.get_mut(&(pack, offset)) else { return Ok(None) };
        if k.what != what {
            return Err(Stop::Damaged);
        }
        k.used = self.clock.get();
        Ok(Some(k.data.clone()))
    }

    /// … which is asked for if it isn't there.
    fn read(&self, pack: PackId, offset: u64, len: usize, what: What) -> Result<Block, Stop> {
        self.cached(pack, offset, what)?.ok_or_else(|| self.want(pack, offset, len, what))
    }

    /// A pack's section table.
    pub fn root(&self, id: PackId) -> Result<Arc<Root>, Stop> {
        let packs = self.packs.borrow();
        let p = packs.get(id.0 as usize).ok_or(Stop::Damaged)?;
        match &p.root {
            Some(r) => Ok(r.clone()),
            None => Err(self.want(id, p.root_at, p.len.wrapping_sub(p.root_at) as usize, What::Root)),
        }
    }

    /// Where a key's block is in one pack: `None` if the pack says nothing about the key.
    fn entry(&self, id: PackId, s: &Section, key: u64) -> Result<Option<Entry>, Stop> {
        let Some(page) = s.page_of(key) else { return Ok(None) };
        self.page(id, s, page, |bytes| s.find(bytes, key))
    }

    /// Reads an unpacked page of a directory.
    fn page<T>(
        &self,
        id: PackId,
        s: &Section,
        page: usize,
        read: impl FnOnce(&[u8]) -> T,
    ) -> Result<T, Stop> {
        let at = s.pages[page];
        let near = self.packs.borrow()[id.0 as usize].near.get(&(s.number, page)).cloned();
        let bytes = match near {
            Some(bytes) => bytes,
            None => self.read(id, at.offset, at.len, What::Page(s.number, page))?,
        };
        Ok(read(&bytes))
    }

    /// The keys of all blocks, ascending. Reads the whole directory: for builders and checks, not for apps.
    /// None of a section without a directory.
    pub fn keys(&self, data: &Dataset, section: &str) -> Result<Vec<u64>, Stop> {
        // from the oldest pack to the newest, which may say that a block is gone
        let mut all = BTreeSet::new();
        let mut missing = false;
        for &id in data.0.iter().rev() {
            let root = match self.root(id) {
                Ok(root) => root,
                Err(Stop::Miss) => {
                    missing = true;
                    continue;
                }
                Err(Stop::Damaged) => return Err(Stop::Damaged),
            };
            let Some(s) = root.section(section) else { continue };
            for page in 0..s.pages.len() {
                match self.page(id, s, page, |bytes| s.keys(page, bytes)) {
                    Ok(keys) => {
                        for (key, len) in keys {
                            if len > 0 {
                                all.insert(key)
                            } else {
                                all.remove(&key)
                            };
                        }
                    }
                    Err(Stop::Miss) => missing = true,
                    Err(Stop::Damaged) => return Err(Stop::Damaged),
                }
            }
        }
        if missing { Err(Stop::Miss) } else { Ok(all.into_iter().collect()) }
    }

    /// The block with this key; `Ok(None)` if there is none.
    ///
    /// While a newer pack's directory still loads, the older packs' blocks are asked for too:
    /// a delta has few blocks, so the older one is nearly always the right one.
    pub fn block(&self, data: &Dataset, section: &str, key: u64) -> Result<Option<Block>, Stop> {
        let mut missing = false;
        for &id in &data.0 {
            let entry = self.root(id).and_then(|root| match root.section(section) {
                Some(s) => Ok(self.entry(id, s, key)?.map(|e| (s.codec, e))),
                None => Ok(None),
            });
            match entry {
                Err(Stop::Miss) => missing = true,
                Err(Stop::Damaged) => return Err(Stop::Damaged),
                Ok(None) => {}
                Ok(Some((_, e))) if e.len == 0 => {
                    return if missing { Err(Stop::Miss) } else { Ok(None) };
                }
                Ok(Some((codec, e))) => {
<<<<<<< HEAD
                    return match self.cached(id, e.offset) {
                        Some(b) if !missing => Ok(Some(b)),
                        Some(_) => Err(Stop::Miss),
                        None => Err(self.want(id, e.offset, e.len, What::Stored(codec, e.crc, MAX_BLOCK))),
=======
                    let found = match codec {
                        Codec::Patch => self.patched(data, section, key, (id, e)),
                        _ => self.stored(id, codec, e),
>>>>>>> t3/search-small-tables
                    };
                    return if missing && found.is_ok() { Err(Stop::Miss) } else { found.map(Some) };
                }
            }
        }
        if missing { Err(Stop::Miss) } else { Ok(None) }
    }

    /// The block a link of the same pack refers to (`Kind::Linked`).
    pub fn linked(&self, id: PackId, section: &str, link: Link) -> Result<Block, Stop> {
        let root = self.root(id)?;
        let s = root.section(section).filter(|s| s.kind == Kind::Linked).ok_or(Stop::Damaged)?;
        if link.len as usize > MAX_STORED {
            return Err(Stop::Damaged);
        }
<<<<<<< HEAD
        let what = What::Stored(s.codec, link.crc, s.kind.most());
=======
        let what = What::Own(s.codec, s.kind.most());
>>>>>>> t3/search-small-tables
        self.at(id, s.start.checked_add(link.at), link.len as usize, what)
    }

    /// The block a link refers to if it is loaded; doesn't ask for it. For a reader that knows two
    /// ways to the same data and takes the one that needs no round trip.
    pub fn loaded(&self, id: PackId, section: &str, link: Link) -> Option<Block> {
        let root = self.root(id).ok()?;
        let s = root.section(section).filter(|s| s.kind == Kind::Linked)?;
<<<<<<< HEAD
        self.cached(id, s.start.checked_add(link.at)?)
=======
        let what = What::Own(s.codec, s.kind.most());
        self.cached(id, s.start.checked_add(link.at)?, what).ok()?
>>>>>>> t3/search-small-tables
    }

    /// A sheet by its number (`Kind::Sheets`); `Ok(None)` past the last one.
    pub fn sheet(&self, id: PackId, section: &str, number: u32) -> Result<Option<Block>, Stop> {
        let root = self.root(id)?;
        let s = root.section(section).filter(|s| s.kind == Kind::Sheets).ok_or(Stop::Damaged)?;
        if number as usize >= s.count {
            return Ok(None);
        }
        let offset = s.start.checked_add(number as u64 * SHEET as u64);
<<<<<<< HEAD
        self.at(id, offset, SHEET, What::Sheet(s.codec, number)).map(Some)
=======
        self.at(id, offset, SHEET, What::Own(s.codec, s.kind.most())).map(Some)
>>>>>>> t3/search-small-tables
    }

    fn at(&self, id: PackId, offset: Option<u64>, len: usize, what: What) -> Result<Block, Stop> {
        let end = self.packs.borrow().get(id.0 as usize).ok_or(Stop::Damaged)?.root_at;
        let offset = offset.filter(|o| o.saturating_add(len as u64) <= end).ok_or(Stop::Damaged)?;
<<<<<<< HEAD
        self.cached(id, offset).ok_or_else(|| self.want(id, offset, len, what))
    }

    /// The CRC of a key's block without loading it: the version a live layer names.
=======
        self.read(id, offset, len, what)
    }

    fn stored(&self, id: PackId, codec: Codec, e: Entry) -> Result<Block, Stop> {
        self.read(id, e.offset, e.len, What::Stored(codec, e.crc, MAX_BLOCK))
    }

    /// A block of a `Codec::Patch` section. It isn't known before it is there whether it is a patch, so the old
    /// block is asked for with it: one round trip. Without the old block in `data` a patch is damage, also when the
    /// new block is in memory because of another version of the data.
    fn patched(
        &self,
        data: &Dataset,
        section: &str,
        key: u64,
        (id, e): (PackId, Entry),
    ) -> Result<Block, Stop> {
        let base = *data.0.last().filter(|b| **b != id).ok_or(Stop::Damaged)?;
        let mine = self.stored(id, Codec::Patch, e);
        let state = self.kept.borrow().get(&(id, e.offset)).map(|k| (k.against, k.applied));
        if let Some((None, _)) = state {
            return mine;
        }
        let applied = matches!(state, Some((_, true)));
        let old = self.root(base).and_then(|root| {
            let s = root.section(section).filter(|s| s.codec != Codec::Patch).ok_or(Stop::Damaged)?;
            let old = self.entry(base, s, key)?.filter(|old| old.len > 0).ok_or(Stop::Damaged)?;
            let block = if applied { None } else { Some(self.stored(base, s.codec, old)?) };
            Ok((block, old.crc))
        });
        // a new block that is whole has no old one, and that is no damage
        let patch = mine?;
        let (old, crc) = old?;
        if state.and_then(|s| s.0) != Some(crc) {
            return Err(Stop::Damaged);
        }
        let Some(old) = old else { return Ok(patch) };
        let new: Block = patch::apply(&old, &patch).ok_or(Stop::Damaged)?.into();
        let what = What::Stored(Codec::Patch, e.crc, MAX_BLOCK);
        let used = self.clock.get();
        let whole = Kept { data: new.clone(), what, against: Some(crc), applied: true, used };
        if self.keep((id, e.offset), whole).is_none() {
            self.damaged.borrow_mut().push(Range { pack: id, offset: e.offset, len: e.len });
            return Err(Stop::Damaged);
        }
        Ok(new)
    }

    /// The CRC of a key's block without loading it: the version a live layer names. A block of a `Codec::Patch`
    /// section has the CRC of what is stored there (its kind and the patch or the whole block), not that of the same
    /// block in another pack.
>>>>>>> t3/search-small-tables
    pub fn block_crc(&self, data: &Dataset, section: &str, key: u64) -> Result<Option<u32>, Stop> {
        for &id in &data.0 {
            let root = self.root(id)?;
            let Some(s) = root.section(section) else { continue };
            if let Some(e) = self.entry(id, s, key)? {
                return Ok((e.len > 0).then_some(e.crc));
            }
        }
        Ok(None)
    }

    /// Asks for blocks that will be needed, without using them yet.
    pub fn prefetch(&self, data: &Dataset, section: &str, keys: impl IntoIterator<Item = u64>) {
        for key in keys {
            // a miss notes the range, damage shows when the block is used
            let _ = self.block(data, section, key);
        }
    }
}

/// Unpacks a stored block, or bytes in a section's `meta` that were packed the same way.
pub fn unpack(codec: Codec, bytes: &[u8]) -> Option<Block> {
    unpack_to(codec, bytes, MAX_BLOCK)
}

fn unpack_to(codec: Codec, bytes: &[u8], most: usize) -> Option<Block> {
    Some(match codec {
        Codec::Raw => Some(bytes).filter(|b| b.len() <= most)?.into(),
        Codec::Deflate => miniz_oxide::inflate::decompress_to_vec_with_limit(bytes, most).ok()?.into(),
<<<<<<< HEAD
=======
        // (needs the old block)
        Codec::Patch => return None,
>>>>>>> t3/search-small-tables
    })
}

/// Joins ranges of one pack that are at most `gap` bytes apart, up to `max` bytes a request: a
/// few unused bytes cost less than another request.
pub fn merge(ranges: &[Range], gap: u64, max: usize) -> Vec<Range> {
    let mut out: Vec<Range> = Vec::new();
    for r in ranges {
        if let Some(last) = out.last_mut() {
            let end = last.offset + last.len as u64;
            let joined = (r.offset + r.len as u64).max(end) - last.offset;
            if last.pack == r.pack && r.offset <= end + gap && joined <= max as u64 {
                last.len = joined as usize;
                continue;
            }
        }
        out.push(*r);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unpacks_only_so_much() {
        let zeros = vec![0; 1000];
        let packed = miniz_oxide::deflate::compress_to_vec(&zeros, 6);
        for (codec, bytes) in [(Codec::Raw, &zeros), (Codec::Deflate, &packed)] {
            assert_eq!(unpack_to(codec, bytes, 1000).as_deref(), Some(&zeros[..]));
            assert_eq!(unpack_to(codec, bytes, 999), None);
        }
    }
}
