//! Rewrites a PMTiles archive tile by tile: in parallel, in order, with bounded memory, and
//! after a kill or a reboot from where it was.
//!
//! The new archive grows in `<out>.part`: header and root directory in the first 16 kB (filled in
//! at the end), tile data, metadata, leaf directories. There is no second copy of the tile data.
//! `<out>.journal` gets a fixed-size record per input entry. The tile data is synced to disk before
//! the records that point into it, so whatever the journal says is there. The directories are
//! built from the journal at the end, then `<out>.part` is renamed to `<out>`.

use crate::leave_out::{self, LeaveOut, Piece, Rule};
use crate::pmtiles::{self, Entry, HEADER_BYTES, Header, ROOT_END, Reader, directory, gzip, pad_gzip};
use crate::remote::Stream;
use std::collections::{BTreeMap, HashMap, HashSet, hash_map::DefaultHasher};
use std::fs::{File, OpenOptions};
use std::hash::Hasher;
use std::io::{BufReader, BufWriter, Read, Write};
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, mpsc};
use std::time::{Duration, Instant};

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

/// Tiles read ahead of the one written next.
const WINDOW: u64 = 256;
/// Written tile data and time between two syncs: at most this much work is lost.
const SYNC_BYTES: u64 = 256 << 20;
const SYNC_TIME: Duration = Duration::from_secs(30);
const RECORD_BYTES: usize = 32;

pub struct Job<'a> {
    pub output: &'a Path,
    /// The new archive's metadata (JSON).
    pub metadata: Vec<u8>,
    /// Names what `f` does, with its version and settings: another recipe starts afresh.
    pub recipe: &'a str,
    pub threads: usize,
    /// Tiles that only get a mark (leave_out.rs).
    pub leave_out: Option<&'a Rule>,
}

/// Rewrites the archive. `f` gets a tile's zoom, x, y and stored bytes (still packed) and returns
/// the new stored bytes. Tiles of a zoom that share their bytes in the input are converted once.
pub fn run<F>(job: &Job, reader: &Reader, f: F) -> Result<()>
where
    F: Fn(u8, u32, u32, &[u8]) -> Result<Vec<u8>> + Sync,
{
    let started = Instant::now();
    let rule = job.leave_out.map(|r| LeaveOut::new(r, reader)).transpose()?;
    let recipe = match job.leave_out {
        Some(r) => format!("{}, whole to {}", job.recipe, r.text),
        None => job.recipe.to_owned(),
    };
    let pieces = || leave_out::pieces(split_zooms(reader), rule.as_ref());
    let mut total = 0u64;
    let mut left_out = 0u64;
    // the bytes used more than once, usually sea: only their results have to be remembered
    let mut shared = HashSet::new();
    let (mut end, mut size) = (0, 0);
    for p in pieces() {
        let Piece { entry: e, left_out: leave } = p?;
        total += 1;
        if leave {
            left_out += u64::from(e.run_length);
            continue;
        }
        if e.offset < end {
            shared.insert(e.offset);
        } else {
            size += u64::from(e.length);
        }
        end = end.max(e.offset + u64::from(e.length));
    }
    let mut out = Writer::open(job, &recipe, &reader.identity, total)?;
    let mut done = HashMap::new();
    let mut entries = pieces();
    for i in 0..out.count {
        let next = entries.next().ok_or("the journal has more tiles than the archive")??;
        let Piece { entry: e, left_out: leave } = next;
        let r = out.record(i)?;
        if r.entry.tile_id != e.tile_id {
            return Err("the journal belongs to another archive: delete it".into());
        }
        if !leave && shared.contains(&e.offset) {
            done.insert((e.offset, pmtiles::zoom_of(e.tile_id)), i);
        }
    }
    if out.count > 0 {
        eprintln!("resuming after {} of {total} tiles", out.count);
    }

    // Workers claim the entries in order. The writer waits for the next one in order.
    struct Queue<I> {
        entries: I,
        /// The tiles' bytes if they come from a server, in the order of the entries.
        stream: Option<Stream>,
        /// (offset, zoom) of shared bytes already claimed, including before a restart.
        taken: HashSet<(u64, u8)>,
        next: u64,
        written: u64,
        stop: bool,
    }
    let first = out.count;
    // (without the tiles nobody will take: those left out, and bytes this zoom has already)
    let mut have: HashSet<_> = done.keys().copied().collect();
    let stream = reader.stream(pieces().skip(first as usize).filter_map(|p| match p {
        Err(e) => Some(Err(e)),
        Ok(p) if p.left_out => None,
        Ok(Piece { entry: e, .. }) => {
            let again = shared.contains(&e.offset) && !have.insert((e.offset, pmtiles::zoom_of(e.tile_id)));
            (!again).then_some(Ok(e))
        }
    }))?;
    let taken = done.keys().copied().collect();
    let queue = Mutex::new(Queue { entries, stream, taken, next: first, written: first, stop: false });
    let room = Condvar::new();
    enum Item {
        Tile(Vec<u8>),
        /// Same input bytes as an earlier tile of this zoom.
        Again,
        LeftOut,
    }
    let (send, receive) = mpsc::channel::<(u64, Result<(Entry, Item)>)>();
    let (queue, room, shared, f) = (&queue, &room, &shared, &f);
    let mark = rule.as_ref().map_or(&[][..], |r| &r.mark);
    std::thread::scope(|scope| -> Result<()> {
        for _ in 0..job.threads.max(1) {
            let send = send.clone();
            scope.spawn(move || {
                loop {
                    let mut q = queue.lock().unwrap();
                    while !q.stop && q.next >= q.written + WINDOW {
                        q = room.wait(q).unwrap();
                    }
                    if q.stop {
                        return;
                    }
                    let Some(p) = q.entries.next() else { return };
                    let i = q.next;
                    q.next += 1;
                    // still under the lock: the first in order converts shared bytes
                    let leave = p.as_ref().is_ok_and(|p| p.left_out);
                    let e = p.map(|p| p.entry);
                    let again = !leave
                        && e.as_ref().is_ok_and(|e| {
                            shared.contains(&e.offset)
                                && !q.taken.insert((e.offset, pmtiles::zoom_of(e.tile_id)))
                        });
                    let bytes = match (&mut q.stream, &e) {
                        (Some(stream), Ok(e)) if !again && !leave => Some(stream.take(reader.place(e))),
                        _ => None,
                    };
                    // the others would only find the stream broken off, not why
                    q.stop |= matches!(bytes, Some(Err(_)));
                    drop(q);
                    // a panic in `f` must end the run, not leave the writer waiting
                    let work = std::panic::AssertUnwindSafe(|| -> Result<(Entry, Item)> {
                        let e = e?;
                        if leave {
                            return Ok((e, Item::LeftOut));
                        }
                        if again {
                            return Ok((e, Item::Again));
                        }
                        let (z, x, y) = pmtiles::zxy(e.tile_id);
                        let bytes = bytes.unwrap_or_else(|| reader.read(&e))?;
                        let tile = f(z, x, y, &bytes).map_err(|err| format!("tile {z}/{x}/{y}: {err}"))?;
                        Ok((e, Item::Tile(tile)))
                    });
                    let result = std::panic::catch_unwind(work)
                        .unwrap_or_else(|_| Err("a tile's conversion crashed".into()));
                    if send.send((i, result)).is_err() {
                        return;
                    }
                }
            });
        }
        drop(send);
        let mut write = || -> Result<()> {
            let mut waiting = BTreeMap::new();
            let mut told = Instant::now();
            for i in first..total {
                let (e, item) = loop {
                    if let Some(r) = waiting.remove(&i) {
                        break r;
                    }
                    let (k, r) = receive.recv().map_err(|_| "the workers ended early")?;
                    waiting.insert(k, r?);
                };
                let key = (e.offset, pmtiles::zoom_of(e.tile_id));
                match item {
                    Item::LeftOut => out.tile(&e, mark)?,
                    Item::Tile(bytes) => {
                        out.tile(&e, &bytes)?;
                        if shared.contains(&e.offset) {
                            done.insert(key, i);
                        }
                    }
                    Item::Again => {
                        let r = out.record(done[&key])?;
                        out.push(Record {
                            entry: Entry { offset: r.entry.offset, length: r.entry.length, ..e },
                            hash: 0,
                        })?;
                    }
                }
                queue.lock().unwrap().written = i + 1;
                room.notify_all();
                if told.elapsed() > Duration::from_secs(30) {
                    told = Instant::now();
                    eprintln!("{} of {total} tiles, {} MB written", i + 1, out.end >> 20);
                }
            }
            Ok(())
        };
        let result = write();
        // what is done stays done, whatever ended the run
        let result = result.and(out.sync());
        queue.lock().unwrap().stop = true;
        room.notify_all();
        result
    })?;
    let bytes = out.finish(job, reader.header())?;
    let seconds = started.elapsed().as_secs();
    eprintln!("{}: {total} tiles, {} -> {} MB in {seconds} s", job.output.display(), size >> 20, bytes >> 20);
    if job.leave_out.is_some() {
        eprintln!("{left_out} tiles left out: the apps enlarge the coarser one there");
    }
    if let Some((requests, bytes)) = reader.traffic() {
        eprintln!("received {} MB with {requests} requests", bytes >> 20);
    }
    Ok(())
}

