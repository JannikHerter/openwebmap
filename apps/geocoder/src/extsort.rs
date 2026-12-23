//! External merge sort of `key, payload` byte records with a fixed memory budget, so that a
//! planet build doesn't need the planet in RAM. Both halves run in parallel: every thread has a
//! [`Writer`] of its own that sorts and writes runs, and the sorted whole is read as
//! [`Merge`]s of disjoint key ranges ([`Runs::partitions`]).
//!
//! A run is a file of independently compressed blocks (zstd level 1) of about [`BLOCK`] bytes.
//! The first key of each block stays in memory (~60 bytes per 128 KB of records): with it a
//! range is found in a run without reading what lies before it.

use std::cell::RefCell;
use std::fs::File;
use std::io::{self, BufWriter, Write};
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

thread_local! {
    /// one per thread (its ~100 KB are allocated once, not per run)
    static DECOMPRESSOR: RefCell<zstd::bulk::Decompressor<'static>> =
        RefCell::new(zstd::bulk::Decompressor::new().expect("no memory"));
}

use crate::wire::{get_varint, put_varint};

/// Uncompressed size of a block. A merge holds one block per run in memory.
const BLOCK: usize = 128 << 10;

struct Block {
    first: Box<[u8]>,
    off: u64,
    len: u32,
    /// records of the run before this block
    before: u64,
}

struct Run {
    path: PathBuf,
    file: File,
    blocks: Vec<Block>,
    records: u64,
}

impl Drop for Run {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// The sorted runs of one sort, on disk until dropped.
pub struct Runs {
    dir: PathBuf,
    name: String,
    runs: Mutex<Vec<Run>>,
    serial: AtomicU64,
}

impl Runs {
    pub fn new(dir: &Path, name: &str) -> Runs {
        Runs {
            dir: dir.to_path_buf(),
            name: name.to_string(),
            runs: Mutex::default(),
            serial: AtomicU64::new(0),
        }
    }

    /// A writer with a sort buffer of `limit` bytes; one per thread.
    pub fn writer(&self, limit: usize) -> Writer<'_> {
        let limit = limit.clamp(1, 3 << 30);
        Writer { runs: self, data: Vec::new(), index: Vec::new(), limit }
    }

    /// No more writers: the sorted records can be read.
    pub fn finish(self) -> Sorted {
        let mut runs = self.runs.into_inner().unwrap();
        // (the threads finish their runs in any order)
        runs.sort_by(|a, b| a.path.cmp(&b.path));
        Sorted { runs }
    }
}

struct Entry {
    /// the key's first 8 bytes, zero padded: decides most comparisons without the arena
    prefix: u64,
    off: u32,
    key: u32,
    payload: u32,
}

pub struct Writer<'a> {
    runs: &'a Runs,
    data: Vec<u8>,
    index: Vec<Entry>,
    limit: usize,
}

fn prefix(key: &[u8]) -> u64 {
    let mut b = [0u8; 8];
    let n = key.len().min(8);
    b[..n].copy_from_slice(&key[..n]);
    u64::from_be_bytes(b)
}

