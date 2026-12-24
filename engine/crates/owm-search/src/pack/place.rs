//! Places in a block: everything the ranking and an answer need of them, field by field (so that
//! deflate sees alike bytes together).
//!
//! ```text
//! addresses        only in blocks that don't use an area's table: see `Addresses`
//! places           count, then a column per field
//! ```

use std::cell::OnceCell;
use std::collections::BTreeMap;
use std::rc::Rc;

use owm_store::Reader;

use crate::model::{self, Doc, Info, Names};
use crate::text;

/// Coordinates are stored in steps of 1e-6° (11 cm), the ranking counts in 1e-7°.
pub(crate) const STEP: i32 = 10;
/// Importance is stored in steps of 1/50,000.
pub(crate) const IMPORTANCE: f32 = 50_000.0;

/// Which optional fields a place has.
pub(crate) const HAS_STREET: u8 = 1;
pub(crate) const HAS_NUMBER: u8 = 2;
pub(crate) const HAS_EXTRA: u8 = 4;
pub(crate) const HAS_EXTENT: u8 = 8;
pub(crate) const HAS_POINTS: u8 = 16;
pub(crate) const HAS_HOUSES: u8 = 32;
/// Stands in an area under its rarest word: the copy that is found by its id.
pub(crate) const PRIMARY: u8 = 64;

/// An address that places share. Its parts are numbers in the session's table.
#[derive(Clone, Debug, Default)]
pub struct Address {
    /// locality, district, city, county, state (0: none)
    pub parts: [u32; 5],
    pub postcode: Option<String>,
    pub country: u16,
    /// `Info.r`
    pub terms: Vec<String>,
    /// its words, as `text::words` makes them
    pub words: Vec<String>,
}

/// The words of a postcode: as written, and in one.
pub fn postcode_words(pc: &str) -> Vec<String> {
    let mut w = text::words(pc);
    w.push(text::norm_postcode(pc));
    w
}

/// A place as it was in a block.
#[derive(Debug)]
pub struct Place {
    pub id: u32,
    pub primary: bool,
    pub doc: Doc,
    pub info: Info,
    address: Rc<Address>,
    words: OnceCell<Words>,
}

#[derive(Debug, Default)]
struct Words {
    name: Vec<String>,
    street: Vec<String>,
}

impl Place {
    fn words(&self) -> &Words {
        self.words.get_or_init(|| Words {
            name: self.info.n.values().flat_map(|n| text::words(n)).collect(),
            street: self.info.s.iter().flat_map(|s| s.values()).flat_map(|n| text::words(n)).collect(),
        })
    }

    /// A word of its names is this one, or starts with it.
    pub fn named(&self, word: &str, prefix: bool) -> bool {
        self.words().name.iter().any(|w| w == word || prefix && w.starts_with(word))
    }

    /// The word is in its names or its address as typed, or within `max` edits a word of its names
    /// (with `typing`: within one edit the start of one).
    pub fn named_about(&self, word: &str, max: u8, typing: bool) -> bool {
        let start = text::prefix_term(word);
        let about = |w: &String| {
            text::edit_distance(word, w, max as usize, false).is_some()
                || typing && text::edit_distance(word, w, 1, true).is_some()
        };
        self.named(start, true) || self.addressed(start, true) || self.words().name.iter().any(about)
    }

    /// A word of its address is this one, or starts with it.
    pub fn addressed(&self, word: &str, prefix: bool) -> bool {
        let fits = |w: &String| w == word || prefix && w.starts_with(word);
        self.words().street.iter().any(fits) || self.address.words.iter().any(fits)
    }
}

/// The names of address parts by number, for one search. 0 stands for none.
#[derive(Default)]
pub struct Parts {
    names: Vec<Names>,
    numbers: BTreeMap<Names, u32>,
}

impl Parts {
    pub fn number(&mut self, names: Names) -> u32 {
        if names.is_empty() {
            return 0;
        }
        if let Some(n) = self.numbers.get(&names) {
            return *n;
        }
        self.names.push(names.clone());
        let n = self.names.len() as u32;
        self.numbers.insert(names, n);
        n
    }

    pub fn get(&self, number: u32) -> Option<&Names> {
        self.names.get((number as usize).checked_sub(1)?)
    }
}

