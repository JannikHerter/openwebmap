//! PMTiles v3: reading an archive in tile order and writing its directories and header
//! (https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md).

use crate::convert::Result;
use crate::remote::{Remote, Stream};
use flate2::{Compression, GzBuilder, read::GzDecoder, write::GzEncoder};
use std::collections::HashMap;
use std::f64::consts::PI;
use std::fs::File;
use std::io::{Read, Write};
use std::ops::Range;
use std::os::unix::fs::{FileExt, MetadataExt};
use std::path::Path;

pub const HEADER_BYTES: usize = 127;
/// Clients read the header and the root directory with one request for this many bytes.
pub const ROOT_END: usize = 16384;
/// More than any directory, metadata or tile has: a damaged length mustn't take all the memory.
const MOST: usize = 64 << 20;
const GZIP: u8 = 2;

/// The header as stored; the fields we need by name, the others are kept as they are.
#[derive(Clone, PartialEq, Debug)]
pub struct Header(pub [u8; HEADER_BYTES]);

impl Header {
    fn check(h: [u8; HEADER_BYTES]) -> std::result::Result<Header, &'static str> {
        if &h[..8] != b"PMTiles\x03" {
            Err("not a PMTiles v3 archive")
        } else if h[97] != GZIP {
            Err("only gzip directories are supported")
        } else {
            Ok(Header(h))
        }
    }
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

/// The other way round. `x` and `y` are inside the zoom.
pub fn tile_id(z: u8, x: u32, y: u32) -> u64 {
    let (mut x, mut y, mut id) = (u64::from(x), u64::from(y), 0);
    for i in (0..z).rev() {
        let s = 1u64 << i;
        let (rx, ry) = (x >> i & 1, y >> i & 1);
        id = id << 2 | (3 * rx) ^ ry;
        (x, y) = (x & (s - 1), y & (s - 1));
        if ry == 0 {
            if rx == 1 {
                (x, y) = (s - 1 - x, s - 1 - y);
            }
            (x, y) = (y, x);
        }
    }
    zoom_start(z) + id
}

/// A box of tiles: west, south, east, north in degrees.
pub type Area = [f64; 4];

enum Store {
    File(File),
    /// The directories needed, by where they start.
    Remote(Remote, HashMap<u64, Vec<u8>>),
}

pub struct Reader {
    store: Store,
    header: Header,
    /// The ids of the tiles wanted, all without it.
    wanted: Option<Vec<Range<u64>>>,
    /// Tells this source and its version from any other.
    pub identity: String,
}

impl Reader {
    pub fn open(path: &Path) -> Result<Reader> {
        let file = File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
        let mut h = [0; HEADER_BYTES];
        file.read_exact_at(&mut h, 0).map_err(|_| format!("{}: too short", path.display()))?;
        let header = Header::check(h).map_err(|e| format!("{}: {e}", path.display()))?;
        let (at, len) = header.data();
        let m = file.metadata()?;
        if at.checked_add(len).is_none_or(|end| end > m.len()) {
            return Err(format!("{}: truncated", path.display()).into());
        }
        let identity = format!("{} bytes, {}.{}", m.len(), m.mtime(), m.mtime_nsec());
        Ok(Reader { store: Store::File(file), header, wanted: None, identity })
    }

    /// The tiles of an area of an archive on a server: as `pmtiles extract` followed by `open`,
    /// but without the extract on the disk.
    pub fn open_remote(url: &str, areas: &[Area]) -> Result<Reader> {
        let (remote, head) = Remote::open(url, ROOT_END)?;
        let h = head.first_chunk().ok_or("too short")?;
        let mut header = Header::check(*h).map_err(|e| format!("{url}: {e}"))?;
        if header.0[96] != 1 {
            return Err(format!("{url}: its tiles aren't in order").into());
        }
        let wanted = areas_ids(areas, header.0[100], header.0[101]);
        // what the extract says of itself
        let e7 = |v: f64| ((v * 1e7) as i32).to_le_bytes();
        let [w, s, e, n] = areas.iter().fold([180., 90., -180., -90.], |[w, s, e, n]: Area, a| {
            [w.min(a[0]), s.min(a[1]), e.max(a[2]), n.max(a[3])]
        });
        for (at, v) in [(102, w), (106, s), (110, e), (114, n), (119, (w + e) / 2.), (123, (s + n) / 2.)] {
            header.0[at..at + 4].copy_from_slice(&e7(v));
        }
        let identity = format!("{url} {} {areas:?}", remote.etag());
        let (at, len) = header.root();
        let (at, end) = (at as usize, (at + len) as usize);
        let root = head.get(at..end).ok_or_else(|| format!("{url}: a root directory out of place"))?;
        let leaves = header.leaves().0;
        let entries = parse_directory(&gunzip(root)?)?;
        let needed = entries.iter().enumerate().filter(|(i, e)| {
            let next = entries.get(i + 1).map_or(u64::MAX, |n| n.tile_id);
            e.run_length == 0 && any_wanted(&wanted, e.tile_id..next)
        });
        let needed = needed.map(|(_, e)| leaves + e.offset..leaves + e.offset + u64::from(e.length));
        let mut directories = remote.parts(needed.collect())?;
        directories.insert(at as u64, root.to_vec());
        Ok(Reader { store: Store::Remote(remote, directories), header, wanted: Some(wanted), identity })
    }

