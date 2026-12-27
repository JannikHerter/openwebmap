//! Sorts more than fits into memory: full batches are sorted and written to files, and read back together.

use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

use crate::bytes::Writer;

/// What is sorted by. Each key once, or it doesn't matter which one of the same key comes first.
pub type Key = (u64, u64);

/// A program may only have so many files open: then half of them become one.
const MOST_RUNS: usize = 200;

struct Entry {
    key: Key,
    start: usize,
    len: usize,
}

pub struct Sorter {
    dir: PathBuf,
    most: usize,
    data: Vec<u8>,
    list: Vec<Entry>,
    /// With their sizes.
    runs: Vec<(u64, File)>,
}

impl Sorter {
    /// Keeps about `most` bytes in memory. What is more goes to files in `dir` that nobody else sees.
    pub fn new(dir: &Path, most: usize) -> Sorter {
        Sorter { dir: dir.to_owned(), most, data: Vec::new(), list: Vec::new(), runs: Vec::new() }
    }

    pub fn push(&mut self, key: Key, data: &[u8]) -> io::Result<()> {
        // a full vector asks for twice its size: before that
        if self.data.len() + data.len() + (self.list.len() + 1) * size_of::<Entry>() > self.most {
            self.write_run()?;
        }
        self.list.push(Entry { key, start: self.data.len(), len: data.len() });
        self.data.extend_from_slice(data);
        Ok(())
    }

    fn write_run(&mut self) -> io::Result<()> {
        if self.list.is_empty() {
            return Ok(());
        }
        if self.runs.len() == MOST_RUNS {
            // the smallest: a large one was put together before, and would be written again and again
            self.runs.sort_by_key(|run| Reverse(run.0));
            let small = self.runs.split_off(MOST_RUNS / 2);
            let one = self.write(Sorted::of(small, Vec::new(), Vec::new())?)?;
            self.runs.push(one);
        }
        self.list.sort_unstable_by_key(|e| (e.key, e.start));
        let entries = self.list.iter().map(|e| Ok((e.key, &self.data[e.start..e.start + e.len])));
        let run = self.write(entries)?;
        self.runs.push(run);
        self.list.clear();
        self.data.clear();
        Ok(())
    }

    fn write(
        &self,
        entries: impl Iterator<Item = io::Result<(Key, impl AsRef<[u8]>)>>,
    ) -> io::Result<(u64, File)> {
        let mut file = temporary(&self.dir)?;
        let mut out = zstd::stream::write::Encoder::new(BufWriter::with_capacity(1 << 20, &mut file), 1)?;
        let mut head = Writer::default();
        let mut last = 0;
        for entry in entries {
            let (key, data) = entry?;
            head.0.clear();
            head.u(key.0 - last);
            head.u(key.1);
            head.u(data.as_ref().len() as u64);
            last = key.0;
            out.write_all(&head.0)?;
            out.write_all(data.as_ref())?;
        }
        out.finish()?.flush()?;
        let size = file.stream_position()?;
        file.rewind()?;
        Ok((size, file))
    }

    pub fn sorted(mut self) -> io::Result<Sorted> {
        self.list.sort_unstable_by_key(|e| (e.key, e.start));
        Sorted::of(self.runs, self.data, self.list)
    }
}

/// A file in `dir` that nobody else sees: open it stays readable, and nothing is left behind, whatever happens.
pub fn temporary(dir: &Path) -> io::Result<File> {
    static COUNT: AtomicUsize = AtomicUsize::new(0);
    loop {
        let name = format!("{}-{}.tmp", std::process::id(), COUNT.fetch_add(1, Relaxed));
        let path = dir.join(name);
        match File::options().create_new(true).read(true).write(true).open(&path) {
            // somebody else's
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
            Ok(file) => {
                fs::remove_file(path)?;
                return Ok(file);
            }
        }
    }
}

type Packed = BufReader<zstd::stream::read::Decoder<'static, BufReader<File>>>;

fn open(file: File) -> io::Result<Packed> {
    Ok(BufReader::with_capacity(1 << 16, zstd::stream::read::Decoder::new(file)?))
}

enum Run {
    File { file: Box<Packed>, last: u64 },
    Memory { data: Vec<u8>, list: std::vec::IntoIter<Entry> },
}

