//! The words for a kind of place ("kino", "hastane", "apteka"), in the apps' 13 languages, and the
//! OSM tags of those places: `kinds.txt`, a line a kind, made by scripts/data/place-kinds.ts from the
//! table the apps look them up in. Without those that are a town's name too, and without short ones
//! ("bar"). Most are from iD's tagging schema: Copyright (c) iD Contributors, ISC License
//! (packages/shared/src/place-kinds.LICENSE.md).

use std::collections::BTreeMap;
use std::sync::OnceLock;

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

/// Whether a place tagged so is of that kind: a building of it too ("building=school").
pub fn is_one(tags: &str, k: &str, v: &str) -> bool {
    let mut tags = tags.split(',').filter_map(|tag| tag.split_once('='));
    tags.any(|(key, value)| value == v && (key == k || k == "building"))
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
        let has = |word: &str, tag: &str| of(word).unwrap().split(',').any(|t| t == tag);
        assert!(has("airport", "aeroway=aerodrome"));
        assert!(has("krankenhaus", "healthcare=hospital"));
        assert!(has("kirche", "amenity=place_of_worship"));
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
    }
}