/// What all blocks of an index share.
#[derive(Clone, Debug, Default)]
pub struct Shared {
    /// the kinds of names ("default", "de", "alt", …)
    pub name_keys: Vec<String>,
    /// the keys of `Info.x`
    pub extra_keys: Vec<String>,
    /// "key=value"
    pub kv: Vec<String>,
    /// country codes, and the folded names by which a place's country is found
    pub countries: Vec<String>,
    pub country_terms: Vec<Vec<String>>,
    pub country_words: Vec<Vec<String>>,
}

pub(crate) fn string(r: &mut Reader) -> Option<String> {
    let n = r.count()?;
    Some(std::str::from_utf8(r.take(n)?).ok()?.to_string())
}

pub(crate) fn names(r: &mut Reader, keys: &[String]) -> Option<Names> {
    let mut out = Names::new();
    for _ in 0..r.count()? {
        let k = keys.get(r.count()?)?.clone();
        out.insert(k, string(r)?);
    }
    Some(out)
}

/// A table of addresses: the parts' names, then the addresses with their numbers.
pub fn addresses(r: &mut Reader, shared: &Shared, parts: &mut Parts) -> Option<Vec<Rc<Address>>> {
    let mut numbers = vec![0u32];
    let mut folded: Vec<Vec<String>> = vec![Vec::new()];
    let mut words: Vec<Vec<String>> = vec![Vec::new()];
    for _ in 0..r.count()? {
        let n = names(r, &shared.name_keys)?;
        folded.push(n.values().map(|n| text::norm_phrase(n)).collect());
        words.push(n.values().flat_map(|n| text::words(n)).collect());
        numbers.push(parts.number(n));
    }
    let mut out = Vec::new();
    for _ in 0..r.count()? {
        let mut a = Address { country: r.count()?.try_into().ok()?, ..Address::default() };
        let mut terms = shared.country_terms.get(a.country as usize)?.clone();
        for p in &mut a.parts {
            let i = r.count()?;
            *p = *numbers.get(i)?;
            terms.extend(folded[i].iter().cloned());
            a.words.extend(words[i].iter().cloned());
        }
        a.words.extend(shared.country_words.get(a.country as usize)?.iter().cloned());
        a.postcode = Some(string(r)?).filter(|p| !p.is_empty());
        a.words.extend(a.postcode.iter().flat_map(|p| postcode_words(p)));
        a.terms = model::rescoring_terms(terms, a.postcode.as_deref());
        out.push(Rc::new(a));
    }
    Some(out)
}

