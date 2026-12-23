//! Reading Photon/Nominatim JSON dumps (the files `photon import -import-file` reads), one JSON
//! object per line: a header, `CountryInfo` lines and `Place` lines. Mirrors what Photon 1.3
//! keeps from each place (NominatimPlaceDocument, NameMap, PhotonDoc.addAddresses).

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{countries, text, translit};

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
    /// languages of the names of every place (and of a country's own: `countries::languages`)
    pub languages: Vec<String>,
    /// more languages for the names of towns, regions, countries and well-known places
    /// ("Kopenhaga", "Viyana"): what people look up in another country
    pub place_languages: Vec<String>,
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
fn make_names<'a>(src: &HashMap<String, String>, languages: impl Iterator<Item = &'a String>) -> Names {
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

/// Adds the Latin spelling of a name in Greek, Cyrillic or Georgian letters, as `latn`: a name
/// to find the place by (never shown: no language of its own, `search::localized`).
fn add_latin(names: &mut Names, own: Option<&String>, cc: &str) {
    let Some(latin) = names.get("default").and_then(|n| translit::latin(n, cc)) else { return };
    let latin = own.cloned().unwrap_or(latin);
    let folded = text::fold(&latin);
    if !names.values().any(|n| text::fold(n) == folded) {
        names.insert("latn".into(), latin);
    }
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
                    .map(|c| (c.country_code.to_lowercase(), make_names(&c.name, cfg.languages.iter().chain(&cfg.place_languages))))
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

/// Nominatim gives no importance (below this) to a place without a Wikipedia article in its
/// importance table.
const NO_IMPORTANCE: f64 = 0.001;

/// Name translations (`name:xx` keys) of a place; a regional variant (`name:de-CH`) counts as one
/// of its own, as in the medians below.
fn name_languages(names: &HashMap<String, String>) -> usize {
    names
        .keys()
        .filter(|k| {
            k.strip_prefix("name:").is_some_and(|l| {
                let base = l.split('-').next().unwrap_or(l);
                (2..=3).contains(&base.len()) && base.bytes().all(|b| b.is_ascii_lowercase())
            })
        })
        .count()
}

/// From here on a place is known abroad, by its names in the languages there ("Torre Eiffel").
const KNOWN_IMPORTANCE: f64 = 0.3;

/// Importance for a well-known place that Nominatim left without one. Its importance table only
/// holds Wikidata items of certain place types, so landmarks of other types get none: the
/// Atomium, the Museumsinsel in Berlin, the Völkerschlachtdenkmal (0.0001, below every
/// Stolperstein that has a Wikipedia list). A Wikidata or Wikipedia link alone says little
/// (most such places without importance are memorials whose Wikidata item has no article), but
/// one with names in several languages is known abroad: of the linked places that have an
/// importance, those with 4–5 translations have a median of 0.37, with 6 or more 0.47 (DE, NL,
/// BE, LU dumps of 2026-11). They get about the lower quartile of those.
fn repaired_importance(importance: f64, linked: bool, languages: usize) -> f64 {
    if importance >= NO_IMPORTANCE || !linked {
        return importance;
    }
    match languages {
        6.. => 0.4,
        4..=5 => 0.3,
        _ => importance,
    }
}

/// The names a street name is made of: both halves of "Rue du Noyer - Notelaarsstraat" (how
/// the bilingual streets of Brussels and Belgium's facility municipalities are named), the
/// entries of an "a / b" or "a;b" list. Folded and without spaces, as `conflate` compares
/// street names ("Ketteniserstrasse" = "Ketteniser Straße").
fn street_name_parts(name: &str) -> impl Iterator<Item = String> + '_ {
    name.split(" - ")
        .flat_map(|s| s.split(" / "))
        .flat_map(|s| s.split(';'))
        .map(|s| text::norm_phrase(s).replace(' ', ""))
        .filter(|s| !s.is_empty())
}

/// Whether an address's translated street names are those of another street.
///
/// Photon takes the street name from the address's own `addr:street` tag, but keeps the
/// translations (`street:de` …) of the street Nominatim put the address under: the nearest
/// one when no street nearby has that name (PhotonDoc.addAddresses merges per language). The
/// name it replaced goes to the context ("other"), next to the names of villages and regions.
/// So "Vor dem Buschtor" in Erftstadt comes with `street:de` "Weilerswister Straße", and a
/// German user saw the house on that street.
///
/// The replaced name can be told from a village's when it is one of the translations, or a
/// bilingual name made of them. Then the translations are another street's, unless the
/// address's street name is among them or a half of the replaced name ("Kerkstraat" under
/// "Kerkstraat - Rue de l'Église": the same street). `translations` are the names in every
/// language of the dump, not only the configured ones ("Juddegaass" is its street's `name:lb`).
///
/// Checked against the streets of the dumps (DE, NL, BE, LU of 2026-11; the addresses with a
/// translation unlike their street name): of 16,174 addresses under another street 16,064 are
/// found (3,143 street names; about 7 % are misspellings of the street they are under,
/// "Dorpstraat" under "Dorpsstraat", which lose its right translations too: no telling them
/// from "Enge Gasse" under "Lange Gasse"). 110 are missed (18 street names: the replaced name
/// is not among the translations, "Katarinalaan" under "Langeweg" with `street:fr` "Chemin
/// Long"). Of 353,989 addresses under their own street 17 lose their translations.
fn translations_of_another_street(street: &str, translations: &[String], other: &[String]) -> bool {
    let translated: HashSet<String> = translations.iter().flat_map(|t| street_name_parts(t)).collect();
    let own: HashSet<String> = street_name_parts(street).collect();
    if own.iter().any(|p| translated.contains(p)) {
        return false;
    }
    other.iter().any(|name| {
        let parts: Vec<String> = street_name_parts(name).collect();
        parts.iter().any(|p| translated.contains(p)) && !parts.iter().any(|p| own.contains(p))
    })
}

/// What a building is when it is more than a building: its `historic` or `healthcare` tag, or
/// `tourism=attraction`. Nominatim counts these and `building` as equal "fallback" main tags
/// (presets.lua), and the dump keeps one class per object, which is often the building's: of
/// the German dump of 2026-12-13, 2,300 castles and 2,100 attractions, the Brandenburg Gate
/// among them (`building=gate`, `tourism=attraction` in the dump of a week before). A lookup of
/// sights (osm_tag=historic:castle) then misses them. `historic=building` and `=heritage` say
/// that the building is old, not what it is, as in venues.rs; `yes` is no class in Nominatim.
fn class_beside_building(extra: &HashMap<String, Value>) -> Option<(&'static str, String)> {
    let tag = |k: &str| extra.get(k).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty());
    let telling = |v: &&str| !matches!(*v, "yes" | "no" | "building" | "heritage");
    if let Some(v) = tag("historic").filter(telling) {
        return Some(("historic", v.into()));
    }
    if tag("tourism") == Some("attraction") {
        return Some(("tourism", "attraction".into()));
    }
    tag("healthcare").filter(telling).map(|v| ("healthcare", v.into()))
}