impl Writer<'_> {
    pub fn push(&mut self, key: &[u8], payload: &[u8]) -> io::Result<()> {
        let size = key.len() + payload.len();
        let full = self.data.len() + size + (self.index.len() + 1) * size_of::<Entry>() > self.limit;
        if full && !self.index.is_empty() {
            self.flush()?;
        }
        if self.data.len() + size > u32::MAX as usize {
            return Err(io::Error::other("a record too large to sort"));
        }
        let off = self.data.len() as u32;
        self.data.extend_from_slice(key);
        self.data.extend_from_slice(payload);
        self.index.push(Entry {
            prefix: prefix(key),
            off,
            key: key.len() as u32,
            payload: payload.len() as u32,
        });
        Ok(())
    }

    /// Writes the rest. (Not on drop: it can fail.)
    pub fn finish(mut self) -> io::Result<()> {
        self.flush()
    }

    fn flush(&mut self) -> io::Result<()> {
        if self.index.is_empty() {
            return Ok(());
        }
        let data = &self.data;
        // key and payload are next to each other in the arena
        let key = |e: &Entry| &data[e.off as usize..(e.off + e.key) as usize];
        let payload = |e: &Entry| {
            let at = (e.off + e.key) as usize;
            &data[at..at + e.payload as usize]
        };
        self.index.sort_unstable_by(|a, b| {
            a.prefix.cmp(&b.prefix).then_with(|| key(a).cmp(key(b))).then_with(|| payload(a).cmp(payload(b)))
        });
        let serial = self.runs.serial.fetch_add(1, Ordering::Relaxed);
        let path = self.runs.dir.join(format!("{}-{serial:05}.run", self.runs.name));
        let mut out = BufWriter::with_capacity(1 << 20, File::create(&path)?);
        let mut zstd = zstd::bulk::Compressor::new(1)?;
        let (mut raw, mut packed) = (Vec::with_capacity(BLOCK + 4096), Vec::new());
        let (mut blocks, mut off) = (Vec::new(), 0u64);
        let mut last: &[u8] = &[];
        let mut first: &[u8] = &[];
        let mut before = 0u64;
        let n = self.index.len();
        for (i, e) in self.index.iter().enumerate() {
            let (k, p) = (key(e), payload(e));
            if raw.is_empty() {
                (first, last, before) = (k, &[], i as u64);
            }
            let shared = k.iter().zip(last).take_while(|(a, b)| a == b).count();
            put_varint(&mut raw, shared as u64);
            put_varint(&mut raw, (k.len() - shared) as u64);
            put_varint(&mut raw, p.len() as u64);
            raw.extend_from_slice(&k[shared..]);
            raw.extend_from_slice(p);
            last = k;
            if raw.len() >= BLOCK || i + 1 == n {
                packed.resize(zstd::zstd_safe::compress_bound(raw.len()) + 4, 0);
                packed[..4].copy_from_slice(&(raw.len() as u32).to_le_bytes());
                let len = 4 + zstd.compress_to_buffer(&raw, &mut packed[4..])?;
                out.write_all(&packed[..len])?;
                blocks.push(Block { first: first.into(), off, len: len as u32, before });
                off += len as u64;
                raw.clear();
            }
        }
        drop(out.into_inner().map_err(|e| e.into_error())?);
        let file = File::open(&path)?;
        self.runs.runs.lock().unwrap().push(Run { path, file, blocks, records: n as u64 });
        self.data.clear();
        self.index.clear();
        Ok(())
    }
}

/// Finished runs: the records of all writers, to be read in order of (key, payload).
pub struct Sorted {
    runs: Vec<Run>,
}

/// A key range of the sorted records.
pub struct Partition<'a> {
    runs: &'a [Run],
    /// None: from the start / to the end
    from: Option<Box<[u8]>>,
    to: Option<Box<[u8]>>,
}

impl Sorted {
    /// Up to `n` ranges of about the same size that together hold every record. Records whose
    /// keys have the same first `prefix` bytes are in the same range. (Where the ranges meet depends on where the runs
    /// were cut: nothing in the index may depend on it.)
    pub fn partitions(&self, n: usize, prefix: usize) -> Vec<Partition<'_>> {
        let mut firsts: Vec<&[u8]> = self.runs.iter().flat_map(|r| &r.blocks).map(|b| &*b.first).collect();
        firsts.sort_unstable();
        let keys = (1..n)
            .filter_map(|i| firsts.get(i * firsts.len() / n))
            .map(|k| k[..k.len().min(prefix)].to_vec())
            .collect();
        self.split_at(keys)
    }

    /// The ranges between these (sorted) keys, each key the first of its range.
    pub fn split_at(&self, mut keys: Vec<Vec<u8>>) -> Vec<Partition<'_>> {
        keys.dedup();
        let bounds: Vec<Option<Box<[u8]>>> = std::iter::once(None)
            .chain(keys.into_iter().map(|k| Some(k.into_boxed_slice())))
            .chain([None])
            .collect();
        bounds
            .windows(2)
            .map(|w| Partition { runs: &self.runs, from: w[0].clone(), to: w[1].clone() })
            .collect()
    }
}

