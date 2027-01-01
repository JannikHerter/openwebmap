//! House numbers: the streets of an area one after the other, in sheets, so that a street's
//! numbers are found without a directory. A house's index is its sheet (upper bits) and its
//! place in it (lower 16). A street that needs more than one sheet has them alone, all with the
//! same number of houses but the last.
//!
//! The streets stand here whole: near ones are in one sheet, so the sheets around the map have
//! the streets of "17, Rue" there. No list of words does: too many places have such a word.
//!
//! ```text
//! streets          their addresses and records (`place.rs`)
//! counts           houses in this sheet per street. Of a single one also: the sheets it has
//!                  before this one, its houses in all of them
//! postcodes        names of localities and districts (`put_names`)
//! houses           a column each: number, postcode, locality, district, lon, lat, OSM object
//! ```

use owm_store::Reader;

<<<<<<< HEAD
use super::place::{Place, STEP, Shared, addresses, fits, names, places, room, string};
=======
use super::place::{
    Keyed, Place, STEP, Shared, addresses, fits, keyed, names, names_memory, places, room, string,
};
>>>>>>> t3/search-small-tables
use crate::model::{House, Names};
use crate::text;

pub const IN_SHEET: u32 = 16;

pub struct Sheet {
    /// its streets' ids, and whether all their houses are here
    pub streets: Vec<(u32, bool)>,
    pub houses: Vec<House>,
    /// as `text::norm_housenumber` writes them
    pub numbers: Vec<String>,
    /// own locality and district (0: none)
    own: Vec<[u32; 2]>,
<<<<<<< HEAD
    parts: Vec<Names>,
=======
    parts: Vec<Keyed>,
>>>>>>> t3/search-small-tables
}

impl Sheet {
    /// The sheet of that number, and its streets.
    pub fn parse(bytes: &[u8], number: u32, shared: &Shared) -> Option<(Sheet, Vec<Place>)> {
        let mut r = Reader(bytes);
        let table = addresses(&mut r, shared)?;
        let mut found = places(&mut r, shared, 0, &table)?;
        let alone = found.len() == 1;
        let (mut streets, mut whole) = (Vec::new(), Vec::new());
        for s in &mut found {
            let n = r.count()?;
            if n > bytes.len() - streets.len() {
                return None;
            }
            let (first, all) = match alone {
                true => ((number.checked_sub(r.varint()?.try_into().ok()?)? as u64) << IN_SHEET, r.count()?),
                false => ((number as u64) << IN_SHEET | streets.len() as u64, n),
            };
            s.houses = Some((first, all.try_into().ok().filter(|n| *n <= 1 << IN_SHEET)?));
            whole.push((s.id, all == n));
            streets.extend(std::iter::repeat_n(s.id, n));
        }
        let postcodes: Vec<String> = (0..r.count()?).map(|_| string(&mut r)).collect::<Option<_>>()?;
<<<<<<< HEAD
        let parts: Vec<Names> =
            (0..r.count()?).map(|_| names(&mut r, &shared.name_keys)).collect::<Option<_>>()?;
=======
        let keys = shared.name_keys.len();
        let parts: Vec<Keyed> = (0..r.count()?).map(|_| keyed(&mut r, keys)).collect::<Option<_>>()?;
>>>>>>> t3/search-small-tables
        let mut houses: Vec<House> =
            streets.iter().map(|s| House { street: *s, ..House::default() }).collect();
        for h in &mut houses {
            h.number = string(&mut r)?;
        }
        let mut room = room(bytes.len());
        for h in &mut houses {
            let i = r.count()?;
            if let Some(i) = i.checked_sub(1) {
                let postcode = postcodes.get(i)?;
                fits(postcode, &mut room)?;
                h.postcode = Some(postcode.clone());
            }
        }
        let mut own = vec![[0u32; 2]; houses.len()];
        for k in 0..2 {
            for o in &mut own {
                o[k] = r.varint()?.try_into().ok()?;
            }
        }
        for k in 0..2 {
            let mut at = 0i64;
            for h in &mut houses {
                at = at.checked_add(r.signed()?)?;
                let v = i32::try_from(at.checked_mul(STEP as i64)?).ok()?;
                *(if k == 0 { &mut h.lon } else { &mut h.lat }) = v;
            }
        }
        for h in &mut houses {
            h.osm = r.varint()?.rotate_right(3);
        }
        // (the OSM id is a difference to the one before of the same type)
        let mut last = [0u64; 8];
        for h in &mut houses {
            let kind = (h.osm >> 61) as usize;
            let id = last[kind].wrapping_add(owm_store::unzigzag(h.osm & ((1 << 61) - 1)) as u64);
            last[kind] = id;
            h.osm = (kind as u64) << 61 | id & ((1 << 61) - 1);
        }
        let numbers = houses.iter().map(|h| text::norm_housenumber(&h.number)).collect();
        Some((Sheet { streets: whole, houses, numbers, own, parts }, found))
    }

<<<<<<< HEAD
    /// A house's own locality and district.
    pub fn parts(&self, i: usize) -> (Option<Names>, Option<Names>) {
        let part = |k: usize| self.parts.get((self.own.get(i)?[k] as usize).checked_sub(1)?).cloned();
=======
    /// Bytes it takes in memory, about, without the places that its streets are.
    pub fn memory(&self) -> usize {
        let texts = |h: &House| 2 * h.number.len() + h.postcode.as_ref().map_or(0, String::len);
        let one = size_of::<House>() + size_of::<String>() + size_of::<[u32; 2]>();
        let houses = self.houses.iter().map(|h| one + texts(h));
        let parts = self.parts.iter().map(|p| size_of::<Keyed>() + names_memory(p));
        houses.chain(parts).sum::<usize>() + self.streets.len() * size_of::<(u32, bool)>()
    }

    /// A house's own locality and district.
    pub fn parts(&self, i: usize, shared: &Shared) -> (Option<Names>, Option<Names>) {
        let part = |k: usize| {
            names(self.parts.get((self.own.get(i)?[k] as usize).checked_sub(1)?)?, &shared.name_keys)
        };
>>>>>>> t3/search-small-tables
        (part(0), part(1))
    }
}

#[cfg(feature = "write")]
pub mod write {
    use owm_store::{put_varint, zigzag};

