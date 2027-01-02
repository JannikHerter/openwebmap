//! The files under the store: blocks of bytes by section and number.
//!
//! Nothing is changed in place. A commit writes the changed blocks as a new pack next to the old ones, then
//! switches the manifest, a small file that lists the packs. A block in a newer pack hides the older
//! one. So a crash leaves the old version whole, a reader never sees half an update, and an older
//! manifest is an older version of everything at once.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::bytes::{Reader, Writer};

/// Which kind of block. The numbers are in the files.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
#[repr(u8)]
pub enum Section {
    /// By cell: the ways and nodes that live there.
    Objects = 1,
    /// By relation id.
    Relations = 2,
    /// By node id: the cells it appears in.
    NodeCells = 3,
    /// By way id: its cell.
    WayCells = 4,
    /// By object: the relations it is a member of.
    Parents = 5,
    /// By cell: the relations a tile finds there (`places.rs`).
    CellRelations = 6,
    /// By relation id: the cells it is listed in.
    RelationCells = 7,
    /// By tile (`tile_number`): the map's vector tiles, gzip-packed.
    Tiles = 8,
    /// By zooms and cell: what is drawn from far away, simplified (`far.rs`).
    Far = 9,
}

pub const SECTIONS: [Section; 9] = [
    Section::Objects,
    Section::Relations,
    Section::NodeCells,
    Section::WayCells,
    Section::Parents,
    Section::CellRelations,
    Section::RelationCells,
    Section::Tiles,
    Section::Far,
];

pub type Key = (Section, u64);

const MAGIC: &[u8; 8] = b"OWMLIV01";

/// Packs are put together up to so many bytes of blocks. Both the old ones and the new one are on the disk meanwhile.
const LARGE: u64 = 4 << 30;

#[derive(Clone, Copy)]
struct Place {
    offset: u64,
    /// 0: the block is gone.
    len: u32,
}

struct Pack {
    name: String,
    file: File,
    blocks: Vec<(Key, Place)>,
}

impl Pack {
    fn find(&self, key: Key) -> Option<Place> {
        let at = self.blocks.binary_search_by_key(&key, |b| b.0).ok()?;
        Some(self.blocks[at].1)
    }

    /// Bytes of its blocks.
    fn size(&self) -> u64 {
        self.blocks.last().map_or(0, |(_, place)| place.offset + place.len as u64)
    }

    fn read(&self, place: Place) -> io::Result<Vec<u8>> {
        let mut data = vec![0; place.len as usize];
        self.file.read_exact_at(&mut data, place.offset)?;
        Ok(data)
    }
}

pub struct Kv {
    dir: PathBuf,
    /// As it was read, or written since.
    manifest: String,
    /// Held from the first write on: one writer at a time.
    lock: Option<File>,
    /// Oldest first.
    packs: Vec<Pack>,
    /// Written since the last commit. `None`: removed.
    changed: BTreeMap<Key, Option<Arc<[u8]>>>,
    /// Bytes in there.
    waiting: usize,
    /// Blocks and bytes in packs since the last commit.
    written: (usize, u64),
    /// `LARGE`, less in tests.
    large: u64,
    next: u64,
    /// The change file the data includes.
    pub sequence: u64,
    pub tiles: Option<TilesFrom>,
}

/// What the store's tiles were drawn from: an update has to go on with the same.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct TilesFrom {
    /// How they are stored (`tiles::FORMAT`), 1 if the manifest doesn't say it.
    pub format: u32,
    pub first_zoom: u8,
    /// The archive with the ocean: its fingerprint and its path.
    pub base: Option<(u64, String)>,
}

fn broken(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("broken store: {what}"))
}