impl Partition<'_> {
    /// How many records come before this range.
    pub fn records_before(&self) -> io::Result<u64> {
        let Some(from) = &self.from else { return Ok(0) };
        let mut n = 0;
        for run in self.runs {
            let mut c = Cursor::new(run);
            // (one past the last block that starts below the key)
            let k = run.blocks.partition_point(|b| *b.first < **from);
            if k == 0 {
                continue;
            }
            n += run.blocks[k - 1].before;
            let end = run.blocks.get(k).map_or(run.records, |b| b.before);
            let mut left = end - run.blocks[k - 1].before;
            c.block = k - 1;
            while left > 0 && c.advance()? && *c.key < **from {
                n += 1;
                left -= 1;
            }
        }
        Ok(n)
    }

    pub fn read(&self) -> io::Result<Merge<'_>> {
        let mut m = Merge { cursors: Vec::new(), heap: Vec::new(), to: self.to.as_deref(), started: false };
        for run in self.runs {
            let mut c = Cursor::new(run);
            if let Some(from) = &self.from {
                c.block = run.blocks.partition_point(|b| *b.first < **from).saturating_sub(1);
            }
            let mut more = c.advance()?;
            while more && self.from.as_ref().is_some_and(|f| *c.key < **f) {
                more = c.advance()?;
            }
            if more && m.to.is_none_or(|to| *c.key < *to) {
                m.heap.push(m.cursors.len());
                m.cursors.push(c);
            }
        }
        for i in (0..m.heap.len() / 2).rev() {
            m.sift_down(i);
        }
        Ok(m)
    }
}

/// A position in a run.
struct Cursor<'a> {
    run: &'a Run,
    /// the next block to read
    block: usize,
    packed: Vec<u8>,
    raw: Vec<u8>,
    at: usize,
    key: Vec<u8>,
    payload: (usize, usize),
}

impl Cursor<'_> {
    fn new(run: &Run) -> Cursor<'_> {
        Cursor { run, block: 0, packed: Vec::new(), raw: Vec::new(), at: 0, key: Vec::new(), payload: (0, 0) }
    }

    fn payload(&self) -> &[u8] {
        &self.raw[self.payload.0..self.payload.1]
    }

    /// The next record; false at the end of the run.
    fn advance(&mut self) -> io::Result<bool> {
        if self.at >= self.raw.len() {
            let Some(b) = self.run.blocks.get(self.block) else { return Ok(false) };
            self.block += 1;
            self.packed.resize(b.len as usize, 0);
            self.run.file.read_exact_at(&mut self.packed, b.off)?;
            let size = u32::from_le_bytes(self.packed[..4].try_into().unwrap()) as usize;
            self.raw.clear();
            self.raw.reserve(size);
            DECOMPRESSOR.with_borrow_mut(|z| z.decompress_to_buffer(&self.packed[4..], &mut self.raw))?;
            self.at = 0;
            self.key.clear();
        }
        let damaged = || io::Error::other("damaged sort run");
        let mut len = || get_varint(&self.raw, &mut self.at).map(|v| v as usize).ok_or_else(damaged);
        let (shared, rest, payload) = (len()?, len()?, len()?);
        self.key.truncate(shared);
        self.key.extend_from_slice(self.raw.get(self.at..self.at + rest).ok_or_else(damaged)?);
        self.at += rest;
        self.payload = (self.at, self.at + payload);
        self.at += payload;
        if self.at > self.raw.len() {
            return Err(damaged());
        }
        Ok(true)
    }
}

/// The records of a range in order of their keys, equal keys in order of their payloads:
/// their order doesn't depend on where the memory budget cut the runs.
pub struct Merge<'a> {
    cursors: Vec<Cursor<'a>>,
    /// a min-heap of cursors
    heap: Vec<usize>,
    to: Option<&'a [u8]>,
    started: bool,
}

