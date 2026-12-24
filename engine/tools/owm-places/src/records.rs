// Ported to Rust from Photon (https://github.com/komoot/photon), the classes AddressType, NameMap, PhotonDoc,
// PhotonDocAddressSet, PlaceRowMapper, NominatimImporter and JsonDumper, licensed under the Apache License,
// Version 2.0 (see LICENSE-APACHE). Changed: another language, only what the dumps have.
//! The records of the search index: names and addresses as in Photon's dumps, in a simpler format.

use std::collections::{BTreeMap, HashMap};

use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::tags::Tags;

/// What a part is called in an address, by its kind.
const FIELDS: [(&str, &str); 6] = [
    ("street", "street"),
    ("locality", "neighbourhood"),
    ("district", "suburb"),
    ("city", "city"),
    ("county", "county"),
    ("state", "state"),
];

/// What of places.jsonl the records need.
#[derive(Deserialize, Default)]
pub struct Place {
    pub id: String,
    #[serde(default)]
    pub name: Tags,
    #[serde(default)]
    pub address: Tags,
}

/// A line of addresses.jsonl: where a place is and what it is a part of. A place without a line isn't shown.
#[derive(Deserialize, Default)]
pub struct Address {
    pub id: String,
    pub country: Option<String>,
    pub center: (i32, i32),
    /// house, street, locality, district, city, county, state, country or other
    pub kind: String,
    pub postcode: Option<String>,
    /// the parts of its address, by id: of two with the same kind the first one counts
    #[serde(default)]
    pub parts: Vec<Part>,
}

#[derive(Deserialize)]
pub struct Part {
    pub id: String,
    pub kind: String,
}

type Names = BTreeMap<String, String>;

/// Whether a place is shown when this is its only name.
fn is_shown(key: &str) -> bool {
    let others = ["name", "alt_name", "int_name", "loc_name", "old_name", "reg_name", "addr:housename"];
    others.contains(&key) || key.starts_with("name:")
}