/// The input's entries, a run that goes on into the next zoom as one per zoom.
fn split_zooms(reader: &Reader) -> impl Iterator<Item = Result<Entry>> + Send + '_ {
    let mut entries = reader.entries();
    let mut rest: Option<Entry> = None;
    std::iter::from_fn(move || {
        let mut e = match rest.take() {
            Some(e) => e,
            None => match entries.next()? {
                Ok(e) => e,
                err => return Some(err),
            },
        };
        let zoom_end = pmtiles::zoom_start(pmtiles::zoom_of(e.tile_id) + 1);
        let here = (zoom_end - e.tile_id).min(e.run_length.into()) as u32;
        if here < e.run_length {
            rest = Some(Entry { tile_id: zoom_end, run_length: e.run_length - here, ..e });
            e.run_length = here;
        }
        Some(Ok(e))
    })
}

/// A journal record: an entry of the new archive, and a hash of its bytes if it wrote them.
#[derive(Clone, Copy)]
struct Record {
    entry: Entry,
    hash: u64,
}

impl Record {
    fn pack(&self) -> [u8; RECORD_BYTES] {
        let mut b = [0; RECORD_BYTES];
        b[..8].copy_from_slice(&self.entry.tile_id.to_le_bytes());
        b[8..16].copy_from_slice(&self.entry.offset.to_le_bytes());
        b[16..20].copy_from_slice(&self.entry.length.to_le_bytes());
        b[20..24].copy_from_slice(&self.entry.run_length.to_le_bytes());
        b[24..].copy_from_slice(&self.hash.to_le_bytes());
        b
    }
    fn unpack(b: &[u8; RECORD_BYTES]) -> Record {
        let u64 = |at: usize| u64::from_le_bytes(b[at..at + 8].try_into().unwrap());
        let u32 = |at: usize| u32::from_le_bytes(b[at..at + 4].try_into().unwrap());
        Record {
            entry: Entry { tile_id: u64(0), offset: u64(8), length: u32(16), run_length: u32(20) },
            hash: u64(24),
        }
    }
}

struct Writer {
    part: PathBuf,
    data: File,
    journal_path: PathBuf,
    journal: File,
    journal_start: u64,
    /// Records, those not yet in the journal file included.
    count: u64,
    pending: Vec<Record>,
    /// Bytes of tile data, and how many of them are synced.
    end: u64,
    synced: u64,
    synced_at: Instant,
    /// Open addressing: the hash's upper half and a record's number + 1, 0 = free. 8 bytes a
    /// slot, the bytes themselves are compared on disk.
    seen: Vec<u64>,
}

