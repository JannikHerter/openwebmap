//! The words for a kind of place ("kino", "hastane", "apteka"), in the apps' 13 languages, and the
//! OSM tags of those places: `kinds.txt`, a line a kind, made by scripts/data/place-kinds.ts from the
//! table the apps look them up in. Without those that are a town's name too, and without short ones
//! ("bar"). Most are from iD's tagging schema: Copyright (c) iD Contributors, ISC License
//! (packages/shared/src/place-kinds.LICENSE.md).

use std::collections::BTreeMap;
use std::sync::OnceLock;

use crate::search::{TagFilter, TagKind};
use crate::text;

/// The words, as `text::norm_phrase` writes them, and each one's kinds of place: OSM tags as in
/// "amenity=cafe,shop=coffee".
pub fn words() -> &'static BTreeMap<String, String> {
    static WORDS: OnceLock<BTreeMap<String, String>> = OnceLock::new();
    WORDS.get_or_init(|| {
        let mut found: BTreeMap<String, String> = BTreeMap::new();
        for (tags, words) in include_str!("kinds.txt").lines().filter_map(|line| line.split_once('\t')) {
            for word in words.split('|') {
                // (one word can be several kinds', and two spellings one word here: "cafe", "café")
                let of_word = found.entry(text::norm_phrase(word)).or_default();
                for tag in tags.split(',') {
                    if !of_word.split(',').any(|t| t == tag) {
                        let comma = if of_word.is_empty() { "" } else { "," };
                        *of_word += &[comma, tag].concat();
                    }
                }
            }
        }
        found
    })
}

/// The tags of the kind of place that the whole query (`text::norm_phrase`) is the word for, if it is
/// one: what the server's index says (`Index::kind_of`). A pack has the words in blocks of its own, so
/// that no device loads all of them.
pub fn of(norm: &str) -> Option<String> {
    words().get(norm).cloned()
}

/// Those tags, each as key and value.
fn each(tags: &str) -> impl Iterator<Item = (&str, &str)> {
    tags.split(',').filter_map(|tag| tag.split_once('='))
}

/// Whether a place tagged so is of that kind: a building of it too ("building=school"; not every
/// building because of "harbour=yes").
pub fn is_one(tags: &str, k: &str, v: &str) -> bool {
    each(tags).any(|(key, value)| value == v && (key == k || k == "building" && v != "yes"))
}

/// The tag filters for the places of that kind, as `is_one` tells them.
pub fn filters(tags: &str) -> Vec<TagFilter> {
    let mut all: Vec<TagFilter> = Vec::new();
    for (k, v) in each(tags) {
        for k in [k, "building"] {
            let filter = TagFilter { kind: TagKind::Include, key: Some(k.into()), value: Some(v.into()) };
            if is_one(tags, k, v) && !all.contains(&filter) {
                all.push(filter);
            }
        }
    }
    all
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
        let has = |word: &str, tag: &str| of(word).unwrap().split(',').any(|t| t == tag);
        assert!(has("airport", "aeroway=aerodrome"));
        assert!(has("krankenhaus", "healthcare=hospital"));
        assert!(has("kirche", "amenity=place_of_worship"));
        // (not only the bus station, whose alias it is in the schema)
        for word in ["stazione", "estación", "station"] {
            assert!(has(&text::norm_phrase(word), "railway=station"), "{word}");
        }
        // several kinds, one of them with the word in two spellings: each tag once
        assert!(has("cafe", "amenity=cafe") && has("cafe", "amenity=pub"));
        for (word, tags) in words() {
            let mut each: Vec<&str> = tags.split(',').collect();
            each.sort_unstable();
            assert!(each.is_sorted_by(|a, b| a < b), "{word}: {tags}");
        }
        let school = &of("school").unwrap();
        assert!(is_one(school, "amenity", "school") && is_one(school, "building", "school"));
        assert!(!is_one(school, "highway", "school") && !is_one(school, "building", "yes"));
        for (k, v) in [("amenity", "school"), ("building", "school"), ("highway", "school"), ("building", "yes")] {
            assert_eq!(crate::search::tags_pass(&filters(school), k, v), is_one(school, k, v), "{k}={v}");
        }
        let harbour = &of("hafen").unwrap();
        for (k, v, one) in [("harbour", "yes", true), ("building", "yes", false), ("leisure", "marina", true)] {
            assert_eq!((is_one(harbour, k, v), crate::search::tags_pass(&filters(harbour), k, v)), (one, one), "{k}={v}");
        }
        // three words that are one here, each tag once
        let opera = &of("opera").unwrap();
        assert_eq!((each(opera).count(), filters(opera).len()), (4, 6), "{opera:?}");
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
