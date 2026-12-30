// Ported to Rust from Photon (https://github.com/komoot/photon), the classes NameMap, PhotonDoc, PlaceRowMapper and
// JsonDumper, licensed under the Apache License, Version 2.0 (see LICENSE-APACHE). Changed: another language, only
// what the dumps have, and nothing that depends on Nominatim's database.
//! The records of the search index, in the format of Photon's dumps.

use std::collections::{BTreeMap, HashSet};
use std::sync::LazyLock;

use owm_living::model::Pos;
use serde_json::{Map, Value, json};

use crate::tags::Row;

/// The languages of the dumps we use today, so that a dump and our records can be compared.
const LANGUAGES: &str = "af am ar ast ay az be bg bi bn br bs ca cs da de dv dz el en es et etymology eu fa fi fo fr \
    ga gl gn he hi hr ht hu hy id is it ja ka kaa kk kl km kn ko ku ky lb lo lt lv mg mi mk mn ms mt my na nb ne nl \
    nn no ny oc om pih pl pnb ps pt qu rm ro ru rw sd se sg si signed sk sl sm sn so sq sr ss st sv sw ta tet tg th \
    ti tk tl tn tr uk ur uz vi xh zh zu";
static KNOWN: LazyLock<HashSet<&str>> = LazyLock::new(|| LANGUAGES.split(' ').collect());

/// Names in no language that can be searched for.
const OTHER_NAMES: [&str; 6] = ["alt_name", "int_name", "loc_name", "old_name", "reg_name", "addr:housename"];

/// What a part is called in an address, by its kind.
const FIELDS: [(&str, &str); 6] = [
    ("street", "street"),
    ("locality", "neighbourhood"),
    ("district", "suburb"),
    ("city", "city"),
    ("county", "county"),
    ("state", "state"),
];

/// By language, the local name under "".
type Names = BTreeMap<String, String>;

fn local_names<'a>(tags: impl Iterator<Item = (&'a str, &'a str)>) -> Names {
    let mut out = Names::new();
    for (k, v) in tags {
        let language = match k.strip_prefix("name") {
            Some("") => "",
            Some(l) if l.strip_prefix(':').is_some_and(|l| KNOWN.contains(l)) => &l[1..],
            _ => continue,
        };
        if !v.trim().is_empty() {
            out.insert(language.into(), v.trim().into());
        }
    }
    out
}

/// "name", "name:de"
fn key(base: &str, language: &str) -> String {
    if language.is_empty() { base.to_string() } else { format!("{base}:{language}") }
}

/// The names of a country, for a line of its own: results write the country with them.
pub fn country<'a>(code: &str, tags: impl Iterator<Item = (&'a str, &'a str)>) -> Value {
    let names: Map<String, Value> =
        local_names(tags).into_iter().map(|(l, n)| (key("name", &l), n.into())).collect();
    json!({"country_code": code.to_lowercase(), "name": names})
}

/// The place of a postcode, which is no object of OSM.
pub fn postcode(
    code: &str,
    country: &str,
    center: Pos,
    // north west and south east
    (from, to): (Pos, Pos),
    parts: &Parts,
    importance: f64,
) -> Value {
    let mut one = json!({
        "osm_key": "place", "osm_value": "postcode", "categories": ["osm.place.postcode"], "address_type": "other",
        "importance": importance, "name": {"name": code}, "country_code": country,
        "centroid": [degrees(center.lon), degrees(center.lat)],
        "bbox": [degrees(from.lon), degrees(from.lat), degrees(to.lon), degrees(to.lat)],
    });
    let address = parts.json();
    if !address.is_empty() {
        one["address"] = address.into();
    }
    json!({"type": "Place", "content": [one]})
}

#[derive(Default)]
pub struct Parts {
    parts: BTreeMap<&'static str, Names>,
    context: BTreeMap<String, Vec<String>>,
}

impl Parts {
    fn also(&mut self, language: &str, name: &str) {
        let all = self.context.entry(language.into()).or_default();
        if !name.is_empty() && !all.iter().any(|n| n == name) {
            all.push(name.into());
        }
    }

    /// `own`: what the object is itself; a larger thing of the same kind is only context.
    pub fn add(&mut self, own: &str, kind: &str, tags: &[(&str, &str)]) {
        let names = local_names(tags.iter().copied());
        // (the country has a field of its own)
        if !names.is_empty() && kind != "country" {
            match FIELDS.iter().find(|f| f.0 == kind) {
                Some((_, field)) if kind != own && !self.parts.contains_key(field) => {
                    self.parts.insert(field, names);
                }
                // a border and the village in it: one name is enough
                Some((_, field))
                    if self.parts.get(field).is_some_and(|there| there.get("") == names.get("")) => {}
                _ => names.iter().for_each(|(l, n)| self.also(l, n)),
            }
        }
        if let Some((_, iso)) = tags.iter().find(|(k, _)| *k == "ISO3166-2") {
            self.also("", iso);
        }
    }