impl Writer {
    fn open(job: &Job, recipe: &str, input: &str, total: u64) -> Result<Writer> {
        let with = |ext: &str| {
            let mut p = job.output.as_os_str().to_owned();
            p.push(ext);
            PathBuf::from(p)
        };
        let (part, journal_path) = (with(".part"), with(".journal"));
        let head = format!("owm-tiles 1\ninput {input}\nrecipe {recipe}\n");
        let mut open = OpenOptions::new();
        open.read(true).write(true).create(true).truncate(false);
        let (data, journal) = (open.open(&part)?, open.open(&journal_path)?);
        journal.try_lock().map_err(|_| format!("{} is being written already", job.output.display()))?;
        let mut old = vec![0; head.len()];
        let same = journal.read_exact_at(&mut old, 0).is_ok() && old == head.as_bytes();
        let mut w = Writer {
            part,
            data,
            journal_path,
            journal,
            journal_start: head.len() as u64,
            count: 0,
            pending: Vec::new(),
            end: 0,
            synced: 0,
            synced_at: Instant::now(),
            seen: vec![0; (total as usize * 4 / 3 + 1).next_power_of_two()],
        };
        if same {
            w.recover()?;
        } else {
            w.journal.set_len(0)?;
            w.data.set_len(0)?;
            w.journal.write_all_at(head.as_bytes(), 0)?;
        }
        w.data.set_len(ROOT_END as u64 + w.end)?;
        w.journal.set_len(w.journal_start + w.count * RECORD_BYTES as u64)?;
        w.synced = w.end;
        Ok(w)
    }

    /// Takes the journal's records up to the first one that isn't whole.
    fn recover(&mut self) -> Result<()> {
        let have = self.data.metadata()?.len().saturating_sub(ROOT_END as u64);
        let records = (self.journal.metadata()?.len() - self.journal_start) / RECORD_BYTES as u64;
        let mut last = None;
        for i in 0..records {
            let r = self.record_on_disk(i)?;
            let end = r.entry.offset + u64::from(r.entry.length);
            if r.entry.run_length == 0 || end > have || last.is_some_and(|l| l >= r.entry.tile_id) {
                break;
            }
            last = Some(r.entry.tile_id);
            if r.entry.offset == self.end && end > self.end {
                self.end = end;
                self.remember(r.hash, i);
            }
            self.count = i + 1;
        }
        Ok(())
    }

    fn record_on_disk(&self, i: u64) -> Result<Record> {
        let mut b = [0; RECORD_BYTES];
        self.journal.read_exact_at(&mut b, self.journal_start + i * RECORD_BYTES as u64)?;
        Ok(Record::unpack(&b))
    }

    fn record(&self, i: u64) -> Result<Record> {
        let on_disk = self.count - self.pending.len() as u64;
        if i < on_disk { self.record_on_disk(i) } else { Ok(self.pending[(i - on_disk) as usize]) }
    }

    fn slots(&self, hash: u64) -> impl Iterator<Item = usize> + use<> {
        let mask = self.seen.len() - 1;
        (0..=mask).map(move |k| (hash as usize).wrapping_add(k) & mask)
    }

    fn remember(&mut self, hash: u64, i: u64) {
        if let Some(slot) = self.slots(hash).find(|&s| self.seen[s] == 0) {
            self.seen[slot] = (hash >> 32 << 32) | (i + 1);
        }
    }

    /// Where the same bytes are already, if they are.
    fn find(&self, hash: u64, bytes: &[u8]) -> Result<Option<u64>> {
        for slot in self.slots(hash) {
            let s = self.seen[slot];
            if s == 0 {
                break;
            }
            if s >> 32 != hash >> 32 {
                continue;
            }
            let e = self.record((s & 0xffff_ffff) - 1)?.entry;
            if e.length as usize == bytes.len() {
                let mut old = vec![0; bytes.len()];
                self.data.read_exact_at(&mut old, ROOT_END as u64 + e.offset)?;
                if old == bytes {
                    return Ok(Some(e.offset));
                }
            }
        }
        Ok(None)
    }

    fn tile(&mut self, e: &Entry, bytes: &[u8]) -> Result<()> {
        if bytes.is_empty() {
            return Err("a tile can't be empty".into());
        }
        let mut h = DefaultHasher::new();
        h.write(bytes);
        let hash = h.finish();
        let old = self.find(hash, bytes)?;
        let offset = old.unwrap_or(self.end);
        if old.is_none() {
            self.data.write_all_at(bytes, ROOT_END as u64 + self.end)?;
            self.end += bytes.len() as u64;
            self.remember(hash, self.count);
        }
        self.push(Record { entry: Entry { offset, length: bytes.len() as u32, ..*e }, hash })
    }

    fn push(&mut self, r: Record) -> Result<()> {
        self.pending.push(r);
        self.count += 1;
        let due = self.end - self.synced >= SYNC_BYTES
            || self.pending.len() >= 1 << 16
            || self.synced_at.elapsed() >= SYNC_TIME;
        if due { self.sync() } else { Ok(()) }
    }

    /// The tile data first, then the records that point into it.
    fn sync(&mut self) -> Result<()> {
        if let Err(e) = self.data.sync_data() {
            // Linux reports a failed write once, the next sync would say all is well
            self.count -= self.pending.len() as u64;
            self.pending.clear();
            return Err(e.into());
        }
        let bytes: Vec<u8> = self.pending.iter().flat_map(Record::pack).collect();
        let at = self.count - self.pending.len() as u64;
        self.journal.write_all_at(&bytes, self.journal_start + at * RECORD_BYTES as u64)?;
        self.journal.sync_data()?;
        self.pending.clear();
        self.synced = self.end;
        self.synced_at = Instant::now();
        Ok(())
    }