/// The places of a block. `area`: the id of the area's first place and its addresses.
pub fn places(
    r: &mut Reader,
    shared: &Shared,
    first_id: u32,
    table: &[Rc<Address>],
) -> Option<Vec<Place>> {
    let n = r.count()?;
    // (a place takes several bytes: a damaged count can't fill the memory)
    if n > r.0.len() {
        return None;
    }
    let has = r.take(n)?;
    let kinds = r.take(n)?;
    let mut columns = |n: usize| -> Option<Vec<u32>> {
        (0..n).map(|_| r.varint().and_then(|v| v.try_into().ok())).collect()
    };
    let ids = columns(n)?;
    let kv = columns(n)?;
    let importance = columns(n)?;
    let address = columns(n)?;
    let (lon0, lat0) = (r.signed()?, r.signed()?);
    let mut axis = |from: i64| -> Option<Vec<i32>> {
        (0..n)
            .map(|_| i32::try_from((from + r.varint()? as i64).checked_mul(STEP as i64)?).ok())
            .collect()
    };
    let (lon, lat) = (axis(lon0)?, axis(lat0)?);
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let a = table.get(address[i] as usize)?;
        let (k, v) = shared.kv.get(kv[i] as usize)?.split_once('=')?;
        let info = Info {
            k: k.into(),
            v: v.into(),
            a: a.parts,
            pc: a.postcode.clone(),
            cc: shared.countries.get(a.country as usize)?.to_uppercase(),
            r: a.terms.clone(),
            ..Info::default()
        };
        let doc = Doc {
            lon: lon[i],
            lat: lat[i],
            importance: importance[i] as f32 / IMPORTANCE,
            kv: kv[i],
            country: a.country,
            kind: kinds[i] & 15,
            flags: kinds[i] >> 4,
        };
        let id = first_id.checked_add(ids[i])?;
        let primary = has[i] & PRIMARY != 0;
        out.push(Place { id, primary, doc, info, address: a.clone(), words: OnceCell::new() });
    }
    for p in &mut out {
        p.info.n = names(r, &shared.name_keys)?;
    }
    for (p, _) in out.iter_mut().zip(has).filter(|(_, h)| *h & HAS_STREET != 0) {
        p.info.s = Some(names(r, &shared.name_keys)?);
    }
    for (p, _) in out.iter_mut().zip(has).filter(|(_, h)| *h & HAS_NUMBER != 0) {
        p.info.hn = Some(string(r)?);
    }
    for p in &mut out {
        p.info.o = match r.varint()? {
            0 => String::new(),
            v => format!("{}{}", ["N", "W", "R"].get((v & 3) as usize)?, v >> 2),
        };
    }
    for (p, _) in out.iter_mut().zip(has).filter(|(_, h)| *h & HAS_EXTRA != 0) {
        p.info.x = names(r, &shared.extra_keys)?;
    }
    for (p, _) in out.iter_mut().zip(has).filter(|(_, h)| *h & HAS_EXTENT != 0) {
        let mut e = [0.0; 4];
        for (i, e) in e.iter_mut().enumerate() {
            let at = if i % 2 == 0 { p.doc.lon } else { p.doc.lat } as i64;
            *e = (at + r.signed()?.checked_mul(STEP as i64)?) as f64 / model::COORD_SCALE;
        }
        p.info.e = Some(e);
    }
    for (p, _) in out.iter_mut().zip(has).filter(|(_, h)| *h & HAS_POINTS != 0) {
        for _ in 0..r.count()? {
            let mut at = [0.0; 2];
            for (i, a) in at.iter_mut().enumerate() {
                let from = if i == 0 { p.doc.lon } else { p.doc.lat } as i64;
                *a = ((from + r.signed()?.checked_mul(STEP as i64)?) as f64 / model::COORD_SCALE) as f32;
            }
            p.info.pts.push(at);
        }
    }
    for (p, _) in out.iter_mut().zip(has).filter(|(_, h)| *h & HAS_HOUSES != 0) {
        p.info.h = Some((r.varint()?, r.count()?.try_into().ok()?));
    }
    Some(out)
}

#[cfg(feature = "write")]
pub mod write {
    use std::collections::HashMap;

    use owm_store::{put_varint, zigzag};

    use super::*;

    /// A place for the writer: its address with the parts' names.
    #[derive(Clone, Debug, Default)]
    pub struct Source {
        pub doc: Doc,
        pub info: Info,
        pub address: FullAddress,
    }

    #[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
    pub struct FullAddress {
        pub parts: [Names; 5],
        pub postcode: Option<String>,
        pub country: u16,
    }

    pub fn put_string(out: &mut Vec<u8>, s: &str) {
        put_varint(out, s.len() as u64);
        out.extend_from_slice(s.as_bytes());
    }

    /// Names by the numbers of their keys.
    pub fn put_names(out: &mut Vec<u8>, names: &Names, keys: &[String]) {
        put_varint(out, names.len() as u64);
        for (k, v) in names {
            let i = keys.iter().position(|x| x == k).expect("a key of the shared table");
            put_varint(out, i as u64);
            put_string(out, v);
        }
    }

    /// Collects the addresses of a block or an area.
    #[derive(Default)]
    pub struct Table {
        parts: Vec<Names>,
        part_ids: HashMap<Names, usize>,
        list: Vec<([usize; 5], FullAddress)>,
        ids: HashMap<FullAddress, usize>,
    }

    impl Table {
        pub fn add(&mut self, a: &FullAddress) -> usize {
            if let Some(i) = self.ids.get(a) {
                return *i;
            }
            let mut parts = [0; 5];
            for (i, p) in a.parts.iter().enumerate().filter(|(_, p)| !p.is_empty()) {
                parts[i] = *self.part_ids.entry(p.clone()).or_insert_with(|| {
                    self.parts.push(p.clone());
                    self.parts.len()
                });
            }
            self.list.push((parts, a.clone()));
            self.ids.insert(a.clone(), self.list.len() - 1);
            self.list.len() - 1
        }

