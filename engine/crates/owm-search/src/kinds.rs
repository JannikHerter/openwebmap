//! The words for a kind of place ("kino", "hastane", "apteka"), in the apps' 13 languages, and the
//! OSM tags of those places: `kinds.txt`, a line a kind, made by scripts/data/place-kinds.ts from the
//! table the apps look them up in. Without those that are a town's name too, and without short ones
//! ("bar"). Most are from iD's tagging schema: Copyright (c) iD Contributors, ISC License
//! (packages/shared/src/place-kinds.LICENSE.md).

use std::collections::HashMap;
use std::sync::OnceLock;

use crate::search::{TagFilter, TagKind};
use crate::text;

/// The OSM tags (key, value) of a kind of place.
pub type Tags = Vec<(&'static str, &'static str)>;

/// The kind of place that the whole query (`text::norm_phrase`) is the word for, if it is one.
pub fn of(norm: &str) -> Option<&'static Tags> {
    static WORDS: OnceLock<HashMap<String, Tags>> = OnceLock::new();
    let words = WORDS.get_or_init(|| {
        let mut found: HashMap<String, Tags> = HashMap::new();
        for (tags, words) in include_str!("kinds.txt").lines().filter_map(|line| line.split_once('\t')) {
            for word in words.split('|') {
                // (one word can be several kinds', and two spellings one word here: "cafe", "café")
                let of_word = found.entry(text::norm_phrase(word)).or_default();
                of_word.extend(tags.split(',').filter_map(|tag| tag.split_once('=')));
            }
        }
        for tags in found.values_mut() {
            tags.sort_unstable();
            tags.dedup();
        }
        found
    });
    words.get(norm)
}

/// Whether a place tagged so is of that kind: a building of it too ("building=school"; not every
/// building because of "harbour=yes").
pub fn is_one(tags: &Tags, k: &str, v: &str) -> bool {
    tags.iter().any(|&(key, value)| value == v && (key == k || k == "building" && v != "yes"))
}

/// The tag filters for the places of that kind, as `is_one` tells them.
pub fn filters(tags: &Tags) -> Vec<TagFilter> {
    let buildings = tags.iter().filter(|(_, v)| *v != "yes").map(|&(_, v)| ("building", v));
    let mut all: Tags = tags.iter().copied().chain(buildings).collect();
    all.sort_unstable();
    all.dedup();
    let filter = |(k, v): (&str, &str)| TagFilter {
        kind: TagKind::Include,
        key: Some(k.to_string()),
        value: Some(v.to_string()),
    };
    all.into_iter().map(filter).collect()
}

/// Something every town has, where the next one is as good as a well-known one: a shop, a doctor, a town
/// hall, a hotel. Not a sight, a theatre, a university or an airport.
pub fn everyday(k: &str, v: &str) -> bool {
    match k {
        "shop" | "craft" | "office" | "healthcare" | "emergency" => true,
        "amenity" | "building" => !matches!(
            v,
            "arts_centre"
                | "casino"
                | "castle"
                | "cathedral"
                | "chapel"
                | "church"
                | "cinema"
                | "college"
                | "library"
                | "marketplace"
                | "monastery"
                | "mosque"
                | "place_of_worship"
                | "planetarium"
                | "stadium"
                | "synagogue"
                | "theatre"
                | "tower"
                | "train_station"
                | "transportation"
                | "university"
        ),
        "tourism" => matches!(
            v,
            "apartment" | "camp_site" | "caravan_site" | "chalet" | "guest_house" | "hostel" | "hotel" | "motel"
        ),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_for_kinds_of_place() {
        for word in [
            "Kino",
            "hastane",
            "Krankenhaus",
            "Apteka",
            "çeşme",
            "Café",
            "swimming pool",
            "مستشفى",
            "أطباء",
            "Kirche",
            "church",
        ] {
            assert!(of(&text::norm_phrase(word)).is_some(), "{word}");
        }
        // short ones and names of towns only if the ranking is to know them
        for word in ["Burg", "Strand", "zoo", "Kapelle", "Hafen"] {
            assert!(of(&text::norm_phrase(word)).is_some(), "{word}");
        }
        // names of towns, the start of a word, a word and a name, nothing
        for word in ["Porto", "Berg", "Kirchen", "bar", "kin", "kino saulgau", ""] {
            assert!(of(&text::norm_phrase(word)).is_none(), "{word}");
        }
    }

    #[test]
    fn their_tags() {
        assert!(of("airport").unwrap().contains(&("aeroway", "aerodrome")));
        assert!(of("krankenhaus").unwrap().contains(&("healthcare", "hospital")));
        assert!(of("kirche").unwrap().contains(&("amenity", "place_of_worship")));
        // (not only the bus station, whose alias it is in the schema)
        for word in ["stazione", "estación", "station"] {
            assert!(of(&text::norm_phrase(word)).unwrap().contains(&("railway", "station")), "{word}");
        }
        let school = of("school").unwrap();
        assert!(is_one(school, "amenity", "school") && is_one(school, "building", "school"));
        assert!(!is_one(school, "highway", "school") && !is_one(school, "building", "yes"));
        for (k, v) in [("amenity", "school"), ("building", "school"), ("highway", "school"), ("building", "yes")] {
            assert_eq!(crate::search::tags_pass(&filters(school), k, v), is_one(school, k, v), "{k}={v}");
        }
        let harbour = of("hafen").unwrap();
        for (k, v, one) in [("harbour", "yes", true), ("building", "yes", false), ("leisure", "marina", true)] {
            assert_eq!((is_one(harbour, k, v), crate::search::tags_pass(&filters(harbour), k, v)), (one, one), "{k}={v}");
        }
        // three words that are one here, each tag once
        let opera = of("opera").unwrap();
        assert_eq!((opera.len(), filters(opera).len()), (4, 6), "{opera:?}");
    }

    #[test]
    fn everyday_places_and_sights() {
        for (k, v) in [("shop", "bakery"), ("amenity", "hospital"), ("building", "civic"), ("tourism", "hotel")] {
            assert!(everyday(k, v), "{k}={v}");
        }
        for (k, v) in [("tourism", "museum"), ("historic", "castle"), ("building", "church"), ("aeroway", "aerodrome")] {
            assert!(!everyday(k, v), "{k}={v}");
        }
    }
}