    /// Another town that it can be searched for with, by its tags.
    pub fn also_in<'a>(&mut self, tags: impl Iterator<Item = (&'a str, &'a str)>) {
        for (l, name) in local_names(tags) {
            if self.parts.get("city").and_then(|city| city.get(&l)) != Some(&name) {
                self.also(&l, &name);
            }
        }
    }

    /// The town that it names itself, if it isn't called that here: "'s-Gravenhage" for "Den Haag". A letter to it says so,
    /// and the search has to find it with that. A name in some language isn't enough: the search leaves out most of them.
    pub fn calls_itself_in(&mut self, town: &str) {
        let places = self.parts.iter().filter(|(field, _)| **field != "street");
        let there = || {
            places
                .clone()
                .filter_map(|(_, names)| names.get(""))
                .chain(self.context.get("").into_iter().flatten())
        };
        let town = town.trim();
        // (only with other capitals: "DenHaag" is another word to search for)
        if !there().any(|name| name == town) && !there().any(|name| name.to_lowercase() == town.to_lowercase()) {
            self.also("", town);
        }
    }

    pub fn json(&self) -> Map<String, Value> {
        let mut out = Map::new();
        for (field, names) in &self.parts {
            out.extend(names.iter().map(|(l, n)| (key(field, l), json!(n))));
        }
        for (l, all) in &self.context {
            match &all[..] {
                [] => {}
                [one] => drop(out.insert(key("other", l), one.as_str().into())),
                all => drop(out.insert(key("other", l), json!(all))),
            }
        }
        out
    }
}

