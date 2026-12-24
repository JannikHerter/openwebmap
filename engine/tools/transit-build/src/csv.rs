//! Reading GTFS tables line by line.

use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;

pub struct Table {
    input: BufReader<File>,
    header: Vec<String>,
    line: Vec<u8>,
    /// start and end of each field in `line`; quoted fields are unquoted in place
    fields: Vec<(u32, u32)>,
}

impl Table {
    pub fn open(path: &Path) -> Option<Table> {
        let mut t = Table {
            input: BufReader::with_capacity(1 << 20, File::open(path).ok()?),
            header: Vec::new(),
            line: Vec::new(),
            fields: Vec::new(),
        };
        t.next();
        if t.line.starts_with(b"\xEF\xBB\xBF") {
            t.fields[0].0 = 3;
        }
        t.header = (0..t.fields.len()).map(|i| t.str(Some(i)).trim().trim_matches('"').to_string()).collect();
        Some(t)
    }

    pub fn col(&self, name: &str) -> Option<usize> {
        self.header.iter().position(|h| h == name)
    }

    #[allow(clippy::should_implement_trait)]
    pub fn next(&mut self) -> bool {
        loop {
            self.line.clear();
            if self.input.read_until(b'\n', &mut self.line).unwrap() == 0 {
                return false;
            }
            // a quoted field may contain line breaks
            while self.line.iter().filter(|b| **b == b'"').count() % 2 == 1 {
                if self.input.read_until(b'\n', &mut self.line).unwrap() == 0 {
                    break;
                }
            }
            while matches!(self.line.last(), Some(b'\n' | b'\r')) {
                self.line.pop();
            }
            if !self.line.is_empty() {
                break;
            }
        }
        self.fields.clear();
        let l = &mut self.line;
        let mut i = 0;
        loop {
            if i < l.len() && l[i] == b'"' {
                let start = i + 1;
                let (mut r, mut w) = (start, start);
                while r < l.len() {
                    if l[r] == b'"' {
                        if l.get(r + 1) != Some(&b'"') {
                            break;
                        }
                        r += 1;
                    }
                    l[w] = l[r];
                    r += 1;
                    w += 1;
                }
                self.fields.push((start as u32, w as u32));
                i = r + 1;
                while i < l.len() && l[i] != b',' {
                    i += 1;
                }
            } else {
                let start = i;
                while i < l.len() && l[i] != b',' {
                    i += 1;
                }
                self.fields.push((start as u32, i as u32));
            }
            if i >= l.len() {
                return true;
            }
            i += 1;
        }
    }

    pub fn get(&self, col: Option<usize>) -> &[u8] {
        match col.and_then(|c| self.fields.get(c)) {
            Some(&(a, b)) => &self.line[a as usize..b as usize],
            None => b"",
        }
    }

    pub fn str(&self, col: Option<usize>) -> String {
        String::from_utf8_lossy(self.get(col)).into_owned()
    }

    pub fn num(&self, col: Option<usize>) -> Option<u32> {
        let s = self.get(col).trim_ascii();
        if s.is_empty() {
            return None;
        }
        s.iter().try_fold(0u32, |n, b| b.is_ascii_digit().then(|| n * 10 + (b - b'0') as u32))
    }

    pub fn float(&self, col: Option<usize>) -> f64 {
        std::str::from_utf8(self.get(col)).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0.0)
    }
}

/// "26:05:30" in whole minutes, seconds dropped.
pub fn minutes(s: &[u8]) -> Option<i32> {
    let mut parts = s.trim_ascii().split(|b| *b == b':');
    let mut n = || -> Option<i32> {
        let p = parts.next()?;
        if p.is_empty() {
            return None;
        }
        p.iter().try_fold(0, |n, b| b.is_ascii_digit().then(|| n * 10 + (b - b'0') as i32))
    };
    Some(n()? * 60 + n()?)
}