    /// Calls `f` with the directory entries: neighbours with the same bytes as one run.
    fn merged(&self, mut f: impl FnMut(Entry) -> Result<()>) -> Result<()> {
        let mut file = BufReader::new(File::open(&self.journal_path)?);
        file.seek_relative(self.journal_start as i64)?;
        let mut run: Option<Entry> = None;
        let mut b = [0; RECORD_BYTES];
        for _ in 0..self.count {
            file.read_exact(&mut b)?;
            let e = Record::unpack(&b).entry;
            match &mut run {
                Some(r)
                    if r.offset == e.offset
                        && r.length == e.length
                        && r.tile_id + u64::from(r.run_length) == e.tile_id =>
                {
                    r.run_length += e.run_length;
                }
                _ => {
                    if let Some(r) = run.replace(e) {
                        f(r)?;
                    }
                }
            }
        }
        run.map_or(Ok(()), f)
    }

    /// Metadata, directories and header, then the file gets its name. Returns its size.
    fn finish(mut self, job: &Job, from: &Header) -> Result<u64> {
        self.sync()?;
        let (mut entries, mut addressed, mut contents, mut top) = (0u64, 0u64, 0u64, 0u64);
        self.merged(|e| {
            entries += 1;
            addressed += u64::from(e.run_length);
            // clustered: bytes seen for the first time follow those before them
            if e.offset >= top {
                contents += 1;
                top = e.offset + u64::from(e.length);
            }
            Ok(())
        })?;
        let metadata = gzip(&job.metadata)?;
        let metadata_at = ROOT_END as u64 + self.end;
        self.data.write_all_at(&metadata, metadata_at)?;
        let leaves_at = metadata_at + metadata.len() as u64;
        // Everything in the root if it fits. Else the first tiles (the low zooms), so that a client
        // has them with its first request, and leaf directories for the others.
        let mut direct = if entries < 16384 { usize::MAX } else { 4096 };
        let mut leaf_size = (entries / 3500).max(4096) as usize;
        let (root, leaves_end) = loop {
            let (root, end) = self.directories(direct, leaf_size, leaves_at)?;
            // (the padding takes at least two bytes)
            if root.len() + 2 + HEADER_BYTES <= ROOT_END {
                break (pad_gzip(&root, ROOT_END - HEADER_BYTES)?, end);
            }
            match direct {
                usize::MAX => direct = 4096,
                512.. => direct /= 2,
                _ => leaf_size += leaf_size / 5,
            }
        };
        self.data.set_len(leaves_end)?;
        let mut h = from.clone();
        for (at, v) in [
            (8, HEADER_BYTES as u64),
            (16, root.len() as u64),
            (24, metadata_at),
            (32, metadata.len() as u64),
            (40, leaves_at),
            (48, leaves_end - leaves_at),
            (56, ROOT_END as u64),
            (64, self.end),
            (72, addressed),
            (80, entries),
            (88, contents),
        ] {
            h.set_u64(at, v);
        }
        h.0[96] = 1; // clustered
        self.data.write_all_at(&root, HEADER_BYTES as u64)?;
        self.data.write_all_at(&h.0, 0)?;
        self.data.sync_all()?;
        std::fs::rename(&self.part, job.output)?;
        std::fs::remove_file(&self.journal_path)?;
        Ok(leaves_end)
    }

    /// Writes the leaf directories at `at`, for all but the first `direct` entries, which go into
    /// the root. Returns the packed root and where the leaves end.
    fn directories(&self, direct: usize, leaf_size: usize, at: u64) -> Result<(Vec<u8>, u64)> {
        let mut root = Vec::new();
        let mut leaves = Vec::new();
        let mut leaf = Vec::new();
        let mut out = BufWriter::new(OffsetWriter { file: &self.data, at });
        let mut end = at;
        let mut flush = |leaf: &mut Vec<Entry>| -> Result<()> {
            let packed = directory(leaf)?;
            leaves.push(Entry {
                tile_id: leaf[0].tile_id,
                offset: end - at,
                length: packed.len() as u32,
                run_length: 0,
            });
            out.write_all(&packed)?;
            end += packed.len() as u64;
            leaf.clear();
            Ok(())
        };
        self.merged(|e| {
            if root.len() < direct {
                root.push(e);
                return Ok(());
            }
            leaf.push(e);
            if leaf.len() == leaf_size { flush(&mut leaf) } else { Ok(()) }
        })?;
        if !leaf.is_empty() {
            flush(&mut leaf)?;
        }
        out.flush()?;
        drop(out);
        root.append(&mut leaves);
        Ok((directory(&root)?, end))
    }
}

struct OffsetWriter<'a> {
    file: &'a File,
    at: u64,
}

