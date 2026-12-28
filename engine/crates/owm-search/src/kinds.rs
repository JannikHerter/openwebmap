//! The words for a kind of place ("kino", "hastane", "apteka"), in the apps' 13 languages:
//! `kinds.txt`, one a line, made by scripts/data/place-kinds.ts from the table the apps look them
//! up in. Without those that are a town's name too, and without short ones ("bar"). Most are from
//! iD's tagging schema: Copyright (c) iD Contributors, ISC License
//! (packages/shared/src/place-kinds.LICENSE.md).

use std::collections::HashSet;
use std::sync::OnceLock;

use crate::text;

/// The words, as `text::norm_phrase` writes them.
pub fn words() -> impl Iterator<Item = String> {
    include_str!("kinds.txt").lines().map(text::norm_phrase)
}

/// The whole query (`text::norm_phrase`) is the word for a kind of place: what the server's index says
/// (`Index::is_kind`). A pack has the words in blocks of its own, so that no device loads all of them.
pub fn is_kind(norm: &str) -> bool {
    static WORDS: OnceLock<HashSet<String>> = OnceLock::new();
    WORDS.get_or_init(|| words().collect()).contains(norm)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_for_kinds_of_place() {
        for word in
            ["Kino", "hastane", "Krankenhaus", "Apteka", "çeşme", "Café", "swimming pool", "مستشفى", "أطباء"]
        {
            assert!(is_kind(&text::norm_phrase(word)), "{word}");
        }
        // names of towns, the start of a word, a word and a name, nothing
        for word in ["Burg", "Strand", "bar", "kin", "kino saulgau", ""] {
            assert!(!is_kind(&text::norm_phrase(word)), "{word}");
        }
    }
}
