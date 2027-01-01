//! Text normalization and tokenization, shared by the index builder and the query parser so
//! both sides see exactly the same terms.
//!
//! - lower case, diacritics removed (NFKD), ß → ss
//! - German digraphs like Lucene's GermanNormalizationFilter (which Photon uses): "Koeln" and
//!   "Köln" both become "koln", "Muenchen" and "München" both "munchen"
//! - words are split at everything that isn't a letter or digit; a word written with inner
//!   punctuation ("Saint-Denis", "St.-Johann") is also indexed joined ("saintdenis")
//! - CJK ideographs, kana and hangul become one token per character (no spaces in those
//!   scripts), so the planet can be indexed without a dictionary-based segmenter

use crate::unicode::{is_combining_mark, parts};

/// Longest prefix that gets its own index term. Longer words still match exactly and by any
/// prefix up to this length.
pub const MAX_PREFIX: usize = 20;

/// Latin, Greek and Cyrillic letters: the scripts whose diacritics are dropped ("é" = "e").
/// In other scripts combining marks are letters' vowels or tones (Devanagari दिल्ली, Thai,
/// the voicing mark of Japanese ガ) and must stay.
fn strips_marks(c: char) -> bool {
    matches!(c as u32, 0x0041..=0x024F | 0x0370..=0x03FF | 0x0400..=0x052F | 0x1E00..=0x1FFF | 0x2C60..=0x2C7F | 0xA720..=0xA7FF)
}

/// Lower case, without diacritics of Latin/Greek/Cyrillic letters, ß → ss, German digraphs
/// folded. Keeps all other characters (CJK and Hangul as they are, not decomposed).
pub fn fold(s: &str) -> String {
    german_digraphs(&fold_letters(s))
}

/// Before interpreting "ae", "oe" and "ue" as German spelling variants.
pub(crate) fn fold_letters(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut strip = false;
    for orig in s.chars() {
        if orig.is_ascii() {
            // nothing to decompose (most of the text)
            strip = strips_marks(orig);
            out.push(orig.to_ascii_lowercase());
            continue;
        }
        if is_cjk(orig) {
            out.push(orig);
            strip = false;
            continue;
        }
        for &c in parts(orig).unwrap_or(&[orig]) {
            if is_combining_mark(c) {
                if !strip {
                    out.push(c);
                }
                continue;
            }
            strip = strips_marks(c);
            match c {
                'ß' | 'ẞ' => out.push_str("ss"),
                'ø' | 'Ø' => out.push('o'),
                'æ' | 'Æ' => out.push_str("ae"),
                'œ' | 'Œ' => out.push_str("oe"),
                'đ' | 'Đ' => out.push('d'),
                'ł' | 'Ł' => out.push('l'),
                'ı' => out.push('i'),
                'ð' | 'Ð' => out.push('d'),
                'þ' | 'Þ' => out.push_str("th"),
                'ħ' | 'Ħ' => out.push('h'),
                'ŋ' | 'Ŋ' => out.push('n'),
                'ŧ' | 'Ŧ' => out.push('t'),
                // Greek's sigma at the end of a word, Ukrainian's second г
                'ς' => out.push('σ'),
                'ґ' | 'Ґ' => out.push('г'),
                // Catalan's "Paral·lel"
                '·' => {}
                _ => {
                    for l in c.to_lowercase() {
                        out.push(l);
                    }
                }
            }
        }
    }
    out
}

/// Lucene's GermanNormalizationFilter state machine, applied after diacritics folding:
/// "ae", "oe", "ue" lose the "e" unless the vowel before belongs to a diphthong ("au", "eu").
pub(crate) fn german_digraphs(s: &str) -> String {
    #[derive(PartialEq)]
    enum St {
        N,
        V,
        U,
    }
    let mut out = String::with_capacity(s.len());
    let mut st = St::N;
    for c in s.chars() {
        match c {
            'a' | 'o' => {
                st = St::U;
                out.push(c);
            }
            'u' => {
                st = if st == St::N { St::U } else { St::V };
                out.push(c);
            }
            'e' => {
                if st != St::U {
                    out.push(c);
                }
                st = St::V;
            }
            'i' | 'q' | 'y' => {
                st = St::V;
                out.push(c);
            }
            _ => {
                st = St::N;
                out.push(c);
            }
        }
    }
    out
}

