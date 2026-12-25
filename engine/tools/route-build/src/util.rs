//! Raw column files, a small RNG, varints.
use std::fs::File;
use std::io::{Read, Write};

pub fn write_vec<T: Copy>(path: &str, v: &[T]) {
    let bytes = unsafe { std::slice::from_raw_parts(v.as_ptr() as *const u8, std::mem::size_of_val(v)) };
    let tmp = format!("{path}.tmp");
    let mut f = File::create(&tmp).unwrap_or_else(|e| panic!("{tmp}: {e}"));
    f.write_all(bytes).unwrap();
    std::fs::rename(&tmp, path).unwrap();
}

pub fn read_vec<T: Copy + Default>(path: &str) -> Vec<T> {
    let mut f = File::open(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let n = f.metadata().unwrap().len() as usize / std::mem::size_of::<T>();
    let mut v: Vec<T> = Vec::with_capacity(n);
    let bytes =
        unsafe { std::slice::from_raw_parts_mut(v.as_mut_ptr() as *mut u8, n * std::mem::size_of::<T>()) };
    f.read_exact(bytes).unwrap();
    unsafe { v.set_len(n) };
    v
}

pub fn exists(path: &str) -> bool {
    std::path::Path::new(path).exists()
}

pub struct Rng(pub u64);
impl Rng {
    pub fn draw(&mut self) -> u64 {
        // splitmix64
        self.0 = self.0.wrapping_add(0x9E3779B97F4A7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
        z ^ (z >> 31)
    }
    pub fn below(&mut self, n: usize) -> usize {
        ((self.draw() as u128 * n as u128) >> 64) as usize
    }
    pub fn f(&mut self) -> f64 {
        (self.draw() >> 11) as f64 / (1u64 << 53) as f64
    }
}

pub fn put_varint(out: &mut Vec<u8>, mut x: u32) {
    while x >= 0x80 {
        out.push((x as u8) | 0x80);
        x >>= 7;
    }
    out.push(x as u8);
}
pub fn zigzag(x: i32) -> u32 {
    ((x << 1) ^ (x >> 31)) as u32
}

pub fn deflate(data: &[u8]) -> Vec<u8> {
    miniz_oxide::deflate::compress_to_vec(data, 9)
}

/// Metres between two points given in 1e-7 degrees.
pub fn dist_m(a: (i32, i32), b: (i32, i32)) -> f64 {
    let (la, lo) = (a.0 as f64 * 1e-7, a.1 as f64 * 1e-7);
    let (lb, lp) = (b.0 as f64 * 1e-7, b.1 as f64 * 1e-7);
    let x = (lo - lp).to_radians() * ((la + lb) * 0.5).to_radians().cos();
    let y = (la - lb).to_radians();
    6371000.0 * (x * x + y * y).sqrt()
}

/// The most memory this program had so far, with the pages of files it has mapped.
pub fn rss_mb() -> u64 {
    memory_mb("VmHWM:")
}

/// The memory this program has now, without mapped files.
pub fn now_mb() -> u64 {
    memory_mb("RssAnon:")
}

fn memory_mb(name: &str) -> u64 {
    let s = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let line = s.lines().find_map(|l| l.strip_prefix(name)).unwrap_or_default();
    line.trim().trim_end_matches(" kB").trim().parse::<u64>().unwrap_or(0) / 1024
}

/// Percentiles 0.5, 0.95, max of a list.
pub fn pct(v: &[f64]) -> (f64, f64, f64) {
    if v.is_empty() {
        return (0., 0., 0.);
    }
    let mut v = v.to_vec();
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let at = |p: f64| v[((v.len() - 1) as f64 * p).round() as usize];
    (at(0.5), at(0.95), v[v.len() - 1])
}

/// Only for measuring: THREADS=4 for a machine of our own.
pub fn threads() -> usize {
    std::env::var("THREADS").map_or(2, |v| v.parse().unwrap())
}
