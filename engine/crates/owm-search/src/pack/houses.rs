//! House numbers: the streets of an area one after the other, in sheets, so that a street's
//! numbers are found without a directory. A house's index is its sheet (upper bits) and its
//! place in it (lower 16). A street that needs more than one sheet has them alone, all with the
//! same number of houses but the last.
//!
//! ```text
//! streets          count, per street: id (from the one before), houses in this sheet
//! postcodes        names of localities and districts (`put_names`)
//! houses           a column each: number, postcode, locality, district, lon, lat, OSM object
//! ```

use owm_store::Reader;

use super::place::{STEP, Shared, names, string};
use crate::model::{House, Names};
use crate::text;

pub const IN_SHEET: u32 = 16;

pub struct Sheet {
    pub houses: Vec<House>,
    /// as `text::norm_housenumber` writes them
    pub numbers: Vec<String>,
    /// own locality and district (0: none)
    own: Vec<[u32; 2]>,
    parts: Vec<Names>,
}

impl Sheet {
    pub fn parse(bytes: &[u8], shared: &Shared) -> Option<Sheet> {
        let mut r = Reader(bytes);
        let mut streets = Vec::new();
        let mut id = 0i64;
        for _ in 0..r.count()? {
            id = id.checked_add(r.signed()?)?;
            let n = r.count()?;
            if n > bytes.len() {
                return None;
            }
            streets.extend(std::iter::repeat_n(u32::try_from(id).ok()?, n));
        }
        let postcodes: Vec<String> = (0..r.count()?).map(|_| string(&mut r)).collect::<Option<_>>()?;
        let parts: Vec<Names> =
            (0..r.count()?).map(|_| names(&mut r, &shared.name_keys)).collect::<Option<_>>()?;
        let mut houses: Vec<House> =
            streets.iter().map(|s| House { street: *s, ..House::default() }).collect();
        for h in &mut houses {
            h.number = string(&mut r)?;
        }
        for h in &mut houses {
            let i = r.count()?;
            h.postcode = i.checked_sub(1).map(|i| postcodes.get(i).cloned().ok_or(())).transpose().ok()?;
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
        Some(Sheet { houses, numbers, own, parts })
    }

    /// A house's own locality and district.
    pub fn parts(&self, i: usize) -> (Option<Names>, Option<Names>) {
        let part = |k: usize| self.parts.get((self.own.get(i)?[k] as usize).checked_sub(1)?).cloned();
        (part(0), part(1))
    }
}

#[cfg(feature = "write")]
pub mod write {
    use owm_store::{put_varint, zigzag};

    use super::super::place::write::{put_names, put_string};
    use super::*;

    #[derive(Clone, Debug, Default)]
    pub struct SourceHouse {
        /// (`street` isn't used)
        pub house: House,
        pub parts: [Names; 2],
    }

    /// A sheet's bytes: streets (id, their houses).
    pub fn sheet(streets: &[(u32, &[SourceHouse])], shared: &Shared) -> Vec<u8> {
        let mut out = Vec::new();
        put_varint(&mut out, streets.len() as u64);
        let mut last = 0;
        for (id, houses) in streets {
            put_varint(&mut out, zigzag(*id as i64 - last));
            put_varint(&mut out, houses.len() as u64);
            last = *id as i64;
        }
        let all = || streets.iter().flat_map(|s| s.1);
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
