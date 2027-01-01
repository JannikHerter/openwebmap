//! Places by where they are: boxes of the map with some thousand places each, smaller ones
//! where there are more. The search loads the areas around the map, and those of a town that
//! the query names.
//!
//! An area's places stand in blocks by the words of their names, each block with the words of
//! one range: three letters typed need one or two of them, and the letters after that none.
<<<<<<< HEAD
//! A place is in one block per word, with all of its details. A word that very many of the
//! area's places have ("strasse") only lists the best known ones: a query always has a better
//! one, or that is all it has.
=======
//! A place is in one block per word, with all but its longest tags (`details.rs`). A word that
//! very many of the area's places have ("strasse") only lists the best known ones: a query always
//! has a better one, or that is all it has.
>>>>>>> t3/search-small-tables
//!
//! What a place is, is a word too ([`tag_word`]): "the restaurants around here".

use std::rc::Rc;

use owm_store::{Link, Reader};

<<<<<<< HEAD
use super::place::{Addresses, Place, Shared, addresses, places, room, string, string_after};
=======
use super::place::{Addresses, Place, Shared, addresses, places, room, string, string_after, texts_memory};
>>>>>>> t3/search-small-tables

/// A key and value ("amenity=restaurant") among the words.
pub fn tag_word(kv: &str) -> String {
    format!("\u{1}{kv}")
}

<<<<<<< HEAD
/// Steps of a sheet's box and of the lines between areas, in 1e-7° (the ranking's unit).
const STEP: i64 = 1000;
=======
/// The keys whose places an area lists, for "what is around here": those of the kinds that the apps
/// ask for (packages/shared/src/place-kinds.json; a test of the search-pack tool compares them).
const LISTED: [&str; 17] = [
    "aeroway",
    "amenity",
    "craft",
    "emergency",
    "healthcare",
    "highway",
    "historic",
    "landuse",
    "leisure",
    "man_made",
    "natural",
    "office",
    "public_transport",
    "railway",
    "shop",
    "tourism",
    "waterway",
];
/// `highway` is mostly streets: of it only these.
const STOPS: [&str; 2] = ["bus_stop", "rest_area"];

/// Whether an area lists the places with this key and value (None: with any value).
pub fn listed(key: &str, value: Option<&str>) -> bool {
    LISTED.contains(&key) && (key != "highway" || value.is_some_and(|v| STOPS.contains(&v)))
}

/// Steps of a sheet's box and of the lines between areas, in 1e-7° (the ranking's unit).
const STEP: i64 = 1000;
/// What the list of areas has of each: its places, country and `border`, the bytes of its header, of
/// its best known places and of its other blocks, `reach`.
const COLUMNS: usize = 9;
>>>>>>> t3/search-small-tables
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
<<<<<<< HEAD
=======
    /// where the last of them ends
    pub end: u64,
>>>>>>> t3/search-small-tables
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

<<<<<<< HEAD
/// The areas in the order of their ids. They stand as the tree of lines that cut the map into
/// them: 0 for an area, else the line's axis and its distance to the middle of what it cuts.
=======
/// The areas in the order of their ids. First stands the tree of lines that cut the map into
/// them: 0 for an area, else the line's axis and its distance to the middle of what it cuts. Then
/// each of [`COLUMNS`] for all areas: numbers of one kind next to each other pack better.
>>>>>>> t3/search-small-tables
pub fn areas(r: &mut Reader) -> Option<Vec<Area>> {
    let mut all = [0; 4];
    for v in &mut all {
        *v = i32::try_from(r.signed()?.checked_mul(STEP)?).ok()?;
    }
<<<<<<< HEAD
    let (mut id, mut at) = (0u32, 0u64);
    let mut out = Vec::new();
=======
    let mut boxes = Vec::new();
>>>>>>> t3/search-small-tables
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
<<<<<<< HEAD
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
=======
        } else {
            boxes.push(bounds);
        }
    }
    let n = boxes.len();
    let columns: Vec<u32> = (0..n * COLUMNS).map(|_| r.varint()?.try_into().ok()).collect::<Option<_>>()?;
    let (mut id, mut at) = (0u32, 0u64);
    let mut out = Vec::new();
    for (i, bounds) in boxes.into_iter().enumerate() {
        let column = |c: usize| columns[c * n + i];
        let [places, country, header, top, more] = [0, 1, 2, 3, 4].map(column);
        let header = Link { at, len: header };
        let top = Link { at: at.checked_add(header.len as u64)?, len: top };
        let (country, border) = ((country >> 1).try_into().ok()?, country & 1 != 0);
        let reach = [5, 6, 7, 8].map(column);
        at = top.at.checked_add(top.len as u64)?.checked_add(more as u64)?;
        out.push(Area { bounds, first_id: id, places, country, border, reach, header, top, end: at });
        id = id.checked_add(places)?;
>>>>>>> t3/search-small-tables
    }
    Some(out)
}