impl Merge<'_> {
    fn less(&self, a: usize, b: usize) -> bool {
        let (a, b) = (&self.cursors[self.heap[a]], &self.cursors[self.heap[b]]);
        a.key.cmp(&b.key).then_with(|| a.payload().cmp(b.payload())).is_lt()
    }

    fn sift_down(&mut self, mut i: usize) {
        loop {
            let mut min = i;
            for child in [2 * i + 1, 2 * i + 2] {
                if child < self.heap.len() && self.less(child, min) {
                    min = child;
                }
            }
            if min == i {
                return;
            }
            self.heap.swap(i, min);
            i = min;
        }
    }

    pub fn next(&mut self) -> io::Result<Option<(&[u8], &[u8])>> {
        if self.started {
            let Some(&top) = self.heap.first() else { return Ok(None) };
            let c = &mut self.cursors[top];
            if !c.advance()? || self.to.is_some_and(|to| *c.key >= *to) {
                (c.raw, c.packed) = Default::default();
                self.heap.swap_remove(0);
            }
            self.sift_down(0);
        }
        self.started = true;
        let Some(&top) = self.heap.first() else { return Ok(None) };
        let c = &self.cursors[top];
        Ok(Some((&c.key, c.payload())))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    type Record = (Vec<u8>, Vec<u8>);

    fn sorted(name: &str, records: &[Record], limit: usize, writers: usize) -> (PathBuf, Sorted) {
        let dir = std::env::temp_dir().join(format!("owm-extsort-{name}-{limit}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let runs = Runs::new(&dir, "t");
        let mut w: Vec<Writer> = (0..writers).map(|_| runs.writer(limit)).collect();
        for (i, (k, p)) in records.iter().enumerate() {
            w[i % writers].push(k, p).unwrap();
        }
        w.into_iter().for_each(|w| w.finish().unwrap());
        (dir, runs.finish())
    }

    fn read(p: &Partition) -> Vec<Record> {
        let mut m = p.read().unwrap();
        let mut out = Vec::new();
        while let Some((k, p)) = m.next().unwrap() {
            out.push((k.to_vec(), p.to_vec()));
        }
        out
    }

    /// Keys that repeat (within a run and between runs), some longer than the 8 bytes compared
    /// first, one empty, and payloads pushed in an order that is sorted by neither.
    fn records() -> Vec<Record> {
        (0..5000u32)
            .map(|i| {
                let key = if i == 77 { String::new() } else { format!("street {:03}", i * 7 % 600) };
                (key.into_bytes(), format!("payload {:05}", i * 61 % 5000).into_bytes())
            })
            .collect()
    }

    #[test]
    fn one_order_for_any_run_size_and_number_of_writers() {
        let records = records();
        let mut expected = records.clone();
        expected.sort();
        for (limit, writers) in [(usize::MAX, 1), (20_000, 1), (3000, 3)] {
            let (dir, s) = sorted("order", &records, limit, writers);
            assert_eq!(read(&s.partitions(1, usize::MAX)[0]), expected, "limit {limit}, {writers} writers");
            drop(s);
            // the runs are deleted
            assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn partitions_hold_every_record_once_and_know_their_position() {
        // (large payloads: several blocks a run)
        let records: Vec<Record> =
            records().into_iter().map(|(k, p)| (k, [&p[..], &[b'x'; 900]].concat())).collect();
        let mut expected = records.clone();
        expected.sort();
        let (dir, s) = sorted("parts", &records, 1 << 20, 2);
        for parts in [
            s.partitions(1, usize::MAX),
            s.partitions(7, usize::MAX),
            s.split_at(vec![b"a".to_vec(), b"street 100".to_vec(), b"street 100x".to_vec(), b"z".to_vec()]),
        ] {
            let mut all: Vec<Record> = Vec::new();
            for p in &parts {
                assert_eq!(p.records_before().unwrap(), all.len() as u64);
                let records = read(p);
                // a key's records are never in two ranges
                if let (Some(a), Some(b)) = (all.last(), records.first()) {
                    assert!(a.0 < b.0);
                }
                all.extend(records);
            }
            assert_eq!(all, expected);
        }
        assert!(s.partitions(7, usize::MAX).len() == 7);
        drop(s);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn nothing_to_sort() {
        let (dir, s) = sorted("empty", &[], 1000, 2);
        for p in s.partitions(4, usize::MAX) {
            assert_eq!(p.records_before().unwrap(), 0);
            assert!(read(&p).is_empty());
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
