//! External merge sort of `key \t payload` lines with a fixed memory budget, so that a planet
//! build doesn't need the planet in RAM. Keys and payloads must not contain '\t' or '\n'
//! (payloads are JSON, which escapes both). The sorted runs on disk are zstd streams (level 1:
//! the JSON lines shrink ~6x, which is most of the build's temporary disk).

use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::fs::File;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};

pub struct Sorter {
    dir: PathBuf,
    name: String,
    buf: Vec<(String, String)>,
    bytes: usize,
    limit: usize,
    runs: Vec<PathBuf>,
    pub records: u64,
}

impl Sorter {
    pub fn new(dir: &Path, name: &str, limit_bytes: usize) -> Sorter {
        Sorter {
            dir: dir.to_path_buf(),
            name: name.to_string(),
            buf: Vec::new(),
            bytes: 0,
            limit: limit_bytes.max(1),
            runs: Vec::new(),
            records: 0,
        }
    }

    pub fn push(&mut self, key: String, payload: String) -> io::Result<()> {
        debug_assert!(!key.contains(['\t', '\n']) && !payload.contains('\n'));
        // two Strings in the Vec (48 bytes) + two heap blocks with allocator overhead
        self.bytes += key.len() + payload.len() + 96;
        self.buf.push((key, payload));
        self.records += 1;
        if self.bytes >= self.limit {
            self.flush()?;
        }
        Ok(())
    }

    fn flush(&mut self) -> io::Result<()> {
        if self.buf.is_empty() {
            return Ok(());
        }
        self.buf.sort_unstable_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        let path = self.dir.join(format!("{}-{:04}.run.zst", self.name, self.runs.len()));
        let mut w =
            BufWriter::with_capacity(1 << 20, zstd::stream::write::Encoder::new(File::create(&path)?, 1)?);
        for (k, p) in self.buf.drain(..) {
            w.write_all(k.as_bytes())?;
            w.write_all(b"\t")?;
            w.write_all(p.as_bytes())?;
            w.write_all(b"\n")?;
        }
        w.into_inner().map_err(|e| e.into_error())?.finish()?;
        self.runs.push(path);
        self.bytes = 0;
        self.buf.shrink_to(0);
        Ok(())
    }

    /// Sorted (key, payload) pairs; equal keys come out in the order of their payloads: a run
    /// is sorted that way and the merge compares whole lines, so their order doesn't depend on
    /// where the memory budget cut the runs (`rev.bin` keeps it: the same for any `--mem-mb`).
    pub fn finish(mut self) -> io::Result<Merged> {
        self.flush()?;
        let mut readers = Vec::new();
        let mut heap = BinaryHeap::new();
        for (i, path) in self.runs.iter().enumerate() {
            let mut r =
                BufReader::with_capacity(1 << 18, zstd::stream::read::Decoder::new(File::open(path)?)?);
            if let Some(line) = read_line(&mut r)? {
                heap.push(Reverse((line, i)));
            }
            readers.push(r);
        }
        Ok(Merged { readers, heap, runs: self.runs })
    }
}

type Run = BufReader<zstd::stream::read::Decoder<'static, BufReader<File>>>;

fn read_line(r: &mut Run) -> io::Result<Option<String>> {
    let mut s = String::new();
    if r.read_line(&mut s)? == 0 {
        return Ok(None);
    }
    if s.ends_with('\n') {
        s.pop();
    }
    Ok(Some(s))
}

pub struct Merged {
    readers: Vec<Run>,
    heap: BinaryHeap<Reverse<(String, usize)>>,
    runs: Vec<PathBuf>,
}

impl Merged {
    pub fn next_pair(&mut self) -> io::Result<Option<(String, String)>> {
        let Some(Reverse((line, i))) = self.heap.pop() else {
            return Ok(None);
        };
        if let Some(next) = read_line(&mut self.readers[i])? {
            self.heap.push(Reverse((next, i)));
        }
        let (k, p) = match line.split_once('\t') {
            Some((k, p)) => (k.to_string(), p.to_string()),
            None => (line, String::new()),
        };
        Ok(Some((k, p)))
    }
}

impl Drop for Merged {
    fn drop(&mut self) {
        for p in &self.runs {
            let _ = std::fs::remove_file(p);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sorts_across_runs() {
        let dir = std::env::temp_dir().join(format!("owm-extsort-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut s = Sorter::new(&dir, "t", 2000);
        for i in (0..1000).rev() {
            s.push(format!("{i:05}"), format!("p{i}")).unwrap();
        }
        let mut m = s.finish().unwrap();
        let mut n = 0;
        let mut last = String::new();
        while let Some((k, p)) = m.next_pair().unwrap() {
            assert!(k > last);
            assert_eq!(p, format!("p{}", k.parse::<u32>().unwrap()));
            last = k;
            n += 1;
        }
        assert_eq!(n, 1000);
        drop(m);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Records with the same key (the points of one reverse cell) come out in the same order
    /// whatever the memory budget cuts the runs at: the index must not depend on `--mem-mb`.
    #[test]
    fn equal_keys_come_out_in_one_order_for_any_run_size() {
        let dir = std::env::temp_dir().join(format!("owm-extsort-ties-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // 20 keys with 10 payloads each, pushed in an order that is sorted by neither
        let records: Vec<(String, String)> =
            (0..200u32).map(|i| (format!("{:02}", i * 7 % 20), format!("p{:03}", i * 61 % 200))).collect();
        let sorted = |limit: usize| {
            let mut s = Sorter::new(&dir, &format!("t{limit}"), limit);
            for (k, p) in &records {
                s.push(k.clone(), p.clone()).unwrap();
            }
            let mut m = s.finish().unwrap();
            let mut out = Vec::new();
            while let Some(pair) = m.next_pair().unwrap() {
                out.push(pair);
            }
            out
        };
        let mut expected = records.clone();
        expected.sort();
        // one run; runs of 25 records: a key comes twice in a run and in several runs
        for limit in [usize::MAX, 2500] {
            assert_eq!(sorted(limit), expected, "limit {limit}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
