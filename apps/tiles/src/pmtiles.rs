//! PMTiles v3: reading an archive in tile order and writing its directories and header
//! (https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md).

use crate::convert::Result;
use flate2::{Compression, GzBuilder, read::GzDecoder, write::GzEncoder};
use std::fs::File;
use std::io::{Read, Write};
use std::os::unix::fs::FileExt;
use std::path::Path;

pub const HEADER_BYTES: usize = 127;
/// Clients read the header and the root directory with one request for this many bytes.
pub const ROOT_END: usize = 16384;
const GZIP: u8 = 2;

/// The header as stored; the fields we need by name, the others are kept as they are.
#[derive(Clone, PartialEq, Debug)]
pub struct Header(pub [u8; HEADER_BYTES]);

impl Header {
    pub fn u64(&self, at: usize) -> u64 {
        u64::from_le_bytes(self.0[at..at + 8].try_into().unwrap())
    }
    pub fn set_u64(&mut self, at: usize, v: u64) {
        self.0[at..at + 8].copy_from_slice(&v.to_le_bytes());
    }
    pub fn root(&self) -> (u64, u64) {
        (self.u64(8), self.u64(16))
    }
    pub fn metadata(&self) -> (u64, u64) {
        (self.u64(24), self.u64(32))
    }
    pub fn leaves(&self) -> (u64, u64) {
        (self.u64(40), self.u64(48))
    }
    pub fn data(&self) -> (u64, u64) {
        (self.u64(56), self.u64(64))
    }
}

/// `run_length` tiles from `tile_id` on share the bytes at `offset` (within the tile data).
/// In a directory a run length of 0 points to a leaf directory instead.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Entry {
    pub tile_id: u64,
    pub offset: u64,
    pub length: u32,
    pub run_length: u32,
}

/// The first tile id of a zoom.
pub fn zoom_start(z: u8) -> u64 {
    ((1u64 << (2 * z)) - 1) / 3
}

pub fn zoom_of(id: u64) -> u8 {
    ((63 - (3 * id + 1).leading_zeros()) / 2) as u8
}

pub fn zxy(id: u64) -> (u8, u32, u32) {
    let z = zoom_of(id);
    let mut t = id - zoom_start(z);
    let (mut x, mut y) = (0u64, 0u64);
    for i in 0..z {
        let s = 1u64 << i;
        let rx = 1 & (t / 2);
        let ry = 1 & (t ^ rx);
        if ry == 0 {
            if rx == 1 {
                (x, y) = (s - 1 - x, s - 1 - y);
            }
            (x, y) = (y, x);
        }
        x += s * rx;
        y += s * ry;
        t /= 4;
    }
    (z, x as u32, y as u32)
}

pub struct Reader {
    file: File,
    header: Header,
}

impl Reader {
    pub fn open(path: &Path) -> Result<Reader> {
        let file = File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
        let mut h = [0; HEADER_BYTES];
        file.read_exact_at(&mut h, 0).map_err(|_| format!("{}: too short", path.display()))?;
        if &h[..8] != b"PMTiles\x03" {
            return Err(format!("{}: not a PMTiles v3 archive", path.display()).into());
        }
        if h[97] != GZIP {
            return Err(format!("{}: only gzip directories are supported", path.display()).into());
        }
        let header = Header(h);
        let (at, len) = header.data();
        if at + len > file.metadata()?.len() {
            return Err(format!("{}: truncated", path.display()).into());
        }
        Ok(Reader { file, header })
    }

    pub fn header(&self) -> &Header {
        &self.header
    }

    /// The JSON metadata, unpacked.
    pub fn metadata(&self) -> Result<Vec<u8>> {
        let (at, len) = self.header.metadata();
        if len == 0 { Ok(b"{}".to_vec()) } else { gunzip(&self.bytes(at, len as usize)?) }
    }

    /// The tiles in tile id order. Reads one leaf directory at a time.
    pub fn entries(&self) -> Entries<'_> {
        let (at, len) = self.header.root();
        Entries { reader: self, stack: Vec::new(), start: Some((at, len as usize)) }
    }

    /// A tile's bytes as stored. Usable from several threads at once.
    pub fn read(&self, e: &Entry) -> Result<Vec<u8>> {
        self.bytes(self.header.data().0 + e.offset, e.length as usize)
    }

    fn bytes(&self, at: u64, len: usize) -> Result<Vec<u8>> {
        let mut buf = vec![0; len];
        self.file.read_exact_at(&mut buf, at)?;
        Ok(buf)
    }

    #[cfg(test)]
    pub fn root(&self) -> Result<Vec<Entry>> {
        let (at, len) = self.header.root();
        self.directory(at, len as usize)
    }

    fn directory(&self, at: u64, len: usize) -> Result<Vec<Entry>> {
        parse_directory(&gunzip(&self.bytes(at, len)?)?)
    }
}

