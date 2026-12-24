//! Places by where they are: boxes of the map with some thousand places each, smaller ones
//! where there are more. The search loads the areas around the map, and those of a town that
//! the query names.
//!
//! An area's places stand in blocks by the words of their names, each block with the words of
//! one range: three letters typed need one or two of them, and the letters after that none.
//! A place is in one block per word, with all of its details. A word that very many of the
//! area's places have ("strasse") only lists the best known ones: a query always has a better
//! one, or that is all it has.
//!
//! What a place is, is a word too ([`tag_word`]): "the restaurants around here".

use std::rc::Rc;

use owm_store::{Link, Reader};

use super::place::{Addresses, Place, Shared, addresses, places, string};

/// A key and value ("amenity=restaurant") among the words.
pub fn tag_word(kv: &str) -> String {
    format!("\u{1}{kv}")
}

/// Steps of a sheet's box and of the lines between areas, in 1e-7° (the ranking's unit).
const STEP: i64 = 1000;
/// Steps of `Area::reach`: 0.001°, some 100 m.
pub const REACH: i32 = 10_000;

/// An area as the list of all of them knows it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Area {
    /// west, south, east, north in 1e-7°, its places' points inside or on the line
    pub bounds: [i32; 4],
    pub first_id: u32,
    pub places: u32,
    /// the country of most places
    pub country: u16,
    /// there are others too
    pub border: bool,
    /// how far its streets and their houses may be outside of `bounds`, on each side in `REACH`
    pub reach: [u32; 4],
    /// its header, then the best known places (for one or two letters); the other blocks follow
    pub header: Link,
    pub top: Link,
}

impl Area {
    /// The box with all its streets and their houses, in 1e-7°.
    pub fn outer(&self) -> [i32; 4] {
        let far = |i: usize| i32::try_from(self.reach[i] as i64 * REACH as i64).unwrap_or(i32::MAX);
        let [w, s, e, n] = self.bounds;
        [
            w.saturating_sub(far(0)),
            s.saturating_sub(far(1)),
            e.saturating_add(far(2)),
            n.saturating_add(far(3)),
        ]
    }

    /// Distance from a point to the area, in km.
    pub fn distance(&self, lon: f64, lat: f64) -> f64 {
        let [w, s, e, n] = self.bounds.map(crate::model::dec_coord);
        crate::search::dist_km(lon, lat, lon.max(w).min(e), lat.max(s).min(n))
    }
}

/// The areas in the order of their ids. They stand as the tree of lines that cut the map into
/// them: 0 for an area, else the line's axis and its distance to the middle of what it cuts.
pub fn areas(r: &mut Reader) -> Option<Vec<Area>> {
    let mut all = [0; 4];
    for v in &mut all {
        *v = i32::try_from(r.signed()?.checked_mul(STEP)?).ok()?;
    }
    let (mut id, mut at) = (0u32, 0u64);
    let mut out = Vec::new();
    let mut open = if r.count()? == 0 { Vec::new() } else { vec![all] };
    while let Some(bounds) = open.pop() {
        let cut = r.varint()?;
        if cut > 0 {
            let axis = ((cut - 1) & 1) as usize;
            let middle = (bounds[axis] as i64 + bounds[axis + 2] as i64) / 2 / STEP;
            let line = middle.checked_add(owm_store::unzigzag((cut - 1) >> 1))?.checked_mul(STEP)?;
            let line = i32::try_from(line).ok()?;
            let (mut a, mut b) = (bounds, bounds);
            (a[axis + 2], b[axis]) = (line, line);
            // (a line outside would never end)
            if !(bounds[axis]..=bounds[axis + 2]).contains(&line) || open.len() > 64 {
                return None;
            }
            open.push(b);
            open.push(a);
            continue;
        }
        let places = r.varint()?.try_into().ok()?;
        let country = r.varint()?;
        let mut reach = [0; 4];
        for v in &mut reach {
            *v = r.varint()?.try_into().ok()?;
        }
        let header = Link { at, len: r.varint()?.try_into().ok()?, crc: r.u32()? };
        let top_at = at.checked_add(header.len as u64)?;
        let top = Link { at: top_at, len: r.varint()?.try_into().ok()?, crc: r.u32()? };
        let (country, border) = ((country >> 1).try_into().ok()?, country & 1 != 0);
        out.push(Area { bounds, first_id: id, places, country, border, reach, header, top });
        id = id.checked_add(places)?;
        at = at.checked_add(r.varint()?)?;
    }
    Some(out)
}

/// A block of places with the words of a range.
#[derive(Clone, Debug)]
pub struct Bucket {
    /// its first word
    pub from: String,
    pub link: Link,
    /// the id of the first place that has its details looked up here (`Place::primary`)
    pub first_id: u32,
}

#[derive(Debug)]
pub struct Header {
    pub first_id: u32,
    pub addresses: Rc<Addresses>,
    pub buckets: Vec<Bucket>,
    /// where every place is, by id
    pub points: Link,
    /// every word there is ([`vocabulary`]), for words with typos
    pub words: Link,
    /// the sheets with the area's houses, and the box of each
    pub sheets: Vec<(u32, [i32; 4])>,
    /// words that too many places have: only the best known of them are listed
    pub common: Vec<String>,
    /// at a border: some well known places and their countries
    pub countries: Vec<(u16, i32, i32)>,
}