/// Scripts written without spaces between words that we index one character per token:
/// Hangul (jamo and syllables), kana, CJK ideographs incl. extensions A–H and compatibility.
pub(crate) fn is_cjk(c: char) -> bool {
    c >= '\u{1100}'
        && matches!(c as u32,
        0x1100..=0x11FF | 0x3040..=0x30FF | 0x3130..=0x318F | 0x31F0..=0x31FF | 0x3400..=0x4DBF
        | 0x4E00..=0x9FFF | 0xA960..=0xA97F | 0xAC00..=0xD7AF | 0xD7B0..=0xD7FF | 0xF900..=0xFAFF
        | 0x20000..=0x2FA1F | 0x30000..=0x323AF)
}

/// Words of a text that has already been folded. Inner punctuation (one of `-'’.`, between two
/// alphanumerics) splits the word, and the joined form is added after its parts when
/// `joined` is set.
pub fn words_folded(s: &str, joined: bool) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut parts: Vec<String> = Vec::new();
    let flush = |cur: &mut String, parts: &mut Vec<String>, out: &mut Vec<String>| {
        if !cur.is_empty() {
            parts.push(std::mem::take(cur));
        }
        if parts.len() > 1 && joined {
            let j: String = parts.concat();
            out.append(parts);
            out.push(j);
        } else {
            out.append(parts);
        }
    };
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if is_cjk(c) {
            flush(&mut cur, &mut parts, &mut out);
            out.push(c.to_string());
        } else if c.is_alphanumeric() || is_combining_mark(c) {
            cur.push(c);
        } else {
            let inner = matches!(c, '-' | '\'' | '’' | '.' | '/')
                && !cur.is_empty()
                && chars.clone().next().is_some_and(char::is_alphanumeric);
            if inner {
                parts.push(std::mem::take(&mut cur));
            } else {
                flush(&mut cur, &mut parts, &mut out);
            }
        }
    }
    flush(&mut cur, &mut parts, &mut out);
    out
}

/// Words of a raw text (folds first).
pub fn words(s: &str) -> Vec<String> {
    words_folded(&fold(s), true)
}

/// Edge n-grams of a word: its prefixes of 1..=MAX_PREFIX characters (the word itself
/// included when it is short enough).
pub fn prefixes(word: &str, out: &mut Vec<String>) {
    let mut end = 0;
    for (n, c) in word.chars().enumerate() {
        if n >= MAX_PREFIX {
            break;
        }
        end += c.len_utf8();
        out.push(word[..end].to_string());
    }
}

/// The term used to look up a (possibly partial) query word in an n-gram field: words longer
/// than MAX_PREFIX are cut, the rest of the match is checked when rescoring.
pub fn prefix_term(word: &str) -> &str {
    match word.char_indices().nth(MAX_PREFIX) {
        Some((i, _)) => &word[..i],
        None => word,
    }
}

/// House numbers compare without spaces and case, and their letters in any script: "12 a" =
/// "12A" = "12А" (Cyrillic).
pub fn norm_housenumber(s: &str) -> String {
    let lower: String = s.chars().filter(|c| !c.is_whitespace()).flat_map(char::to_lowercase).collect();
    if lower.is_ascii() { lower } else { crate::translit::latin(&lower, "").unwrap_or(lower) }
}

