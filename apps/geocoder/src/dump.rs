//! Reading Photon/Nominatim JSON dumps (the files `photon import -import-file` reads), one JSON
//! object per line: a header, `CountryInfo` lines and `Place` lines. Mirrors what Photon 1.3
//! keeps from each place (NominatimPlaceDocument, NameMap, PhotonDoc.addAddresses).

use std::borrow::Cow;
use std::collections::{BTreeMap, HashSet};
use std::fmt;

use serde::de::{self, DeserializeSeed, IgnoredAny, MapAccess, SeqAccess, Visitor, value};
use serde::{Deserialize, Deserializer};
use serde_json::Value;

use crate::{countries, text, translit};

// The dump's JSON as it is read: texts are borrowed from the line, and what the index doesn't
// use (most of an address: the city's name in a hundred languages) is skipped without a copy.
// A line has ~2 KB and Europe 161 million of them, so this is where the build's time goes.

#[derive(Deserialize)]
struct PlaceLine<'a> {
    #[serde(borrow)]
    content: OneOrMany<PlaceJson<'a>>,
}

#[derive(Deserialize)]
struct CountryLine<'a> {
    #[serde(borrow)]
    content: Vec<CountryJson<'a>>,
}

/// A list, or a single object in its place.
struct OneOrMany<T>(Vec<T>);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for OneOrMany<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V<T>(std::marker::PhantomData<T>);
        impl<'de, T: Deserialize<'de>> Visitor<'de> for V<T> {
            type Value = OneOrMany<T>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("an object or a list of objects")
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<Self::Value, A::Error> {
                let mut out = Vec::with_capacity(1);
                while let Some(v) = a.next_element()? {
                    out.push(v);
                }
                Ok(OneOrMany(out))
            }
            fn visit_map<A: MapAccess<'de>>(self, a: A) -> Result<Self::Value, A::Error> {
                Ok(OneOrMany(vec![T::deserialize(value::MapAccessDeserializer::new(a))?]))
            }
        }
        d.deserialize_any(V(std::marker::PhantomData))
    }
}

#[derive(Deserialize)]
struct PlaceJson<'a> {
    #[serde(borrow)]
    object_type: Option<Text<'a>>,
    object_id: Option<u64>,
    #[serde(borrow)]
    osm_key: Option<Text<'a>>,
    #[serde(borrow)]
    osm_value: Option<Text<'a>>,
    #[serde(borrow)]
    categories: Option<Vec<Text<'a>>>,
    #[serde(borrow)]
    address_type: Option<Text<'a>>,
    rank_address: Option<u32>,
    importance: Option<f64>,
    #[serde(borrow)]
    name: Option<Texts<'a>>,
    #[serde(borrow)]
    housenumber: Option<Text<'a>>,
    #[serde(borrow)]
    address: Option<AddressJson<'a>>,
    #[serde(borrow)]
    postcode: Option<Text<'a>>,
    #[serde(borrow)]
    country_code: Option<Text<'a>>,
    centroid: Option<[f64; 2]>,
    bbox: Option<[f64; 4]>,
    #[serde(borrow)]
    extra: Option<Extra<'a>>,
    /// only in our own records (engine/tools/owm-places): a house along a line, see `on_line`
    #[serde(default)]
    on_line: bool,
    /// only in our own records: another address of the same place, see `Place::second`
    #[serde(default)]
    second: bool,
    #[allow(dead_code)]
    geometry: Option<IgnoredAny>,
}

#[derive(Deserialize)]
struct CountryJson<'a> {
    #[serde(borrow)]
    country_code: Text<'a>,
    #[serde(borrow)]
    name: Texts<'a>,
}

/// A text, borrowed from the line unless it has escapes. (serde deserializes a `Cow` inside an
/// option, list or map as an owned one.)
struct Text<'a>(Cow<'a, str>);

impl std::ops::Deref for Text<'_> {
    type Target = str;
    fn deref(&self) -> &str {
        &self.0
    }
}