fn convert(d: PlaceJson, cfg: &Config) -> Place {
    let linked = d
        .extra
        .as_ref()
        .is_some_and(|x| ["wikidata", "wikipedia"].iter().any(|k| x.get(*k).is_some_and(|v| v.is_string())));
    let languages = d.name.as_ref().map(name_languages).unwrap_or(0);
    let importance = d.importance.filter(|i| i.is_finite()).unwrap_or(0.0).max(0.0);
    let kind = object_kind(d.address_type.as_deref(), d.rank_address);
    let country = d.country_code.unwrap_or_default().to_lowercase();
    let own = countries::languages(&country);
    let known = importance >= KNOWN_IMPORTANCE || matches!(kind, "city" | "county" | "state" | "country");
    let more: &[String] = if known { &cfg.place_languages } else { &[] };
    let mut p = Place {
        osm: match (&d.object_type, d.object_id) {
            (Some(t), Some(id)) => format!("{t}{id}"),
            _ => String::new(),
        },
        key: d.osm_key.unwrap_or_else(|| "place".into()),
        value: d.osm_value.unwrap_or_else(|| "yes".into()),
        kind: kind.to_string(),
        importance: repaired_importance(importance, linked, languages),
        names: d
            .name
            .as_ref()
            .map(|n| make_names(n, cfg.languages.iter().chain(own).chain(more)))
            .unwrap_or_default(),
        housenumber: d.housenumber.map(|h| h.trim().to_string()).filter(|h| !h.is_empty()),
        postcode: d.postcode.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()),
        country,
        ..Default::default()
    };
    // (Serbian names often come with their Latin spelling)
    add_latin(&mut p.names, d.name.as_ref().and_then(|n| n.get("name:sr-Latn")), &p.country);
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
    // a postcode of several parts is found written in one too ("11000" for "110 00")
    if p.value == "postcode"
        && let Some(n) = p.names.get("default").filter(|n| n.contains([' ', '-']))
    {
        p.names.insert("joined".into(), text::norm_postcode(n));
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
        // the street's names in every language, and the "other" names (see
        // `translations_of_another_street`)
        let (mut street_names, mut other): (Vec<String>, Vec<String>) = Default::default();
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
                if i == 0 && lang.is_some() {
                    street_names.push(value.clone());
                }
                match lang {
                    None => {
                        if parts[i].contains_key("default") {
                            p.context.push(value);
                        } else {
                            parts[i].insert("default".into(), value);
                        }
                    }
                    Some(l) if cfg.languages.iter().chain(own).any(|x| x == l) => {
                        parts[i].entry(l.to_string()).or_insert(value);
                    }
                    _ => {}
                }
            } else if is_context_key(base) {
                if key == "other" {
                    other.push(value.clone());
                }
                // ContextMap.addNameFromPrefix: default and configured languages only
                if lang.is_none_or(|l| cfg.languages.iter().chain(own).any(|x| x == l)) {
                    p.context.push(value);
                }
            }
        }
        // another street's names: no longer this street's, but kept as search terms of the
        // place (context), as the name Photon replaced is
        if parts[0].len() > 1
            && let Some(street) = parts[0].get("default")
            && translations_of_another_street(street, &street_names, &other)
        {
            for (lang, name) in std::mem::take(&mut parts[0]) {
                if lang == "default" {
                    parts[0].insert(lang, name);
                } else {
                    p.context.push(name);
                }
            }
        }
        let latin: Vec<String> = p.context.iter().filter_map(|n| translit::latin(n, &p.country)).collect();
        p.context.extend(latin);
        for (i, mut names) in parts.into_iter().enumerate() {
            if !names.is_empty() {
                add_latin(&mut names, None, &p.country);
                p.parts[i] = Some(names);
            }
        }
        p.context.sort();
        p.context.dedup();
    }
    if let Some(extra) = d.extra {
        // (an unnamed one stays a house number of its address; a station building stays what
        // the apps group a station's stops and venues by)
        if p.key == "building"
            && p.value != "train_station"
            && !p.names.is_empty()
            && let Some((k, v)) = class_beside_building(&extra)
        {
            p.key = k.into();
            p.value = v;
        }
        let aerodrome_tag = extra.get("aeroway").and_then(Value::as_str) == Some("aerodrome");
        // an airport mapped on a place's area (Luxembourg Airport: place=locality) is the
        // airport: found by the apps' airport lookup (osm_tag=aeroway:aerodrome), with its card
        if p.key == "place" && aerodrome_tag {
            p.key = "aeroway".into();
            p.value = "aerodrome".into();
        }
        // an airport is searched by its codes ("FRA", "EDDF"): names of their own kind, which
        // match and rank like any name but are never shown as one (`search::localized`)
        if p.key == "aeroway" && p.value == "aerodrome" {
            for k in ["iata", "icao"] {
                if let Some(Value::String(c)) = extra.get(k) {
                    let c = c.trim();
                    if (3..=4).contains(&c.len()) && c.chars().all(|ch| ch.is_ascii_alphanumeric()) {
                        p.names.insert(k.to_string(), c.to_ascii_uppercase());
                    }
                }
            }
        }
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
            place_languages: vec!["pl".into(), "tr".into()],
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

    /// The street names of an address line of the dump, and whether its context has `name`.
    fn street_of(address: &str, name: &str) -> (Vec<(String, String)>, bool) {
        let line = format!(
            r#"{{"type":"Place","content":[{{"object_type":"W","object_id":1,"osm_key":"shop","osm_value":"supermarket","address_type":"house","name":{{"name":"Netto"}},"housenumber":"1","address":{{{address}}},"country_code":"de","centroid":[6.8,50.8]}}]}}"#
        );
        let Item::Place(p) = &parse_line(&line, &cfg()).unwrap()[0] else { panic!() };
        let street = p.parts[0].clone().unwrap_or_default().into_iter().collect();
        (street, p.context.iter().any(|c| c == name))
    }

    fn names(list: &[(&str, &str)]) -> Vec<(String, String)> {
        list.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn drops_the_translated_names_of_another_street() {
        // addr:street names a street without a way nearby: Nominatim put the house under
        // "Weilerswister Straße", whose name:de Photon kept (real dump lines, trimmed)
        let (street, found) = street_of(
            r#""street":"Vor dem Buschtor","street:de":"Weilerswister Straße","city":"Erftstadt","other":["Erftstadt","Friesheim","Weilerswister Straße","DE-NW"]"#,
            "Weilerswister Straße",
        );
        assert_eq!(street, names(&[("default", "Vor dem Buschtor")]));
        assert!(found, "kept as a search term (context)");
        // every language goes, and reaches the context
        let (street, found) = street_of(
            r#""street":"Kerkstraat","street:fr":"Rue d'Avelgem","street:nl":"Avelgemstraat","other":["BE-VLG","Avelgemstraat","Vlaanderen"]"#,
            "Rue d'Avelgem",
        );
        assert_eq!(street, names(&[("default", "Kerkstraat")]));
        assert!(found);
        // the replaced name is a bilingual one made of the translations
        let (street, _) = street_of(
            r#""street":"Hess de Lilezstraat","street:fr":"Avenue Hess de Lilez","street:nl":"Hess de Lilezslaan","other":["BE-VLG","Hess de Lilezslaan - Avenue Hess de Lilez","Linkebeek"]"#,
            "",
        );
        assert_eq!(street, names(&[("default", "Hess de Lilezstraat")]));
    }

    #[test]
    fn keeps_the_translated_names_of_the_same_street() {
        // no addr:street override: the street's own name:de
        let (street, _) =
            street_of(r#""street":"Rue de Neudorf","street:de":"Neudorferstraße","other":"LU-LU""#, "");
        assert_eq!(street, names(&[("de", "Neudorferstraße"), ("default", "Rue de Neudorf")]));
        // addr:street is the street's name in a language that isn't configured (name:lb)
        let (street, _) = street_of(
            r#""street":"Scheierhaffstrooss","street:lb":"Scheierhaffstrooss","street:fr":"Rue Scheierhaff","other":["LU-ES","Sanem","Rue Scheierhaff"]"#,
            "",
        );
        assert_eq!(street, names(&[("default", "Scheierhaffstrooss"), ("fr", "Rue Scheierhaff")]));
        // … one half of the street's bilingual name, which is among the translations
        let (street, _) = street_of(
            r#""street":"Boomkwekerijlaan","street:fr":"Avenue de la Pépinière","street:nl":"Boomkwekerijlaan","other":["Boomkwekerijlaan - Avenue de la Pépinière","BE-VLG"]"#,
            "",
        );
        assert_eq!(street.len(), 3);
        // … or isn't (the street has no name:nl)
        let (street, _) = street_of(
            r#""street":"Kerkstraat","street:fr":"Rue de l'Église","other":["Spiere-Helkijn - Espierres-Helchin","Kerkstraat - Rue de l'Église","BE-VLG"]"#,
            "",
        );
        assert_eq!(street, names(&[("default", "Kerkstraat"), ("fr", "Rue de l'Église")]));
        // … or the bilingual name itself, with translations that are its halves
        let (street, _) = street_of(
            r#""street":"Rue du Noyer - Notelaarstraat","street:fr":"Rue du Noyer","street:nl":"Notelaarsstraat / Notelaarstraat","other":["Rue du Noyer - Notelaarsstraat / Rue du Noyer - Notelaarstraat","BE-BRU"]"#,
            "",
        );
        assert_eq!(street.len(), 3);
        // … or the same name written apart
        let (street, _) = street_of(
            r#""street":"Ketteniserstrasse","street:de":"Ketteniser Straße","street:fr":"Rue de Kettenis","other":["Lontzen","Ketteniser Straße","BE-WLG"]"#,
            "",
        );
        assert_eq!(street.len(), 3);
        // a village of the context that is named like the street's translation
        let (street, _) = street_of(
            r#""street":"Eschbaach","street:lb":"Eschbaach","street:fr":"Eschbach","other":["Eschbach","Bourscheid","LU-DI"]"#,
            "",
        );
        assert_eq!(street, names(&[("default", "Eschbaach"), ("fr", "Eschbach")]));
    }

    #[test]
    fn airport_codes_are_names() {
        let line = |key: &str, extra: &str| {
            format!(
                r#"{{"type":"Place","content":[{{"object_type":"W","object_id":1,"osm_key":"{key}","osm_value":"aerodrome","name":{{"name":"Liège Airport"}},"country_code":"be","centroid":[5.45,50.64],"extra":{{{extra}}}}}]}}"#
            )
        };
        let place = |key: &str, extra: &str| {
            let items = parse_line(&line(key, extra), &cfg()).unwrap();
            let Item::Place(p) = &items[0] else { panic!() };
            p.clone()
        };
        let names = |key: &str, extra: &str| place(key, extra).names;
        let n = names("aeroway", r#""iata":"lgg","icao":"EBLG","wikidata":"Q1""#);
        assert_eq!((n["iata"].as_str(), n["icao"].as_str()), ("LGG", "EBLG"));
        // not a code: a list, a long text; not an aerodrome: the military tag of the same area
        let n = names("aeroway", r#""iata":"LGG;LIE","icao":"none given""#);
        assert!(!n.contains_key("iata") && !n.contains_key("icao"));
        assert!(!names("military", r#""icao":"EBLG""#).contains_key("icao"));
        // nor the military row of an airbase that is an aerodrome too (it would tie with the airport)
        assert!(!names("military", r#""aeroway":"aerodrome","icao":"ETAR""#).contains_key("icao"));
        // an airport mapped on a place=locality area (Luxembourg Airport) is the airport
        let lux = place("place", r#""aeroway":"aerodrome","iata":"LUX""#);
        assert_eq!((lux.key.as_str(), lux.value.as_str(), lux.names["iata"].as_str()), ("aeroway", "aerodrome", "LUX"));
    }

    #[test]
    fn a_building_that_is_a_sight_is_the_sight() {
        let named = |name: &str, key: &str, value: &str, extra: &str| {
            let line = format!(
                r#"{{"type":"Place","content":[{{"object_type":"W","object_id":518071791,"osm_key":"{key}","osm_value":"{value}","categories":["osm.{key}.{value}"],"address_type":"house","name":{{{name}}},"housenumber":"1","country_code":"de","centroid":[13.3777,52.5163],"extra":{{{extra}}}}}]}}"#
            );
            let Item::Place(p) = &parse_line(&line, &cfg()).unwrap()[0] else { panic!() };
            format!("{}={}", p.key, p.value)
        };
        let class =
            |key: &str, value: &str, extra: &str| named(r#""name":"Brandenburger Tor""#, key, value, extra);
        // the Brandenburg Gate in the dump of 2026-12-13
        let gate = r#""tourism":"attraction","historic":"monument","wikidata":"Q82425""#;
        assert_eq!(class("building", "gate", gate), "historic=monument");
        assert_eq!(class("building", "yes", r#""historic":"castle""#), "historic=castle");
        assert_eq!(
            class("building", "yes", r#""historic":"building","tourism":"attraction""#),
            "tourism=attraction"
        );
        assert_eq!(class("building", "yes", r#""healthcare":"clinic""#), "healthcare=clinic");
        // an old building, not a sight
        assert_eq!(class("building", "yes", r#""historic":"heritage","healthcare":"yes""#), "building=yes");
        // an unnamed listed house stays its address's house; a station building the station's
        assert_eq!(named("", "building", "yes", r#""historic":"monument""#), "building=yes");
        assert_eq!(class("building", "train_station", r#""historic":"monument""#), "building=train_station");
        // a class of its own is the dump's choice
        assert_eq!(class("tourism", "attraction", r#""historic":"castle""#), "tourism=attraction");
    }

    #[test]
    fn importance_of_a_landmark_nominatim_left_without() {
        let place = |importance: &str, names: &str, extra: &str| {
            let line = format!(
                r#"{{"type":"Place","content":[{{"object_type":"R","object_id":19189218,"osm_key":"tourism","osm_value":"attraction","importance":{importance},"name":{{"name":"Atomium"{names}}},"country_code":"be","centroid":[4.34,50.89],"extra":{{{extra}}}}}]}}"#
            );
            let Item::Place(p) = &parse_line(&line, &cfg()).unwrap()[0] else { panic!() };
            p.importance
        };
        let names = r#","name:ar":"أتوميوم","name:bg":"Атомиум","name:el":"Ατόμιουμ","name:en":"Atomium","name:fr":"Atomium","name:es":"Atomiun","name:nl":"Atomium""#;
        let wd = r#""wikidata":"Q180901""#;
        // linked, known in 7 languages, no importance: about the lower quartile of such places
        assert_eq!(place("7.7e-5", names, wd), 0.4);
        assert_eq!(place("7.7e-5", names, r#""wikipedia":"nl:Atomium""#), 0.4);
        assert_eq!(place("7.7e-5", r#","name:en":"A","name:fr":"A","name:nl":"A","name:de-CH":"A""#, wd), 0.3);
        // an importance of its own is kept
        assert_eq!(place("0.2", names, wd), 0.2);
        // no link (a café called Atomium in many scripts), or few names (a Stolperstein)
        assert_eq!(place("7.7e-5", names, r#""website":"x""#), 7.7e-5);
        assert_eq!(place("7.7e-5", r#","name:en":"A","name:fr":"A","name:prefix":"A","name:etymology":"A""#, wd), 7.7e-5);
    }

    #[test]
    fn names_in_other_scripts_get_a_latin_spelling() {
        let line = r#"{"type":"Place","content":[{"object_type":"W","object_id":1,"osm_key":"highway","osm_value":"residential","categories":[],"address_type":"street","name":{"name":"Ερμού"},"address":{"city":"Αθήνα","city:en":"Athens","other":["Πλάκα"]},"postcode":"105 63","country_code":"gr","centroid":[23.7,37.9]}]}"#;
        let Item::Place(p) = &parse_line(line, &cfg()).unwrap()[0] else { panic!() };
        assert_eq!(p.names["latn"], "ermou");
        assert_eq!(p.parts[3].as_ref().unwrap()["latn"], "athina");
        assert!(p.context.contains(&"plaka".to_string()));
        // the one in the dump first; none where a name has it already
        let place = |cc: &str, names: &str| {
            let line = format!(
                r#"{{"type":"Place","content":[{{"osm_key":"place","osm_value":"town","categories":[],"name":{names},"country_code":"{cc}","centroid":[20.4,44.8]}}]}}"#
            );
            let Item::Place(p) = parse_line(&line, &cfg()).unwrap().remove(0) else { panic!() };
            p.names
        };
        assert_eq!(place("rs", r#"{"name":"Врање","name:sr-Latn":"Vranje"}"#)["latn"], "Vranje");
        assert!(!place("bg", r#"{"name":"Варна","name:en":"Varna"}"#).contains_key("latn"));
        assert!(!place("de", r#"{"name":"Köln"}"#).contains_key("latn"));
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