/// "name" is under "", "name:de" under "de".
fn local_names(name: &Tags) -> Names {
    let mut out = Names::new();
    for (k, v) in name {
        let Some(l) = k.strip_prefix("name") else { continue };
        if (l.is_empty() || l.starts_with(':')) && !v.trim().is_empty() {
            out.insert(l.trim_start_matches(':').into(), v.trim().into());
        }
    }
    out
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
    pub fn add(&mut self, own: &str, kind: &str, name: &Tags) {
        let names = local_names(name);
        // (the country has a field of its own)
        if !names.is_empty() && kind != "country" {
            match FIELDS.iter().find(|f| f.0 == kind) {
                Some((_, field)) if kind != own && !self.parts.contains_key(field) => {
                    self.parts.insert(field, names);
                }
                _ => names.iter().for_each(|(l, n)| self.also(l, n)),
            }
        }
        if let Some(iso) = name.get("ISO3166-2") {
            self.also("", iso);
        }
    }

    /// What the object says itself counts more than what was computed.
    fn overlay(&mut self, address: &Tags) {
        let mut overlay: BTreeMap<&'static str, Names> = BTreeMap::new();
        for (key, value) in address {
            let (value, (base, language)) = (value.trim(), key.split_once(':').unwrap_or((key, "")));
            let field = match base {
                "street" => "street",
                "city" => "city",
                "suburb" => "suburb",
                "neighbourhood" => "neighbourhood",
                "county" => "county",
                "state" | "province" => "state",
                "district" | "hamlet" | "subdistrict" | "municipality" | "region" | "ward" | "village"
                | "subward" | "block" | "quarter" => "other",
                b if b.starts_with("other") => "other",
                _ => continue,
            };
            if value.is_empty() {
                continue;
            }
            if field == "other" || overlay.get(field).is_some_and(|o| o.contains_key(language)) {
                self.also(language, value);
            } else {
                overlay.entry(field).or_default().insert(language.into(), value.into());
            }
        }
        for (field, names) in overlay {
            let old = self.parts.entry(field).or_default();
            let mut replaced = vec![];
            for (l, n) in names {
                if let Some(before) = old.insert(l.clone(), n.clone()).filter(|b| *b != n) {
                    replaced.push((l, before));
                }
            }
            replaced.iter().for_each(|(l, n)| self.also(l, n));
        }
    }

    fn json(&self, street: Option<&str>) -> Map<String, Value> {
        let mut out = Map::new();
        let key = |base: &str, l: &str| if l.is_empty() { base.to_string() } else { format!("{base}:{l}") };
        for (field, names) in &self.parts {
            if !(*field == "street" && street.is_some()) {
                out.extend(names.iter().map(|(l, n)| (key(field, l), json!(n))));
            }
        }
        if let Some(s) = street {
            out.insert("street".into(), s.into());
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

fn numbers(address: &Tags, key: &str) -> Vec<String> {
    let Some(all) = address.get(key).filter(|n| !n.trim().is_empty()) else { return vec![] };
    // a list with a word in it is no list of numbers
    let word = |part: &str| {
        part.chars().filter(|c| !c.is_ascii_digit()).count() >= 3
            && !part.contains(|c: char| c.is_ascii_digit())
    };
    if all.split(',').any(word) {
        return vec![];
    }
    let parts = all.split([';', ',']).filter(|p| !p.trim().is_empty() && p.chars().count() < 20);
    parts.map(|p| p.trim().to_string()).collect()
}

/// What all records of a place have in common.
pub struct Head<'a> {
    pub id: &'a str,
    pub kind: &'a str,
    pub center: (i32, i32),
    pub name: &'a Tags,
    pub country: Option<&'a str>,
    pub postcode: Option<&'a str>,
}

impl Head<'_> {
    /// `street`: instead of that in `parts`
    pub fn record(&self, number: Option<&str>, parts: &Parts, street: Option<&str>) -> Value {
        let mut out = json!({"id": self.id, "address_type": self.kind, "center": self.center});
        let name = local_names(self.name).remove("");
        let country = self.country.filter(|c| !c.is_empty());
        let fields = [("name", name.as_deref()), ("postcode", self.postcode), ("country_code", country)];
        for (field, v) in fields.into_iter().chain([("housenumber", number)]) {
            if let Some(v) = v {
                out[field] = v.into();
            }
        }
        out["address"] = parts.json(street).into();
        out
    }
}

pub struct Maker {
    places: HashMap<String, Place>,
    addresses: HashMap<String, Address>,
}

impl Maker {
    pub fn new(places: HashMap<String, Place>, addresses: HashMap<String, Address>) -> Maker {
        Maker { places, addresses }
    }

    pub fn of(&self, id: &str) -> Vec<Value> {
        let (Some(place), Some(at)) = (self.places.get(id), self.addresses.get(id)) else { return vec![] };
        let address = &place.address;
        let mut parts = Parts::default();
        for p in &at.parts {
            if let Some(q) = self.places.get(&p.id) {
                parts.add(&at.kind, &p.kind, &q.name);
            }
        }
        parts.overlay(address);

        let head = Head {
            id,
            kind: &at.kind,
            center: at.center,
            name: &place.name,
            country: at.country.as_deref(),
            postcode: at.postcode.as_deref(),
        };
        let with =
            |number: Option<String>, street: Option<&str>| head.record(number.as_deref(), &parts, street);
        let place_name = address.get("place").map(|p| p.trim()).filter(|p| !p.is_empty());
        let mut all = vec![];
        if place_name.is_some() {
            all.extend(numbers(address, "conscriptionnumber").into_iter().map(|n| with(Some(n), place_name)));
        }
        if address.contains_key("street") {
            let mut n = numbers(address, "housenumber");
            if n.is_empty() {
                n = numbers(address, "streetnumber");
            }
            all.extend(n.into_iter().map(|n| with(Some(n), None)));
        }
        if all.is_empty() {
            let block = address.get("block_number").map(|b| b.trim()).filter(|b| !b.is_empty());
            let street = block.or(place_name.filter(|_| !address.contains_key("street")));
            all.extend(numbers(address, "housenumber").into_iter().map(|n| with(Some(n), street)));
        }
        if all.is_empty() && place.name.iter().any(|(k, v)| is_shown(k) && !v.trim().is_empty()) {
            all.push(with(None, None));
        }
        all
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(id: &str, name: Value, address: Value) -> Place {
        serde_json::from_value(json!({"id": id, "name": name, "address": address})).unwrap()
    }

    /// The records of a house in a street in a town.
    fn house(address: Value) -> Vec<Value> {
        let places = [
            place("N1/place", json!({}), address),
            place("W2/highway", json!({"name": "Rue A", "name:de": "A-Straße"}), json!({})),
            place("R3/boundary", json!({"name": "Town", "ISO3166-2": "XX-T"}), json!({})),
            place("R4/boundary", json!({"name": "Old town"}), json!({})),
        ];
        let at = json!({"id": "N1/place", "country": "xx", "center": [1, 2], "kind": "house", "postcode": "123", "parts": [
            {"id": "W2/highway", "kind": "street"}, {"id": "R3/boundary", "kind": "city"},
            {"id": "R4/boundary", "kind": "city"}]});
        let at: Address = serde_json::from_value(at).unwrap();
        let places = places.into_iter().map(|p| (p.id.clone(), p)).collect();
        Maker::new(places, HashMap::from([(at.id.clone(), at)])).of("N1/place")
    }

    #[test]
    fn an_address_has_one_part_of_a_kind_and_the_others_as_context() {
        let all = house(json!({"housenumber": "5", "street": "Rue A"}));
        assert_eq!(all.len(), 1);
        let expected = json!({"street": "Rue A", "street:de": "A-Straße", "city": "Town", "other": ["XX-T", "Old town"]});
        assert_eq!((&all[0]["address"], &all[0]["housenumber"]), (&expected, &json!("5")));
    }

    #[test]
    fn what_an_object_says_itself_counts_more() {
        let all = house(json!({"housenumber": "5", "street": "Rue B", "city": "Town", "quarter": "North"}));
        assert_eq!(all[0]["address"]["street"], "Rue B");
        assert_eq!(all[0]["address"]["city"], "Town");
        assert_eq!(all[0]["address"]["other"], json!(["XX-T", "Old town", "North", "Rue A"]));
    }

    #[test]
    fn each_number_of_a_list_has_a_record() {
        let of = |n: &str| -> Vec<String> {
            let all = house(json!({"housenumber": n, "street": "Rue A"}));
            all.iter().map(|r| r["housenumber"].as_str().unwrap().to_string()).collect()
        };
        assert_eq!(of("1;2, 3a"), ["1", "2", "3a"]);
        assert_eq!(of("1,no number"), [""; 0]);
    }

    #[test]
    fn a_house_without_a_street_is_in_the_street_of_its_place() {
        let all = house(json!({"housenumber": "5", "place": "Farm"}));
        assert_eq!(all[0]["address"]["street"], "Farm");
        assert_eq!(all[0]["address"].get("street:de"), None);
    }
}
