//! Reading Photon/Nominatim JSON dumps (the files `photon import -import-file` reads), one JSON
//! object per line: a header, `CountryInfo` lines and `Place` lines. Mirrors what Photon 1.3
//! keeps from each place (NominatimPlaceDocument, NameMap, PhotonDoc.addAddresses).

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Deserialize)]
struct PlaceLine {
    content: OneOrMany<PlaceJson>,
}

#[derive(Deserialize)]
struct CountryLine {
    content: Vec<CountryJson>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum OneOrMany<T> {
    Many(Vec<T>),
    One(T),
}

#[derive(Deserialize)]
struct PlaceJson {
    object_type: Option<String>,
    object_id: Option<u64>,
    osm_key: Option<String>,
    osm_value: Option<String>,
    categories: Option<Vec<String>>,
    address_type: Option<String>,
    rank_address: Option<u32>,
    importance: Option<f64>,
    name: Option<HashMap<String, String>>,
    housenumber: Option<String>,
    address: Option<HashMap<String, StrOrList>>,
    postcode: Option<String>,
    country_code: Option<String>,
    centroid: Option<[f64; 2]>,
    bbox: Option<[f64; 4]>,
    extra: Option<HashMap<String, Value>>,
    #[allow(dead_code)]
    geometry: Option<IgnoredAny>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum StrOrList {
    One(String),
    Many(Vec<String>),
}

#[derive(Deserialize)]
struct CountryJson {
    country_code: String,
    name: HashMap<String, String>,
}

/// Localized names: "default", a language code, or one of Photon's extra name kinds
/// ("alt", "int", "loc", "old", "reg", "housename").
pub type Names = BTreeMap<String, String>;

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct Place {
    /// "N123", "W5", "R7"; empty for postcodes and other objects without an OSM id
    pub osm: String,
    pub key: String,
    pub value: String,
    /// Photon's object type: house, street, locality, district, city, county, state, country, other
    pub kind: String,
    pub importance: f64,
    pub names: Names,
    pub housenumber: Option<String>,
    /// street, locality, district, city, county, state (index = PARTS)
    pub parts: [Option<Names>; 6],
    /// further address names ("other", municipality, village …): searchable, not shown
    pub context: Vec<String>,
    pub postcode: Option<String>,
    /// lower case
    pub country: String,
    pub lon: f64,
    pub lat: f64,
    /// Photon's extent order: [min lon, max lat, max lon, min lat]
    pub extent: Option<[f64; 4]>,
    pub extra: BTreeMap<String, String>,
    pub categories: Vec<String>,
}

pub enum Item {
    Header { data_timestamp: String },
    Place(Box<Place>),
    Countries(Vec<(String, Names)>),
    Other,
}

pub struct Config {
    pub languages: Vec<String>,
    pub extra_tags: HashSet<String>,
}

fn part_index(base: &str) -> Option<usize> {
    // PhotonDoc.ADDRESS_TYPE_LOOKUP; "other"-like keys only go to the context
    match base {
        "street" => Some(0),
        "neighbourhood" => Some(1),
        "suburb" => Some(2),
        "city" => Some(3),
        "county" => Some(4),
        "state" | "province" => Some(5),
        _ => None,
    }
}

fn is_context_key(base: &str) -> bool {
    base.starts_with("other")
        || matches!(
            base,
            "district"
                | "hamlet"
                | "subdistrict"
                | "municipality"
                | "region"
                | "ward"
                | "village"
                | "subward"
                | "block"
                | "quarter"
                | "town"
                | "place"
        )
}

fn object_kind(addr_type: Option<&str>, rank: Option<u32>) -> &'static str {
    const KINDS: [&str; 9] =
        ["house", "street", "locality", "district", "city", "county", "state", "country", "other"];
    if let Some(t) = addr_type {
        let t = t.to_ascii_lowercase();
        return KINDS.iter().find(|k| **k == t).copied().unwrap_or("other");
    }
    match rank {
        Some(29..=30) => "house",
        Some(26..=28) => "street",
        Some(22..=25) => "locality",
        Some(17..=21) => "district",
        Some(13..=16) => "city",
        Some(10..=12) => "county",
        Some(5..=9) => "state",
        Some(4) => "country",
        _ => "other",
    }
}

/// NameMap.makeForPlace: default name, configured languages and the extra name kinds.
fn make_names(src: &HashMap<String, String>, languages: &[String]) -> Names {
    let mut names = Names::new();
    let mut set = |field: &str, keys: &[&str]| {
        for k in keys {
            if let Some(v) = src.get(*k) {
                let v = v.trim();
                if !v.is_empty() {
                    names.insert(field.to_string(), v.to_string());
                    return;
                }
            }
        }
    };
    set("default", &["_place_name", "name"]);
    for l in languages {
        set(l, &[&format!("_place_name:{l}"), &format!("name:{l}")]);
    }
    set("alt", &["_place_alt_name", "alt_name"]);
    set("int", &["_place_int_name", "int_name"]);
    set("loc", &["_place_loc_name", "loc_name"]);
    set("old", &["_place_old_name", "old_name"]);
    set("reg", &["_place_reg_name", "reg_name"]);
    set("housename", &["addr:housename"]);
    names
}

/// The `"type"` of a dump line, read from its first bytes (Photon writes it first).
fn line_type(line: &str) -> &str {
    let end = (0..=line.len().min(64)).rev().find(|&i| line.is_char_boundary(i)).unwrap_or(0);
    let head = &line[..end];
    match head.find("\"type\":\"") {
        Some(i) => {
            let rest = &head[i + 8..];
            rest.find('"').map(|j| &rest[..j]).unwrap_or("")
        }
        None => "",
    }
}

pub fn parse_line(line: &str, cfg: &Config) -> Result<Vec<Item>, serde_json::Error> {
    match line_type(line) {
        "Place" => {
            let l: PlaceLine = serde_json::from_str(line)?;
            let docs = match l.content {
                OneOrMany::Many(v) => v,
                OneOrMany::One(d) => vec![d],
            };
            Ok(docs.into_iter().map(|d| Item::Place(Box::new(convert(d, cfg)))).collect())
        }
        "CountryInfo" => {
            let l: CountryLine = serde_json::from_str(line)?;
            Ok(vec![Item::Countries(
                l.content
                    .into_iter()
                    .map(|c| (c.country_code.to_lowercase(), make_names(&c.name, &cfg.languages)))
                    .collect(),
            )])
        }
        "NominatimDumpFile" => {
            let v: Value = serde_json::from_str(line)?;
            let ts = v["content"]["data_timestamp"].as_str().unwrap_or_default().to_string();
            Ok(vec![Item::Header { data_timestamp: ts }])
        }
        _ => Ok(vec![Item::Other]),
    }
}

fn convert(d: PlaceJson, cfg: &Config) -> Place {
    let mut p = Place {
        osm: match (&d.object_type, d.object_id) {
            (Some(t), Some(id)) => format!("{t}{id}"),
            _ => String::new(),
        },
        key: d.osm_key.unwrap_or_else(|| "place".into()),
        value: d.osm_value.unwrap_or_else(|| "yes".into()),
        kind: object_kind(d.address_type.as_deref(), d.rank_address).to_string(),
        importance: d.importance.filter(|i| i.is_finite()).unwrap_or(0.0).max(0.0),
        names: d.name.as_ref().map(|n| make_names(n, &cfg.languages)).unwrap_or_default(),
        housenumber: d.housenumber.map(|h| h.trim().to_string()).filter(|h| !h.is_empty()),
        postcode: d.postcode.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()),
        country: d.country_code.unwrap_or_default().to_lowercase(),
        ..Default::default()
    };
    if p.key == "place" && p.value == "yes" {
        // Photon: tag from the first "osm.key.value" category
        if let Some(c) = d.categories.iter().flatten().find(|c| c.starts_with("osm.") && c.len() > 4) {
            let mut it = c.split('.').skip(1);
            if let Some(k) = it.next() {
                p.key = k.to_string();
                p.value = it.next().unwrap_or("yes").to_string();
            }
        }
    }
    p.categories = d.categories.unwrap_or_default();
    if let Some([lon, lat]) = d.centroid {
        p.lon = lon;
        p.lat = lat;
    }
    if let Some(b) = d.bbox {
        // dump bbox: [min lon, max lat, max lon, min lat] like Photon's extent (or min/min/max/max)
        let (w, e) = (b[0].min(b[2]), b[0].max(b[2]));
        let (s, n) = (b[1].min(b[3]), b[1].max(b[3]));
        if e > w && n > s {
            p.extent = Some([w, n, e, s]);
        }
    }
    if let Some(addr) = d.address {
        let mut parts: [Names; 6] = Default::default();
        // deterministic order: plain keys before language variants
        let mut entries: Vec<(String, String)> = Vec::new();
        for (k, v) in addr {
            match v {
                StrOrList::One(s) => entries.push((k, s)),
                StrOrList::Many(l) => entries.extend(l.into_iter().map(|s| (k.clone(), s))),
            }
        }
        entries.sort();
        for (key, value) in entries {
            let value = value.trim().to_string();
            if value.is_empty() {
                continue;
            }
            if key == "postcode" {
                p.postcode.get_or_insert(value);
                continue;
            }
            let (base, lang) = match key.split_once(':') {
                Some((b, l)) => (b, Some(l)),
                None => (key.as_str(), None),
            };
            if let Some(i) = part_index(base) {
                match lang {
                    None => {
                        if parts[i].contains_key("default") {
                            p.context.push(value);
                        } else {
                            parts[i].insert("default".into(), value);
                        }
                    }
                    Some(l) if cfg.languages.iter().any(|x| x == l) => {
                        parts[i].entry(l.to_string()).or_insert(value);
                    }
                    _ => {}
                }
            } else if is_context_key(base) {
                // ContextMap.addNameFromPrefix: default and configured languages only
                if lang.is_none_or(|l| cfg.languages.iter().any(|x| x == l)) {
                    p.context.push(value);
                }
            }
        }
        for (i, names) in parts.into_iter().enumerate() {
            if !names.is_empty() {
                p.parts[i] = Some(names);
            }
        }
        p.context.sort();
        p.context.dedup();
    }
    if let Some(extra) = d.extra {
        for (k, v) in extra {
            if cfg.extra_tags.contains(&k) {
                let s = match v {
                    Value::String(s) => s,
                    Value::Null => continue,
                    other => other.to_string(),
                };
                p.extra.insert(k, s);
            }
        }
    }
    p
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> Config {
        Config {
            languages: vec!["de".into(), "nl".into(), "en".into(), "fr".into()],
            extra_tags: ["wikidata", "opening_hours"].iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn parses_a_place() {
        let line = r#"{"type":"Place","content":[{"place_id":1,"object_type":"N","object_id":42,"osm_key":"amenity","osm_value":"cafe","categories":["osm.amenity.cafe"],"address_type":"other","importance":0.1,"name":{"name":"Café Krone","name:de":"Café Krone","name:ru":"Кафе","alt_name":"Krone"},"housenumber":"5a","address":{"street":"Hauptstraße","city":"Köln","city:fr":"Cologne","city:ru":"Кёльн","other":["DE-NW","Innenstadt"],"suburb":"Altstadt-Nord"},"postcode":"50667","country_code":"de","centroid":[6.95,50.94],"bbox":[6.95,50.94,6.95,50.94],"extra":{"wikidata":"Q1","opening_hours":"Mo-Fr 08:00-18:00","fixme":"x"},"geometry":{"type":"Point","coordinates":[6.95,50.94]}}]}"#;
        let items = parse_line(line, &cfg()).unwrap();
        let Item::Place(p) = &items[0] else { panic!() };
        assert_eq!(p.osm, "N42");
        assert_eq!((p.key.as_str(), p.value.as_str(), p.kind.as_str()), ("amenity", "cafe", "other"));
        assert_eq!(p.names.get("default").unwrap(), "Café Krone");
        assert_eq!(p.names.get("alt").unwrap(), "Krone");
        assert!(!p.names.contains_key("ru"));
        assert_eq!(p.housenumber.as_deref(), Some("5a"));
        assert_eq!(p.parts[0].as_ref().unwrap().get("default").unwrap(), "Hauptstraße");
        let city = p.parts[3].as_ref().unwrap();
        assert_eq!(city.get("fr").unwrap(), "Cologne");
        assert!(!city.contains_key("ru"));
        assert_eq!(p.parts[2].as_ref().unwrap().get("default").unwrap(), "Altstadt-Nord");
        assert_eq!(p.context, vec!["DE-NW", "Innenstadt"]);
        assert_eq!(p.extra.len(), 2);
        assert!(p.extent.is_none());
        assert_eq!(p.country, "de");
    }

    #[test]
    fn parses_postcodes_without_osm_id_and_country_info() {
        let line = r#"{"type":"Place","content":[{"place_id":"x","osm_key":"place","osm_value":"postcode","categories":[],"address_type":"other","importance":0.0001,"name":{"name":"1670"},"address":{"city":"Niederanven"},"country_code":"lu","centroid":[6.2,49.6],"bbox":[6.1,49.7,6.3,49.5]}]}"#;
        let Item::Place(p) = &parse_line(line, &cfg()).unwrap()[0] else { panic!() };
        assert_eq!(p.osm, "");
        assert_eq!(p.extent, Some([6.1, 49.7, 6.3, 49.5]));
        let line = r#"{"type":"CountryInfo","content":[{"country_code":"de","name":{"name":"Deutschland","name:en":"Germany","name:fr":"Allemagne"}}]}"#;
        let Item::Countries(c) = &parse_line(line, &cfg()).unwrap()[0] else { panic!() };
        assert_eq!(c[0].0, "de");
        assert_eq!(c[0].1.get("en").unwrap(), "Germany");
    }
}