impl<'de: 'a, 'a> Deserialize<'de> for Text<'a> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Text<'de>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a string")
            }
            fn visit_borrowed_str<E: de::Error>(self, s: &'de str) -> Result<Self::Value, E> {
                Ok(Text(Cow::Borrowed(s)))
            }
            fn visit_str<E: de::Error>(self, s: &str) -> Result<Self::Value, E> {
                Ok(Text(Cow::Owned(s.to_string())))
            }
        }
        d.deserialize_str(V)
    }
}

/// An object of texts (names by their OSM key).
#[derive(Default)]
struct Texts<'a>(Vec<(Cow<'a, str>, Cow<'a, str>)>);

impl Texts<'_> {
    /// (a repeated key: the last counts)
    fn get(&self, key: &str) -> Option<&str> {
        self.0.iter().rev().find(|(k, _)| k == key).map(|(_, v)| &**v)
    }
}

impl<'de: 'a, 'a> Deserialize<'de> for Texts<'a> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Texts<'de>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("an object of strings")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Self::Value, A::Error> {
                let mut out = Vec::new();
                while let Some((k, v)) = a.next_entry::<Text, Text>()? {
                    out.push((k.0, v.0));
                }
                Ok(Texts(out))
            }
        }
        d.deserialize_map(V)
    }
}

/// The entries of an address that the index can use (see `convert`), a list as one entry per
/// text.
struct AddressJson<'a>(Vec<(Cow<'a, str>, Cow<'a, str>)>);

/// Whether an address key is used at all; which languages are is up to `convert`.
fn is_address_key(key: &str) -> bool {
    let base = key.split_once(':').map_or(key, |(b, _)| b);
    base == "postcode" || part_index(base).is_some() || is_context_key(base)
}

impl<'de: 'a, 'a> Deserialize<'de> for AddressJson<'a> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        /// one text or a list of them, under the key
        struct Values<'de, 'v>(Cow<'de, str>, &'v mut Vec<(Cow<'de, str>, Cow<'de, str>)>);
        impl<'de> Visitor<'de> for V {
            type Value = AddressJson<'de>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("an object of strings and lists of strings")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Self::Value, A::Error> {
                let mut out = Vec::with_capacity(16);
                while let Some(k) = a.next_key::<Text>()? {
                    if is_address_key(&k.0) {
                        a.next_value_seed(Values(k.0, &mut out))?;
                    } else {
                        a.next_value::<IgnoredAny>()?;
                    }
                }
                Ok(AddressJson(out))
            }
        }
        impl<'de> DeserializeSeed<'de> for Values<'de, '_> {
            type Value = ();
            fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
                d.deserialize_any(self)
            }
        }
        impl<'de> Visitor<'de> for Values<'de, '_> {
            type Value = ();
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a string or a list of strings")
            }
            fn visit_borrowed_str<E: de::Error>(self, s: &'de str) -> Result<(), E> {
                self.1.push((self.0, Cow::Borrowed(s)));
                Ok(())
            }
            fn visit_str<E: de::Error>(self, s: &str) -> Result<(), E> {
                self.1.push((self.0, Cow::Owned(s.to_string())));
                Ok(())
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<(), A::Error> {
                while let Some(v) = a.next_element::<Text>()? {
                    self.1.push((self.0.clone(), v.0));
                }
                Ok(())
            }
        }
        d.deserialize_map(V)
    }
}

/// The other tags of a place: almost always texts.
struct Extra<'a>(Vec<(Cow<'a, str>, ExtraValue<'a>)>);

enum ExtraValue<'a> {
    Text(Cow<'a, str>),
    Other(Value),
}

impl Extra<'_> {
    /// the text of a tag
    fn text(&self, key: &str) -> Option<&str> {
        match &self.0.iter().rev().find(|(k, _)| k == key)?.1 {
            ExtraValue::Text(s) => Some(s),
            ExtraValue::Other(_) => None,
        }
    }
}

