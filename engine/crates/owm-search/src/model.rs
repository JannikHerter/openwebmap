//! The records of an index as the ranking sees them, however they are stored.

use serde::{Deserialize, Serialize};

use crate::angle;
use crate::sorted::Sorted;
use crate::text;

/// Localized names: "default", a language code, or one of Photon's extra name kinds
/// ("alt", "int", "loc", "old", "reg", "housename"), or one of ours that are never shown ("short",
/// "official", "latn", "iata", "icao", "joined").
pub type Names = Sorted<String>;

/// Each name of its own: "Bozen - Bolzano" are two, and so are "Bozen;Bolzano".
pub(crate) fn single(names: &Names) -> Vec<&str> {
    let mut out = Vec::new();
    for mut n in names.values().flat_map(|n| n.split(';')) {
        while let Some(at) = text::find(n, " - ") {
            out.push(&n[..at]);
            n = &n[at + 3..];
        }
        out.push(n);
    }
    out
}

/// What is known about a document without reading its details.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Doc {
    pub lon: i32,
    pub lat: i32,
    pub importance: f32,
    /// index into Meta.kv ("key=value")
    pub kv: u32,
    /// index into Meta.country_codes
    pub country: u16,
    /// index into KINDS
    pub kind: u8,
    pub flags: u8,
}

/// Flags of a document
pub const F_STREET: u8 = 1;
/// a street only known from addr:street of its houses: found to look up house numbers, never
/// shown itself
pub const F_HIDDEN: u8 = 2;
pub const F_POSTCODE: u8 = 4;
pub const F_HAS_HN: u8 = 8;
/// A restricted or duplicate facility: keep its name and address, omit from category lists.
pub const F_NO_NEARBY: u8 = 16;
/// An unnamed facility without an address: no words or reverse address point.
pub const F_CATEGORY_ONLY: u8 = 32;

pub const KINDS: [&str; 9] =
    ["house", "street", "locality", "district", "city", "county", "state", "country", "other"];

/// The type name of a kind index (KINDS), "other" for anything unknown.
pub fn kind_name(k: u8) -> &'static str {
    KINDS.get(k as usize).copied().unwrap_or("other")
}

pub fn kind_index(k: &str) -> u8 {
    KINDS.iter().position(|x| *x == k).unwrap_or(8) as u8
}

pub const COORD_SCALE: f64 = 1e7;

pub fn enc_coord(v: f64) -> i32 {
    (v * COORD_SCALE).round() as i32
}

pub fn dec_coord(v: i32) -> f64 {
    v as f64 / COORD_SCALE
}

/// Output fields of a document and what the rescoring needs, as JSON in info.bin.
#[derive(Serialize, Deserialize, Default, Debug, Clone)]
pub struct Info {
    /// "N123" / "W1" / "R7", empty if none
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub o: String,
    pub k: String,
    pub v: String,
    #[serde(default, skip_serializing_if = "Names::is_empty")]
    pub n: Names,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hn: Option<String>,
    /// street names (for POIs and addresses; a street's own name is in `n`)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub s: Option<Names>,
    /// part ids of locality, district, city, county, state (0 = none)
    #[serde(default)]
    pub a: [u32; 5],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pc: Option<String>,
    pub cc: String,
    #[serde(default, skip_serializing_if = "Names::is_empty")]
    pub x: Names,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub e: Option<[f64; 4]>,
    /// house numbers: first index in hn.bin and count
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h: Option<(u64, u32)>,
    /// folded address terms for rescoring: names of city, district, locality, county, state in
    /// all languages, postcode (with and without space), country, and the towns the address names
    /// besides them (a village's municipality, longer names first); not stored, but made from `t`
    /// and the postcode when read ([`rescoring_terms`]; version 2 indexes stored it)
    #[serde(default, skip_serializing)]
    pub r: Vec<String>,
    /// id + 1 in terms.bin of the address's rescoring terms without the postcode (0 = none):
    /// many documents share an address, so they are stored once
    #[serde(default, skip_serializing_if = "is_zero")]
    pub t: u32,
    /// centroids of the other ways merged into this street (shown when nearer to the map)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pts: Vec<[f32; 2]>,
}

fn is_zero(v: &u32) -> bool {
    *v == 0
}

/// Info.r: the postcode's terms and the address's (`terms.bin`, in their order: the rescoring takes
/// them out of the query one after another), without empty ones and duplicates, but for a municipality
/// called like its county: `terms.bin` has it twice.
pub fn rescoring_terms(terms: Vec<String>, postcode: Option<&str>) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(terms.len() + 2);
    if let Some(pc) = postcode {
        for t in [crate::text::norm_phrase(pc), crate::text::norm_postcode(pc)] {
            if !t.is_empty() && out.last() != Some(&t) {
                out.push(t);
            }
        }
    }
    let n = out.len();
    for t in terms {
        // (one of them may be there twice, as in the file)
        if !t.is_empty() && !out[..n].contains(&t) {
            out.push(t);
        }
    }
    out
}

/// A house number of a street.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct House {
    pub lon: i32,
    pub lat: i32,
    /// OSM id; type in the top two bits (1 node, 2 way, 3 relation, 0 none), or HN_DOC
    pub osm: u64,
    /// as written in OSM
    pub number: String,
    pub postcode: Option<String>,
    /// the street document
    pub street: u32,
}