/// A block of places with the words of a range.
#[derive(Clone, Debug)]
pub struct Bucket {
    /// its first word
    pub from: String,
    pub link: Link,
<<<<<<< HEAD
    /// the id of the first place that has its details looked up here (`Place::primary`)
=======
    /// the id of the first place that is looked up here (`Place::primary`)
>>>>>>> t3/search-small-tables
    pub first_id: u32,
}

#[derive(Debug)]
pub struct Header {
<<<<<<< HEAD
    pub first_id: u32,
=======
    /// where its block is
    pub at: u64,
    pub first_id: u32,
    /// how many places the area has
    count: u32,
>>>>>>> t3/search-small-tables
    pub addresses: Rc<Addresses>,
    pub buckets: Vec<Bucket>,
    /// where every place is, by id
    pub points: Link,
    /// every word there is ([`vocabulary`]), for words with typos
    pub words: Link,
    /// what the streets in the sheets begin with ([`Starts`])
    pub starts: Link,
<<<<<<< HEAD
=======
    /// where the places' further tags are (`details::link`)
    pub details: Link,
>>>>>>> t3/search-small-tables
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
<<<<<<< HEAD
            let l = Link { at, len: r.varint()?.try_into().ok()?, crc: r.u32()? };
=======
            let l = Link { at, len: r.varint()?.try_into().ok()? };
>>>>>>> t3/search-small-tables
            at = at.checked_add(l.len as u64)?;
            Some(l)
        };
        let points = link(&mut r)?;
        let words = link(&mut r)?;
        let starts = link(&mut r)?;
        let mut buckets: Vec<Bucket> = Vec::new();
        let mut room = room(bytes.len());
        let mut first_id = area.first_id;
        for _ in 0..r.count()? {
            let from = string_after(&mut r, buckets.last().map_or("", |b| &b.from), &mut room)?;
            let link = link(&mut r)?;
            buckets.push(Bucket { from, link, first_id });
            first_id = first_id.checked_add(r.varint()?.try_into().ok()?)?;
        }
<<<<<<< HEAD
=======
        let details = link(&mut r)?;
>>>>>>> t3/search-small-tables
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
<<<<<<< HEAD
        let addresses = addresses(&mut r, shared)?;
        Some(Header {
            first_id: area.first_id,
=======
        // (a block of another area would bring that one's places, and addresses that nobody counts)
        if details.at.checked_add(details.len as u64)? > area.end {
            return None;
        }
        let addresses = addresses(&mut r, shared)?;
        Some(Header {
            at: area.header.at,
            first_id: area.first_id,
            count: area.places,
>>>>>>> t3/search-small-tables
            addresses,
            buckets,
            points,
            words,
            starts,
<<<<<<< HEAD
=======
            details,
>>>>>>> t3/search-small-tables
            sheets,
            common,
            countries,
        })
    }

<<<<<<< HEAD
=======
    /// Bytes it takes in memory, about, with the addresses.
    pub fn memory(&self) -> usize {
        let buckets = self.buckets.iter().map(|b| size_of::<Bucket>() + b.from.len());
        buckets.sum::<usize>()
            + self.sheets.len() * size_of::<(u32, [i32; 4])>()
            + self.countries.len() * size_of::<(u16, i32, i32)>()
            + texts_memory(&self.common)
            + self.addresses.memory()
    }

>>>>>>> t3/search-small-tables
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
    /// more than `most` blocks have words that start with it. (Not whether a longer word that
    /// starts with it is such a one: "ru" may miss a "Rue" that the next letter finds.)
    pub fn is_common(&self, word: &str, prefix: bool, most: usize) -> bool {
        self.common.iter().any(|c| c == word) || prefix && self.with_word(word, true).len() > most
    }

<<<<<<< HEAD
    /// The block that has a place's details by its id.
=======
    /// The block that has a place by its id.
>>>>>>> t3/search-small-tables
    pub fn with_id(&self, id: u32) -> Option<&Bucket> {
        self.buckets.get(self.buckets.partition_point(|b| b.first_id <= id).checked_sub(1)?)
    }

    pub fn places(&self, bytes: &[u8], shared: &Shared) -> Option<Vec<Place>> {
<<<<<<< HEAD
        places(&mut Reader(bytes), shared, self.first_id, &self.addresses)
=======
        // (an id after the area's last one would stand for a place of the next area)
        places(&mut Reader(bytes), shared, self.first_id, &self.addresses)
            .filter(|list| list.iter().all(|p| p.id - self.first_id < self.count))
>>>>>>> t3/search-small-tables
    }
}