impl Run {
    fn next(&mut self) -> io::Result<Option<(Key, Vec<u8>)>> {
        match self {
            Run::Memory { data, list } => {
                Ok(list.next().map(|e| (e.key, data[e.start..e.start + e.len].to_vec())))
            }
            Run::File { file, last } => {
                let Some(step) = number(file)? else { return Ok(None) };
                let mut more = || number(file)?.ok_or(io::Error::from(io::ErrorKind::UnexpectedEof));
                let (second, len): (u64, u64) = (more()?, more()?);
                *last += step;
                let mut data = vec![0; len as usize];
                file.read_exact(&mut data)?;
                Ok(Some(((*last, second), data)))
            }
        }
    }
}

/// `None` at the end of the file.
fn number(file: &mut impl Read) -> io::Result<Option<u64>> {
    let mut v = 0;
    for i in 0..10 {
        let mut b = [0];
        if file.read(&mut b)? == 0 {
            return if i == 0 { Ok(None) } else { Err(io::ErrorKind::UnexpectedEof.into()) };
        }
        v |= ((b[0] & 0x7f) as u64) << (7 * i);
        if b[0] < 0x80 {
            break;
        }
    }
    Ok(Some(v))
}

/// Gives everything back in the order of the keys.
pub struct Sorted {
    next: BinaryHeap<Reverse<(Key, usize, Vec<u8>)>>,
    runs: Vec<Run>,
}

impl Sorted {
    /// `list`: sorted.
    fn of(files: Vec<(u64, File)>, data: Vec<u8>, list: Vec<Entry>) -> io::Result<Sorted> {
        let mut runs = Vec::new();
        for (_, file) in files {
            runs.push(Run::File { file: Box::new(open(file)?), last: 0 });
        }
        runs.push(Run::Memory { data, list: list.into_iter() });
        let mut sorted = Sorted { next: BinaryHeap::new(), runs };
        for run in 0..sorted.runs.len() {
            sorted.pull(run)?;
        }
        Ok(sorted)
    }

    fn pull(&mut self, run: usize) -> io::Result<()> {
        if let Some((key, data)) = self.runs[run].next()? {
            self.next.push(Reverse((key, run, data)));
        }
        Ok(())
    }
}

impl Iterator for Sorted {
    type Item = io::Result<(Key, Vec<u8>)>;

    fn next(&mut self) -> Option<Self::Item> {
        let Reverse((key, run, data)) = self.next.pop()?;
        Some(self.pull(run).map(|()| (key, data)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn many_runs_come_back_as_one() {
        let dir = std::env::temp_dir();
        for most in [100, 5_000, 1 << 20] {
            let mut sorter = Sorter::new(&dir, most);
            // every number below 1,009 once, all over the place
            for i in 0..1_009u64 {
                let v = i * 617 % 1_009;
                sorter.push((v / 10 * 1_000_000, v), &vec![v as u8; v as usize % 40]).unwrap();
            }
            assert_eq!(sorter.runs.is_empty(), most == 1 << 20);
            let sorted: Vec<_> = sorter.sorted().unwrap().map(Result::unwrap).collect();
            assert_eq!(sorted.len(), 1_009);
            for (v, (key, data)) in sorted.into_iter().enumerate() {
                assert_eq!(key, (v as u64 / 10 * 1_000_000, v as u64));
                assert_eq!(data, vec![v as u8; v % 40]);
            }
        }
    }

    #[test]
    fn a_file_that_is_there_stays() {
        let dir = std::env::temp_dir().join(format!("owm-living-temporary-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        // other tests count too: more than they can take
        let theirs: Vec<_> =
            (0..5_000).map(|n| dir.join(format!("{}-{n}.tmp", std::process::id()))).collect();
        theirs.iter().for_each(|path| fs::write(path, "theirs").unwrap());
        temporary(&dir).unwrap().write_all(b"ours").unwrap();
        assert!(theirs.iter().all(|path| fs::read(path).unwrap() == b"theirs"));
        assert_eq!(fs::read_dir(&dir).unwrap().count(), theirs.len());
        fs::remove_dir_all(dir).unwrap();
    }
}