pub fn enc_osm(osm: &str) -> u64 {
    let t = match osm.as_bytes().first() {
        Some(b'N') => 1u64,
        Some(b'W') => 2,
        Some(b'R') => 3,
        _ => return 0,
    };
    match osm[1..].parse::<u64>() {
        Ok(id) if id < (1 << 62) => (t << 62) | id,
        _ => 0,
    }
}

/// Hn.osm of a house number that belongs to a named place: no OSM id of its own, but the
/// place's document id (type bits 0, this bit set).
pub const HN_DOC: u64 = 1 << 61;

/// Written by the builder until the place's document id is known; never a document id.
pub const HN_DOC_UNLINKED: u64 = HN_DOC | u32::MAX as u64;

/// Hn.osm of a house that OSM has only as a number on a line between two others (`addr:interpolation`):
/// it is OSM's, but the id would be the line's, and the same for all houses along it. `dec_osm` and
/// `hn_doc` give none, 0 stays for the houses of the registers.
pub const HN_ON_LINE: u64 = 1;

pub fn hn_doc(osm: u64) -> Option<u32> {
    let id = (osm & 0xFFFF_FFFF) as u32;
    (osm >> 62 == 0 && osm & HN_DOC != 0 && id != u32::MAX).then_some(id)
}

pub fn dec_osm(v: u64) -> Option<(&'static str, u64)> {
    let t = match v >> 62 {
        1 => "N",
        2 => "W",
        3 => "R",
        _ => return None,
    };
    Some((t, v & ((1 << 62) - 1)))
}

/// A reverse point (rev.bin with its cell from revcells.bin)
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rev {
    pub cell: u32,
    pub lon: i32,
    pub lat: i32,
    /// document id, or (with REV_HN set) index into hn.bin
    pub r: u32,
}

/// Rev.r is a house number
pub const REV_HN: u32 = 1 << 31;
pub const REV_ZOOM: u32 = 16;

/// Web-mercator tile of a point.
pub fn tile(lon: f64, lat: f64, z: u32) -> (u32, u32) {
    let n = (1u64 << z) as f64;
    let lat = lat.clamp(-85.0511, 85.0511);
    let x = ((lon + 180.0) / 360.0 * n).floor().max(0.0).min(n - 1.0);
    let y = ((1.0 - angle::mercator(lat.to_radians()) / std::f64::consts::PI) / 2.0 * n)
        .floor()
        .max(0.0)
        .min(n - 1.0);
    (x as u32, y as u32)
}

pub fn rev_cell(x: u32, y: u32) -> u32 {
    (x << REV_ZOOM) | y
}

/// Levels of the map cells that candidates near the map are looked up in.
pub const CELL_LEVELS: [u32; 5] = [4, 7, 10, 12, 14];

#[derive(Serialize, Deserialize, Default, Debug)]
pub struct Meta {
    pub version: u32,
    /// languages every place has names in
    pub languages: Vec<String>,
    /// more languages, of towns, villages, regions, countries and well-known places
    #[serde(default)]
    pub place_languages: Vec<String>,
    /// country code → names
    pub countries: Sorted<Names>,
    /// DocRec.country → country code
    pub country_codes: Vec<String>,
    /// Documents and house numbers per country in the same order. Absent on older builds.
    #[serde(default)]
    pub country_docs: Vec<u64>,
    #[serde(default)]
    pub country_housenumbers: Vec<u64>,
    /// DocRec.kv → "key=value"
    pub kv: Vec<String>,
    pub docs: u64,
    pub housenumbers: u64,
    pub rev_points: u64,
    /// cells in revcells.bin (without its end record)
    #[serde(default)]
    pub rev_cells: u64,
    /// streets in hnstreets.bin
    #[serde(default)]
    pub hn_streets: u64,
    /// Zoom of the extra `g` terms for offline cuts. Older indexes have only street points.
    #[serde(default)]
    pub offline_zoom: u32,
    pub parts: u64,
    pub strings: u64,
    #[serde(default)]
    pub data_timestamp: String,
    #[serde(default)]
    pub built: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_written_together_are_taken_apart() {
        for name in ["", "Bozen", "Bozen - Bolzano", "a;b - c;;d-e", " - ", "a - - b", "ä -  - ö - "] {
            let apart: Vec<&str> = name.split(';').flat_map(|n| n.split(" - ")).collect();
            assert_eq!(single(&Names::from([("default".to_string(), name.to_string())])), apart, "{name:?}");
        }
    }

    #[test]
    fn rescoring_terms_add_the_postcode() {
        let t = rescoring_terms(vec!["ougree seraing".into(), "ougree".into()], Some("4102"));
        assert_eq!(t, ["4102", "ougree seraing", "ougree"], "in the order of terms.bin");
        let t = rescoring_terms(vec!["amsterdam".into()], Some("1012 AB"));
        assert_eq!(t, ["1012 ab", "1012ab", "amsterdam"]);
        assert_eq!(rescoring_terms(vec![String::new()], None), Vec::<String>::new());
        let twice = ["antwerpen", "borgerhout", "antwerpen"].map(String::from);
        assert_eq!(rescoring_terms(twice.to_vec(), None), twice, "a municipality called like its county");
    }

    #[test]
    fn tiles() {
        assert_eq!(tile(0.0, 0.0, 1), (1, 1));
        assert_eq!(tile(-180.0, 85.0, 2), (0, 0));
        let (x, y) = tile(6.95, 50.94, 16);
        assert_eq!((x / 2, y / 2), tile(6.95, 50.94, 15));
        assert_eq!(x, 34033);
    }
}