    use super::super::place::write::{Source, Table, put_names, put_places, put_string};
    use super::*;

    #[derive(Clone, Debug, Default)]
    pub struct SourceHouse {
        /// (`street` isn't used)
        pub house: House,
        pub parts: [Names; 2],
    }

    /// A street with its houses in one sheet.
    pub struct SourceStreet<'a> {
        pub id: u32,
        /// (without `Info.h`)
        pub place: &'a Source,
        pub houses: &'a [SourceHouse],
        /// sheets before this one, houses in all
        pub before: u32,
        pub all: u32,
    }

    pub fn sheet(streets: &[SourceStreet], shared: &Shared) -> Vec<u8> {
        let mut out = Vec::new();
        let mut table = Table::default();
        for s in streets {
            table.add(&s.place.address);
        }
        table.write(&mut out, shared);
        let places: Vec<(u32, bool, &Source)> = streets.iter().map(|s| (s.id, false, s.place)).collect();
        put_places(&mut out, shared, &places, |a| table.id(a));
        for s in streets {
            put_varint(&mut out, s.houses.len() as u64);
            if streets.len() == 1 {
                put_varint(&mut out, s.before as u64);
                put_varint(&mut out, s.all as u64);
            }
        }
        let all = || streets.iter().flat_map(|s| s.houses);
        let mut postcodes: Vec<&String> = all().filter_map(|h| h.house.postcode.as_ref()).collect();
        postcodes.sort();
        postcodes.dedup();
        put_varint(&mut out, postcodes.len() as u64);
        for p in &postcodes {
            put_string(&mut out, p);
        }
        let mut parts: Vec<&Names> = all().flat_map(|h| &h.parts).filter(|p| !p.is_empty()).collect();
        parts.sort();
        parts.dedup();
        put_varint(&mut out, parts.len() as u64);
        for p in &parts {
            put_names(&mut out, p, &shared.name_keys);
        }
        for h in all() {
            put_string(&mut out, &h.house.number);
        }
        for h in all() {
            let i = h.house.postcode.as_ref().map_or(0, |p| postcodes.binary_search(&p).unwrap() + 1);
            put_varint(&mut out, i as u64);
        }
        for k in 0..2 {
            for h in all() {
                let i = parts.binary_search(&&h.parts[k]).map_or(0, |i| i + 1);
                put_varint(&mut out, i as u64);
            }
        }
        for k in 0..2 {
            let mut last = 0i64;
            for h in all() {
                let v = if k == 0 { h.house.lon } else { h.house.lat };
                let v = (v as f64 / STEP as f64).round() as i64;
                put_varint(&mut out, zigzag(v - last));
                last = v;
            }
        }
        let mut last = [0u64; 8];
        for h in all() {
            let (kind, id) = (h.house.osm >> 61, h.house.osm & ((1 << 61) - 1));
            let change = zigzag(id.wrapping_sub(last[kind as usize]) as i64) & ((1 << 61) - 1);
            last[kind as usize] = id;
            put_varint(&mut out, change << 3 | kind);
        }
        out
    }
}