impl Write for OffsetWriter<'_> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.file.write_all_at(buf, self.at)?;
        self.at += buf.len() as u64;
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pmtiles::{tile_id, zoom_of, zoom_start, zxy};
    use crate::remote::Remote;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

    struct Dir(PathBuf);
    impl Dir {
        fn new(name: &str) -> Dir {
            let d = std::env::temp_dir().join(format!("owm-tiles-{name}-{}", std::process::id()));
            std::fs::create_dir_all(&d).unwrap();
            Dir(d)
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// An archive with these tiles, its leaf directories (if any) before the tile data as go-pmtiles
    /// writes them.
    fn archive(path: &Path, tiles: &[(u64, u32, Vec<u8>)], leaf_size: usize) {
        let (mut data, mut entries) = (Vec::new(), Vec::<Entry>::new());
        for (id, run, bytes) in tiles {
            let old = entries.iter().find(|e| data[e.offset as usize..][..e.length as usize] == bytes[..]);
            let offset = old.map_or(data.len() as u64, |e| e.offset);
            if old.is_none() {
                data.extend(bytes);
            }
            entries.push(Entry { tile_id: *id, offset, length: bytes.len() as u32, run_length: *run });
        }
        let (mut leaves, mut root) = (Vec::new(), entries.clone());
        if leaf_size > 0 {
            root.clear();
            for part in entries.chunks(leaf_size) {
                let d = directory(part).unwrap();
                root.push(Entry {
                    tile_id: part[0].tile_id,
                    offset: leaves.len() as u64,
                    length: d.len() as u32,
                    run_length: 0,
                });
                leaves.extend(d);
            }
        }
        let root = directory(&root).unwrap();
        let mut h = Header([0; HEADER_BYTES]);
        h.0[..8].copy_from_slice(b"PMTiles\x03");
        h.0[96..102].copy_from_slice(&[1, 2, 1, 4, 0, 9]);
        let at = 127 + root.len() as u64;
        for (i, v) in [127, root.len() as u64, at, 0, at, leaves.len() as u64, at + leaves.len() as u64]
            .into_iter()
            .chain([data.len() as u64])
            .enumerate()
        {
            h.set_u64(8 + 8 * i, v);
        }
        std::fs::write(path, [&h.0[..], &root, &leaves, &data].concat()).unwrap();
    }

    fn tiles(path: &Path) -> Vec<(u64, u32, Vec<u8>)> {
        let r = Reader::open(path).unwrap();
        r.entries().map(|e| e.unwrap()).map(|e| (e.tile_id, e.run_length, r.read(&e).unwrap())).collect()
    }

    fn job<'a>(output: &'a Path, recipe: &'a str) -> Job<'a> {
        Job { output, metadata: br#"{"a":1}"#.to_vec(), recipe, threads: 3, leave_out: None }
    }

    #[test]
    fn ids_and_coordinates_match_the_specification() {
        for (id, want) in [
            (0, (0, 0, 0)),
            (1, (1, 0, 0)),
            (2, (1, 0, 1)),
            (3, (1, 1, 1)),
            (4, (1, 1, 0)),
            (5, (2, 0, 0)),
            (19078479, (12, 3423, 1763)),
        ] {
            assert_eq!(zxy(id), want);
        }
        for id in (0..zoom_start(6)).chain((zoom_start(6)..zoom_start(16)).step_by(999_983)) {
            let (z, x, y) = zxy(id);
            assert_eq!(tile_id(z, x, y), id);
        }
        assert_eq!(zoom_of(zoom_start(12) - 1), 11);
    }

    #[test]
    fn converts_in_order_with_shared_tiles_converted_once_per_zoom() {
        let d = Dir::new("order");
        let (input, output) = (d.0.join("in"), d.0.join("out"));
        // sea: a run over the end of zoom 2 (ids 5-20), and again later
        let sea = b"sea".to_vec();
        let mut all = vec![(19, 4, sea.clone())];
        for id in 23..5023u64 {
            let bytes = if id % 7 == 0 { sea.clone() } else { format!("tile {id}").into_bytes() };
            all.push((id, 1, bytes));
        }
        archive(&input, &all, 300);
        let calls = AtomicU64::new(0);
        let reader = Reader::open(&input).unwrap();
        run(&job(&output, "x"), &reader, |z, _, _, b| {
            calls.fetch_add(1, Ordering::Relaxed);
            // two tiles get the same bytes, neighbours too
            let text = String::from_utf8(b.to_vec())?;
            Ok(if b == b"sea" { format!("sea at {z}") } else { text.replace("tile 100", "tile 10") }
                .into_bytes())
        })
        .unwrap();
        // zooms 2 to 6 have sea
        let sea_tiles = all.iter().filter(|t| t.2 == sea).count() as u64;
        assert_eq!(calls.into_inner(), all.len() as u64 - sea_tiles + 5);
        let expected = |id: u64| {
            if id < 23 || id % 7 == 0 {
                format!("sea at {}", zoom_of(id))
            } else {
                format!("tile {id}").replace("tile 100", "tile 10")
            }
        };
        let mut next = 19;
        for (id, run, bytes) in tiles(&output) {
            assert_eq!(id, next);
            for k in 0..u64::from(run) {
                assert_eq!(String::from_utf8(bytes.clone()).unwrap(), expected(id + k), "{}", id + k);
            }
            next = id + u64::from(run);
        }
        assert_eq!(next, 5023);
        let h = Reader::open(&output).unwrap();
        assert_eq!(h.header().u64(72), 5004);
        assert_eq!(h.metadata().unwrap(), br#"{"a":1}"#);
        assert_eq!(h.header().data().0, ROOT_END as u64);
        assert!(!d.0.join("out.part").exists() && !d.0.join("out.journal").exists());
    }

    #[test]
    fn goes_on_after_a_failure_and_starts_afresh_for_another_recipe() {
        let d = Dir::new("resume");
        let (input, output) = (d.0.join("in"), d.0.join("out"));
        let all: Vec<_> = (0..2000u64)
            .map(|id| {
                (id, 1, if id % 5 == 0 { b"same".to_vec() } else { vec![id as u8; 40 + id as usize % 9] })
            })
            .collect();
        archive(&input, &all, 0);
        let reader = Reader::open(&input).unwrap();
        let calls = AtomicU64::new(0);
        let once = |stop: u64, recipe: &str| {
            calls.store(0, Ordering::Relaxed);
            run(&job(&output, recipe), &reader, |z, x, y, b| {
                calls.fetch_add(1, Ordering::Relaxed);
                if (z, x, y) == zxy(stop) { Err("stop".into()) } else { Ok(b.to_vec()) }
            })
        };
        assert!(once(1501, "a").unwrap_err().to_string().contains("stop"));
        // a record cut off by a crash
        let journal = d.0.join("out.journal");
        let len = std::fs::metadata(&journal).unwrap().len();
        OpenOptions::new().write(true).open(&journal).unwrap().set_len(len - 40).unwrap();
        once(u64::MAX / 8, "a").unwrap();
        assert!(calls.load(Ordering::Relaxed) < 600);
        assert_eq!(tiles(&output), all);
        assert!(once(1501, "a").is_err());
        once(u64::MAX / 8, "b").unwrap();
        assert!(calls.load(Ordering::Relaxed) > 1500);
        assert_eq!(tiles(&output), all);
    }

    #[test]
    fn leaves_deep_tiles_out_and_goes_on_after_a_failure() {
        let d = Dir::new("left-out");
        let (input, output) = (d.0.join("in"), d.0.join("out"));
        // zooms 0 to 5, each tile its own bytes but every fifth, and none at 3/0/0 and below it
        let gone = |id: u64| {
            let (z, x, y) = zxy(id);
            z >= 3 && x >> (z - 3) == 0 && y >> (z - 3) == 0 && !(z == 5 && (x, y) == (1, 1))
        };
        let all: Vec<_> = (0..zoom_start(6))
            .filter(|id| !gone(*id))
            .map(|id| (id, 1, if id % 5 == 0 { b"same".to_vec() } else { format!("tile {id}").into_bytes() }))
            .collect();
        archive(&input, &all, 100);
        let mut bytes = std::fs::read(&input).unwrap();
        bytes[101] = 5; // the deepest zoom
        std::fs::write(&input, bytes).unwrap();
        let reader = Reader::open(&input).unwrap();
        // whole to zoom 3, below that only the east
        let rule = Rule::parse("3:0.1,-85,179.9,85").unwrap();
        let read = AtomicU64::new(0);
        let once = |stop: u64| {
            let job = Job { leave_out: Some(&rule), ..job(&output, "x") };
            run(&job, &reader, |z, x, y, b| {
                read.fetch_add(1, Ordering::Relaxed);
                let left_out = z > 3 && x < 1 << (z - 1) && (z, x, y) != (5, 1, 1);
                assert!(!left_out, "{z}/{x}/{y} was read");
                if (z, x, y) == zxy(stop) { Err("stop".into()) } else { Ok(b.to_vec()) }
            })
        };
        assert!(once(zoom_start(5) + 900).is_err());
        once(u64::MAX / 8).unwrap();
        let mut found = 0;
        for (first, run, bytes) in tiles(&output) {
            for id in first..first + u64::from(run) {
                let (z, x, y) = zxy(id);
                let old = &all.iter().find(|t| t.0 == id).expect("no new tiles").2;
                // (5/1/1 has nothing above it to enlarge)
                let left_out = z > 3 && x < 1 << (z - 1) && (z, x, y) != (5, 1, 1);
                assert_eq!(&bytes, if left_out { &b"owm:coarser"[..] } else { old }, "{z}/{x}/{y}");
                found += 1;
            }
        }
        assert_eq!(found, all.len());
        // the same rule over a plain copy: nothing of the first run is taken for another rule's
        run(&job(&output, "x"), &reader, |_, _, _, b| Ok(b.to_vec())).unwrap();
        assert_eq!(tiles(&output).iter().map(|t| u64::from(t.1)).sum::<u64>(), all.len() as u64);
        assert!(tiles(&output).iter().all(|t| t.2 != b"owm:coarser"));
    }

    #[test]
    fn writes_leaf_directories_when_the_root_is_too_small() {
        let d = Dir::new("leaves");
        let (input, output) = (d.0.join("in"), d.0.join("out"));
        // lengths and gaps that don't compress well
        let mut seed = 1u64;
        let mut id = 0;
        let all: Vec<_> = (0..30_000u32)
            .map(|k| {
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                id += 1 + (seed >> 60);
                (id, 1, [&k.to_le_bytes()[..], &vec![1; (seed >> 56 & 63) as usize]].concat())
            })
            .collect();
        archive(&input, &all, 1000);
        run(&job(&output, "a"), &Reader::open(&input).unwrap(), |_, _, _, b| Ok(b.to_vec())).unwrap();
        let reader = Reader::open(&output).unwrap();
        assert!(reader.header().leaves().1 > 0);
        // a client has the first tiles' entries with the root
        assert!(reader.root().unwrap()[..500].iter().all(|e| e.run_length > 0));
        assert_eq!(tiles(&output), all);
    }

    /// A server for one file that answers range requests as Protomaps' does.
    struct Server {
        url: String,
        file: Mutex<(String, Vec<u8>)>,
        /// Replaces the file before closing the next cut connection.
        after_cut: Mutex<Option<(String, Vec<u8>)>>,
        ignore_if_match: AtomicBool,
        /// Bytes after which every answer is cut.
        cut: AtomicU64,
        /// Every how many requests one gets no answer.
        silent: AtomicU64,
        asked: Mutex<Vec<(std::ops::Range<usize>, Option<String>)>>,
    }
    impl Server {
        fn new(etag: &str, file: Vec<u8>) -> std::sync::Arc<Server> {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let server = std::sync::Arc::new(Server {
                url: format!("http://{}/a.pmtiles", listener.local_addr().unwrap()),
                file: Mutex::new((etag.into(), file)),
                after_cut: Mutex::default(),
                ignore_if_match: false.into(),
                cut: u64::MAX.into(),
                silent: u64::MAX.into(),
                asked: Mutex::default(),
            });
            let shared = server.clone();
            std::thread::spawn(move || {
                for client in listener.incoming() {
                    let server = shared.clone();
                    std::thread::spawn(move || server.answer(client.unwrap()));
                }
            });
            server
        }
        /// One connection's requests, until the client closes it.
        fn answer(&self, mut client: std::net::TcpStream) -> Option<()> {
            let mut lines = std::io::BufRead::lines(BufReader::new(client.try_clone().ok()?));
            loop {
                let mut request = String::new();
                while let Some(line) = lines.next()?.ok().filter(|l| !l.is_empty()) {
                    request += &(line.to_lowercase() + "\n");
                }
                let field = |name: &str| request.lines().find_map(|l| l.strip_prefix(name));
                let (from, to) = field("range: bytes=")?.split_once('-')?;
                let range = from.parse().ok()?..to.parse::<usize>().ok()? + 1;
                let expected = field("if-match: ");
                let nth = {
                    let mut asked = self.asked.lock().unwrap();
                    asked.push((range.clone(), expected.map(str::to_owned)));
                    asked.len()
                };
                if nth as u64 % self.silent.load(Ordering::Relaxed) == 0 {
                    continue;
                }
                let (etag, file) = self.file.lock().unwrap().clone();
                if !self.ignore_if_match.load(Ordering::Relaxed) && expected.is_some_and(|e| e != etag) {
                    write!(client, "HTTP/1.1 412 Changed\r\ncontent-length: 0\r\n\r\n").ok()?;
                    continue;
                }
                let tag = if etag.is_empty() { String::new() } else { format!("etag: {etag}\r\n") };
                write!(client, "HTTP/1.1 206 Part\r\n{tag}content-length: {}\r\n\r\n", range.len()).ok()?;
                let part = &file[range];
                let cut = self.cut.load(Ordering::Relaxed).min(part.len() as u64) as usize;
                client.write_all(&part[..cut]).ok()?;
                if cut < part.len() {
                    if let Some(next) = self.after_cut.lock().unwrap().take() {
                        *self.file.lock().unwrap() = next;
                    }
                    return client.shutdown(std::net::Shutdown::Both).ok();
                }
            }
        }
        /// Requests and bytes asked for since the last call.
        fn asked(&self) -> (usize, usize) {
            let asked = std::mem::take(&mut *self.asked.lock().unwrap());
            (asked.len(), asked.iter().map(|(r, _)| r.len()).sum())
        }
    }

    #[test]
    fn reads_overlapping_and_disjoint_parts_in_file_order() {
        let server = Server::new("\"one\"", b"abcdefghijklmnop".to_vec());
        let (remote, _) = Remote::open(&server.url, 1).unwrap();
        let parts = remote.parts(vec![13..16, 1..8, 3..5, 1..8, 8..10, 11..11]).unwrap();
        assert_eq!(parts.len(), 4);
        assert_eq!(parts[&1], b"bcdefgh");
        assert_eq!(parts[&3], b"de");
        assert_eq!(parts[&8], b"ij");
        assert_eq!(parts[&13], b"nop");
    }

    fn changes_after_four_bytes(first: &str, next: &str) -> std::sync::Arc<Server> {
        let server = Server::new(first, b"abcdefgh".to_vec());
        server.cut.store(4, Ordering::Relaxed);
        *server.after_cut.lock().unwrap() = Some((next.into(), b"ABCDEFGH".to_vec()));
        server
    }

    #[test]
    fn a_cut_open_never_joins_two_versions() {
        // A 412, or a 206 with a different ETag from a server that ignores If-Match.
        for ignore in [false, true] {
            let server = changes_after_four_bytes("\"one\"", "\"two\"");
            server.ignore_if_match.store(ignore, Ordering::Relaxed);
            match Remote::open(&server.url, 8) {
                Ok((remote, head)) => {
                    panic!("opened {:?} as {}", String::from_utf8_lossy(&head), remote.etag())
                }
                Err(e) => assert!(e.to_string().contains("has changed meanwhile"), "{e}"),
            }
            assert_eq!(*server.asked.lock().unwrap(), [(0..8, None), (4..8, Some("\"one\"".into()))]);

            // Opening again still needs two requests, both for the new version.
            let (remote, head) = Remote::open(&server.url, 8).unwrap();
            assert_eq!(head, b"ABCDEFGH");
            assert_eq!(remote.etag(), "\"two\"");
            assert_eq!(remote.traffic(), (2, 8));
        }
    }

    #[test]
    fn a_cut_open_needs_a_strong_etag_on_each_part() {
        for (first, next, requests) in [("", "\"two\"", 1), ("W/\"one\"", "\"two\"", 1), ("\"one\"", "", 2)] {
            let server = changes_after_four_bytes(first, next);
            server.ignore_if_match.store(true, Ordering::Relaxed);
            let e = Remote::open(&server.url, 8).err().expect("unvalidated bytes");
            assert!(e.to_string().contains("ETag"), "{e}");
            assert_eq!(server.asked().0, requests);
        }
    }

    const AREA: pmtiles::Area = [-10., 40., 20., 60.];

    /// Zooms 0 to 6 with sea all over, and what an extract of `AREA` has of it.
    fn world(text: &str) -> [Vec<(u64, u32, Vec<u8>)>; 2] {
        let all: Vec<_> = (0..zoom_start(7))
            .map(|id| {
                (id, 1, if id % 7 == 3 { b"sea".to_vec() } else { format!("{text} {id}").repeat(9).into() })
            })
            .collect();
        let touches = |id: u64| {
            let (z, x, y) = zxy(id);
            let n = f64::from(1u32 << z);
            let lon = |x: u32| f64::from(x) / n * 360. - 180.;
            let lat =
                |y: u32| (std::f64::consts::PI * (1. - 2. * f64::from(y) / n)).sinh().atan().to_degrees();
            let [w, s, e, north] = AREA;
            lon(x) <= e && lon(x + 1) > w && lat(y) >= s && lat(y + 1) < north
        };
        let part = all.iter().filter(|t| touches(t.0)).cloned().collect();
        [all, part]
    }

    fn mark(_: u8, _: u32, _: u32, b: &[u8]) -> Result<Vec<u8>> {
        Ok([b"new ", b].concat())
    }

    /// The remote file and what the way over an extract makes of it.
    fn both_ways(d: &Dir, text: &str) -> (Vec<u8>, Vec<u8>) {
        let [all, part] = world(text);
        let (whole, extract, output) = (d.0.join("whole"), d.0.join("extract"), d.0.join("two"));
        archive(&whole, &all, 300);
        archive(&extract, &part, 0);
        let mut bytes = std::fs::read(&extract).unwrap();
        for (i, v) in [-10., 40., 20., 60.].into_iter().enumerate() {
            bytes[102 + 4 * i..][..4].copy_from_slice(&((v * 1e7) as i32).to_le_bytes());
        }
        bytes[119..123].copy_from_slice(&50_000_000i32.to_le_bytes());
        bytes[123..127].copy_from_slice(&500_000_000i32.to_le_bytes());
        std::fs::write(&extract, bytes).unwrap();
        run(&job(&output, "a"), &Reader::open(&extract).unwrap(), mark).unwrap();
        (std::fs::read(whole).unwrap(), std::fs::read(output).unwrap())
    }

    #[test]
    fn an_area_from_a_server_becomes_the_same_as_over_an_extract() {
        let d = Dir::new("remote");
        let (whole, want) = both_ways(&d, "tile");
        let (size, output) = (whole.len(), d.0.join("direct"));
        let server = Server::new("\"one\"", whole);
        run(&job(&output, "a"), &Reader::open_remote(&server.url, &[AREA]).unwrap(), mark).unwrap();
        assert!(std::fs::read(&output).unwrap() == want);
        let (requests, bytes) = server.asked();
        assert!(requests < 40 && bytes < size / 2, "{requests} requests, {bytes} of {size} bytes");

        // answers that break off: goes on from the byte reached
        server.cut.store(2000, Ordering::Relaxed);
        run(&job(&output, "a"), &Reader::open_remote(&server.url, &[AREA]).unwrap(), mark).unwrap();
        assert!(std::fs::read(&output).unwrap() == want);
        assert!(server.asked().0 > requests);

        // that never come, also on a connection that brought one before: asks again
        server.cut.store(u64::MAX, Ordering::Relaxed);
        server.silent.store(8, Ordering::Relaxed);
        run(&job(&output, "a"), &Reader::open_remote(&server.url, &[AREA]).unwrap(), mark).unwrap();
        assert!(std::fs::read(&output).unwrap() == want);
        assert!(server.asked().0 > requests);
        server.silent.store(u64::MAX, Ordering::Relaxed);

        // that bring nothing at all: gives up
        server.cut.store(0, Ordering::Relaxed);
        assert!(Reader::open_remote(&server.url, &[AREA]).is_err());
        assert_eq!(server.asked().0, 7);
    }

    #[test]
    fn several_areas_are_one_archive_without_what_lies_between() {
        let d = Dir::new("areas");
        let (whole, _) = both_ways(&d, "tile");
        let server = Server::new("\"one\"", whole);
        // (an island far out, and one inside the first area)
        let areas = [AREA, [-170., -50., -160., -45.], [0., 50., 5., 55.]];
        let output = d.0.join("direct");
        run(&job(&output, "a"), &Reader::open_remote(&server.url, &areas).unwrap(), mark).unwrap();
        let ids = |areas: &[pmtiles::Area]| -> std::collections::BTreeSet<u64> {
            areas.iter().flat_map(|a| pmtiles::areas_ids(&[*a], 0, 6)).flatten().collect()
        };
        let made = Reader::open(&output).unwrap();
        let has: std::collections::BTreeSet<u64> = made
            .entries()
            .map(|e| e.unwrap())
            .flat_map(|e| e.tile_id..e.tile_id + u64::from(e.run_length))
            .collect();
        assert!(has == ids(&areas));
        assert!(has.len() > ids(&[AREA]).len() && has.len() < 1000, "{}", has.len());
        let side = |at: usize| i32::from_le_bytes(made.header().0[at..at + 4].try_into().unwrap());
        assert_eq!([102, 106, 110, 114].map(side), [-1_700_000_000, -500_000_000, 200_000_000, 600_000_000]);
    }

    #[test]
    fn a_cut_run_goes_on_from_the_server_and_a_changed_file_starts_afresh() {
        let d = Dir::new("changed");
        let (whole, want) = both_ways(&d, "tile");
        let (whole2, want2) = both_ways(&d, "town");
        let output = d.0.join("direct");
        let server = Server::new("\"one\"", whole);
        let last = world("")[1].last().unwrap().0;
        let once = |stop: u64| {
            let reader = Reader::open_remote(&server.url, &[AREA]).unwrap();
            // (one thread before a cut: then all tiles before it are in the journal)
            let threads = if stop == last { 1 } else { 3 };
            run(&Job { threads, ..job(&output, "a") }, &reader, |z, x, y, b| {
                if (z, x, y) == zxy(stop) { Err("stop".into()) } else { mark(z, x, y, b) }
            })
        };
        assert!(once(last).unwrap_err().to_string().contains("stop"));
        let (_, first) = server.asked();
        // killed after any tile: the next one may be sea that is there already
        let [part, journal] = ["direct.part", "direct.journal"].map(|f| d.0.join(f));
        let kept = [&part, &journal].map(|f| std::fs::read(f).unwrap());
        let tiles = world("")[1].len();
        for n in 0..tiles {
            std::fs::write(&part, &kept[0]).unwrap();
            std::fs::write(&journal, &kept[1][..kept[1].len() - n * RECORD_BYTES]).unwrap();
            server.asked();
            once(u64::MAX / 8).unwrap_or_else(|e| panic!("{n} tiles before the end: {e}"));
            assert!(std::fs::read(&output).unwrap() == want, "{n} tiles before the end");
            assert!(n > tiles / 2 || server.asked().1 < first);
        }

        // changed while it is read
        assert!(once(last).is_err());
        let reader = Reader::open_remote(&server.url, &[AREA]).unwrap();
        *server.file.lock().unwrap() = ("\"two\"".into(), whole2);
        let e = run(&job(&output, "a"), &reader, mark).unwrap_err().to_string();
        assert!(e.contains("has changed meanwhile"), "{e}");
        // the next run doesn't mix the two
        once(u64::MAX / 8).unwrap();
        assert!(std::fs::read(&output).unwrap() == want2);
    }
}