        /// The number of an address that was added.
        pub fn id(&self, a: &FullAddress) -> usize {
            self.ids[a]
        }

        pub fn write(&self, out: &mut Vec<u8>, shared: &Shared) {
            put_varint(out, self.parts.len() as u64);
            for p in &self.parts {
                put_names(out, p, &shared.name_keys);
            }
            put_varint(out, self.list.len() as u64);
            for (parts, a) in &self.list {
                put_varint(out, a.country as u64);
                for p in parts {
                    put_varint(out, *p as u64);
                }
                put_string(out, a.postcode.as_deref().unwrap_or(""));
            }
        }
    }

    /// Writes places: (id after `first_id`, primary, the place). `address` gives the number of
    /// an address in the table the reader will have.
    pub fn put_places(
        out: &mut Vec<u8>,
        shared: &Shared,
        places: &[(u32, bool, &Source)],
        mut address: impl FnMut(&FullAddress) -> usize,
    ) {
        let all = || places.iter().map(|p| p.2);
        put_varint(out, places.len() as u64);
        for (_, primary, p) in places {
            let mut has = if *primary { PRIMARY } else { 0 };
            for (bit, there) in [
                (HAS_STREET, p.info.s.is_some()),
                (HAS_NUMBER, p.info.hn.is_some()),
                (HAS_EXTRA, !p.info.x.is_empty()),
                (HAS_EXTENT, p.info.e.is_some()),
                (HAS_POINTS, !p.info.pts.is_empty()),
                (HAS_HOUSES, p.info.h.is_some()),
            ] {
                if there {
                    has |= bit;
                }
            }
            out.push(has);
        }
        out.extend(all().map(|p| p.doc.kind | p.doc.flags << 4));
        for (id, ..) in places {
            put_varint(out, *id as u64);
        }
        for p in all() {
            put_varint(out, p.doc.kv as u64);
        }
        for p in all() {
            put_varint(out, (p.doc.importance.max(0.0) * IMPORTANCE).round() as u64);
        }
        for p in all() {
            put_varint(out, address(&p.address) as u64);
        }
        let step = |v: i32| (v as f64 / STEP as f64).round() as i64;
        let lon0 = all().map(|p| step(p.doc.lon)).min().unwrap_or(0);
        let lat0 = all().map(|p| step(p.doc.lat)).min().unwrap_or(0);
        put_varint(out, zigzag(lon0));
        put_varint(out, zigzag(lat0));
        for p in all() {
            put_varint(out, (step(p.doc.lon) - lon0) as u64);
        }
        for p in all() {
            put_varint(out, (step(p.doc.lat) - lat0) as u64);
        }
        for p in all() {
            put_names(out, &p.info.n, &shared.name_keys);
        }
        for s in all().filter_map(|p| p.info.s.as_ref()) {
            put_names(out, s, &shared.name_keys);
        }
        for n in all().filter_map(|p| p.info.hn.as_ref()) {
            put_string(out, n);
        }
        for p in all() {
            let o = &p.info.o;
            let kind = o.get(..1).and_then(|t| ["N", "W", "R"].iter().position(|x| *x == t));
            let id = o.get(1..).and_then(|n| n.parse::<u64>().ok());
            put_varint(out, kind.zip(id).map_or(0, |(k, n)| n << 2 | k as u64));
        }
        for p in all().filter(|p| !p.info.x.is_empty()) {
            put_names(out, &p.info.x, &shared.extra_keys);
        }
        // from the place's own point as the reader has it
        let own = |p: &Source, i: usize| step(if i % 2 == 0 { p.doc.lon } else { p.doc.lat });
        for (p, e) in all().filter_map(|p| Some((p, p.info.e?))) {
            for (i, v) in e.iter().enumerate() {
                put_varint(out, zigzag(step(model::enc_coord(*v)) - own(p, i)));
            }
        }
        for p in all().filter(|p| !p.info.pts.is_empty()) {
            put_varint(out, p.info.pts.len() as u64);
            for (i, v) in p.info.pts.iter().flat_map(|at| at.iter().enumerate()) {
                put_varint(out, zigzag(step(model::enc_coord(*v as f64)) - own(p, i)));
            }
        }
        for (first, count) in all().filter_map(|p| p.info.h) {
            put_varint(out, first);
            put_varint(out, count as u64);
        }
    }
}