/// Postcodes compare without spaces and dashes: "1012 AB" = "1012ab".
pub fn norm_postcode(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// Folded text with words separated by single spaces (for whole-string comparisons).
pub fn norm_phrase(s: &str) -> String {
    words_folded(&fold(s), false).join(" ")
}

/// Where a text has a part. The standard library's search is made for long texts, and takes 3 kB in the
/// search module.
pub(crate) fn find(text: &str, part: &str) -> Option<usize> {
    if part.is_empty() {
        return Some(0);
    }
    text.as_bytes().windows(part.len()).position(|w| w == part.as_bytes())
}

/// Levenshtein distance (with adjacent transpositions) of `a` and `b`, or of `a` and the
/// closest prefix of `b` when `prefix` is set; None if above `max`.
pub fn edit_distance(a: &str, b: &str, max: usize, prefix: bool) -> Option<usize> {
    if !prefix && a.chars().count().abs_diff(b.chars().count()) > max {
        return None;
    }
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    // (three rows in turn: this runs for thousands of words)
    let mut rows: Vec<usize> = (0..=b.len()).cycle().take(3 * (b.len() + 1)).collect();
    let (mut prev2, rest) = rows.split_at_mut(b.len() + 1);
    let (mut prev, mut cur) = rest.split_at_mut(b.len() + 1);
    for i in 1..=a.len() {
        cur[0] = i;
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            cur[j] = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                cur[j] = cur[j].min(prev2[j - 2] + 1);
            }
        }
        if cur.iter().min().copied().unwrap_or(0) > max {
            return None;
        }
        (prev2, prev, cur) = (prev, cur, prev2);
    }
    let d = if prefix { prev.iter().copied().min().unwrap_or(0) } else { prev[b.len()] };
    (d <= max).then_some(d)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_part_is_found_as_the_standard_library_does() {
        for text in ["", " ", "aab", " a b a ", "ü - ö - ", "– - é"] {
            for part in ["", " ", "a", "ab", "aab", " a ", " - ", "é", "longer than all of them"] {
                assert_eq!(find(text, part), text.find(part), "{part:?} in {text:?}");
            }
        }
    }

    #[test]
    fn folds_diacritics_and_german_spellings() {
        assert_eq!(fold("Köln"), "koln");
        assert_eq!(fold("Koeln"), "koln");
        assert_eq!(fold("München"), "munchen");
        assert_eq!(fold("Muenchen"), "munchen");
        assert_eq!(fold("Straße"), "strasse");
        assert_eq!(fold("Bauer"), "bauer");
        assert_eq!(fold("Brüssel"), "brussel");
        assert_eq!(fold("Liège"), "liege");
        assert_eq!(fold("Zürich"), fold("Zuerich"));
    }

    #[test]
    fn keeps_marks_of_other_scripts() {
        // Devanagari vowel signs and virama, Thai vowels, Japanese voicing marks stay
        assert_eq!(fold("दिल्ली"), "दिल्ली");
        // the virama is a mark inside the word, not a word break
        assert_eq!(words("नई दिल्ली"), vec!["नई", "दिल्ली"]);
        assert_eq!(fold("กรุงเทพ"), "กรุงเทพ");
        assert_eq!(fold("ガス"), "ガス");
        assert_ne!(fold("ガス"), fold("カス"));
        // Hangul syllables are not split into jamo, and are one token each
        assert_eq!(fold("서울"), "서울");
        assert_eq!(words("서울역"), vec!["서", "울", "역"]);
        // CJK extension B is CJK too
        assert_eq!(words("𠀋𠀍"), vec!["𠀋", "𠀍"]);
        // Greek and Cyrillic lose their accents like Latin
        assert_eq!(fold("Αθήνα"), "αθηνα");
        assert_eq!(fold("Йошкар"), fold("Иошкар"));
        // a separate combining accent after a Latin letter goes too
        assert_eq!(fold("Cafe\u{301}"), "cafe");
    }

    #[test]
    fn splits_words_and_joins_inner_punctuation() {
        assert_eq!(words("Saint-Denis"), vec!["saint", "denis", "saintdenis"]);
        assert_eq!(words("Hauptstr. 5, Köln"), vec!["hauptstr", "5", "koln"]);
        assert_eq!(words("St.-Johann"), vec!["st", "johann"]);
        assert_eq!(words("Sankt-Johann"), vec!["sankt", "johann", "sanktjohann"]);
        assert_eq!(words("'s-Hertogenbosch"), vec!["s", "hertogenbosch", "shertogenbosch"]);
        assert_eq!(words("1012 AB"), vec!["1012", "ab"]);
        assert_eq!(words("東京駅"), vec!["東", "京", "駅"]);
        assert!(words("  ,; ").is_empty());
    }

    #[test]
    fn makes_prefixes() {
        let mut v = Vec::new();
        prefixes("köln", &mut v);
        assert_eq!(v, vec!["k", "kö", "köl", "köln"]);
        let long = "a".repeat(30);
        v.clear();
        prefixes(&long, &mut v);
        assert_eq!(v.len(), MAX_PREFIX);
        assert_eq!(prefix_term(&long).len(), MAX_PREFIX);
    }

    #[test]
    fn edit_distances() {
        assert_eq!(edit_distance("echternah", "echternach", 2, false), Some(1));
        assert_eq!(edit_distance("ehcternach", "echternach", 1, false), Some(1));
        assert_eq!(edit_distance("amsterdm", "amsterdam", 1, false), Some(1));
        assert_eq!(edit_distance("amstedr", "amsterdam", 1, true), Some(1));
        assert_eq!(edit_distance("berlin", "bern", 1, false), None);
    }

    #[test]
    fn normalizes_numbers_and_postcodes() {
        assert_eq!(norm_housenumber("12 A"), "12a");
        assert_eq!(norm_postcode("1012 AB"), "1012ab");
        // like Lucene's GermanNormalizationFilter (Photon), "ue" loses its "e" in every language
        assert_eq!(norm_phrase("Rue de la Loi - Wetstraat"), "ru de la loi wetstraat");
    }
}