impl Kv {
    /// Opens the store in `path`, an empty one if there is none. Its folder comes with the first write.
    pub fn open(path: &Path) -> io::Result<Kv> {
        let mut last = None;
        loop {
            // `path` can be a link that leads to another store the next moment (`follow.rs`): stay with one
            let dir = match fs::canonicalize(path) {
                Err(e) if e.kind() == io::ErrorKind::NotFound && !path.is_symlink() => {
                    return Kv::from_manifest(path, String::new());
                }
                dir => dir?,
            };
            let manifest = read_manifest(&dir)?;
            match Kv::from_manifest(&dir, manifest.clone()) {
                // a writer put the packs together after we read which ones there are, or the store is gone
                Err(e) if e.kind() == io::ErrorKind::NotFound => {
                    let now = Some((dir, manifest));
                    if now == last {
                        return Err(e);
                    }
                    last = now;
                }
                // it was being removed, and `path` leads elsewhere now
                Ok(kv) if kv.manifest.is_empty() && fs::canonicalize(path).ok() != Some(dir) => {}
                other => return other,
            }
        }
    }

    fn from_manifest(dir: &Path, manifest: String) -> io::Result<Kv> {
        let mut kv = Kv {
            dir: dir.to_owned(),
            manifest: String::new(),
            lock: None,
            packs: Vec::new(),
            changed: BTreeMap::new(),
            waiting: 0,
            written: (0, 0),
            large: LARGE,
            next: 1,
            sequence: 0,
            tiles: None,
        };
        let wrong = || broken("the manifest");
        for line in manifest.lines() {
            let (what, v) = line.split_once(' ').ok_or_else(wrong)?;
            match (what, &mut kv.tiles) {
                ("sequence", _) => kv.sequence = v.parse().map_err(|_| wrong())?,
                ("next", _) => kv.next = v.parse().map_err(|_| wrong())?,
                ("tiles", tiles) => {
                    let (first_zoom, format) = v.split_once(' ').unwrap_or((v, "1"));
                    let first_zoom = first_zoom.parse().map_err(|_| wrong())?;
                    let format = format.parse().map_err(|_| wrong())?;
                    *tiles = Some(TilesFrom { format, first_zoom, base: None });
                }
                ("base", Some(tiles)) => {
                    let (fingerprint, path) = v.split_once(' ').ok_or_else(wrong)?;
                    tiles.base = Some((fingerprint.parse().map_err(|_| wrong())?, path.to_owned()));
                }
                ("pack", _) => kv.packs.push(open_pack(dir, v)?),
                _ => return Err(wrong()),
            }
        }
        kv.manifest = manifest;
        Ok(kv)
    }

    /// Before the first file is written: two writers would overwrite each other's packs.
    fn lock(&mut self) -> io::Result<()> {
        if self.lock.is_some() {
            return Ok(());
        }
        fs::create_dir_all(&self.dir)?;
        let lock = File::create(self.dir.join("lock"))?;
        let busy = |why| io::Error::new(io::ErrorKind::ResourceBusy, why);
        lock.try_lock().map_err(|_| busy("another program writes to this store"))?;
        if read_manifest(&self.dir)? != self.manifest {
            return Err(busy("another program wrote to this store since it was opened"));
        }
        self.lock = Some(lock);
        Ok(())
    }

    pub fn get(&self, key: Key) -> io::Result<Option<Arc<[u8]>>> {
        if let Some(changed) = self.changed.get(&key) {
            return Ok(changed.clone());
        }
        self.get_written(key)
    }

    /// The block as it is in the packs, also in those written since the last commit.
    fn get_written(&self, key: Key) -> io::Result<Option<Arc<[u8]>>> {
        for pack in self.packs.iter().rev() {
            if let Some(place) = pack.find(key) {
                return if place.len == 0 { Ok(None) } else { Ok(Some(pack.read(place)?.into())) };
            }
        }
        Ok(None)
    }

    /// Bytes of a block, 0 if there is none.
    pub fn size(&self, key: Key) -> usize {
        match self.changed.get(&key) {
            Some(changed) => changed.as_ref().map_or(0, |data| data.len()),
            None => self.packs.iter().rev().find_map(|p| p.find(key)).map_or(0, |place| place.len as usize),
        }
    }

    /// Sets a block. An empty one is removed. One that is what it was before isn't written again.
    /// Returns whether the value changed since the previous put, including uncommitted changes.
    pub fn put(&mut self, key: Key, data: Vec<u8>) -> io::Result<bool> {
        let data: Option<Arc<[u8]>> = if data.is_empty() { None } else { Some(data.into()) };
        let size = data.as_ref().map_or(0, |data| data.len());
        let as_written = self.get_written(key)? == data;
        let differs = self.changed.get(&key).map_or(!as_written, |old| old != &data);
        let old = if as_written {
            self.changed.remove(&key)
        } else {
            self.waiting += size;
            self.changed.insert(key, data)
        };
        self.waiting -= old.flatten().map_or(0, |data| data.len());
        Ok(differs)
    }