    /// The tile bytes one after the other, from the `first` entry on, if they come from a server.
    pub fn stream(&self, first: impl Iterator<Item = Result<Entry>>) -> Result<Option<Stream>> {
        let Store::Remote(remote, _) = &self.store else { return Ok(None) };
        Ok(Some(Stream::new(remote, first.map(|e| Ok(self.place(&e?))))?))
    }

    /// Requests made and bytes received, if it comes from a server.
    pub fn traffic(&self) -> Option<(u64, u64)> {
        let Store::Remote(remote, _) = &self.store else { return None };
        Some(remote.traffic())
    }

    /// Where a tile's bytes are.
    pub fn place(&self, e: &Entry) -> Range<u64> {
        let at = self.header.data().0 + e.offset;
        at..at + u64::from(e.length)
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
        Entries {
            reader: self,
            stack: Vec::new(),
            start: Some((at, len as usize)),
            cut: Vec::new().into_iter(),
        }
    }

    /// A tile's bytes as stored. Usable from several threads at once.
    pub fn read(&self, e: &Entry) -> Result<Vec<u8>> {
        self.bytes(self.place(e).start, e.length as usize)
    }

    fn bytes(&self, at: u64, len: usize) -> Result<Vec<u8>> {
        match &self.store {
            Store::File(file) => {
                // (before there is memory for it: a damaged archive can ask for any length)
                let all = file.metadata()?.len();
                if len > MOST || at.checked_add(len as u64).is_none_or(|end| end > all) {
                    return Err("a damaged archive: a part too long or past its end".into());
                }
                let mut buf = vec![0; len];
                file.read_exact_at(&mut buf, at)?;
                Ok(buf)
            }
            Store::Remote(remote, directories) => match directories.get(&at) {
                Some(d) => Ok(d.clone()),
                None => remote.bytes(at..at + len as u64),
            },
        }
    }

    #[cfg(test)]
    pub fn root(&self) -> Result<Vec<Entry>> {
        let (at, len) = self.header.root();
        self.directory(at, len as usize)
    }

    /// The directory at a place in the archive: the header's root, or a leaf that an entry points to.
    pub fn directory(&self, at: u64, len: usize) -> Result<Vec<Entry>> {
        parse_directory(&gunzip(&self.bytes(at, len)?)?)
    }
}

pub struct Entries<'a> {
    reader: &'a Reader,
    stack: Vec<std::vec::IntoIter<Entry>>,
    start: Option<(u64, usize)>,
    /// The wanted pieces of an entry.
    cut: std::vec::IntoIter<Entry>,
}