impl<'de: 'a, 'a> Deserialize<'de> for Extra<'a> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Extra<'de>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("an object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Self::Value, A::Error> {
                let mut out = Vec::new();
                while let Some(k) = a.next_key::<Text>()? {
                    out.push((k.0, a.next_value()?));
                }
                Ok(Extra(out))
            }
        }
        d.deserialize_map(V)
    }
}

impl<'de: 'a, 'a> Deserialize<'de> for ExtraValue<'a> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = ExtraValue<'de>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a value")
            }
            fn visit_borrowed_str<E: de::Error>(self, s: &'de str) -> Result<Self::Value, E> {
                Ok(ExtraValue::Text(Cow::Borrowed(s)))
            }
            fn visit_str<E: de::Error>(self, s: &str) -> Result<Self::Value, E> {
                Ok(ExtraValue::Text(Cow::Owned(s.to_string())))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(ExtraValue::Other(Value::Null))
            }
            fn visit_bool<E: de::Error>(self, v: bool) -> Result<Self::Value, E> {
                Ok(ExtraValue::Other(v.into()))
            }
            fn visit_i64<E: de::Error>(self, v: i64) -> Result<Self::Value, E> {
                Ok(ExtraValue::Other(v.into()))
            }
            fn visit_u64<E: de::Error>(self, v: u64) -> Result<Self::Value, E> {
                Ok(ExtraValue::Other(v.into()))
            }
            fn visit_f64<E: de::Error>(self, v: f64) -> Result<Self::Value, E> {
                Ok(ExtraValue::Other(v.into()))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, a: A) -> Result<Self::Value, A::Error> {
                Value::deserialize(value::SeqAccessDeserializer::new(a)).map(ExtraValue::Other)
            }
            fn visit_map<A: MapAccess<'de>>(self, a: A) -> Result<Self::Value, A::Error> {
                Value::deserialize(value::MapAccessDeserializer::new(a)).map(ExtraValue::Other)
            }
        }
        d.deserialize_any(V)
    }
}

pub use owm_search::model::Names;