    /// Nothing was ever committed, or its manifest was cut off.
    pub fn is_empty(&self) -> bool {
        self.packs.is_empty()
    }

    /// Every block's key, in order.
    pub fn keys(&self) -> Vec<Key> {
        let mut keys: BTreeMap<Key, bool> = BTreeMap::new();
        for pack in &self.packs {
            keys.extend(pack.blocks.iter().map(|(key, place)| (*key, place.len > 0)));
        }
        keys.extend(self.changed.iter().map(|(key, data)| (*key, data.is_some())));
        keys.into_iter().filter(|(_, there)| *there).map(|(key, _)| key).collect()
    }

    /// The numbers of a section's blocks from `first` to `last`, in order.
    pub fn numbers(&self, section: Section, first: u64, last: u64) -> Vec<u64> {
        let mut numbers: BTreeMap<u64, bool> = BTreeMap::new();
        let range = (section, first)..=(section, last);
        for pack in &self.packs {
            let from = pack.blocks.partition_point(|b| b.0 < *range.start());
            let blocks = pack.blocks[from..].iter().take_while(|b| b.0 <= *range.end());
            numbers.extend(blocks.map(|(key, place)| (key.1, place.len > 0)));
        }
        numbers.extend(self.changed.range(range).map(|(key, data)| (key.1, data.is_some())));
        numbers.into_iter().filter(|(_, there)| *there).map(|(number, _)| number).collect()
    }

    /// Writes what changed. Gives the number of blocks and bytes.
    pub fn commit(&mut self) -> io::Result<(usize, u64)> {
        self.write_changed()?;
        self.merge_small()?;
        self.write_manifest()?;
        Ok(std::mem::take(&mut self.written))
    }

    /// For a build or a long list of changes, whose blocks don't fit into memory: writes what changed if it is more
    /// than `most` bytes. It is in the store with the next commit, and without one it is gone.
    pub fn relieve(&mut self, most: usize) -> io::Result<()> {
        if self.waiting > most {
            self.write_changed()?;
        }
        Ok(())
    }

    /// Where the store is.
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn write_changed(&mut self) -> io::Result<()> {
        self.lock()?;
        let changed = std::mem::take(&mut self.changed);
        self.waiting = 0;
        if changed.is_empty() && !self.packs.is_empty() {
            return Ok(());
        }
        let mut writer = PackWriter::create(&self.dir, &mut self.next)?;
        // the first pack hides nothing: a removed block needs no mark
        for (key, data) in changed.iter().filter(|(_, data)| data.is_some() || !self.packs.is_empty()) {
            writer.add(*key, data.as_deref().unwrap_or(&[]))?;
        }
        let (pack, size) = writer.finish(&self.dir)?;
        self.written = (self.written.0 + pack.blocks.len(), self.written.1 + size);
        self.packs.push(pack);
        Ok(())
    }

    /// Another store with the same content, which goes its own way from here on. The packs are shared (hard links):
    /// it costs no space until the two differ.
    pub fn fork(&mut self, dir: &Path, sequence: u64) -> io::Result<Kv> {
        // so that no pack goes away meanwhile
        self.lock()?;
        let mut fork = Kv::open(dir)?;
        if !fork.packs.is_empty() {
            return Err(io::Error::new(io::ErrorKind::AlreadyExists, "there is a store already"));
        }
        fork.lock()?;
        for pack in &self.packs {
            fs::hard_link(self.dir.join(&pack.name), dir.join(&pack.name))?;
            fork.packs.push(open_pack(dir, &pack.name)?);
        }
        (fork.next, fork.sequence, fork.tiles) = (self.next, sequence, self.tiles.clone());
        fork.write_manifest()?;
        Ok(fork)
    }

    /// For the first pack, which is written block by block: a whole country doesn't fit into memory.
    pub fn start_pack(&mut self) -> io::Result<PackWriter> {
        self.lock()?;
        PackWriter::create(&self.dir, &mut self.next)
    }