pub struct Entries<'a> {
    reader: &'a Reader,
    stack: Vec<std::vec::IntoIter<Entry>>,
    start: Option<(u64, usize)>,
}

impl Iterator for Entries<'_> {
    type Item = Result<Entry>;
    fn next(&mut self) -> Option<Result<Entry>> {
        loop {
            if let Some((at, len)) = self.start.take() {
                match self.reader.directory(at, len) {
                    Ok(d) if self.stack.len() < 4 => self.stack.push(d.into_iter()),
                    Ok(_) => return Some(Err("directories nested too deep".into())),
                    Err(e) => return Some(Err(e)),
                }
            }
            match self.stack.last_mut()?.next() {
                None => {
                    self.stack.pop();
                }
                Some(e) if e.run_length > 0 => return Some(Ok(e)),
                Some(leaf) => {
                    let at = self.reader.header.leaves().0 + leaf.offset;
                    self.start = Some((at, leaf.length as usize));
                }
            }
        }
    }
}

fn parse_directory(buf: &[u8]) -> Result<Vec<Entry>> {
    let mut at = 0;
    let mut varint = || -> Result<u64> {
        let mut value = 0u64;
        for shift in (0..64).step_by(7) {
            let b = *buf.get(at).ok_or("truncated directory")?;
            at += 1;
            value |= u64::from(b & 0x7f) << shift;
            if b < 0x80 {
                return Ok(value);
            }
        }
        Err("bad number in a directory".into())
    };
    let n = varint()? as usize;
    // (each entry takes at least four bytes)
    if n > buf.len() / 4 {
        return Err("bad directory size".into());
    }
    let mut entries = vec![Entry { tile_id: 0, offset: 0, length: 0, run_length: 0 }; n];
    let mut id = 0;
    for e in &mut entries {
        id += varint()?;
        e.tile_id = id;
    }
    for e in &mut entries {
        e.run_length = varint()? as u32;
    }
    for e in &mut entries {
        e.length = varint()? as u32;
    }
    let mut next = 0;
    for e in &mut entries {
        // 0: right after the previous entry's bytes
        e.offset = match varint()? {
            0 => next,
            v => v - 1,
        };
        next = e.offset + u64::from(e.length);
    }
    Ok(entries)
}

/// A directory, packed.
pub fn directory(entries: &[Entry]) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(entries.len() * 6);
    let mut put = |mut v: u64| {
        while v >= 0x80 {
            out.push(v as u8 | 0x80);
            v >>= 7;
        }
        out.push(v as u8);
    };
    put(entries.len() as u64);
    let mut last = 0;
    for e in entries {
        put(e.tile_id - last);
        last = e.tile_id;
    }
    entries.iter().for_each(|e| put(e.run_length.into()));
    entries.iter().for_each(|e| put(e.length.into()));
    let mut next = None;
    for e in entries {
        put(if next == Some(e.offset) { 0 } else { e.offset + 1 });
        next = Some(e.offset + u64::from(e.length));
    }
    gzip(&out)
}

pub fn gzip(bytes: &[u8]) -> Result<Vec<u8>> {
    let mut w = GzEncoder::new(Vec::new(), Compression::best());
    w.write_all(bytes)?;
    Ok(w.finish()?)
}

pub fn gunzip(bytes: &[u8]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    GzDecoder::new(bytes).read_to_end(&mut out)?;
    Ok(out)
}

/// `packed` (gzip) with an extra header field that makes it exactly `size` bytes long, so that
/// the sections of an archive follow each other without a gap (`pmtiles verify` asks for that).
pub fn pad_gzip(packed: &[u8], size: usize) -> Result<Vec<u8>> {
    if packed.len() == size {
        return Ok(packed.to_vec());
    }
    let raw = gunzip(packed)?;
    let pack = |extra: usize| -> Result<Vec<u8>> {
        let mut w = GzBuilder::new().extra(vec![0; extra]).write(Vec::new(), Compression::best());
        w.write_all(&raw)?;
        Ok(w.finish()?)
    };
    let least = pack(0)?.len();
    let extra = size.checked_sub(least).ok_or("no room to pad")?;
    let out = pack(extra)?;
    if out.len() != size { Err("padding failed".into()) } else { Ok(out) }
}
