//! Whatever people type into OSM must not stop the build.

use super::*;

const KEYS: [&str; 40] = [
    "access",
    "addr:housenumber",
    "admin_level",
    "aeroway",
    "amenity",
    "area:aeroway",
    "boundary",
    "building",
    "building:levels",
    "building:part",
    "capital",
    "covered",
    "cuisine",
    "ele",
    "height",
    "highway",
    "historic",
    "iata",
    "landuse",
    "layer",
    "leisure",
    "man_made",
    "min_height",
    "name",
    "name:en",
    "name:zh",
    "natural",
    "network",
    "operator",
    "place",
    "population",
    "protect_class",
    "protection_title",
    "railway",
    "ref",
    "route",
    "service",
    "tourism",
    "waterway",
    "wikidata",
];

const VALUES: [&str; 28] = [
    "",
    " ",
    "yes",
    "no",
    "-",
    ",",
    ".",
    "E",
    ";",
    "-∞",
    "NaN",
    "1E999999999999999999999",
    "-1e308",
    "99999999999999999999999999999999",
    "-9223372036854775808",
    "1,,,2,",
    "٣,٥ م",
    "𝟗𝟗",
    "ü",
    "😀",
    "\u{200b}",
    "\u{0}",
    "e\u{301}",
    "Zürich / 東京 - Αθήνα (ⴰⵏⴼⴰ",
    ")(",
    " III",
    "Q",
    "Q18446744073709551616",
];

/// Values that make the rules look at the odd ones next to them.
const KINDS: [(&str, &str); 10] = [
    ("place", "city"),
    ("place", "sea"),
    ("highway", "motorway"),
    ("building", "yes"),
    ("natural", "water"),
    ("natural", "peak"),
    ("railway", "station"),
    ("leisure", "park"),
    ("aeroway", "aerodrome"),
    ("boundary", "national_park"),
];

#[test]
fn nothing_panics() {
    let huge = Place { area: f64::INFINITY, envelope_area: f64::NAN, length: -1.0, ..square(1.0) };
    let both = Place { shape: Shape::Way { line: true, polygon: true }, ..square(1.0) };
    let places = [point(5.0, 52.0), a_line(), triangle(), square(0.0), huge, both];
    let mut count = 0;
    for value in VALUES {
        let all = tags(&KEYS.map(|key| (key, value)));
        for place in &places {
            count += process_member(place, &all, std::slice::from_ref(&all)).len();
            for (kind_key, kind) in KINDS {
                let pairs = KEYS.map(|key| (key, if key == kind_key { kind } else { value }));
                let road = tags(&[("type", "route"), ("route", "road"), ("network", value), ("ref", value)]);
                let border = tags(&[("type", "boundary"), ("boundary", "disputed"), ("admin_level", value)]);
                count += process_member(place, &tags(&pairs), &[road, border]).len();
            }
        }
    }
    assert!(count > 1000);
}

#[test]
fn attributes_are_sorted_and_never_empty() {
    let pairs = [("place", "city"), ("name", "A"), ("name:de", ""), ("capital", ""), ("population", "5")];
    let features = process(&point(1.0, 1.0), &pairs);
    let keys: Vec<&str> = features[0].attrs.iter().map(|attr| &*attr.key).collect();
    assert!(keys.is_sorted());
    assert!(!keys.contains(&"name:de") && !keys.contains(&"capital"));
}