/// What the words of the streets in each sheet of houses begin with, and about how high their
/// house numbers go: which sheets may have "315, Be".
#[derive(Debug, Default)]
pub struct Starts {
    /// the first two letters of words
    list: Vec<String>,
    /// per street: its sheet, `height` of its highest number, its words in `of`
    streets: Vec<(u32, u8, std::ops::Range<usize>)>,
    of: Vec<u32>,
}

/// How many letters of a word `Starts` knows.
const START: usize = 2;

/// A house number, higher ones with less detail: 1 to 16, then eight steps up to its double.
pub fn height(number: &str) -> u8 {
    let digits = number.bytes().take_while(u8::is_ascii_digit).take(6);
    let n = digits.fold(0u32, |n, d| n * 10 + (d - b'0') as u32);
    match n {
        0..16 => n as u8,
        _ => ((n.ilog2() - 2) * 8 + (n >> (n.ilog2() - 3) & 7)) as u8,
    }
}

impl Starts {
    pub fn parse(bytes: &[u8], sheets: usize) -> Option<Starts> {
        let mut r = Reader(bytes);
        let mut out = Starts::default();
        for _ in 0..r.count()? {
            out.list.push(string(&mut r)?);
        }
        for sheet in 0..sheets {
            for _ in 0..r.count()? {
                let height = r.count()?.try_into().ok()?;
                let from = out.of.len();
                for _ in 0..r.count()? {
                    let i = r.count()?;
                    out.list.get(i)?;
                    out.of.push(i as u32);
                }
                out.streets.push((sheet as u32, height, from..out.of.len()));
            }
        }
        Some(out)
    }

<<<<<<< HEAD
=======
    /// Bytes it takes in memory, about.
    pub fn memory(&self) -> usize {
        let streets = self.streets.len() * size_of::<(u32, u8, std::ops::Range<usize>)>();
        texts_memory(&self.list) + streets + self.of.len() * size_of::<u32>()
    }

>>>>>>> t3/search-small-tables
    /// Per sheet whether a street in it may have all the words (each in one of its forms) and so
    /// high a number: `Some(true)`, or `Some(false)` if it needs a word of `other` to be elsewhere.
    pub fn sheets(&self, forms: &[super::Form], height: u8, other: u32) -> Vec<Option<bool>> {
        let bit = |i: usize| 1u32 << (i % 32);
        let all = forms.iter().fold(0, |all, f| all | bit(f.0));
        let fits = |start: &String| {
            let own = forms.iter().filter(|(_, word, prefix)| {
                let typed = word.char_indices().nth(START).map_or(*word, |(end, _)| &word[..end]);
                typed == start || *prefix && start.starts_with(typed)
            });
            own.fold(0, |all, f| all | bit(f.0))
        };
        let words: Vec<u32> = self.list.iter().map(fits).collect();
        let mut out = Vec::new();
        for (sheet, highest, of) in &self.streets {
            let named = self.of[of.clone()].iter().fold(0, |named, i| named | words[*i as usize]);
            out.resize(out.len().max(*sheet as usize + 1), None);
            if named != 0 && named | other | !all == u32::MAX && *highest >= height {
                let best = &mut out[*sheet as usize];
                *best = Some(best.unwrap_or(false) || named == all);
            }
        }
        out
    }
}