impl Header {
    pub fn parse(bytes: &[u8], area: &Area, shared: &Shared) -> Option<Header> {
        let mut r = Reader(bytes);
        // the blocks follow the best known places
        let mut at = area.top.at.checked_add(area.top.len as u64)?;
        let mut link = |r: &mut Reader| -> Option<Link> {
            let l = Link { at, len: r.varint()?.try_into().ok()?, crc: r.u32()? };
            at = at.checked_add(l.len as u64)?;
            Some(l)
        };
        let points = link(&mut r)?;
        let words = link(&mut r)?;
        let mut buckets: Vec<Bucket> = Vec::new();
        let mut first_id = area.first_id;
        for _ in 0..r.count()? {
            let shared = r.count()?;
            let from =
                format!("{}{}", buckets.last().map_or("", |b| &b.from).get(..shared)?, string(&mut r)?);
            let link = link(&mut r)?;
            buckets.push(Bucket { from, link, first_id });
            first_id = first_id.checked_add(r.varint()?.try_into().ok()?)?;
        }
        let mut sheets = Vec::new();
        let first_sheet: u32 = r.varint()?.try_into().ok()?;
        let from_corner = |r: &mut Reader, k: usize| -> Option<i32> {
            let v = r.signed()?.checked_mul(STEP)?.checked_add(area.bounds[k % 2] as i64)?;
            i32::try_from(v).ok()
        };
        for i in 0..r.varint()?.try_into().ok()? {
            let mut b = [0; 4];
            for (k, v) in b.iter_mut().enumerate() {
                *v = from_corner(&mut r, k)?;
            }
            sheets.push((first_sheet.checked_add(i)?, b));
        }
        let common = (0..r.count()?).map(|_| string(&mut r)).collect::<Option<_>>()?;
        let mut countries = Vec::new();
        for _ in 0..r.count()? {
            let country = r.varint()?.try_into().ok()?;
            countries.push((country, from_corner(&mut r, 0)?, from_corner(&mut r, 1)?));
        }
        let addresses = addresses(&mut r, shared)?;
        Some(Header { first_id: area.first_id, addresses, buckets, points, words, sheets, common, countries })
    }

    /// The blocks that have the word, or with `prefix` words that start with it.
    pub fn with_word(&self, word: &str, prefix: bool) -> &[Bucket] {
        // (a word that is a block's first one isn't in the block before)
        let mut from = self.buckets.partition_point(|b| b.from.as_str() < word);
        if self.buckets.get(from).is_none_or(|b| b.from != word) {
            from = from.saturating_sub(1);
        }
        let own = |b: &Bucket| b.from.as_str() <= word || prefix && b.from.starts_with(word);
        let to = self.buckets.partition_point(own);
        self.buckets.get(from..to).unwrap_or(&[])
    }

    /// Whether only the best known of the places with a word are listed, or (with `prefix`)
    /// more than `most` blocks have words that start with it.
    pub fn is_common(&self, word: &str, prefix: bool, most: usize) -> bool {
        self.common.iter().any(|c| c == word) || prefix && self.with_word(word, true).len() > most
    }

    /// The block that has a place's details by its id.
    pub fn with_id(&self, id: u32) -> Option<&Bucket> {
        self.buckets.get(self.buckets.partition_point(|b| b.first_id <= id).checked_sub(1)?)
    }

    pub fn places(&self, bytes: &[u8], shared: &Shared) -> Option<Vec<Place>> {
        places(&mut Reader(bytes), shared, self.first_id, &self.addresses)
    }
}

/// The words of an area, sorted.
pub fn vocabulary(bytes: &[u8]) -> Option<Vec<String>> {
    let mut r = Reader(bytes);
    let mut out: Vec<String> = Vec::new();
    for _ in 0..r.count()? {
        let shared = r.count()?;
        let word = format!("{}{}", out.last().map_or("", |w| w).get(..shared)?, string(&mut r)?);
        out.push(word);
    }
    Some(out)
}

/// Where the places of an area are (1e-7°), by id. A street of several ways has several points.
pub fn points(bytes: &[u8], area: &Area) -> Option<Vec<(u32, i32, i32)>> {
    let mut r = Reader(bytes);
    let mut out = Vec::new();
    let (mut id, mut lon, mut lat) = (area.first_id, 0i64, 0i64);
    for _ in 0..r.count()? {
        id = id.checked_add(r.varint()?.try_into().ok()?)?;
        lon += r.signed()?;
        lat += r.signed()?;
        let v = |v: i64| i32::try_from(v.checked_mul(100)?).ok();
        out.push((id, v(lon)?, v(lat)?));
    }
    Some(out)
}

#[cfg(feature = "write")]
pub mod write {
    use owm_store::{put_varint, zigzag};