    /// The store is there with the next commit.
    pub fn finish_first(&mut self, writer: PackWriter) -> io::Result<()> {
        self.packs = vec![writer.finish(&self.dir)?.0];
        Ok(())
    }

    /// Puts the newest packs together, as long as the next older one isn't twice as large. So there are few packs,
    /// and a large one is rarely written again: a change every minute doesn't move the whole store. The new ones,
    /// which no manifest names yet, are several after a build. None is made that is larger than `large`, or a
    /// continent's tiles would need the room of the whole store a second time. So what is replaced in a large one
    /// stays on the disk, until the next build.
    fn merge_small(&mut self) -> io::Result<()> {
        let Some(mut first) = self.packs.iter().position(|p| !self.is_named(p)) else { return Ok(()) };
        let sizes: Vec<u64> = self.packs.iter().map(Pack::size).collect();
        let mut size: u64 = sizes[first..].iter().sum();
        // those the manifest names stay on the disk until the next one: no more than one new pack's worth of them
        while first > 0 && sizes[first - 1] < 2 * size && size + sizes[first - 1] <= self.large {
            first -= 1;
            size += sizes[first];
        }
        while first < self.packs.len() {
            let mut size = 0;
            let fits = self.packs[first..].iter().take_while(|p| {
                size += p.size();
                size <= self.large
            });
            let last = first + fits.count().max(1);
            self.merge(first, last)?;
            first += 1;
        }
        Ok(())
    }

    /// If the manifest on the disk has it: a crash leads back to it.
    fn is_named(&self, pack: &Pack) -> bool {
        self.manifest.contains(&format!("pack {}\n", pack.name))
    }

    /// Makes one pack of those from `first` to before `last`.
    fn merge(&mut self, first: usize, last: usize) -> io::Result<()> {
        if first + 1 == last {
            return Ok(());
        }
        // the newest one that has a block counts
        let mut places: BTreeMap<Key, (usize, Place)> = BTreeMap::new();
        for (n, pack) in self.packs.iter().enumerate().take(last).skip(first) {
            places.extend(pack.blocks.iter().map(|(key, place)| (*key, (n, *place))));
        }
        let mut writer = PackWriter::create(&self.dir, &mut self.next)?;
        // that a block is gone has to be known as long as an older pack may have it
        for (key, (n, place)) in places.into_iter().filter(|(_, (_, place))| place.len > 0 || first > 0) {
            writer.add(key, &self.packs[n].read(place)?)?;
        }
        let new = writer.finish(&self.dir)?.0;
        let old: Vec<Pack> = self.packs.splice(first..last, [new]).collect();
        // makes room for the next ones; the others go with the manifest that names them
        for pack in old.iter().filter(|p| !self.is_named(p)) {
            fs::remove_file(self.dir.join(&pack.name))?;
        }
        Ok(())
    }

    fn manifest_text(&self) -> String {
        let mut text = format!("sequence {}\nnext {}\n", self.sequence, self.next);
        if let Some(tiles) = &self.tiles {
            text += &format!("tiles {} {}\n", tiles.first_zoom, tiles.format);
            if let Some((fingerprint, path)) = &tiles.base {
                text += &format!("base {fingerprint} {path}\n");
            }
        }
        for pack in &self.packs {
            text += &format!("pack {}\n", pack.name);
        }
        text
    }

    fn write_manifest(&mut self) -> io::Result<()> {
        self.switch_manifest(self.manifest_text())?;
        File::open(&self.dir)?.sync_all()?;
        // packs no manifest names any more (an open reader keeps its own)
        for entry in fs::read_dir(&self.dir)? {
            let name = entry?.file_name().to_string_lossy().into_owned();
            if name.ends_with(".pack") && !self.packs.iter().any(|p| p.name == name) {
                fs::remove_file(self.dir.join(name))?;
            }
        }
        Ok(())
    }

    /// From here on the packs in `text` are needed, also if the commit fails after it.
    fn switch_manifest(&mut self, text: String) -> io::Result<()> {
        let new = self.dir.join("manifest.new");
        let mut file = File::create(&new)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        fs::rename(&new, self.dir.join("manifest"))?;
        self.manifest = text;
        Ok(())
    }