/// The words of an area, sorted.
pub fn vocabulary(bytes: &[u8]) -> Option<Vec<String>> {
    let mut r = Reader(bytes);
    let mut out: Vec<String> = Vec::new();
    let mut room = room(bytes.len());
    for _ in 0..r.count()? {
        let word = string_after(&mut r, out.last().map_or("", |w| w), &mut room)?;
        out.push(word);
    }
    Some(out)
}

<<<<<<< HEAD
/// Where the places of an area are (1e-7°), by id. A street of several ways has several points.
pub fn points(bytes: &[u8], area: &Area) -> Option<Vec<(u32, i32, i32)>> {
    let mut r = Reader(bytes);
    let mut out = Vec::new();
    let (mut id, mut lon, mut lat) = (area.first_id, 0i64, 0i64);
    for _ in 0..r.count()? {
        id = id.checked_add(r.varint()?.try_into().ok()?)?;
        lon = lon.checked_add(r.signed()?)?;
        lat = lat.checked_add(r.signed()?)?;
        let v = |v: i64| i32::try_from(v.checked_mul(100)?).ok();
        out.push((id, v(lon)?, v(lat)?));
    }
    Some(out)
=======
/// Where the places of an area are.
#[derive(Debug, Default, PartialEq)]
pub struct PlacePoints {
    /// id, lon and lat (1e-7°), by id. A street of several ways has several points. After the first
    /// `shown` those of places without a name and an address (`F_CATEGORY_ONLY`), by id again: "what
    /// is here" doesn't show them.
    pub all: Vec<(u32, i32, i32)>,
    shown: usize,
}

impl PlacePoints {
    pub fn parse(bytes: &[u8], area: &Area) -> Option<PlacePoints> {
        let mut r = Reader(bytes);
        let mut out = PlacePoints::default();
        for category_only in [false, true] {
            if category_only {
                out.shown = out.all.len();
            }
            let (mut id, mut lon, mut lat) = (area.first_id, 0i64, 0i64);
            let count = r.count()?;
            // (each of these places has one point)
            if category_only && count > area.places as usize {
                return None;
            }
            for _ in 0..count {
                id = id.checked_add(r.varint()?.try_into().ok()?)?;
                if id - area.first_id >= area.places {
                    return None;
                }
                lon = lon.checked_add(r.signed()?)?;
                lat = lat.checked_add(r.signed()?)?;
                let v = |v: i64| i32::try_from(v.checked_mul(100)?).ok();
                out.all.push((id, v(lon)?, v(lat)?));
            }
        }
        Some(out)
    }

    /// Bytes it takes in memory, about.
    pub fn memory(&self) -> usize {
        self.all.len() * size_of::<(u32, i32, i32)>()
    }

    pub fn shown(&self) -> &[(u32, i32, i32)] {
        &self.all[..self.shown]
    }
>>>>>>> t3/search-small-tables
}

#[cfg(feature = "write")]
pub mod write {
    use owm_store::{put_varint, zigzag};

    use super::super::place::write::{Table, put_after, put_string};
    use super::*;

<<<<<<< HEAD
    /// The box of all areas, and whether there are any.
    pub fn put_all(out: &mut Vec<u8>, bounds: [i32; 4], any: bool) {
        for v in bounds {
            put_varint(out, zigzag(v as i64 / STEP));
        }
        put_varint(out, any as u64);
=======
    /// The box of all areas, then of each the lines before it ([`put_line`]), itself, and the bytes of
    /// all its blocks. Also returns where the columns begin.
    pub fn areas(all: [i32; 4], list: &[(&[u8], Area, u64)]) -> (Vec<u8>, Vec<usize>) {
        let mut out = Vec::new();
        for v in all {
            put_varint(&mut out, zigzag(v as i64 / STEP));
        }
        put_varint(&mut out, !list.is_empty() as u64);
        for (lines, ..) in list {
            out.extend_from_slice(lines);
            out.push(0);
        }
        let columns = |(_, a, bytes): &(&[u8], Area, u64)| -> [u64; COLUMNS] {
            let [w, s, e, n] = a.reach.map(u64::from);
            let (header, top) = (a.header.len as u64, a.top.len as u64);
            let country = (a.country as u64) << 1 | a.border as u64;
            [a.places as u64, country, header, top, bytes - header - top, w, s, e, n]
        };
        let mut borders = Vec::new();
        for c in 0..COLUMNS {
            borders.push(out.len());
            list.iter().for_each(|a| put_varint(&mut out, columns(a)[c]));
        }
        (out, borders)
>>>>>>> t3/search-small-tables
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

<<<<<<< HEAD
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

=======
>>>>>>> t3/search-small-tables
    /// A header's content; the links' places follow from their lengths.
    pub struct Parts<'a> {
        pub points: Link,
        pub words: Link,
        pub starts: Link,
        /// first word, block, primary places
        pub buckets: &'a [(String, Link, u32)],
<<<<<<< HEAD
=======
        /// after the last of these blocks
        pub details: Link,
>>>>>>> t3/search-small-tables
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
<<<<<<< HEAD
        let link = |out: &mut Vec<u8>, l: &Link| {
            put_varint(out, l.len as u64);
            out.extend_from_slice(&l.crc.to_le_bytes());
        };
=======
        let link = |out: &mut Vec<u8>, l: &Link| put_varint(out, l.len as u64);
>>>>>>> t3/search-small-tables
        link(&mut out, &p.points);
        link(&mut out, &p.words);
        link(&mut out, &p.starts);
        put_varint(&mut out, p.buckets.len() as u64);
        let mut last = "";
        for (from, l, primary) in p.buckets {
            put_after(&mut out, last, from);
            link(&mut out, l);
            put_varint(&mut out, *primary as u64);
            last = from;
        }
<<<<<<< HEAD
=======
        link(&mut out, &p.details);
>>>>>>> t3/search-small-tables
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

    /// The streets of each sheet: the words of its names, its highest number ([`Starts`]).
<<<<<<< HEAD
=======
    /// [`height`] of a house's highest number: "12-16" is also the house at 14, and "1234/12" has two.
    pub fn highest(number: &str) -> u8 {
        number.split(|c: char| !c.is_ascii_digit()).map(height).max().unwrap_or(0)
    }

>>>>>>> t3/search-small-tables
    pub fn starts(sheets: &[Vec<(Vec<String>, u8)>]) -> Vec<u8> {
        let begin = |w: &String| w.chars().take(START).collect::<String>();
        let mut counts: std::collections::BTreeMap<String, u32> = Default::default();
        for w in sheets.iter().flatten().flat_map(|s| &s.0) {
            *counts.entry(begin(w)).or_default() += 1;
        }
        // (the most frequent first: small numbers)
        let mut list: Vec<(u32, String)> = counts.into_iter().map(|(w, n)| (n, w)).collect();
        list.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
        let numbers: std::collections::HashMap<&str, usize> =
            list.iter().enumerate().map(|(i, w)| (w.1.as_str(), i)).collect();
        let mut out = Vec::new();
        put_varint(&mut out, list.len() as u64);
        for (_, w) in &list {
            put_string(&mut out, w);
        }
        for streets in sheets {
            put_varint(&mut out, streets.len() as u64);
            for (words, height) in streets {
                let mut own: Vec<usize> = words.iter().map(|w| numbers[begin(w).as_str()]).collect();
                own.sort_unstable();
                own.dedup();
                put_varint(&mut out, *height as u64);
                put_varint(&mut out, own.len() as u64);
                for i in own {
                    put_varint(&mut out, i as u64);
                }
            }
        }
        out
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

<<<<<<< HEAD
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
=======
    /// (id after the area's first, lon, lat in 1e-7°), ascending by id. Two such lists: `PlacePoints`.
    pub fn points(out: &mut Vec<u8>, list: &[(u32, i32, i32)]) {
        put_varint(out, list.len() as u64);
        let (mut id, mut lon, mut lat) = (0, 0i64, 0i64);
        for p in list {
            let at = |v: i32| (v as f64 / 100.0).round() as i64;
            put_varint(out, (p.0 - id) as u64);
            put_varint(out, zigzag(at(p.1) - lon));
            put_varint(out, zigzag(at(p.2) - lat));
            (id, lon, lat) = (p.0, at(p.1), at(p.2));
        }
>>>>>>> t3/search-small-tables
    }
}