#[derive(Debug, Default, Clone)]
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
    /// a house that OSM has only as a number on a line: `osm` is the line, and all its houses have it
    pub on_line: bool,
    /// another address of the place in the records before it, "Staré Brno 274" of "Kopečná 274/36": the search finds the place
    /// with it, and shows a named one with the first
    pub second: bool,
    /// street, locality, district, city, county, state (index = PARTS)
    pub parts: [Option<Names>; 6],
    /// further address names ("other", municipality, village …): searchable, not shown
    pub context: Vec<String>,
    /// those of them that may name an area: a municipality typed counts in the ranking too ([`areas`])
    pub areas: Vec<String>,
    /// a boundary's `admin_level`
    pub level: Option<u8>,
    pub postcode: Option<String>,
    /// lower case
    pub country: String,
    pub lon: f64,
    pub lat: f64,
    /// Photon's extent order: [min lon, max lat, max lon, min lat]
    pub extent: Option<[f64; 4]>,
    pub extra: BTreeMap<String, String>,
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
    /// more languages for the names of towns, villages, regions, countries and well-known
    /// places ("Kopenhaga", "Viyana"): what people look up in another country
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
fn make_names<'a>(src: &Texts, languages: impl Iterator<Item = &'a String>) -> Names {
    let mut names = Names::new();
    let mut set = |field: &str, keys: &[&str]| {
        for k in keys {
            if let Some(v) = src.get(k) {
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

/// Adds a place's `short_name` ("KaDeWe") and `official_name` ("Freistaat Bayern") as names of
/// their own kind, `short` and `official`: it is found by them, but never shown with them
/// (`search::localized`). Photon's dumps have these tags in `extra`, not beside the names. Each
/// is a `;` list of all values, also in the given languages, without what is another name of the
/// place already (or an airport's code, which has rules of its own).
fn add_short_and_official(names: &mut Names, src: Option<&Texts>, extra: &Extra, languages: &[&String]) {
    // (nothing to show it by)
    if names.is_empty() {
        return;
    }
    for (field, tag) in [("short", "short_name"), ("official", "official_name")] {
        let text = |key: &str| extra.text(key).or_else(|| src?.get(key));
        let translated = languages.iter().filter_map(|l| text(&format!("{tag}:{l}")));
        let mut values = text(tag).into_iter().chain(translated).flat_map(|v| v.split(';')).peekable();
        // (most places have neither)
        if values.peek().is_none() {
            continue;
        }
        let mut seen: HashSet<String> =
            names.values().flat_map(|n| n.split(';')).map(text::norm_phrase).collect();
        seen.insert(String::new());
        let new: Vec<&str> = values.map(str::trim).filter(|v| seen.insert(text::norm_phrase(v))).collect();
        if !new.is_empty() {
            names.insert(field.into(), new.join(";"));
        }
    }
}

/// Adds the Latin spelling of a name in Greek, Cyrillic, Georgian or Armenian letters, as `latn`: a name
/// to find the place by (never shown: no language of its own, `search::localized`).
fn add_latin(names: &mut Names, own: Option<&str>, cc: &str) {
    let Some(latin) = names.get("default").and_then(|n| translit::latin(n, cc)) else { return };
    let latin = own.map(str::to_string).unwrap_or(latin);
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

/// The records of a line of the dump are one object's. A building with three numbers has them all in one place; if they
/// are apart, it is a line of house numbers (`addr:interpolation`). Our own records say so. In Photon's dumps a line with
/// a single house can't be told from a building, so that house keeps the line's id.
fn on_line(records: &[PlaceJson]) -> bool {
    records.iter().any(|r| r.on_line)
        || records.iter().all(|r| r.housenumber.is_some()) && records.iter().any(|r| r.centroid != records[0].centroid)
}

pub fn parse_line(line: &str, cfg: &Config) -> Result<Vec<Item>, serde_json::Error> {
    match line_type(line) {
        "Place" => {
            let l: PlaceLine = serde_json::from_str(line)?;
            let on_line = on_line(&l.content.0);
            Ok(l.content
                .0
                .into_iter()
                .map(|d| Item::Place(Box::new(Place { on_line, ..convert(d, cfg) })))
                .collect())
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
fn name_languages(names: &Texts) -> usize {
    names
        .0
        .iter()
        .filter(|(k, _)| {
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

/// The names of an address's context that may be areas its locality, district and city don't say: the
/// municipality "Seraing" of a house whose city is its village Ougrée. (A county or state may be
/// called like the municipality: Antwerpen.) There are regions' codes ("BE-WAL") and other streets'
/// names among them too (`translations_of_another_street`): the build keeps a municipality's.
fn areas(others: &[String], parts: &[Names; 6]) -> Vec<String> {
    let said: HashSet<String> =
        parts[1..4].iter().flat_map(|p| p.values()).map(|n| text::norm_phrase(n)).collect();
    let mut out: Vec<String> = others
        .iter()
        .filter(|n| n.chars().any(char::is_alphabetic) && !said.contains(&text::norm_phrase(n)))
        .cloned()
        .collect();
    out.sort_unstable();
    out.dedup();
    out
}

/// What a building is when it is more than a building: its `historic` or `healthcare` tag, or
/// `tourism=attraction`. Nominatim counts these and `building` as equal "fallback" main tags
/// (presets.lua), and the dump keeps one class per object, which is often the building's: of
/// the German dump of 2026-12-13, 2,300 castles and 2,100 attractions, the Brandenburg Gate
/// among them (`building=gate`, `tourism=attraction` in the dump of a week before). A lookup of
/// sights (osm_tag=historic:castle) then misses them. `historic=building` and `=heritage` say
/// that the building is old, not what it is, as in venues.rs; `yes` is no class in Nominatim.
fn class_beside_building(extra: &Extra) -> Option<(&'static str, String)> {
    let tag = |k: &str| extra.text(k).map(str::trim).filter(|v| !v.is_empty());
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
    let linked =
        d.extra.as_ref().is_some_and(|x| ["wikidata", "wikipedia"].iter().any(|k| x.text(k).is_some()));
    let languages = d.name.as_ref().map(name_languages).unwrap_or(0);
    let importance = d.importance.filter(|i| i.is_finite()).unwrap_or(0.0).max(0.0);
    let kind = object_kind(d.address_type.as_deref(), d.rank_address);
    let country = d.country_code.map(|c| c.to_lowercase()).unwrap_or_default();
    let own = countries::languages(&country);
    // (a village that belongs to a town is a "district", as are the quarters of a city, which stay out)
    let settlement = d.osm_key.as_ref().is_some_and(|k| k.0 == "place")
        && d.osm_value.as_ref().is_some_and(|v| matches!(&*v.0, "city" | "town" | "village"));
    let known = importance >= KNOWN_IMPORTANCE
        || settlement
        || matches!(kind, "city" | "county" | "state" | "country");
    let more: &[String] = if known { &cfg.place_languages } else { &[] };
    let mut p = Place {
        second: d.second,
        osm: match (&d.object_type, d.object_id) {
            (Some(t), Some(id)) => format!("{}{id}", t.0),
            _ => String::new(),
        },
        key: d.osm_key.map_or_else(|| "place".into(), |s| s.0.into_owned()),
        value: d.osm_value.map_or_else(|| "yes".into(), |s| s.0.into_owned()),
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
        let mut entries = addr.0;
        entries.sort_unstable();
        for (key, value) in entries {
            let value = value.trim();
            if value.is_empty() {
                continue;
            }
            if key == "postcode" {
                p.postcode.get_or_insert_with(|| value.to_string());
                continue;
            }
            let (base, lang) = match key.split_once(':') {
                Some((b, l)) => (b, Some(l)),
                None => (&*key, None),
            };
            if let Some(i) = part_index(base) {
                if i == 0 && lang.is_some() {
                    street_names.push(value.to_string());
                }
                match lang {
                    None => {
                        if parts[i].contains_key("default") {
                            p.context.push(value.to_string());
                        } else {
                            parts[i].insert("default".into(), value.to_string());
                        }
                    }
                    Some(l) if cfg.languages.iter().chain(own).any(|x| x == l) => {
                        parts[i].entry(l.to_string()).or_insert_with(|| value.to_string());
                    }
                    _ => {}
                }
            } else if is_context_key(base) {
                if key == "other" {
                    other.push(value.to_string());
                }
                // ContextMap.addNameFromPrefix: default and configured languages only
                if lang.is_none_or(|l| cfg.languages.iter().chain(own).any(|x| x == l)) {
                    p.context.push(value.to_string());
                    if base == "other" {
                        p.areas.push(value.to_string());
                    }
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
        for names in &mut parts {
            add_latin(names, None, &p.country);
        }
        // (not kept where the build wouldn't know a municipality)
        p.areas = match countries::municipality(&p.country) {
            Some(_) => areas(&p.areas, &parts),
            None => Vec::new(),
        };
        for (i, names) in parts.into_iter().enumerate() {
            if !names.is_empty() {
                p.parts[i] = Some(names);
            }
        }
        p.context.sort();
        p.context.dedup();
    }
    if let Some(extra) = d.extra {
        if p.osm.starts_with('R') && matches!(p.key.as_str(), "boundary" | "place") {
            p.level = extra.text("admin_level").and_then(|l| l.trim().parse().ok());
        }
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
        let aerodrome_tag = extra.text("aeroway") == Some("aerodrome");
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
                if let Some(c) = extra.text(k) {
                    let c = c.trim();
                    if (3..=4).contains(&c.len()) && c.chars().all(|ch| ch.is_ascii_alphanumeric()) {
                        p.names.insert(k.to_string(), c.to_ascii_uppercase());
                    }
                }
            }
        }
        let languages: Vec<&String> = cfg.languages.iter().chain(own).collect();
        add_short_and_official(&mut p.names, d.name.as_ref(), &extra, &languages);
        let facility = crate::facilities::id(&p.osm, &p.key, &p.value).is_some();
        for (k, v) in extra.0 {
            if cfg.extra_tags.contains(&*k) || (facility && crate::facilities::access_tag(&k)) {
                let s = match v {
                    ExtraValue::Text(s) => s.into_owned(),
                    ExtraValue::Other(Value::Null) => continue,
                    ExtraValue::Other(v) => v.to_string(),
                };
                p.extra.insert(k.into_owned(), s);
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
    fn short_and_official_names() {
        let names = |name: &str, key: &str, extra: &str| {
            let line = format!(
                r#"{{"type":"Place","content":[{{"object_type":"W","object_id":1,"osm_key":"{key}","osm_value":"aerodrome","name":{{{name}}},"country_code":"it","centroid":[1,1],"extra":{{{extra}}}}}]}}"#
            );
            let Item::Place(p) = parse_line(&line, &cfg()).unwrap().remove(0) else { panic!() };
            (p.names.get("short").cloned(), p.names.get("official").cloned())
        };
        let some = |s: &str| Some(s.to_string());
        // Photon's dumps have them beside the other tags
        let kdw = r#""name":"Kaufhaus des Westens""#;
        assert_eq!(names(kdw, "shop", r#""short_name":"KaDeWe""#), (some("KaDeWe"), None));
        // … beside the names they count as well
        let both = r#""name":"Bayern","short_name":"BY","official_name":"Freistaat Bayern""#;
        assert_eq!(names(both, "place", ""), (some("BY"), some("Freistaat Bayern")));
        // lists and languages (the index's, the country's others), each name once and none the place has
        let extra = r#""short_name":"A; b;","short_name:fr":"B","short_name:sl":"C","short_name:hsb":"D","official_name":"kaufhaus des westens""#;
        assert_eq!(names(kdw, "shop", extra), (some("A;b;C"), None));
        // no names to be shown by: no name
        assert_eq!(names("", "shop", r#""short_name":"KaDeWe""#), (None, None));
        // an airport's code stays only that
        let codes = r#""iata":"FCO","short_name":"FCO""#;
        assert_eq!(names(r#""name":"Fiumicino""#, "aeroway", codes), (None, None));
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
    fn the_areas_an_address_names_besides_its_parts() {
        let areas = |cc: &str, address: &str| {
            let line = format!(
                r#"{{"type":"Place","content":[{{"object_type":"N","object_id":1,"osm_key":"building","osm_value":"yes","categories":[],"address_type":"house","housenumber":"84","address":{{{address}}},"country_code":"{cc}","centroid":[5.6,50.4]}}]}}"#
            );
            let Item::Place(p) = parse_line(&line, &cfg()).unwrap().remove(0) else { panic!("no place") };
            p.areas
        };
        // not what the city says already, nor a number
        assert_eq!(areas("be", r#""city":"Ougrée","other":["Seraing","Ougrée","5"]"#), ["Seraing"]);
        // the county may have the municipality's name
        assert_eq!(areas("be", r#""city":"Borgerhout","county":"Antwerpen","other":["Antwerpen"]"#), ["Antwerpen"]);
        // a country whose municipalities countries.json doesn't know
        assert!(areas("gr", r#""city":"Βαρνάβας","other":["Μαραθώνας"]"#).is_empty());
    }

    #[test]
    fn a_village_of_a_town_keeps_its_names_in_more_languages() {
        let polish = |key: &str, value: &str, kind: &str| {
            let line = format!(
                r#"{{"type":"Place","content":[{{"object_type":"N","object_id":1,"osm_key":"{key}","osm_value":"{value}","categories":[],"address_type":"{kind}","name":{{"name":"Harzé","name:pl":"Harze"}},"country_code":"be","centroid":[5.6,50.4]}}]}}"#
            );
            let Item::Place(p) = parse_line(&line, &cfg()).unwrap().remove(0) else { panic!("no place") };
            p.names.contains_key("pl")
        };
        assert!(polish("place", "village", "district") && polish("place", "town", "district"));
        assert!(!polish("place", "suburb", "district"));
        assert!(!polish("place", "hamlet", "locality") && !polish("shop", "bakery", "house"));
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