    /// Bytes in the packs, by section.
    pub fn sizes(&self) -> BTreeMap<Section, (u64, u64)> {
        let mut sizes = BTreeMap::new();
        for pack in &self.packs {
            for ((section, _), place) in &pack.blocks {
                let size: &mut (u64, u64) = sizes.entry(*section).or_default();
                size.0 += 1;
                size.1 += place.len as u64;
            }
        }
        sizes
    }
}

/// Empty for a new store.
fn read_manifest(dir: &Path) -> io::Result<String> {
    match fs::read_to_string(dir.join("manifest")) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(String::new()),
        other => other,
    }
}

/// Writes one pack: the blocks in order of their keys, then the list of them.
pub struct PackWriter {
    name: String,
    file: BufWriter<File>,
    blocks: Vec<(Key, Place)>,
    size: u64,
}

impl PackWriter {
    fn create(dir: &Path, next: &mut u64) -> io::Result<PackWriter> {
        let name = format!("{next:08}.pack");
        *next += 1;
        // one of that name can be left from a crash, and it can be another store's too (`fork`): not into it
        match fs::remove_file(dir.join(&name)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        let file = BufWriter::with_capacity(1 << 20, File::create(dir.join(&name))?);
        Ok(PackWriter { name, file, blocks: Vec::new(), size: 0 })
    }

    pub fn add(&mut self, key: Key, data: &[u8]) -> io::Result<()> {
        debug_assert!(self.blocks.last().is_none_or(|b| b.0 < key), "blocks out of order");
        self.blocks.push((key, Place { offset: self.size, len: data.len() as u32 }));
        self.file.write_all(data)?;
        self.size += data.len() as u64;
        Ok(())
    }

    fn finish(mut self, dir: &Path) -> io::Result<(Pack, u64)> {
        let mut list = Writer::default();
        let mut last = (0, 0);
        for ((section, key), place) in &self.blocks {
            let section = *section as u64;
            list.u(section - last.0);
            list.u(if section == last.0 { key - last.1 } else { *key });
            list.u(place.len as u64);
            last = (section, *key);
        }
        self.file.write_all(&list.0)?;
        self.file.write_all(&(list.0.len() as u64).to_le_bytes())?;
        self.file.write_all(MAGIC)?;
        self.file.flush()?;
        self.file.get_ref().sync_all()?;
        let size = self.size + list.0.len() as u64 + 16;
        Ok((Pack { file: File::open(dir.join(&self.name))?, name: self.name, blocks: self.blocks }, size))
    }
}

fn open_pack(dir: &Path, name: &str) -> io::Result<Pack> {
    let file = File::open(dir.join(name))?;
    let size = file.metadata()?.len();
    let mut end = [0; 16];
    file.read_exact_at(&mut end, size.checked_sub(16).ok_or_else(|| broken(name))?)?;
    let list_size = u64::from_le_bytes(*end.first_chunk().unwrap_or(&[0; 8]));
    if &end[8..] != MAGIC || list_size > size - 16 {
        return Err(broken(name));
    }
    let data_size = size - 16 - list_size;
    let mut list = vec![0; list_size as usize];
    file.read_exact_at(&mut list, data_size)?;
    let mut r = Reader::new(&list);
    let (mut blocks, mut section, mut key, mut offset) = (Vec::new(), 0, 0, 0);
    while !r.is_empty() {
        let step = r.u();
        section += step;
        key = if step == 0 { key + r.u() } else { r.u() };
        let len = r.u();
        let kind = SECTIONS.into_iter().find(|s| *s as u64 == section).ok_or_else(|| broken(name))?;
        blocks.push(((kind, key), Place { offset, len: len as u32 }));
        offset += len;
    }
    if !r.ok() || offset != data_size {
        return Err(broken(name));
    }
    Ok(Pack { name: name.to_owned(), file, blocks })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("owm-living-kv-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn a_newer_block_hides_the_older_one() {
        let dir = dir("newer");
        let mut kv = Kv::open(&dir).unwrap();
        for i in 0..20u64 {
            kv.put((Section::Objects, 7), vec![i as u8 + 1]).unwrap();
            kv.put((Section::Objects, 100 + i), vec![9]).unwrap();
            if i > 0 {
                kv.put((Section::Objects, 100 + i - 1), Vec::new()).unwrap();
            }
            kv.sequence = i;
            kv.commit().unwrap();
            kv = Kv::open(&dir).unwrap();
            assert_eq!(kv.sequence, i);
            assert_eq!(kv.get((Section::Objects, 7)).unwrap().as_deref(), Some(&[i as u8 + 1][..]));
            assert_eq!(kv.keys(), vec![(Section::Objects, 7), (Section::Objects, 100 + i)]);
            assert_eq!(kv.numbers(Section::Objects, 0, u64::MAX), vec![7, 100 + i]);
            assert_eq!(kv.numbers(Section::Objects, 8, 100 + i), vec![100 + i]);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_large_pack_is_not_written_again_for_small_changes() {
        let dir = dir("large");
        let mut kv = Kv::open(&dir).unwrap();
        for i in 0..1000 {
            kv.put((Section::Objects, i), vec![1; 100]).unwrap();
        }
        kv.commit().unwrap();
        let first = kv.packs[0].name.clone();
        for i in 0..200u64 {
            // every third one takes a block away
            let data = if i % 3 == 0 { Vec::new() } else { vec![2 + (i % 200) as u8; 100] };
            kv.put((Section::Objects, i % 50), data).unwrap();
            kv.commit().unwrap();
            assert!(kv.packs[0].name == first && kv.packs.len() <= 8, "{} packs", kv.packs.len());
        }
        let kv = Kv::open(&dir).unwrap();
        for i in 150..200u64 {
            let data = kv.get((Section::Objects, i % 50)).unwrap();
            assert_eq!(data.map(|d| d[0]), (i % 3 != 0).then_some(2 + i as u8));
        }
        assert_eq!(kv.keys().len(), 1000 - (150..200).filter(|i| i % 3 == 0).count());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_long_list_of_changes_needs_little_room_to_be_put_together() {
        let dir = dir("room");
        let mut kv = Kv::open(&dir).unwrap();
        kv.large = 1000;
        for i in 0..50 {
            kv.put((Section::Objects, i), vec![1; 100]).unwrap();
        }
        kv.commit().unwrap();
        let first = kv.packs[0].name.clone();
        // a block that is replaced twice, and one that goes away, far apart
        for i in 0..40u64 {
            kv.put((Section::Objects, i % 30), vec![2 + i as u8; 100]).unwrap();
            kv.put((Section::Tiles, i), vec![3; 100]).unwrap();
            if i == 35 {
                kv.put((Section::Objects, 40), Vec::new()).unwrap();
            }
            kv.relieve(0).unwrap();
        }
        assert_eq!(kv.packs.len(), 41);
        kv.merge_small().unwrap();
        // also before the manifest names them, only what is still needed is there
        let there = || {
            fs::read_dir(&dir).unwrap().filter(|e| e.as_ref().unwrap().path().extension().is_some()).count()
        };
        assert_eq!(there(), kv.packs.len());
        assert_eq!(kv.packs[0].name, first);
        assert!(
            kv.packs.len() <= 11 && kv.packs[1..].iter().all(|p| p.size() <= 1000),
            "{} packs",
            kv.packs.len()
        );
        // a crash here leads back to the last commit
        assert_eq!(Kv::open(&dir).unwrap().keys().len(), 50);
        kv.commit().unwrap();
        let kv = Kv::open(&dir).unwrap();
        let block = |i| kv.get((Section::Objects, i)).unwrap().map(|data| data[0]);
        assert_eq!(
            [0, 9, 10, 29, 30, 40].map(block),
            [Some(32), Some(41), Some(12), Some(31), Some(1), None]
        );
        assert_eq!(kv.keys().len(), 49 + 40);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn what_the_manifest_names_stays_until_the_next_one() {
        let dir = dir("named");
        let mut kv = Kv::open(&dir).unwrap();
        let key = (Section::Objects, 1);
        let on_disk = || Kv::open(&dir).unwrap().get(key).unwrap().unwrap()[0];
        kv.put(key, vec![1; 100]).unwrap();
        kv.commit().unwrap();
        for i in 2..6 {
            // puts the last commit's pack together with a new one: a crash before the manifest leads back to it
            kv.put(key, vec![i; 100]).unwrap();
            kv.write_changed().unwrap();
            kv.merge_small().unwrap();
            assert_eq!((kv.packs.len(), on_disk()), (1, i - 1));
            // the commit fails after the switch, and the program goes on with the same store
            kv.switch_manifest(kv.manifest_text()).unwrap();
            assert_eq!(on_disk(), i);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_commit_writes_no_more_old_packs_again_than_fit_into_one() {
        let dir = dir("old");
        let mut kv = Kv::open(&dir).unwrap();
        kv.large = 1000;
        let (mut most, mut i) = (0, 0);
        // three large ones, then a small one with every commit
        for size in [450; 3].into_iter().chain([10; 300]) {
            kv.put((Section::Objects, i), vec![1; size]).unwrap();
            i += 1;
            let old: Vec<(String, u64)> = kv.packs.iter().map(|p| (p.name.clone(), p.size())).collect();
            kv.write_changed().unwrap();
            kv.merge_small().unwrap();
            let again = old.iter().filter(|(name, _)| !kv.packs.iter().any(|p| p.name == *name));
            most = most.max(again.map(|(_, size)| size).sum());
            kv.write_manifest().unwrap();
            assert!(kv.packs.len() <= 16, "{} packs", kv.packs.len());
        }
        assert!(most > 500 && most <= 1000, "{most} bytes written again");
        assert_eq!(Kv::open(&dir).unwrap().keys().len(), 303);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_fork_goes_its_own_way() {
        let (dir, other) = (dir("base"), dir("fork"));
        let mut base = Kv::open(&dir).unwrap();
        base.put((Section::Objects, 1), vec![1]).unwrap();
        base.commit().unwrap();
        let mut fork = base.fork(&other, 77).unwrap();
        for i in 2..20 {
            fork.put((Section::Objects, 1), vec![i]).unwrap();
            fork.commit().unwrap();
            base.put((Section::Objects, 2), vec![i; 9]).unwrap();
            base.commit().unwrap();
        }
        let (base, fork) = (Kv::open(&dir).unwrap(), Kv::open(&other).unwrap());
        assert_eq!((base.sequence, fork.sequence), (0, 77));
        assert_eq!(base.get((Section::Objects, 1)).unwrap().as_deref(), Some(&[1][..]));
        assert_eq!(fork.get((Section::Objects, 1)).unwrap().as_deref(), Some(&[19][..]));
        assert_eq!(fork.keys(), vec![(Section::Objects, 1)]);
        // it doesn't write over a store
        assert!(Kv::open(&dir).unwrap().fork(&other, 0).is_err());
        fs::remove_dir_all(dir).unwrap();
        fs::remove_dir_all(other).unwrap();
    }

    #[test]
    fn only_one_writes() {
        let dir = dir("lock");
        let (mut a, mut b) = (Kv::open(&dir).unwrap(), Kv::open(&dir).unwrap());
        a.commit().unwrap();
        assert!(b.commit().is_err());
        drop(a);
        // the lock is free, but `b` doesn't know what `a` wrote
        assert!(b.commit().is_err());
        Kv::open(&dir).unwrap().commit().unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn what_did_not_change_is_not_written() {
        let dir = dir("same");
        let mut kv = Kv::open(&dir).unwrap();
        let key = (Section::Relations, 1);
        assert!(kv.put(key, vec![1, 2, 3]).unwrap());
        kv.commit().unwrap();
        assert!(!kv.put(key, vec![1, 2, 3]).unwrap());
        assert!(kv.put(key, vec![4]).unwrap());
        assert!(!kv.put(key, vec![4]).unwrap());
        assert!(kv.put(key, Vec::new()).unwrap());
        assert!(!kv.put(key, Vec::new()).unwrap());
        assert!(kv.put(key, vec![1, 2, 3]).unwrap());
        assert_eq!(kv.waiting, 0);
        assert_eq!(kv.commit().unwrap().0, 0);
        fs::remove_dir_all(dir).unwrap();
    }
}
