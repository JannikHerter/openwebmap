//! Places by where they are: squares of the map with a few thousand places each, smaller ones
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

use super::place::{Address, Parts, Place, Shared, addresses, places, string};

/// A key and value ("amenity=restaurant") among the words.
pub fn tag_word(kv: &str) -> String {
    format!("\u{1}{kv}")
}

/// Degrees between two steps of a sheet's box.
const BOX_STEP: f64 = 1e-4;

/// An area as the list of all of them knows it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Area {
    /// the square: zoom, x, y
    pub z: u32,
    pub x: u32,
    pub y: u32,
    pub first_id: u32,
    pub places: u32,
    /// its header; the blocks follow
    pub header: Link,
}

impl Area {
    /// West, south, east, north.
    pub fn bounds(&self) -> [f64; 4] {
        let n = (1u64 << self.z) as f64;
        let lon = |x: u32| x as f64 / n * 360.0 - 180.0;
        let lat = |y: u32| (std::f64::consts::PI * (1.0 - 2.0 * y as f64 / n)).sinh().atan().to_degrees();
        [lon(self.x), lat(self.y + 1), lon(self.x + 1), lat(self.y)]
    }

    /// Distance from a point to the area, in km.
    pub fn distance(&self, lon: f64, lat: f64) -> f64 {
        let [w, s, e, n] = self.bounds();
        crate::search::dist_km(lon, lat, lon.clamp(w, e), lat.clamp(s, n))
    }
}

/// The areas in the order of their ids.
pub fn areas(r: &mut Reader) -> Option<Vec<Area>> {
    let (mut id, mut at) = (0u32, 0u64);
    let n = r.count()?;
    if n > r.0.len() {
        return None;
    }
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        let z = r.u8()? as u32;
        let (x, y) = (r.varint()?.try_into().ok()?, r.varint()?.try_into().ok()?);
        let places = r.varint()?.try_into().ok()?;
        let len = r.varint()?.try_into().ok()?;
        let header = Link { at, len, crc: r.u32()? };
        if z > 24 {
            return None;
        }
        out.push(Area { z, x, y, first_id: id, places, header });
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
    pub addresses: Vec<Rc<Address>>,
    pub buckets: Vec<Bucket>,
    /// the best known places, for one or two letters
    pub top: Link,
    /// where every place is, by id
    pub points: Link,
    /// the sheets with the area's houses, and the box of each
    pub sheets: Vec<(u32, [f64; 4])>,
    /// the country of most places
    pub country: u16,
    /// there are others too
    pub border: bool,
}

impl Header {
    pub fn parse(bytes: &[u8], area: &Area, shared: &Shared, parts: &mut Parts) -> Option<Header> {
        let mut r = Reader(bytes);
        let country = r.varint()?.try_into().ok()?;
        let border = r.u8()? != 0;
        // the blocks follow the header
        let mut at = area.header.at + area.header.len as u64;
        let mut link = |r: &mut Reader| -> Option<Link> {
            let l = Link { at, len: r.varint()?.try_into().ok()?, crc: r.u32()? };
            at += l.len as u64;
            Some(l)
        };
        let top = link(&mut r)?;
        let points = link(&mut r)?;
        let mut buckets: Vec<Bucket> = Vec::new();
        let mut first_id = area.first_id;
        for _ in 0..r.count()? {
            let shared = r.count()?;
            let from = format!("{}{}", buckets.last().map_or("", |b| &b.from).get(..shared)?, string(&mut r)?);
            let link = link(&mut r)?;
            buckets.push(Bucket { from, link, first_id });
            first_id = first_id.checked_add(r.varint()?.try_into().ok()?)?;
        }
        let mut sheets = Vec::new();
        let first_sheet: u32 = r.varint()?.try_into().ok()?;
        let corner = area.bounds();
        for i in 0..r.varint()?.try_into().ok()? {
            let mut b = [0.0; 4];
            for (k, v) in b.iter_mut().enumerate() {
                *v = corner[k % 2] + r.signed()? as f64 * BOX_STEP;
            }
            sheets.push((first_sheet.checked_add(i)?, b));
        }
        let addresses = addresses(&mut r, shared, parts)?;
        Some(Header { first_id: area.first_id, addresses, buckets, top, points, sheets, country, border })
    }

    /// The blocks that have the word, or with `prefix` words that start with it.
    pub fn with_word(&self, word: &str, prefix: bool) -> &[Bucket] {
        let from = self.buckets.partition_point(|b| b.from.as_str() <= word).saturating_sub(1);
        let to = match prefix {
            true => self.buckets.partition_point(|b| b.from.as_str() <= word || b.from.starts_with(word)),
            false => from + 1,
        };
        self.buckets.get(from..to).unwrap_or(&[])
    }

    /// The block that has a place's details by its id.
    pub fn with_id(&self, id: u32) -> Option<&Bucket> {
        self.buckets.get(self.buckets.partition_point(|b| b.first_id <= id).checked_sub(1)?)
    }

    pub fn places(&self, bytes: &[u8], shared: &Shared) -> Option<Vec<Place>> {
        places(&mut Reader(bytes), shared, self.first_id, &self.addresses)
    }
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

    pub fn put_area(out: &mut Vec<u8>, a: &Area, bytes: u64) {
        out.push(a.z as u8);
        for v in [a.x, a.y, a.places, a.header.len] {
            put_varint(out, v as u64);
        }
        out.extend_from_slice(&a.header.crc.to_le_bytes());
        put_varint(out, bytes);
    }

    /// A header's content; the links' places follow from their lengths.
    pub struct Parts<'a> {
        pub country: u16,
        pub border: bool,
        pub top: Link,
        pub points: Link,
        /// first word, block, primary places
        pub buckets: &'a [(String, Link, u32)],
        pub first_sheet: u32,
        /// west, south, east, north
        pub sheets: &'a [[f64; 4]],
        pub addresses: &'a Table,
    }

    pub fn header(area: &Area, p: &Parts, shared: &Shared) -> Vec<u8> {
        let mut out = Vec::new();
        put_varint(&mut out, p.country as u64);
        out.push(p.border as u8);
        let link = |out: &mut Vec<u8>, l: &Link| {
            put_varint(out, l.len as u64);
            out.extend_from_slice(&l.crc.to_le_bytes());
        };
        link(&mut out, &p.top);
        link(&mut out, &p.points);
        put_varint(&mut out, p.buckets.len() as u64);
        let mut last = "";
        for (from, l, primary) in p.buckets {
            let mut shared = 0;
            for (a, b) in from.chars().zip(last.chars()) {
                if a != b {
                    break;
                }
                shared += a.len_utf8();
            }
            put_varint(&mut out, shared as u64);
            put_string(&mut out, &from[shared..]);
            link(&mut out, l);
            put_varint(&mut out, *primary as u64);
            last = from;
        }
        put_varint(&mut out, p.first_sheet as u64);
        put_varint(&mut out, p.sheets.len() as u64);
        let corner = area.bounds();
        for b in p.sheets {
            for (k, v) in b.iter().enumerate() {
                let steps = (v - corner[k % 2]) / BOX_STEP;
                // (outwards)
                let steps = if k < 2 { steps.floor() } else { steps.ceil() };
                put_varint(&mut out, zigzag(steps as i64));
            }
        }
        p.addresses.write(&mut out, shared);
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