    use super::super::place::write::{Table, put_string};
    use super::*;

    /// The box of all areas, and whether there are any.
    pub fn put_all(out: &mut Vec<u8>, bounds: [i32; 4], any: bool) {
        for v in bounds {
            put_varint(out, zigzag(v as i64 / STEP));
        }
        put_varint(out, any as u64);
    }

    /// The nearest line there can be to a point's coordinate, at it or after it.
    pub fn line(at: i32) -> i32 {
        ((at as i64).div_euclid(STEP) * STEP + if at as i64 % STEP == 0 { 0 } else { STEP }) as i32
    }

    /// A line across `bounds`: west-east (axis 0) or south-north (1).
    pub fn put_line(out: &mut Vec<u8>, bounds: [i32; 4], axis: usize, line: i32) {
        let middle = (bounds[axis] as i64 + bounds[axis + 2] as i64) / 2 / STEP;
        put_varint(out, (zigzag(line as i64 / STEP - middle) << 1 | axis as u64) + 1);
    }

    pub fn put_area(out: &mut Vec<u8>, a: &Area, bytes: u64) {
        out.push(0);
        let [w, s, e, n] = a.reach;
        for v in [a.places, (a.country as u32) << 1 | a.border as u32, w, s, e, n, a.header.len] {
            put_varint(out, v as u64);
        }
        out.extend_from_slice(&a.header.crc.to_le_bytes());
        put_varint(out, a.top.len as u64);
        out.extend_from_slice(&a.top.crc.to_le_bytes());
        put_varint(out, bytes);
    }

    /// A header's content; the links' places follow from their lengths.
    pub struct Parts<'a> {
        pub points: Link,
        pub words: Link,
        /// first word, block, primary places
        pub buckets: &'a [(String, Link, u32)],
        pub first_sheet: u32,
        /// west, south, east, north
        pub sheets: &'a [[i32; 4]],
        pub common: &'a [String],
        /// (country, lon, lat)
        pub countries: &'a [(u16, i32, i32)],
        pub addresses: &'a Table,
    }

    pub fn header(area: &Area, p: &Parts, shared: &Shared) -> Vec<u8> {
        let mut out = Vec::new();
        let link = |out: &mut Vec<u8>, l: &Link| {
            put_varint(out, l.len as u64);
            out.extend_from_slice(&l.crc.to_le_bytes());
        };
        link(&mut out, &p.points);
        link(&mut out, &p.words);
        put_varint(&mut out, p.buckets.len() as u64);
        let mut last = "";
        for (from, l, primary) in p.buckets {
            put_after(&mut out, last, from);
            link(&mut out, l);
            put_varint(&mut out, *primary as u64);
            last = from;
        }
        put_varint(&mut out, p.first_sheet as u64);
        put_varint(&mut out, p.sheets.len() as u64);
        let from_corner = |v: i32, k: usize| v as i64 - area.bounds[k % 2] as i64;
        for b in p.sheets {
            for (k, v) in b.iter().enumerate() {
                // (outwards)
                let up = if k < 2 { 0 } else { STEP - 1 };
                put_varint(&mut out, zigzag((from_corner(*v, k) + up).div_euclid(STEP)));
            }
        }
        put_varint(&mut out, p.common.len() as u64);
        for w in p.common {
            put_string(&mut out, w);
        }
        put_varint(&mut out, p.countries.len() as u64);
        for (country, lon, lat) in p.countries {
            put_varint(&mut out, *country as u64);
            for (k, v) in [lon, lat].into_iter().enumerate() {
                put_varint(&mut out, zigzag(from_corner(*v, k).div_euclid(STEP)));
            }
        }
        p.addresses.write(&mut out, shared);
        out
    }

    /// A string without what it begins with like the one before.
    fn put_after(out: &mut Vec<u8>, last: &str, word: &str) {
        let same = word.chars().zip(last.chars()).take_while(|(a, b)| a == b);
        let shared = same.map(|(a, _)| a.len_utf8()).sum();
        put_varint(out, shared as u64);
        put_string(out, &word[shared..]);
    }

    /// Sorted words, each once.
    pub fn vocabulary(words: &[&str]) -> Vec<u8> {
        let mut out = Vec::new();
        put_varint(&mut out, words.len() as u64);
        let mut last = "";
        for w in words {
            put_after(&mut out, last, w);
            last = w;
        }
        out
    }

    /// (id after the area's first, lon, lat in 1e-7°), ascending by id.
    pub fn points(list: &[(u32, i32, i32)]) -> Vec<u8> {
        let mut out = Vec::new();
        put_varint(&mut out, list.len() as u64);
        let (mut id, mut lon, mut lat) = (0, 0i64, 0i64);
        for p in list {
            let at = |v: i32| (v as f64 / 100.0).round() as i64;
            put_varint(&mut out, (p.0 - id) as u64);
            put_varint(&mut out, zigzag(at(p.1) - lon));
            put_varint(&mut out, zigzag(at(p.2) - lat));
            (id, lon, lat) = (p.0, at(p.1), at(p.2));
        }
        out
    }
}
