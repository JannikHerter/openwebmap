//! The words for a kind of place ("kino", "hastane", "apteka"), in the apps' 13 languages, and the
//! OSM tags of those places: `kinds.txt`, a line a kind, made by scripts/data/place-kinds.ts from the
//! table the apps look them up in. Without those that are a town's name too, and without short ones
//! ("bar"). Most are from iD's tagging schema: Copyright (c) iD Contributors, ISC License
//! (packages/shared/src/place-kinds.LICENSE.md).

use std::collections::HashMap;
use std::sync::OnceLock;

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
        found
    });
    words.get(norm)
}

/// Whether a place tagged so is of that kind: a building of it too ("building=school").
pub fn is_one(tags: &Tags, k: &str, v: &str) -> bool {
    tags.iter().any(|&(key, value)| value == v && (key == k || k == "building"))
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
        // names of towns, the start of a word, a word and a name, nothing
        for word in ["Burg", "Strand", "Kirchen", "bar", "kin", "kino saulgau", ""] {
            assert!(of(&text::norm_phrase(word)).is_none(), "{word}");
        }
    }

    #[test]
    fn their_tags() {
        assert!(of("airport").unwrap().contains(&("aeroway", "aerodrome")));
        assert!(of("krankenhaus").unwrap().contains(&("healthcare", "hospital")));
        assert!(of("kirche").unwrap().contains(&("amenity", "place_of_worship")));
        let school = of("school").unwrap();
        assert!(is_one(school, "amenity", "school") && is_one(school, "building", "school"));
        assert!(!is_one(school, "highway", "school") && !is_one(school, "building", "yes"));
    }
}