/// The Android app's port (core/offline/search/Text.kt) must fold and split exactly like this:
/// both check themselves against testdata/text-vectors.json. `GEOCODER_WRITE_VECTORS=1`
/// rewrites the file from this implementation after a change here.
#[cfg(test)]
mod vectors {
    use super::*;

    const INPUTS: &[&str] = &[
        "Köln",
        "Koeln",
        "München",
        "Muenchen",
        "Straße",
        "Bauer",
        "Brüssel",
        "Liège",
        "Zürich",
        "Zuerich",
        "दिल्ली",
        "नई दिल्ली",
        "กรุงเทพ",
        "ガス",
        "カス",
        "서울",
        "서울역",
        "𠀋𠀍",
        "Αθήνα",
        "Йошкар",
        "Иошкар",
        "Cafe\u{301}",
        "Saint-Denis",
        "Hauptstr. 5, Köln",
        "St.-Johann",
        "Sankt-Johann",
        "'s-Hertogenbosch",
        "1012 AB",
        "東京駅",
        "  ,; ",
        "Rue de la Loi - Wetstraat",
        "Ærøskøbing",
        "Œuvre",
        "Đakovo",
        "Łódź",
        "İstanbul",
        "½ Mond",
        "Café Krone",
        "Bäckerei Müller",
        "Metzgerei Schäfer & Söhne",
        "Hauptstraße 12a",
        "Am Weiher 3/1",
        "Straße des 17. Juni",
        "D'Artagnan",
        "l'Isle-Adam",
        "Groß-Gerau",
        "Sankt Peter-Ording",
        "Aue",
        "Queue",
        "Haus Eule",
        "Bayreuth",
        "Ruesselsheim",
        "ÆØÅ",
        "ﬁ ligature",
        "Ⅻ",
        "x²",
        "Mühlstraße 1 ½",
        "A–B",
        "St. Georgen im Schwarzwald",
        "72525 Münsingen",
        "ǅemal",
        "Þingvellir",
        "Seyðisfjörður",
        "Ħal Qormi",
        "Αθήνας ΑΘΗΝΑΣ",
        "Ґонти",
        "Avinguda del Paral·lel",
        "47А",
        "бл. 62",
        "12Β",
        "Μπότσαρη Αϋτή Εύβοια Ευζώνων",
        "Његошева",
        "Хрещатик",
        "თბილისი",
        "ß",
        "ẞ",
        "Ijsselmeer",
        "IJsselmeer",
        "Hôtel-Dieu",
        "naïve café",
        "ООО «Ромашка»",
        "19ა",
        "შოთა რუსთაველის ქუჩა",
        "Երևան",
        "ԵՐԵՎԱՆ",
        "Եղեգնաձոր",
        "Ոսկեվազ",
        "Թումանյան փողոց 2Ա",
        "3Ե",
        "10-2Ո",
        "Օվկիանոս և ով",
    ];

    fn vectors() -> serde_json::Value {
        serde_json::Value::Array(
            INPUTS
                .iter()
                .map(|s| {
                    serde_json::json!({
                        "in": s,
                        "fold": fold(s),
                        "words": words(s),
                        "query_words": words_folded(&fold(s), false),
                        "phrase": norm_phrase(s),
                        "housenumber": norm_housenumber(s),
                        "postcode": norm_postcode(s),
                        "latin": crate::translit::latin(s, ""),
                    })
                })
                .collect(),
        )
    }

    #[test]
    fn match_the_shared_vectors() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/testdata/text-vectors.json");
        let mine = vectors();
        if std::env::var_os("GEOCODER_WRITE_VECTORS").is_some() {
            std::fs::write(path, serde_json::to_string_pretty(&mine).unwrap() + "\n").unwrap();
        }
        let file: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(file, mine, "text-vectors.json is out of date: GEOCODER_WRITE_VECTORS=1");
    }
}