/// Photon's rule for what can be a part of a category.
fn is_label(s: &str) -> bool {
    !s.is_empty() && s.len() <= 95 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// The key and value a place is known by.
fn main_tag(row: &Row) -> (&str, &str) {
    // a border says which place it is the border of
    if let Some(place) = row.extra.get("place").filter(|p| is_label(p)) {
        return ("place", place);
    }
    match (is_label(&row.key), is_label(&row.value)) {
        (true, true) => (&row.key, &row.value),
        (true, false) => (&row.key, "yes"),
        _ => ("place", "yes"),
    }
}

/// What all records of a place have in common.
pub struct Head<'a> {
    /// "N", "W" or "R", and the number
    pub object: (&'static str, i64),
    pub row: &'a Row,
    pub admin_level: i16,
    pub kind: &'a str,
    pub country: &'a str,
    pub postcode: Option<&'a str>,
    pub importance: f64,
    pub center: Pos,
    pub bounds: (Pos, Pos),
}

fn degrees(v: i32) -> f64 {
    v as f64 / 1e7
}

impl Head<'_> {
    /// A record for each house number of each of its addresses, or one without for an address that has none. Those after the first
    /// address are marked (`second`). A place with neither number nor name has none.
    pub fn line(&self, addresses: &[(Parts, &Vec<String>)]) -> Option<Value> {
        let mut name: Map<String, Value> = Map::new();
        for (l, n) in local_names(self.row.name.iter().map(|(k, v)| (&**k, &**v))) {
            name.insert(key("name", &l), n.into());
        }
        for k in OTHER_NAMES {
            if let Some(v) = self.row.name.get(k).map(|v| v.trim()).filter(|v| !v.is_empty()) {
                name.insert(k.into(), v.into());
            }
        }
        if name.is_empty() && addresses.iter().all(|(_, numbers)| numbers.is_empty()) {
            return None;
        }
        let (osm_key, osm_value) = main_tag(self.row);
        let (min, max) = self.bounds;
        let mut one = json!({
            "object_type": self.object.0, "object_id": self.object.1, "osm_key": osm_key, "osm_value": osm_value,
            "categories": [format!("osm.{osm_key}.{osm_value}")], "address_type": self.kind,
            "importance": self.importance, "centroid": [degrees(self.center.lon), degrees(self.center.lat)],
            "bbox": [degrees(min.lon), degrees(max.lat), degrees(max.lon), degrees(min.lat)],
        });
        let mut extra: Map<String, Value> =
            self.row.extra.iter().map(|(k, v)| (k.clone(), json!(v))).collect();
        if self.row.key == "boundary" && self.row.value == "administrative" {
            extra.insert("admin_level".into(), self.admin_level.to_string().into());
        }
        // "KaDeWe": the dumps we use today have these names here, in all languages
        let more = self.row.name.iter().filter(|(k, v)| {
            matches!(k.split(':').next(), Some("short_name" | "official_name")) && !v.trim().is_empty()
        });
        extra.extend(more.map(|(k, v)| (k.clone(), v.trim().into())));
        for (field, map) in [("name", name), ("extra", extra)] {
            if !map.is_empty() {
                one[field] = map.into();
            }
        }
        for (field, v) in [("postcode", self.postcode), ("country_code", Some(self.country))] {
            if let Some(v) = v.filter(|v| !v.is_empty()) {
                one[field] = v.into();
            }
        }
        let mut all = vec![];
        for (i, (parts, numbers)) in addresses.iter().enumerate() {
            let mut one = one.clone();
            if i > 0 {
                one["second"] = true.into();
            }
            let address = parts.json();
            if !address.is_empty() {
                one["address"] = address.into();
            }
            let with = |number: &String| {
                let mut one = one.clone();
                one["housenumber"] = number.as_str().into();
                one
            };
            all.extend(numbers.iter().map(with));
            if numbers.is_empty() {
                all.push(one);
            }
        }
        Some(json!({"type": "Place", "content": all}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tags::Tags;

    fn tags(all: &[(&str, &str)]) -> Tags {
        all.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    fn records(row: Row, numbers: &[&str]) -> Vec<Value> {
        let mut parts = Parts::default();
        for (kind, name) in [
            ("street", &[("name", "Rue A"), ("name:de", "A-Straße"), ("name:xx", "?")][..]),
            ("city", &[("name", "Town"), ("ISO3166-2", "XX-T")]),
            ("city", &[("name", "Old town")]),
        ] {
            parts.add("house", kind, name);
        }
        let (min, max) =
            (Pos { lon: 60_000_000, lat: 495_000_000 }, Pos { lon: 60_000_001, lat: 495_000_003 });
        let head = Head {
            object: ("W", 1),
            row: &row,
            admin_level: 15,
            kind: "house",
            country: "xx",
            postcode: Some("123"),
            importance: 0.0,
            center: min,
            bounds: (min, max),
        };
        let numbers: Vec<_> = numbers.iter().map(|n| n.to_string()).collect();
        head.line(&[(parts, &numbers)]).map_or(vec![], |l| l["content"].as_array().unwrap().clone())
    }

    fn row(key: &str, value: &str, name: Tags, extra: Tags) -> Row {
        Row { key: key.into(), value: value.into(), name, extra, address: Tags::new() }
    }

    #[test]
    fn each_number_has_a_record_with_the_whole_address() {
        let all = records(row("building", "yes", Tags::new(), Tags::new()), &["1", "2"]);
        assert_eq!((all.len(), &all[1]["housenumber"]), (2, &json!("2")));
        let expected = json!({"street": "Rue A", "street:de": "A-Straße", "city": "Town", "other": ["XX-T", "Old town"]});
        assert_eq!(all[0]["address"], expected);
        assert_eq!(all[0]["bbox"], json!([6.0, 49.5000003, 6.0000001, 49.5]));
    }

    #[test]
    fn a_house_is_found_with_the_town_it_names() {
        let other = |town: &str| {
            let mut parts = Parts::default();
            parts.add("house", "street", &[("name", "Voorburg")]);
            parts.add("house", "city", &[("name", "Den Haag"), ("name:de", "Haag")]);
            parts.calls_itself_in(town);
            parts.json().get("other").cloned()
        };
        assert_eq!(other(" 's-Gravenhage"), Some(json!("'s-Gravenhage")));
        assert_eq!(other("Voorburg"), Some(json!("Voorburg")));
        // it is called that already
        assert_eq!([other("Den Haag"), other("DEN HAAG"), other(" ")], [None, None, None]);
        // only in one language, which the search may not read, or as another word
        assert_eq!([other("Haag"), other("DenHaag")], [Some(json!("Haag")), Some(json!("DenHaag"))]);
    }

    #[test]
    fn a_place_needs_a_name_or_a_number() {
        assert_eq!(records(row("highway", "service", tags(&[("ref", "7")]), Tags::new()), &[]).len(), 0);
        assert_eq!(records(row("highway", "service", tags(&[("alt_name", "A")]), Tags::new()), &[]).len(), 1);
    }

    #[test]
    fn short_and_official_names_are_beside_the_other_tags() {
        let names = [
            ("name", "Kaufhaus"),
            ("short_name", " KDW "),
            ("official_name:fr", "Magasin"),
            ("official_name", ""),
        ];
        let one = &records(row("shop", "mall", tags(&names), tags(&[("level", "0")])), &[])[0];
        assert_eq!(one["name"], json!({"name": "Kaufhaus"}));
        assert_eq!(one["extra"], json!({"level": "0", "short_name": "KDW", "official_name:fr": "Magasin"}));
        // nothing else to show the place by: no record, as before
        assert_eq!(records(row("shop", "mall", tags(&[("short_name", "KDW")]), Tags::new()), &[]).len(), 0);
    }

    #[test]
    fn a_border_is_known_by_its_place() {
        let border = row("boundary", "administrative", tags(&[("name", "A")]), tags(&[("place", "town")]));
        let one = &records(border, &[])[0];
        assert_eq!((&one["osm_key"], &one["osm_value"]), (&json!("place"), &json!("town")));
        assert_eq!(one["extra"], json!({"place": "town", "admin_level": "15"}));
        let odd = row("shop", "a;b", tags(&[("name", "A")]), Tags::new());
        assert_eq!(records(odd, &[])[0]["categories"], json!(["osm.shop.yes"]));
    }
}