impl Iterator for Entries<'_> {
    type Item = Result<Entry>;
    fn next(&mut self) -> Option<Result<Entry>> {
        let wanted = self.reader.wanted.as_deref();
        loop {
            if let Some(e) = self.cut.next() {
                return Some(Ok(e));
            }
            if let Some((at, len)) = self.start.take() {
                match self.reader.directory(at, len) {
                    Ok(d) if self.stack.len() < 4 => self.stack.push(d.into_iter()),
                    Ok(_) => return Some(Err("directories nested too deep".into())),
                    Err(e) => return Some(Err(e)),
                }
            }
            let directory = self.stack.last_mut()?;
            match directory.next() {
                None => {
                    self.stack.pop();
                }
                Some(e) if e.run_length > 0 => match wanted {
                    None => return Some(Ok(e)),
                    Some(wanted) => {
                        let ids = e.tile_id..e.tile_id + u64::from(e.run_length);
                        let first = wanted.partition_point(|w| w.end <= ids.start);
                        let pieces = wanted[first..].iter().take_while(|w| w.start < ids.end).map(|w| {
                            let (from, to) = (w.start.max(ids.start), w.end.min(ids.end));
                            Entry { tile_id: from, run_length: (to - from) as u32, ..e }
                        });
                        self.cut = pieces.collect::<Vec<_>>().into_iter();
                    }
                },
                Some(leaf) => {
                    let next = directory.as_slice().first().map_or(u64::MAX, |n| n.tile_id);
                    if wanted.is_some_and(|w| !any_wanted(w, leaf.tile_id..next)) {
                        continue;
                    }
                    let at = self.reader.header.leaves().0 + leaf.offset;
                    self.start = Some((at, leaf.length as usize));
                }
            }
        }
    }
}

fn any_wanted(wanted: &[Range<u64>], ids: Range<u64>) -> bool {
    wanted.get(wanted.partition_point(|w| w.end <= ids.start)).is_some_and(|w| w.start < ids.end)
}

/// `<west,south,east,north>[;<west,south,east,north>…]`
pub fn parse_areas(text: &str) -> Result<Vec<Area>> {
    let area = |text: &str| -> Result<Area> {
        let sides: Vec<f64> = text.split(',').map(str::parse).collect::<std::result::Result<_, _>>()?;
        match sides[..] {
            [w, s, e, n] if w < e && s < n => Ok([w, s, e, n]),
            _ => Err(format!("not <west,south,east,north>: {text}").into()),
        }
    };
    text.split(';').map(area).collect()
}

/// The ids of the tiles that touch any of the areas, in order.
pub fn areas_ids(areas: &[Area], min: u8, max: u8) -> Vec<Range<u64>> {
    let mut ids: Vec<_> = areas.iter().flat_map(|a| area_ids(*a, min, max)).collect();
    ids.sort_by_key(|r| r.start);
    let mut out: Vec<Range<u64>> = Vec::new();
    for r in ids {
        match out.last_mut() {
            Some(last) if r.start <= last.end => last.end = last.end.max(r.end),
            _ => out.push(r),
        }
    }
    out
}

/// The ids of the tiles that touch an area, zoom by zoom.
fn area_ids([w, s, e, n]: Area, min: u8, max: u8) -> Vec<Range<u64>> {
    let column = |z: u8, lon: f64| ((lon / 360. + 0.5) * f64::from(1u32 << z)) as u32;
    let row = |z: u8, lat: f64| {
        let sin = lat.to_radians().sin();
        ((0.5 - ((1. + sin) / (1. - sin)).ln() / (4. * PI)) * f64::from(1u32 << z)) as u32
    };
    // a lower zoom's tiles are the parents of the highest one's
    let last = (1u32 << max) - 1;
    let (left, right) = (column(max, w), column(max, e).min(last));
    let (top, bottom) = (row(max, n), row(max, s).min(last));
    let mut out: Vec<Range<u64>> = Vec::new();
    // the curve fills a tile's four children one after the other: whole tiles as one range
    fn walk(z: u8, id: u64, to: u8, area: &[u32; 4], out: &mut Vec<Range<u64>>) {
        let (_, x, y) = zxy(id);
        let up = to - z;
        let (x0, y0) = (x << up, y << up);
        let (x1, y1) = (x0 + (1 << up) - 1, y0 + (1 << up) - 1);
        let [left, top, right, bottom] = *area;
        if x1 < left || x0 > right || y1 < top || y0 > bottom {
            return;
        }
        if x0 >= left && x1 <= right && y0 >= top && y1 <= bottom {
            let start = zoom_start(to) + ((id - zoom_start(z)) << (2 * up));
            let end = start + (1 << (2 * up));
            match out.last_mut() {
                Some(r) if r.end == start => r.end = end,
                _ => out.push(start..end),
            }
            return;
        }
        let child = zoom_start(z + 1) + ((id - zoom_start(z)) << 2);
        (child..child + 4).for_each(|c| walk(z + 1, c, to, area, out));
    }
    for z in min..=max {
        let up = max - z;
        walk(0, 0, z, &[left >> up, top >> up, right >> up, bottom >> up], &mut out);
    }
    out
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
