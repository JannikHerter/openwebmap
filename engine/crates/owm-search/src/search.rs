//! Forward search (Photon's /api) and reverse geocoding (/reverse).
//!
//! Candidates come from a few cheap questions to the index, answered in document-id
//! order, which is importance order, and cut after k hits: all query words as name prefixes,
//! the words in name or address, the words as whole name words, each globally and within the
//! map cells around the location bias, plus street documents for queries with a house
//! number. The candidates are then scored like Photon does (text match, its reranker,
//! importance, location bias).

use std::cell::Cell;
use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet};

use crate::countries::{self, NUMBER_SUFFIXES, Rewrite, Rules, Words, is_hn_word, is_number_pair};
use crate::index::{Answer, Ask, Cells, Field, Filter, First, Index, Need, Part, Pool, Stop, Typo, Typos};
use crate::kinds;
use crate::model::{self, Doc, Info, Names};
use crate::rerank::{self, View};
use crate::sight::Sight;
use crate::sort::{keep_first, sort, sort_by};
use crate::text;
use crate::town;
use crate::translit;
use crate::weights::Weights;

/// Ordered so that ties between equal scores break the same way every time (candidate maps
/// iterate in a random order).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Target {
    Doc(u32),
    Hn(u64),
}

#[derive(Clone, Debug)]
pub struct Hit {
    pub target: Target,
    pub score: f64,
    pub lon: f64,
    pub lat: f64,
    /// score parts, for `debug=1`
    pub debug: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum TagKind {
    Include,
    Exclude,
    ExcludeValue,
}

/// Photon's osm_tag filter: "key", "key:value", ":value", "!key", "key:!value", "!key:value"
#[derive(Clone, Debug, PartialEq)]
pub struct TagFilter {
    pub kind: TagKind,
    pub key: Option<String>,
    pub value: Option<String>,
}

impl TagFilter {
    pub fn parse(s: &str) -> Option<TagFilter> {
        let parts: Vec<&str> = s.split(':').collect();
        let nonempty = |x: &str| if x.is_empty() { None } else { Some(x.to_string()) };
        match parts.as_slice() {
            [k, v] => {
                let (ek, ev) = (k.starts_with('!'), v.starts_with('!'));
                let key = nonempty(k.trim_start_matches('!').trim());
                let value = nonempty(v.trim_start_matches('!').trim())?;
                let kind = if key.is_some() && !ek && ev {
                    TagKind::ExcludeValue
                } else if ek || ev {
                    TagKind::Exclude
                } else {
                    TagKind::Include
                };
                Some(TagFilter { kind, key, value: Some(value) })
            }
            [k] => {
                let ex = k.starts_with('!');
                let key = nonempty(k.trim_start_matches('!'))?;
                Some(TagFilter {
                    kind: if ex { TagKind::Exclude } else { TagKind::Include },
                    key: Some(key),
                    value: None,
                })
            }
            _ => None,
        }
    }

    fn matches(&self, k: &str, v: &str) -> bool {
        let km = self.key.as_deref().is_none_or(|x| x == k);
        match self.kind {
            TagKind::ExcludeValue => km && self.value.as_deref() != Some(v),
            _ => km && self.value.as_deref().is_none_or(|x| x == v),
        }
    }
}

/// OsmTagFilter: any of the include filters, none of the exclude filters.
pub fn tags_pass(filters: &[TagFilter], k: &str, v: &str) -> bool {
    let mut has_include = false;
    let mut included = false;
    for f in filters {
        match f.kind {
            TagKind::Exclude => {
                if f.matches(k, v) {
                    return false;
                }
            }
            _ => {
                has_include = true;
                included |= f.matches(k, v);
            }
        }
    }
    !has_include || included
}

/// Our addition to Photon's API, for "pizza near me" or "café with a terrace":
/// `osm_extra=cuisine:pizza,italian` passes places whose extra tag (an OSM `;` list) has one of
/// the values; `|` separates alternatives (`diet:vegan:yes,only|cuisine:vegan`). The key is
/// everything before the last `:` (`diet:vegan`). Several `osm_extra` parameters all apply.
/// Only the extra tags the index was built with can be asked for.
#[derive(Clone, Debug, PartialEq)]
pub struct ExtraFilter(pub Vec<(String, Vec<String>)>);

impl ExtraFilter {
    pub fn parse(s: &str) -> Option<ExtraFilter> {
        let mut alternatives = Vec::new();
        for alt in s.split('|') {
            let (key, values) = alt.rsplit_once(':')?;
            let key = key.trim();
            let values: Vec<String> =
                values.split(',').map(|v| v.trim().to_lowercase()).filter(|v| !v.is_empty()).collect();
            if key.is_empty() || values.is_empty() {
                return None;
            }
            alternatives.push((key.to_string(), values));
        }
        Some(ExtraFilter(alternatives))
    }

    pub fn passes(&self, extra: &std::collections::BTreeMap<String, String>) -> bool {
        self.0.iter().any(|(key, values)| {
            extra
                .get(key)
                .is_some_and(|v| v.split(';').any(|part| values.contains(&part.trim().to_lowercase())))
        })
    }
}

/// Whether the document passes every extra-tag filter (reads its stored details only if asked).
pub fn extras_pass(e: &dyn Index, id: u32, filters: &[ExtraFilter]) -> Answer<bool> {
    if filters.is_empty() {
        return Ok(true);
    }
    Ok(e.info(id)?.is_some_and(|info| filters.iter().all(|f| f.passes(&info.x))))
}

pub struct SearchParams {
    pub q: String,
    pub bias: Option<(f64, f64)>,
    pub zoom: i32,
    pub scale: f64,
    pub limit: usize,
    pub lang: String,
    pub tags: Vec<TagFilter>,
    /// min lon, min lat, max lon, max lat
    pub bbox: Option<[f64; 4]>,
    pub countries: Vec<String>,
    pub layers: Vec<String>,
    pub dedupe: bool,
    pub debug: bool,
}

impl Default for SearchParams {
    fn default() -> Self {
        SearchParams {
            q: String::new(),
            bias: None,
            zoom: 12,
            scale: 0.4,
            limit: 15,
            lang: "default".into(),
            tags: Vec::new(),
            bbox: None,
            countries: Vec::new(),
            layers: Vec::new(),
            dedupe: true,
            debug: false,
        }
    }
}

pub fn dist_km(lon1: f64, lat1: f64, lon2: f64, lat2: f64) -> f64 {
    let (p1, p2) = (lat1.to_radians(), lat2.to_radians());
    let dlat = (lat2 - lat1).to_radians() / 2.0;
    let dlon = (lon2 - lon1).to_radians() / 2.0;
    let a = dlat.sin().powi(2) + p1.cos() * p2.cos() * dlon.sin().powi(2);
    2.0 * 6371.0 * a.sqrt().atan2((1.0 - a).sqrt())
}

/// Photon's location bias (OpenSearchResult.adjustScoreByLocationBias).
pub struct Bias {
    lon: f64,
    lat: f64,
    radius: f64,
    neg_decay: f64,
    weight: f64,
}

impl Bias {
    fn new(lon: f64, lat: f64, zoom: i32, scale: f64) -> Bias {
        let radius = 2.2f64.powi(18 - zoom) * 0.1;
        let decay = (radius * (zoom - 3) as f64).max(8.0);
        Bias { lon, lat, radius, neg_decay: 0.5f64.ln() / decay, weight: 1.0 - scale }
    }

    fn score(&self, lon: f64, lat: f64) -> f64 {
        let d = dist_km(self.lon, self.lat, lon, lat);
        if d < self.radius {
            (1.0 - 0.1 * d / self.radius) * self.weight
        } else {
            0.9 * ((d - self.radius) * self.neg_decay).exp() * self.weight
        }
    }
}

pub fn localized<'a>(names: &'a Names, lang: &str, precedence: bool) -> Option<&'a String> {
    if let Some(n) = names.get(lang) {
        return Some(n);
    }
    if let Some(n) = names.get("default") {
        return Some(n);
    }
    if precedence {
        for k in ["housename", "int", "loc", "reg", "alt", "old"] {
            if let Some(n) = names.get(k) {
                return Some(n);
            }
        }
    }
    None
}

/// 0 up to `from`, 1 from `from + over` on, linear between.
fn ramp(x: f64, from: f64, over: f64) -> f64 {
    ((x - from) / over).clamp(0.0, 1.0)
}

/// Street words that German writes apart after a place's adjective ("Rastatter Straße",
/// "Berliner Platz", "Frankfurter Allee"), folded.
const STREET_WORDS: [&str; 11] = [
    "strasse",
    "weg",
    "platz",
    "allee",
    "ring",
    "damm",
    "gasse",
    "ufer",
    "chaussee",
    "landstrasse",
    "heerstrasse",
];

/// The query with each street name typed as one word ("rastatterstrasse") written apart
/// ("rastatter strasse"), and for each such word the phrases of which one must be in a name
/// padded with spaces, or None if it has no such word. A complete word is whole words
/// (" rastatter strasse "; abbreviated " rastatter str " or " rastatter strasse "), the word
/// being typed a prefix (" rastatter str"). Such a word is a stem of at least four letters
/// ending in "-er" followed by a street word. The word still being typed (the last one, with
/// `last_partial`) may end in the start of one: its abbreviation ("str", "landstr") or at least four
/// letters ("berlinerplat"). A
/// complete word must end in the whole street word, or in its abbreviation when `abbreviated`
/// (nothing matched well near the map as typed): "daimlerstr 6" is "Daimlerstraße 6", not
/// "Gottlieb-Daimler-Straße 6", and "amsterdam" no "amster dam". At most MAX_QUERY_WORDS words.
#[allow(clippy::type_complexity)]
fn split_street_words(
    query: &Words,
    last_partial: bool,
    abbreviated: bool,
) -> Option<(Words, Vec<Vec<String>>)> {
    let words = &query.words;
    // "strasse" written "str"
    let abbr = |rest: &str| STREET_WORDS.iter().any(|s| s.strip_suffix("asse") == Some(rest));
    let split_one = |w: &str, typing: bool| -> Option<(String, String)> {
        let chars: Vec<char> = w.chars().collect();
        // the longest street word first: "bremerheerstrasse" is "bremer" + "heerstrasse"
        (4..=chars.len().saturating_sub(3)).find_map(|i| {
            let (stem, rest): (String, String) = (chars[..i].iter().collect(), chars[i..].iter().collect());
            let street = STREET_WORDS.contains(&rest.as_str())
                || (typing
                    && (abbr(&rest)
                        || (rest.len() >= 4 && STREET_WORDS.iter().any(|s| s.starts_with(rest.as_str())))))
                || (abbreviated && abbr(&rest));
            (stem.ends_with("er") && stem.chars().all(char::is_alphabetic) && street).then_some((stem, rest))
        })
    };
    let mut out = Words::default();
    let mut phrases = Vec::new();
    for (i, w) in words.iter().enumerate() {
        let room = out.words.len() + (words.len() - i) < MAX_QUERY_WORDS;
        let typing = last_partial && i + 1 == words.len();
        match split_one(w, typing).filter(|_| room) {
            Some((stem, rest)) => {
                phrases.push(if typing {
                    vec![format!(" {stem} {rest}")]
                } else if abbr(&rest) {
                    vec![format!(" {stem} {rest} "), format!(" {stem} {rest}asse ")]
                } else {
                    vec![format!(" {stem} {rest} ")]
                });
                out.push(stem, query.seps[i], None);
                out.push(rest, ' ', None);
            }
            None => out.push_from(query, i),
        }
    }
    (!phrases.is_empty()).then_some((out, phrases))
}

/// The house number word `next` can end a range of numbers that starts with `w` ("8a" "8c",
/// "12" "14a", "5a" "c"), one with letters: two numbers without are read like "15-17" above.
fn hn_range_end(w: &str, next: &str) -> bool {
    let letters = |s: &str| s.chars().any(char::is_alphabetic);
    let digits = next.chars().take_while(char::is_ascii_digit).count();
    let number = is_hn_word(next) && (1..=3).contains(&digits) && (letters(w) || letters(next));
    let letter = letters(w) && next.chars().count() == 1 && letters(next);
    number || letter
}

/// A word that can be added to a house number with a dash: letters, then maybe digits ("zw", "h58",
/// "gb35"). One letter alone is read above ("117-A", "5a-c").
fn is_addition(w: &str) -> bool {
    let letters = w.chars().take_while(|c| c.is_ascii_alphabetic()).count();
    letters > 0 && (2..=5).contains(&w.len()) && w[letters..].bytes().all(|b| b.is_ascii_digit())
}

/// A house number read with an addition ("13-zw").
fn has_addition(hn: &str) -> bool {
    hn.split_once('-').is_some_and(|(_, next)| is_addition(next))
}

/// A normalized house number as its number and letters ("8a": (8, "a")), if it is one.
fn hn_number(s: &str) -> Option<(u32, &str)> {
    let digits = s.chars().take_while(char::is_ascii_digit).count();
    let (n, letters) = s.split_at(digits);
    if !(1..=5).contains(&digits) || !letters.chars().all(char::is_alphabetic) {
        return None;
    }
    Some((n.parse().ok()?, letters))
}

/// Whether the house number `range` (normalized: "8a-8c", "12-16", "5a-c") is a range of numbers
/// that covers the house number `want` (normalized, one number). It covers its ends and what lies
/// between: the letters ("8a-8c": 8b, and the house at 8) and the numbers, of the ends' side
/// of the street when both are numbers of one side ("12-16": 14, not 13, which is across the
/// street). More than 20 numbers are a block, not one house's address. "30/31" and "12/14" are one
/// house on two plots, as Poland writes it, and cover both. ("12/3" and "14/1" are a flat and a second
/// house at that number; a flat "3/4" is next to number 4.)
fn hn_range_covers(range: &str, want: &str) -> bool {
    if let Some((a, b)) = range.split_once('/') {
        let (Some((lo, "")), Some((hi, ""))) = (hn_number(a), hn_number(b)) else { return false };
        return (lo + 1..=lo + 2).contains(&hi) && (want == a || want == b);
    }
    let Some((a, b)) = range.split_once('-') else { return false };
    let (Some(lo), Some(want)) = (hn_number(a), hn_number(want)) else { return false };
    // "5a-c": the end is another letter of the same number
    let hi = if !lo.1.is_empty() && b.chars().count() == 1 && b.chars().all(char::is_alphabetic) {
        Some((lo.0, b))
    } else {
        hn_number(b)
    };
    let Some(hi) = hi else { return false };
    if hi <= lo || hi.0 - lo.0 > 20 {
        return false;
    }
    let one_side = lo.1.is_empty() && hi.1.is_empty() && lo.0 % 2 == hi.0 % 2;
    if one_side && want.0 % 2 != lo.0 % 2 {
        return false;
    }
    // a number without letters is the house at that number ("8" in "8a-8c")
    if want.1.is_empty() { lo.0 <= want.0 && want.0 <= hi.0 } else { lo <= want && want <= hi }
}

/// The house number `want` as one of a house's two numbers ("1234/12": conscription and street
/// number, `countries::two_numbers`): the street number is the better match.
fn hn_one_of_two(hn: &str, want: &str) -> Option<u8> {
    let (first, second) = hn.split_once('/')?;
    if second == want { Some(0) } else { (first == want).then_some(1) }
}

/// The readings of a rewrite whose "35/5" is one house's number: none of 35 or 5 alone, nor of
/// the 3 in "3 Maja 35/5".
fn whole_readings(q: &Words, rules: &Rules) -> Vec<(usize, String, Vec<String>)> {
    let mut r = hn_readings(q, rules);
    r.retain(|(i, hn, _)| !is_number_pair(q, *i) && is_number_pair(q, i + 1) && hn.contains(['/', '-']));
    r
}

/// Ways to read a query with house numbers: (index of the house number word, its
/// normalized form, the other words). `rules`: the postcodes and house numbers of the index's
/// countries.
fn hn_readings(q: &Words, rules: &Rules) -> Vec<(usize, String, Vec<String>)> {
    let words = &q.words;
    let numbers = q.number_words();
    let mut out = Vec::new();
    if words.len() < 2 {
        return out;
    }
    let postcodes = rules.postcodes(q);
    let in_postcode = |i: usize| postcodes.iter().any(|&(at, n)| (at..at + n).contains(&i));
    // "110 00" and "SW1A 2AA" have words that look like house numbers. They are none when
    // another word is one (a postcode in one word, "10115", may be: "Rue du 9 mai 1944").
    let part_of_postcode = |i: usize| postcodes.iter().any(|&(at, n)| n > 1 && (at..at + n).contains(&i));
    let streets = rules.street_numbers(q);
    let other_number = (0..words.len()).any(|i| is_hn_word(&numbers[i]) && !in_postcode(i) && !streets[i]);
    // readings of "18/2" and "15-17" don't count towards the limit below: "Straße 7 12 13059
    // Berlin" still reads 12 as the number of "Straße 7"; nor do those without the
    // postcode-looking words: "Allée de la Jeunesse Sacrifiée 1940-1945 22A" and "Rue du 9 mai
    // 1944 50B, 5880 Hesperange" still read the number after the name's
    let mut uncounted = 0;
    for (i, w) in numbers.iter().enumerate() {
        // (a street's own number, "1974. Sokak 22": read as a house number it finds every street
        // with a 22 in its name)
        if !is_hn_word(w) || streets[i] || (other_number && part_of_postcode(i)) {
            continue;
        }
        let digits = w.chars().all(|c| c.is_ascii_digit());
        let next = numbers.get(i + 1).filter(|_| !part_of_postcode(i + 1) || !other_number);
        let mut variants = Vec::new();
        // "бл. 62": the block is part of the number
        if i > 0 && rules.is_block(&words[i - 1]) {
            variants.push((format!("{}.{w}", words[i - 1]), vec![i - 1, i]));
        }
        // "12 a" (both readings: in "69 's-Gravenzande" the "s" belongs to the place)
        if let Some(next) = next {
            if next.chars().count() == 1 && next.chars().all(|c| c.is_alphabetic()) && digits {
                // Latvia's "49 k-2", a block of number 49
                if let Some(block) = numbers.get(i + 2).filter(|b| q.seps[i + 2] == '-' && is_hn_word(b)) {
                    variants.push((format!("{w}{next}-{block}"), vec![i, i + 1, i + 2]));
                }
                variants.push((format!("{w}{next}"), vec![i, i + 1]));
                // Hungary's "84/B", Portugal's "117-A"
                if q.seps[i + 1] != ' ' {
                    variants.push((format!("{w}/{next}"), vec![i, i + 1]));
                    variants.push((format!("{w}-{next}"), vec![i, i + 1]));
                }
            } else if digits && NUMBER_SUFFIXES.contains(&next.as_str()) {
                variants.push((format!("{w}{next}"), vec![i, i + 1]));
            }
        }
        // "18/2", "15-17": the query's words split at the slash or dash, OSM writes the number
        // in one ("14/1" is a usual number in Baden-Württemberg)
        if let Some(next) = next {
            if (1..=3).contains(&next.len()) && next.chars().all(|c| c.is_ascii_digit()) && digits {
                variants.push((format!("{w}/{next}"), vec![i, i + 1]));
                variants.push((format!("{w}-{next}"), vec![i, i + 1]));
            } else {
                // Estonia's "19h/5"
                if q.seps[i + 1] == '/' && is_hn_word(next) {
                    variants.push((format!("{w}/{next}"), vec![i, i + 1]));
                }
                // ranges with letters: "8A-8C", "12-14a", "5a-c"
                if hn_range_end(w, next) {
                    variants.push((format!("{w}-{next}"), vec![i, i + 1]));
                }
            }
            // the Netherlands' additions: "13-ZW", "5a-H58", "580-GB35"
            if q.seps[i + 1] == '-' && is_addition(next) {
                variants.push((format!("{w}-{next}"), vec![i, i + 1]));
            }
            // "12/3": number 12, flat 3, where no house has the number "12/3"
            if q.seps[i + 1] == '/' && is_hn_word(next) {
                let more = (i + 2..words.len()).take_while(|&j| q.seps[j] == '/').count();
                variants.push((w.clone(), (i..i + 2 + more).collect()));
            }
        }
        variants.push((w.clone(), vec![i]));
        for (hn, skip) in variants {
            let is_joined = skip.len() > 1 && hn.contains(['/', '-', '.']) || (hn == *w && skip.len() > 1);
            let without = |drop: &dyn Fn(usize) -> bool| -> Vec<String> {
                let kept = words.iter().enumerate().filter(|(j, _)| !skip.contains(j) && !drop(*j));
                kept.map(|(_, w)| w.clone()).collect()
            };
            let rest = without(&|_| false);
            if rest.iter().all(|w| w.chars().all(|c| c.is_ascii_digit())) {
                continue;
            }
            // the same without postcode-looking words ("Damrak 1, 1012 LG Amsterdam"): a
            // street's own postcode is often another one of the street
            let no_pc = without(&in_postcode);
            let pc = no_pc.len() != rest.len() && !no_pc.is_empty();
            out.push((skip[0], hn.clone(), rest));
            if pc {
                out.push((skip[0], hn, no_pc));
                uncounted += 1;
            }
            if is_joined {
                uncounted += 1;
            }
        }
        if out.len() - uncounted >= 4 {
            break;
        }
    }
    out
}

/// Per candidate: which queries found it.
#[derive(Default, Clone, Copy)]
struct Found {
    /// best query that found it: 3 all words as whole name words, 2 as name prefixes (a street
    /// with house numbers: the other words), 1 in name or address, 0 only as a street with
    /// house numbers
    rank: u8,
    hn: bool,
    /// a street found only without the word after the number's dash ("Hauptstraße 5-Köln", in Bonn): it fits only
    /// if it has a house "5-Köln"
    joined: bool,
    /// A whole name and its exact town, in other words (`sights`).
    sight: bool,
}

/// Goes on where something still has to be loaded, so that one pass asks for everything it can.
#[derive(Default)]
pub(crate) struct Missing(Cell<bool>);

impl Missing {
    /// The answer, or None if it isn't there yet.
    pub(crate) fn now<T>(&self, answer: Answer<T>) -> Answer<Option<T>> {
        match answer {
            Ok(t) => Ok(Some(t)),
            Err(Stop::Miss) => {
                self.0.set(true);
                Ok(None)
            }
            Err(stop) => Err(stop),
        }
    }

    fn any(&self) -> bool {
        self.0.get()
    }

    /// `Stop::Miss` if anything was missing.
    pub(crate) fn check(&self) -> Answer<()> {
        if self.any() { Err(Stop::Miss) } else { Ok(()) }
    }
}

struct Ctx<'a> {
    e: &'a dyn Index,
    query: &'a Words,
    /// other ways to write some of the words ("bd": "boulevard"), in a query's second search
    same: Vec<(String, Vec<String>)>,
    /// `Rewrite.whole`
    whole: bool,
    last_partial: bool,
    /// words at the end still being typed: the last one, or both halves of a last word
    /// written apart; they count as prefixes in the final text score
    typing: usize,
    /// the words written apart must be next to each other in the name, in this order
    /// ("rastatter strasse"; "Hermann-Müller-Würtz-Straße" is no "müller strasse")
    phrases: Vec<Vec<String>>,
    filter: Filter,
    cells: Vec<Cells>,
    has_bias: bool,
    /// the country at the map's centre
    home: Option<&'a str>,
}

impl Ctx<'_> {
    fn need<'b>(&'b self, word: &'b str, part: Part) -> Need<'b> {
        Need { word, part, same: others(&self.same, word) }
    }

    fn needs<'b>(&'b self, words: &'b [String], part: Part) -> Vec<Need<'b>> {
        words.iter().map(|w| self.need(w, part)).collect()
    }

    /// The documents that have all these words.
    fn ask<'b>(&'b self, words: Vec<Need<'b>>) -> Ask<'b> {
        Ask { words, one_in_name: false, streets: false, filter: &self.filter, country: None, cells: None }
    }

    /// What the streets asked for their houses are limited to: whoever wants houses only
    /// (`layer=house`) needs their streets as candidates. `finish` leaves these out.
    fn street_filter(&self) -> Filter {
        let mut filter = self.filter.clone();
        if filter.layers.iter().any(|l| l == "house") {
            filter.layers.clear();
        }
        filter
    }
}

/// The other ways to write a word.
pub(crate) fn others<'a>(same: &'a [(String, Vec<String>)], w: &str) -> &'a [String] {
    same.iter().find(|(x, _)| x == w).map(|(_, o)| o.as_slice()).unwrap_or(&[])
}

/// Photon's (OpenSearch's) fuzziness "AUTO": 0 edits up to 2 characters, 1 up to 5, else 2.
/// (2 edits from 7 characters on instead of 6: much cheaper on a large term dictionary)
fn auto_distance(w: &str) -> u8 {
    match w.chars().count() {
        0..=2 => 0,
        3..=6 => 1,
        _ => 2,
    }
}

/// The readings, those with an addition ("5-köln") last and marked: what only they find is `Found::joined`.
fn joined_last(readings: &[(usize, String, Vec<String>)]) -> impl Iterator<Item = (bool, &(usize, String, Vec<String>))> {
    [false, true].into_iter().flat_map(move |joined| {
        readings.iter().filter(move |(_, hn, _)| has_addition(hn) == joined).map(move |r| (joined, r))
    })
}

fn add(found: &mut HashMap<u32, Found>, ids: Vec<u32>, rank: u8, hn: bool) {
    for id in ids {
        let f = found.entry(id).or_default();
        f.rank = f.rank.max(rank);
        f.hn |= hn;
    }
}

/// Cell levels for local candidates: the finest whose 3×3 block covers the bias radius, and
/// the next coarser one.
fn local_levels(lat: f64, zoom: i32) -> Vec<u32> {
    let radius = 2.2f64.powi(18 - zoom) * 0.1;
    let size = |z: u32| 40075.0 * lat.to_radians().cos() / (1u64 << z) as f64;
    let mut levels: Vec<u32> = model::CELL_LEVELS.to_vec();
    levels.reverse();
    // a 3×3 block reaches at least one cell beyond the point's own: half the radius is enough
    let fine = levels.iter().copied().find(|z| size(*z) >= radius * 0.5).unwrap_or(model::CELL_LEVELS[0]);
    let mut out = vec![fine];
    if let Some(coarser) = model::CELL_LEVELS.iter().rev().copied().find(|z| *z < fine) {
        out.push(coarser);
    }
    // and every finer level, whatever the zoom: the nearest "Bahnhofstraße 12" of many, and
    // no gap between the point's surroundings and the wide area
    for z in [14, 12, 10] {
        if z > fine {
            out.push(z);
        }
    }
    out
}

/// Wider cell blocks (level, radius in cells) tried in turn for a common name until
/// `Weights::near_wanted` matches near the location bias were found: ~±15, ±40, ±60, ±110,
/// ±300 km at 51°.
const WIDER_CELLS: [(u32, u32); 5] = [(12, 2), (10, 1), (10, 2), (10, 4), (7, 1)];

/// The candidates of a query (its words in `ctx`): which of the cheap questions found each.
struct Gather<'a> {
    ctx: &'a Ctx<'a>,
    bias: Option<(f64, f64)>,
    found: HashMap<u32, Found>,
    missing: Missing,
}

impl Gather<'_> {
    /// The answers of one question: the most important ones anywhere, in the map's country and
    /// around the map. Whether the first ones were all.
    fn run(&mut self, ask: Ask, rank: u8, kg: usize, kl: usize) -> Answer<bool> {
        let (ctx, e, hn) = (self.ctx, self.ctx.e, ask.streets);
        if e.out_of_time() {
            return Ok(true);
        }
        if let Some(global) = self.missing.now(e.first_k(&ask, kg))? {
            // that was all of them, the cells can't add any
            add(&mut self.found, global.ids, rank, hn);
            if global.all {
                return Ok(true);
            }
        }
        // the most important ones of the country the map shows: those of all others can't
        // crowd them out, however many countries the index has
        if ctx.home.is_some() {
            let home = Ask { country: ctx.home, ..ask.clone() };
            if let Some(ids) = self.missing.now(e.first_k(&home, kg))? {
                add(&mut self.found, ids.ids, rank, hn);
            }
        }
        // each once: the blocks around the map overlap
        let mut near: HashSet<u32> = HashSet::new();
        let mut first_count = 0;
        for (i, cells) in ctx.cells.iter().enumerate() {
            // After the first block and its parent, local_levels only asks for finer
            // 3×3 blocks inside the first one. A complete first block already has
            // those ids.
            if i >= 2 && first_count < kl && !self.missing.any() {
                break;
            }
            let around = Ask { cells: Some(*cells), ..ask.clone() };
            let Some(First { ids, .. }) = self.missing.now(e.first_k(&around, kl))? else { continue };
            if i == 0 {
                first_count = ids.len();
            }
            near.extend(&ids);
            add(&mut self.found, ids, rank, hn);
        }
        // a name too common for the global cut ("Bahnhofstraße": thousands) with none of it
        // right around the map: widen the cells until the nearest few are in (else only the
        // most important ones far away compete)
        if let (true, Some((lon, lat))) = (ctx.has_bias && !self.missing.any(), self.bias) {
            for (z, r) in WIDER_CELLS {
                if near.len() >= e.weights().near_wanted || e.out_of_time() {
                    break;
                }
                let wide = Ask { cells: Some(Cells::around(lon, lat, z, r)), ..ask.clone() };
                let Some(First { ids, .. }) = self.missing.now(e.first_k(&wide, kl))? else { break };
                near.extend(&ids);
                add(&mut self.found, ids, rank, hn);
            }
        }
        Ok(false)
    }
}

/// The streets of the name and town typed that have no house number at all in the index: `gather` only asks
/// for streets with some. (The houses of "Reinach AG" are no houses of the street in "Reinach".) And those that
/// only lack the number typed, if it has an addition.
fn streets_without_numbers(
    ctx: &Ctx,
    p: &SearchParams,
    readings: &[(usize, String, Vec<String>)],
) -> Answer<Vec<u32>> {
    let filter = Filter { layers: vec!["street".into()], ..ctx.filter.clone() };
    let mut streets = Vec::new();
    let mut asked: Vec<&Vec<String>> = Vec::new();
    // (a street and its town: not every Berliner Straße for "Berlin 10")
    for (joined, (_, _, rest)) in joined_last(readings).filter(|(_, r)| r.2.len() > 1) {
        if asked.contains(&rest) {
            continue;
        }
        asked.push(rest);
        let mut g = Gather { ctx, bias: p.bias, found: HashMap::new(), missing: Missing::default() };
        let ask = Ask { one_in_name: true, filter: &filter, ..ctx.ask(ctx.needs(rest, Part::Anywhere)) };
        g.run(ask, 0, ctx.e.weights().k_global / 2, ctx.e.weights().k_local * 2)?;
        for &id in g.found.keys() {
            let Some(info) = g.missing.now(ctx.e.info(id))?.flatten() else { continue };
            // (nor every Rue Haute for "Rue Haute 13-Parix", where what is read as the addition may be the town)
            if town::street_typed(&info.n, rest, &ctx.same)
                && (!joined || town::town_typed(ctx.e, &g.missing, &info, rest, &ctx.same)?)
            {
                streets.push(id);
            }
        }
        g.missing.check()?;
    }
    Ok(streets)
}

/// The candidates of a query and its "street number" readings.
#[allow(clippy::type_complexity)]
fn gather(
    ctx: &Ctx,
    p: &SearchParams,
    short: bool,
) -> Answer<(HashMap<u32, Found>, Vec<(usize, String, Vec<String>)>)> {
    let (e, query) = (ctx.e, ctx.query);
    let words = &query.words;
    let (k_global, k_local) = (e.weights().k_global, e.weights().k_local);
    let mut g = Gather { ctx, bias: p.bias, found: HashMap::new(), missing: Missing::default() };

    // all words as name prefixes
    g.run(ctx.ask(ctx.needs(words, Part::NamePrefix)), 2, k_global, k_local)?;
    // all words as whole name words (rare exact names among many prefix matches)
    g.run(ctx.ask(ctx.needs(words, Part::NameWord)), 3, k_global / 2, k_local / 2)?;
    // of a kind of place those around the map: the most important of all that "castle" begins, streets and
    // pubs among them, would crowd out the castle in the next town
    // (with "only these tags" asked for, they are the filter already)
    let any_tag = ctx.filter.tags.iter().all(|t| t.kind == TagKind::Exclude);
    if let Some(tags) = asks_for_kind(e, p).filter(|_| any_tag) {
        let mut filter = ctx.filter.clone();
        filter.tags.extend(kinds::filters(tags));
        let ask = Ask { filter: &filter, ..ctx.ask(ctx.needs(words, Part::NamePrefix)) };
        g.run(ask, 2, k_global / 2, k_local)?;
    }
    if !short && words.len() > 1 {
        // each word in the name or the address, at least one in the name
        let ask = Ask { one_in_name: true, ..ctx.ask(ctx.needs(words, Part::Anywhere)) };
        g.run(ask, 1, k_global, k_local)?;
    }
    // postcodes typed with a city or a street ("97080 Würzburg"): the postcode itself
    let postcodes = e.rules().postcodes(query);
    for &(i, n) in &postcodes {
        for country in std::iter::once(None).chain(ctx.home.map(Some)) {
            if let Some(ids) = g.missing.now(e.postcodes(&words[i..i + n], country, 5))? {
                add(&mut g.found, ids, 3, false);
            }
        }
    }
    // streets for "street number" readings
    let readings = if ctx.whole { whole_readings(query, e.rules()) } else { hn_readings(query, e.rules()) };
    let street_filter = ctx.street_filter();
    let mut asked: HashSet<(usize, &Vec<String>)> = HashSet::new();
    let mut plain: Option<HashSet<u32>> = None;
    for (joined, (i, _, rest)) in joined_last(&readings) {
        if joined && plain.is_none() {
            plain = Some(g.found.keys().copied().collect());
        }
        // ("18/2" and "18-2" are numbers of the same streets)
        if !asked.insert((*i, rest)) {
            continue;
        }
        // hidden streets too
        let streets = |words: Vec<_>| Ask { streets: true, filter: &street_filter, ..ctx.ask(words) };
        let any = Ask { one_in_name: true, ..streets(ctx.needs(rest, Part::Anywhere)) };
        // (streets with the postcode typed before those that only fit without it: of the many
        // "Kerkstraat" that have a number 2, the one in 1910)
        let with_postcode = postcodes.iter().any(|&(i, n)| words[i..i + n].iter().all(|w| rest.contains(w)));
        let complete = g.run(any.clone(), u8::from(with_postcode), k_global / 2, k_local * 2)?;
        // common street names ("Gartenstraße"): the streets within ~15 km, not just the most
        // important of a wide area
        if let (Some((lon, lat)), true, false) = (p.bias, ctx.has_bias, complete) {
            let wide = Ask { cells: Some(Cells::around(lon, lat, 12, 2)), ..any };
            if let Some(more) = g.missing.now(e.first_k(&wide, k_local * 2))? {
                add(&mut g.found, more.ids, 0, true);
            }
        }
        // streets with all the words in their name: "Rue de Strassen 14" is no "Rue de la
        // Chapelle 14" in the town of Strassen, whose streets would fill the pool above (and,
        // nearer to the map, the pre-selection: they come first, as the name prefixes they are)
        if !complete && rest.len() > 1 {
            g.run(streets(ctx.needs(rest, Part::NamePrefix)), 2, k_global / 2, k_local * 2)?;
        }
        // "street number, city": the words before the number in the street's name, those after
        // it in its name or address. A house whose address city isn't its street's ("Rue de
        // Luxembourg 187, Rollingen" on Mersch's street) is on a hidden street of its own with
        // no importance: the first pool keeps the most important streets of the town, the one
        // with all the words in the street's name needs the city in it.
        let (street, city) = rest.split_at((*i).min(rest.len()));
        if !complete && !street.is_empty() && !city.is_empty() {
            let mut words = ctx.needs(street, Part::NamePrefix);
            words.extend(ctx.needs(city, Part::Anywhere));
            g.run(streets(words), 2, k_global / 2, k_local * 2)?;
        }
    }
    g.missing.check()?;
    if let Some(plain) = plain {
        g.found.iter_mut().for_each(|(id, f)| f.joined = !plain.contains(id));
    }
    Ok((g.found, readings))
}

/// The most relevant documents and houses for a query.
///
/// `Err(Stop::Miss)`: some of the index has to be loaded first, then call again.
/// The whole query is the word for a kind of place ("kino"), so the ones around come first. The apps
/// are told (`kind_word`): they put the best-known place anywhere before other answers.
pub fn asks_for_kind(e: &dyn Index, p: &SearchParams) -> Option<&'static kinds::Tags> {
    kinds::of(&text::norm_phrase(&p.q)).filter(|_| e.weights().far_kind > 0.0)
}

/// One more bounded lookup for a sight named with its town. Its own city has to be that
/// town, not just its county or the street it stands on. Keep literal matches as they were.
fn sights(ctx: &Ctx, sight: Sight, found: &mut HashMap<u32, Found>) -> Answer<()> {
    let e = ctx.e;
    let mut needs: Vec<_> = sight.town.split(' ').map(|w| ctx.need(w, Part::Anywhere)).collect();
    let same: Vec<_> = sight.translations().iter().map(|&s| s.to_string()).collect();
    if same.is_empty() {
        needs.extend(sight.name.split(' ').map(|w| ctx.need(w, Part::NameWord)));
    } else {
        let word = sight.name.split(' ').next_back().unwrap();
        needs.push(Need { word, part: Part::NameWord, same: &same });
    }
    let missing = Missing::default();
    for id in e.first_k(&ctx.ask(needs), e.weights().k_global)?.ids {
        if e.out_of_time() {
            break;
        }
        if found.contains_key(&id) {
            continue;
        }
        let Some(info) = missing.now(e.info(id))?.flatten() else { continue };
        if info.a[2] == 0 || !sight.called(&info) {
            continue;
        }
        let Some(city) = missing.now(e.part(info.a[2]))?.flatten() else { continue };
        if city.values().any(|n| text::norm_phrase(n) == sight.town) {
            found.insert(id, Found { rank: 1, sight: true, ..Default::default() });
        }
    }
    missing.check()
}

pub fn search(e: &dyn Index, p: &SearchParams) -> Answer<Vec<Hit>> {
    let capped: String = p.q.trim().chars().take(MAX_QUERY_CHARS).collect();
    let raw = capped.as_str();
    let mut typed = Words::new(raw);
    typed.truncate(MAX_QUERY_WORDS);
    let words = &typed.words;
    if words.is_empty() {
        return Ok(Vec::new());
    }
    let w = e.weights();
    let filter = Filter {
        tags: p.tags.clone(),
        countries: p.countries.iter().map(|c| c.to_lowercase()).collect(),
        layers: p.layers.clone(),
        country: None,
    };
    let has_bias = p.bias.is_some() && p.zoom > 4;
    let cells: Vec<Cells> = match (has_bias, p.bias) {
        (true, Some((lon, lat))) => {
            local_levels(lat, p.zoom).into_iter().map(|z| Cells::around(lon, lat, z, 1)).collect()
        }
        _ => Vec::new(),
    };
    let last_partial = !raw.ends_with(' ');
    let missing = Missing::default();
    let home = match p.bias {
        Some((lon, lat)) => missing.now(e.country_at(lon, lat))?.flatten(),
        None => None,
    };
    let home = home.as_deref();
    let ctx = Ctx {
        e,
        query: &typed,
        same: Vec::new(),
        whole: false,
        last_partial,
        typing: usize::from(last_partial),
        phrases: Vec::new(),
        filter,
        cells,
        has_bias,
        home,
    };
    // Photon's "short query" (< 4 characters or one alphabetic word): names only
    let short = raw.chars().count() < 4 || raw.chars().all(char::is_alphabetic);
    let gathered = gather(&ctx, p, short);
    missing.check()?;
    let (mut found, readings) = gathered?;
    let bias = match (has_bias, p.bias) {
        (true, Some((lon, lat))) => Some(Bias::new(lon, lat, p.zoom, p.scale)),
        _ => None,
    };
    let q = rerank::Query::new(raw);
    if (2..MAX_QUERY_WORDS).contains(&words.len())
        && !q.multi_term && readings.is_empty() && p.tags.is_empty() && !e.out_of_time()
    {
        if let Some(sight) = Sight::read(&q.norm).filter(|_| !found.values().any(|f| f.rank == 3)) {
            sights(&ctx, sight, &mut found)?;
        }
    }
    let first = score_in_town(e, p, &ctx, &q, &mut found, &readings, bias.as_ref(), short)?;
    let (mut hits, mut strong, near) = (first.hits, first.strong, first.near);
    // the candidates scored so far (no typo candidates among them)
    let mut seen: HashSet<u32> = found.keys().copied().collect();

    // a street name typed as one word ("Rastatterstraße") is found written apart too
    // ("Rastatter Straße", as German writes streets named after a place), after the same name
    // as typed
    if let Some((split, phrases)) =
        split_street_words(&typed, ctx.last_partial, !near).filter(|_| !e.out_of_time())
    {
        let sraw = split.words.join(" ") + if ctx.last_partial { "" } else { " " };
        let typing = if ctx.last_partial && split.words.last() != words.last() { 2 } else { ctx.typing };
        let sctx = Ctx {
            e,
            query: &split,
            same: Vec::new(),
            whole: false,
            last_partial: ctx.last_partial,
            // the stem of a word being typed isn't complete either ("rastatter" of
            // "rastatterstraße"): as typed, the same name would score the same
            typing,
            phrases,
            filter: ctx.filter.clone(),
            cells: ctx.cells.clone(),
            has_bias,
            home,
        };
        let (mut sfound, sreadings) = gather(&sctx, p, short)?;
        sfound.retain(|id, _| !seen.contains(id));
        // (nothing found yet, but a house number typed: the street may have none, `score_in_town`)
        if !sfound.is_empty() || !sreadings.is_empty() {
            // with the original's comma (the reranker's "multi term" query)
            let sq = rerank::Query::new(&format!("{}{sraw}", if q.multi_term { "," } else { "" }));
            let scored = score_in_town(e, p, &sctx, &sq, &mut sfound, &sreadings, bias.as_ref(), short)?;
            let mut more = scored.hits;
            for h in &mut more {
                h.score -= w.split;
                if let Some(d) = &mut h.debug {
                    d.push_str(&format!("; written apart: {sraw:?} - {}", thousandths(w.split)));
                }
            }
            strong |= scored.strong;
            // those without the words next to each other may still be typo matches
            seen.extend(sfound.keys().filter(|id| !scored.off_phrase.contains(id)));
            hits.extend(more);
            sort_by(&mut hits, |a, b| b.score.total_cmp(&a.score).then(a.target.cmp(&b.target)));
        }
    }

    // the address in other words ("bd" for "boulevard", without "ul." or the flat's number, a
    // street word written in one with the name, Cyrillic in Latin letters): when nothing
    // matched well as typed, or no house was found for a house number
    let postcodes = e.rules().postcodes(&typed);
    let house = readings.iter().any(|(i, ..)| !postcodes.iter().any(|&(at, n)| (at..at + n).contains(i)));
    // a numbered street alone: "2198. Sokak" elsewhere is a match, but the one here may be "2198 Sk."
    let numbered = !house && e.rules().street_numbers(&typed).contains(&true);
    let missing_house = |hits: &[Hit], strong: bool| {
        !strong || numbered || (house && !hits.iter().any(|h| matches!(h.target, Target::Hn(_))))
    };
    let mut rewritten: Vec<Target> = Vec::new();
    // "Ermou Street" is Ερμού on the map: that a café on it is called "Street Coffee", or a street of
    // the next town "Ermou Street" in English, is no reason not to look for one here that is called
    // just the rest. (A letter or two may be an
    // abbreviation, but also the start of "Coffee": "C" is "Calle")
    let street_word = |(i, x): (usize, &String)| {
        let least = if ctx.last_partial && i + 1 == words.len() { 4 } else { 2 };
        x.chars().count() >= least && e.rules().is_street_word(x)
    };
    let missing_street = !house && has_bias && words.iter().enumerate().any(street_word);
    let as_before = missing_house(&hits, strong);
    if as_before || missing_street {
        let mut others = e.rules().rewrites(&typed);
        if let Some(l) = translit::latin(raw, "") {
            others.insert(0, Rewrite { words: Words::new(&l), ..Default::default() });
        }
        // a house "11/3" somewhere doesn't end the search for number 11, flat 3 of the street
        // typed: the scores decide, and between equals the whole number
        let is_house = |h: &Hit| matches!(h.target, Target::Hn(_));
        let (mut enough, mut found_house) = (strong && !numbered, hits.iter().any(is_house));
        let mut found_street = !missing_street;
        for r in others {
            // ("Adrianou St" may find just the far one again)
            let without = !r.words.words.iter().any(|x| e.rules().is_street_word(x));
            // (from here on only for that street)
            let street_only = enough && (!house || found_house);
            if (street_only && found_street) || e.out_of_time() {
                break;
            }
            let rraw = r.words.words.join(" ") + if ctx.last_partial { "" } else { " " };
            // "5 m. 3," without the flat: the number isn't being typed any more
            let last_partial = ctx.last_partial && r.words.words.last() == words.last();
            let rctx = Ctx {
                e,
                query: &r.words,
                same: r.same,
                whole: r.whole,
                last_partial,
                typing: usize::from(last_partial),
                phrases: Vec::new(),
                filter: Filter { country: r.country, ..ctx.filter.clone() },
                cells: ctx.cells.clone(),
                has_bias,
                home,
            };
            let (mut rfound, rreadings) = gather(&rctx, p, false)?;
            let rq = rerank::Query::new(&format!("{}{rraw}", if q.multi_term { "," } else { "" }));
            let mut scored = score_in_town(e, p, &rctx, &rq, &mut rfound, &rreadings, bias.as_ref(), false)?;
            if !r.quarter.is_empty() {
                let mut there = Vec::new();
                for h in scored.hits {
                    if in_quarter(e, &h, &r.quarter)? {
                        there.push(h);
                    }
                }
                scored.strong &= !there.is_empty();
                scored.hits = there;
            }
            if let Some(postcode) = &r.postcode {
                let mut there = Vec::new();
                for h in scored.hits {
                    if has_postcode(e, &h, std::slice::from_ref(postcode))? {
                        there.push(h);
                    }
                }
                scored.strong &= !there.is_empty();
                scored.hits = there;
            }
            if r.whole {
                scored.hits.retain(is_house);
                scored.strong &= !scored.hits.is_empty();
            } else {
                enough |= scored.strong;
                found_street |= without && !scored.streets.is_empty();
                found_house |= scored.hits.iter().any(is_house);
            }
            if street_only {
                scored.hits.retain(|h| scored.streets.contains(&h.target));
            }
            let less = w.split - if r.whole { 0.05 } else { 0.0 };
            for mut h in scored.hits {
                h.score -= less;
                if let Some(d) = &mut h.debug {
                    d.push_str(&format!("; in other words: {rraw:?} - {}", thousandths(less)));
                }
                // (found as typed too, each word in another of its names: the better counts)
                let typed = hits.iter().position(|x| x.target == h.target);
                if typed.is_some_and(|i| hits[i].score >= h.score) {
                    continue;
                }
                if is_house(&h) {
                    rewritten.push(h.target);
                }
                match typed {
                    Some(i) => hits[i] = h,
                    None => hits.push(h),
                }
            }
            strong |= scored.strong;
            // (those left out for their postcode may still be typo matches: the street, without the house)
            if r.postcode.is_none() {
                seen.extend(rfound.keys());
            }
            sort_by(&mut hits, |a, b| b.score.total_cmp(&a.score).then(a.target.cmp(&b.target)));
        }
    }
    // a village the address doesn't know ("Hendolfstraat 15 Steenhuffel", in Londerzeel): the house near it
    // (not when a street with every word lacks the number, which a search of some layers can't see)
    let mut near_village_found = false;
    // ("Hoefkade 1015 's-Gravenhage": the only number typed looks like a postcode, but may be the house's; at
    // the start, "1840 Londerzeel Heide", it is one)
    let house_or_postcode =
        matches!(postcodes[..], [(at, 1)] if at > 0 && !house && readings.iter().any(|(i, ..)| *i == at));
    if (house && postcodes.is_empty() || house_or_postcode)
        && p.tags.is_empty()
        && p.layers.is_empty()
        && !hits.iter().any(|h| matches!(h.target, Target::Hn(_)))
        && !found.values().any(|f| f.hn && !f.joined)
    {
        let near = near_village(e, p, &ctx, &readings, bias.as_ref())?;
        near_village_found = !near.is_empty();
        strong |= near_village_found;
        hits.extend(near);
        sort_by(&mut hits, |a, b| b.score.total_cmp(&a.score).then(a.target.cmp(&b.target)));
    }
    // a house with the whole address: the postcodes alone, which have less of it, come after it
    // (not for "1300 Wavre", where a house 1300 has the postcode for its number)
    if house {
        let typed: Vec<String> = postcodes.iter().map(|&(at, n)| words[at..at + n].concat()).collect();
        let mut best = None;
        for h in &hits {
            if rewritten.contains(&h.target) || has_postcode(e, h, &typed)? {
                best = Some(h.score);
                break;
            }
        }
        if let Some(best) = best {
            for h in hits.iter_mut().filter(|h| h.score >= best) {
                if let Target::Doc(id) = h.target {
                    if e.doc(id)?.is_some_and(|d| d.flags & model::F_POSTCODE != 0) {
                        h.score = best - 0.001;
                    }
                }
            }
            sort_by(&mut hits, |a, b| b.score.total_cmp(&a.score).then(a.target.cmp(&b.target)));
        }
    } else if let Some(&(at, n)) = postcodes.iter().find(|&&(_, n)| n > 1) {
        // "407 11 Děčín": both numbers are the postcode's. In that town it comes before the houses 407 and 11
        if let Some(best) = hits.iter().find(|h| matches!(h.target, Target::Hn(_))).map(|h| h.score) {
            let (key, value) = (Some("place".into()), Some("postcode".into()));
            let tags = vec![TagFilter { kind: TagKind::Include, key, value }];
            let filter = Filter { tags, ..ctx.filter.clone() };
            // (written in one word, as its document has it too: "00-110" has both halves of "110 00")
            let joined = words[at..at + n].concat();
            let mut needs = ctx.needs(&words[..at], Part::Anywhere);
            needs.push(ctx.need(&joined, Part::NameWord));
            needs.extend(ctx.needs(&words[at + n..], Part::Anywhere));
            let there = e.first_k(&Ask { filter: &filter, ..ctx.ask(needs) }, 20)?.ids;
            // ("294 11 Loukov": the postcode names another village, but the house 11 in Loukov has it)
            let code = std::slice::from_ref(&joined);
            let mut of_house = Vec::new();
            for h in hits.iter().filter(|h| there.is_empty() && h.score == best) {
                let Target::Hn(i) = h.target else { continue };
                // (not "Loukov 1329, 294 11", where 1329 only looks like a postcode too)
                let half = e.house(i)?.is_some_and(|house| words[at..at + n].contains(&text::norm_phrase(&house.number)));
                // (nor a street typed with its postcode: "Dlouhá 110 00")
                let town = words[..at].iter().chain(&words[at + n..]);
                if half && has_postcode(e, h, code)? && in_town(e, i, town)? {
                    of_house.extend(country_of(e, h)?);
                }
            }
            // (several stay in their order)
            let mut score = best;
            for h in hits.iter_mut().rev().filter(|h| h.score <= best) {
                let Target::Doc(id) = h.target else { continue };
                if there.contains(&id)
                    || !of_house.is_empty()
                        && is_postcode(e, id, code)?
                        // (other countries may have the same number)
                        && country_of(e, h)?.is_some_and(|cc| of_house.contains(&cc))
                {
                    score += 0.001;
                    h.score = score;
                }
            }
            sort_by(&mut hits, |a, b| b.score.total_cmp(&a.score).then(a.target.cmp(&b.target)));
        }
    }
    if house {
        house_before_its_street(e, &mut hits, &rewritten)?;
    }

    // Photon's lenient retry (typos): fuzzy words, and with more than two words one may be
    // missing ("2<-1 6<-2"). Photon only retries without any hit; we also retry when nothing
    // matched every word with a good name match (`strong`), and rank exact matches first.
    // Not for tag-filtered queries: the app's airport lookup (osm_tag=aeroway:aerodrome) has no
    // match for almost every query, and a typo search on each keystroke is the slowest thing
    // we do (Photon retries there too).
    let filtered = p.tags.iter().any(|t| t.kind != TagKind::Exclude);
    let typos = !strong && !filtered && w.fuzzy_on > 0.0;
    // fuzzy queries are the expensive ones: globally, in the country and in the bias cells only
    let pools = || {
        let mut pools = vec![Pool { country: None, cells: None, k: w.k_global }];
        pools.extend(ctx.home.map(|cc| Pool { country: Some(cc), cells: None, k: w.k_global }));
        // the bias cells and the finest level around the point
        let z12 = ctx.cells.iter().skip(1).find(|c| c.z == 12);
        let levels = ctx.cells.iter().take(1).chain(z12).take(w.fuzzy_on as usize - 1);
        pools.extend(levels.map(|c| Pool { country: None, cells: Some(*c), k: w.k_local }));
        pools
    };
    // An address with a typo ("Pfarrtsraße 19 Mariapfarr"): the house number is no word of the
    // street, so the streets are asked for without it, and then for the house. Not when a street
    // has the other words as typed: then it lacks the number, and a street with a similar name
    // that has it is another address ("Neue Straße 22 Querfurt", not Neuwerkstraße 22 in Erfurt).
    // Nor when the street is there near the village typed. But "Vooruitgangsstraat 21 Harelbeke" is there without
    // the s, and in the next town with it: a letter too many or too few of two equal ones counts first.
    let doubled = near_village_found && w.fuzzy_on > 0.0;
    if (typos || doubled) && house && !found.values().any(|f| f.hn && !f.joined) {
        let mut asked: Vec<&Vec<String>> = Vec::new();
        let mut streets: HashMap<u32, Found> = HashMap::new();
        let street_filter = ctx.street_filter();
        for (joined, (_, _, rest)) in joined_last(&readings) {
            // ("12 a": what is found without the "a" includes what is found with it)
            let known = asked.iter().any(|a| a.iter().all(|w| rest.contains(w)));
            if known || (asked.len() == 2 && !joined) || rest.iter().all(|w| auto_distance(w) == 0) {
                continue;
            }
            asked.push(rest);
            let (mut exact, mut fuzzy) = (Vec::new(), Vec::new());
            for word in rest {
                match auto_distance(word) {
                    0 => exact.push(ctx.need(word, Part::Anywhere)),
                    max => fuzzy.push(Typo { word, max, typing: false }),
                }
            }
            // with all words, else without one: that lets every street of the town in, and the
            // query may mean something else ("Mark Schmelzer Wiesengrabeun 4", a ditch)
            for less in 0..=usize::from(fuzzy.len() > 2 && !doubled) {
                if e.out_of_time() {
                    break;
                }
                let ids = e.typos(&Typos {
                    exact: exact.clone(),
                    words: fuzzy.clone(),
                    required: fuzzy.len() - less,
                    streets: true,
                    filter: &street_filter,
                    pools: pools(),
                })?;
                if !ids.is_empty() {
                    for id in ids {
                        streets.entry(id).or_insert(Found { rank: 1, hn: true, joined, ..Default::default() });
                    }
                    break;
                }
            }
        }
        if doubled {
            let missing = Missing::default();
            let mut same: Vec<u32> = Vec::new();
            for &id in streets.keys() {
                if missing.now(e.info(id))?.flatten().is_some_and(|info| is_doubled(&info.n, &q.norm)) {
                    same.push(id);
                }
            }
            missing.check()?;
            streets.retain(|id, _| same.contains(id));
        }
        if !streets.is_empty() {
            let mut more = score(e, p, &ctx, &q, &streets, &readings, bias.as_ref(), short, true)?.hits;
            more.retain(|h| matches!(h.target, Target::Hn(_)) && !hits.iter().any(|x| x.target == h.target));
            // (less than another typo loses: a house is a surer sign, and the town or the postcode
            // alone, which has only some of the words, comes after it)
            for h in &mut more {
                h.score -= w.split;
            }
            hits.extend(more);
            sort_by(&mut hits, |a, b| b.score.total_cmp(&a.score).then(a.target.cmp(&b.target)));
        }
    }
    let typo_ids = if typos && !e.out_of_time() && words.iter().any(|w| auto_distance(w) > 0) {
        // short words ("de", "la") must match as typed: they are rarely typos, and an optional
        // clause with a huge posting list would make the query slow
        let (mut exact, mut fuzzy) = (Vec::new(), Vec::new());
        for (i, word) in words.iter().enumerate() {
            match auto_distance(word) {
                0 => exact.push(ctx.need(word, Part::Anywhere)),
                max => fuzzy.push(Typo { word, max, typing: last_partial && i + 1 == words.len() }),
            }
        }
        let n = fuzzy.len();
        let required = if n > 6 {
            n - 2
        } else if n > 2 {
            n - 1
        } else {
            n
        };
        e.typos(&Typos {
            exact,
            words: fuzzy,
            required,
            streets: false,
            filter: &ctx.filter,
            pools: pools(),
        })?
    } else if first.strong && !near && w.fuzzy_on > 0.0 && !e.out_of_time() {
        nearby_spelling(&ctx, p, &q, &hits)?.into_iter().collect()
    } else {
        Vec::new()
    };
    if !typo_ids.is_empty() {
        let mut fz = HashMap::new();
        add(&mut fz, typo_ids, 1, false);
        fz.retain(|id, _| !seen.contains(id));
        if !fz.is_empty() {
            let mut more = score(e, p, &ctx, &q, &fz, &[], bias.as_ref(), short, true)?.hits;
            for h in &mut more {
                h.score -= w.fuzzy;
            }
            hits.extend(more);
            sort_by(&mut hits, |a, b| b.score.total_cmp(&a.score).then(a.target.cmp(&b.target)));
        }
    }
    if !house && !postcodes.is_empty() {
        let typed: Vec<String> = postcodes.iter().map(|&(at, n)| words[at..at + n].concat()).collect();
        postcode_before_its_area(e, &mut hits, &typed)?;
    }
    finish(e, p, hits)
}

/// On a city map a shop far away may be called just what someone typed for a sight nearby.
/// Keep the shop and try one name prefix in the local cells, without walking the word list for
/// typos. Check the whole displayed or local name before scoring the best-known match.
fn nearby_spelling(ctx: &Ctx, p: &SearchParams, q: &rerank::Query, hits: &[Hit]) -> Answer<Option<u32>> {
    let Some((lon, lat)) = p.bias else { return Ok(None) };
    if p.zoom < 13
        || p.scale >= 1.0
        || p.bbox.is_some()
        || !p.tags.is_empty()
        || !p.layers.is_empty()
        || !p.countries.is_empty()
        || q.multi_term
    {
        return Ok(None);
    }
    let Some(top) = hits.first() else { return Ok(None) };
    if dist_km(lon, lat, top.lon, top.lat) < 50.0 {
        return Ok(None);
    }
    let e = ctx.e;
    let letters = q.norm.chars().filter(|c| c.is_alphabetic()).count();
    if letters < 8 || q.norm.contains(char::is_numeric) || asks_for_kind(e, p).is_some() {
        return Ok(None);
    }
    // Leave a town, street or well-known destination in first place. A weak match in the
    // reserve (a ministry in the European Quarter for "mini europa") shouldn't decide this.
    const KNOWN: f64 = 0.3; // same threshold as for the names in other languages in dump.rs
    let Target::Doc(id) = top.target else { return Ok(None) };
    let Some(d) = e.doc(id)? else { return Ok(None) };
    if e.importance(&d) >= KNOWN || !matches!(model::kind_name(d.kind), "house" | "other") {
        return Ok(None);
    }
    // Skip short words like "the". Three letters are indexed as a prefix on the phone too.
    let Some(word) = ctx.query.words.iter().find(|w| w.chars().count() >= 4) else { return Ok(None) };
    let prefix: String = word.chars().take(3).collect();
    let mut ask = ctx.ask(vec![ctx.need(&prefix, Part::NamePrefix)]);
    ask.cells = Some(Cells::around(lon, lat, 10, 1));
    let missing = Missing::default();
    let edits = if letters >= 14 { 2 } else { 1 };
    let mut best = None;
    for id in e.first_k(&ask, 12)?.ids {
        let Some(d) = missing.now(e.doc(id))?.flatten() else { continue };
        if e.importance(&d) < KNOWN
            || !matches!(model::kind_name(d.kind), "house" | "other")
            || dist_km(lon, lat, model::dec_coord(d.lon), model::dec_coord(d.lat)) > 10.0
        {
            continue;
        }
        let Some(info) = missing.now(e.info(id))?.flatten() else { continue };
        if [info.n.get("default"), info.n.get(&p.lang)]
            .into_iter()
            .flatten()
            .any(|n| text::edit_distance(&q.norm, &text::norm_phrase(n), edits, false).is_some())
        {
            // Ids are in importance order. Leave room for the exact result.
            best = Some(id);
            break;
        }
    }
    missing.check()?;
    Ok(best)
}

/// How each query word matches a document.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Match {
    None,
    NameWord,
    NamePrefix,
    CtxWord,
    CtxPrefix,
    NameFuzzy(u8),
    CtxFuzzy(u8),
}

/// How each query word matches (and, for typos, the document's word it matched).
fn matches(
    words: &[String],
    same: &[(String, Vec<String>)],
    last_partial: bool,
    name_words: &HashSet<String>,
    ctx_words: &HashSet<String>,
    fuzzy: bool,
) -> (Vec<Match>, Vec<String>) {
    let mut corrected = Vec::with_capacity(words.len());
    let m = words
        .iter()
        .enumerate()
        .map(|(i, w)| {
            let last = i + 1 == words.len() && last_partial;
            let max = auto_distance(w) as usize;
            let near = |set: &HashSet<String>| -> Option<(usize, String)> {
                if !fuzzy || max == 0 {
                    return None;
                }
                set.iter()
                    .filter_map(|x| {
                        let full = text::edit_distance(w, x, max, false);
                        let pre = if last { text::edit_distance(w, x, 1, true) } else { None };
                        full.or(pre).map(|d| (d, x.clone()))
                    })
                    .min()
            };
            let exact = |w: &String| {
                if name_words.contains(w) {
                    Match::NameWord
                } else if name_words.iter().any(|n| n.starts_with(w.as_str())) {
                    Match::NamePrefix
                } else if ctx_words.contains(w) {
                    Match::CtxWord
                } else if ctx_words.iter().any(|n| n.starts_with(w.as_str())) {
                    Match::CtxPrefix
                } else {
                    Match::None
                }
            };
            // another way to write it, unless the word itself is in the name
            let others = others(same, w);
            if !others.is_empty() && exact(w) != Match::NameWord {
                for (set, kind) in [(name_words, Match::NameWord), (ctx_words, Match::CtxWord)] {
                    if let Some(o) = others.iter().find(|o| set.contains(*o)) {
                        corrected.push(o.clone());
                        return kind;
                    }
                }
            }
            let kind = if name_words.contains(w) {
                Match::NameWord
            } else if name_words.iter().any(|n| n.starts_with(w.as_str())) {
                Match::NamePrefix
            } else if ctx_words.contains(w) {
                Match::CtxWord
            } else if ctx_words.iter().any(|n| n.starts_with(w.as_str())) {
                Match::CtxPrefix
            } else if let Some((d, x)) = near(name_words) {
                corrected.push(x);
                return Match::NameFuzzy(d as u8);
            } else if let Some((d, x)) = near(ctx_words) {
                corrected.push(x);
                return Match::CtxFuzzy(d as u8);
            } else {
                Match::None
            };
            corrected.push(w.clone());
            kind
        })
        .collect();
    (m, corrected)
}

/// How far a street found by the typo search is from the address typed: one for each letter to
/// correct, two for a word that isn't in its name or address (also a short one that something
/// only starts with, "b" and "Berlin" in "B 96 Berln"). None when no word is in the street's name
/// (a short one as a whole, "Q7 24 Manheim"): that is some street of the town. None either when a
/// longer word of the street typed is found nowhere ("Rue des Capucins 54" is not Rue des Charretiers
/// 54): one before the number, or after it and before the town in "54 Rue des Capucins, Wiltz".
fn slips(words: &[String], m: &[Match], numbers: &[(usize, String)], last_partial: bool) -> Option<u32> {
    let (mut slips, mut named, mut street) = (0, false, true);
    for (i, (word, k)) in words.iter().zip(m).enumerate() {
        if numbers.iter().any(|(n, _)| *n == i) {
            street &= i == 0;
            continue;
        }
        let short = auto_distance(word) == 0;
        let typing = last_partial && i + 1 == words.len();
        if street && !short && *k == Match::None {
            return None;
        }
        let number_first = numbers.iter().any(|(n, _)| *n == 0);
        street &= !(number_first && matches!(k, Match::CtxWord | Match::CtxPrefix | Match::CtxFuzzy(_)));
        named |= matches!(k, Match::NameWord | Match::NameFuzzy(_)) || (*k == Match::NamePrefix && !short);
        slips += match k {
            Match::NameFuzzy(d) | Match::CtxFuzzy(d) => u32::from(*d),
            Match::None => 2,
            Match::NamePrefix | Match::CtxPrefix if short && !typing => 2,
            _ => 0,
        };
    }
    named.then_some(slips)
}

/// A typo reranked as if the query had been typed right, corrected by each of the result's
/// names in turn, the best counts. The closest word of all its names can come from another name
/// than the one the query means: "brandenburgr" is as close to "brandenburg" (English "Brandenburg
/// Gate") as to "brandenburger" ("Brandenburger Tor"), and "brandenburg tor" is no name of it.
/// `corrected`: the words corrected by all names and the address together.
fn typo_rerank(
    w: &Weights,
    words: &[String],
    corrected: &[String],
    last_partial: bool,
    names: &Names,
    ctx_words: &HashSet<String>,
    vw: &View,
) -> f64 {
    names
        .values()
        .map(|n| {
            let own = word_set(std::iter::once(n));
            let (_, by_name) = matches(words, &[], last_partial, &own, ctx_words, true);
            rerank::rerank(w, &rerank::Query::new(&by_name.join(" ")), vw)
        })
        .fold(rerank::rerank(w, &rerank::Query::new(&corrected.join(" ")), vw), f64::max)
}

/// Text match quality 0..1: name words best, then name prefixes, address words, prefixes.
fn coverage(m: &[Match], last_partial: bool) -> f64 {
    let n = m.len();
    let s: f64 = m
        .iter()
        .enumerate()
        .map(|(i, k)| {
            let last = i + 1 == n && last_partial;
            match k {
                Match::NameWord if last => 0.8,
                Match::NameWord => 1.0,
                Match::NamePrefix => {
                    if last {
                        0.8
                    } else {
                        0.5
                    }
                }
                Match::CtxWord => 0.6,
                Match::CtxPrefix => {
                    if last {
                        0.45
                    } else {
                        0.3
                    }
                }
                Match::NameFuzzy(d) => {
                    if *d <= 1 {
                        0.75
                    } else {
                        0.5
                    }
                }
                Match::CtxFuzzy(_) => 0.3,
                Match::None => 0.0,
            }
        })
        .sum();
    s / n.max(1) as f64
}

/// Inverse document frequencies of each query word as a whole name word, name prefix,
/// address word and address prefix (for a BM25-like selection score).
struct Idf {
    name_word: Vec<f64>,
    name_prefix: Vec<f64>,
    ctx_word: Vec<f64>,
    ctx_prefix: Vec<f64>,
}

impl Idf {
    fn new(e: &dyn Index, missing: &Missing, words: &[String]) -> Answer<Idf> {
        let n = e.docs().max(1) as f64;
        let idf = |f: Field| -> Answer<Vec<f64>> {
            words
                .iter()
                .map(|w| {
                    let df = missing.now(e.frequency(f, w))?.unwrap_or(0.0);
                    Ok((1.0 + (n - df + 0.5) / (df + 0.5)).ln())
                })
                .collect()
        };
        Ok(Idf {
            name_word: idf(Field::NameWord)?,
            name_prefix: idf(Field::NamePrefix)?,
            ctx_word: idf(Field::AddressWord)?,
            ctx_prefix: idf(Field::AddressPrefix)?,
        })
    }

    /// Like Photon's text part: whole words weigh their rarity, prefixes much less.
    /// The word being typed (`partial_last`) counts as a prefix even where it is a whole word
    /// ("Haupt" in "Landpension Haupt" is no better than in "Hauptstraße").
    fn score(&self, m: &[Match], partial_last: bool) -> f64 {
        let n = m.len();
        m.iter()
            .enumerate()
            .map(|(i, k)| match k {
                Match::NameWord if partial_last && i + 1 == n => 0.3 * self.name_prefix[i],
                Match::CtxWord if partial_last && i + 1 == n => 0.15 * self.ctx_prefix[i],
                Match::NameWord => self.name_word[i],
                Match::NamePrefix => 0.3 * self.name_prefix[i],
                Match::CtxWord => 0.5 * self.ctx_word[i],
                Match::CtxPrefix => 0.15 * self.ctx_prefix[i],
                Match::NameFuzzy(d) => (if *d <= 1 { 0.5 } else { 0.25 }) * self.name_word[i],
                Match::CtxFuzzy(_) => 0.2 * self.ctx_word[i],
                Match::None => 0.0,
            })
            .sum()
    }
}

fn view(e: &dyn Index, d: &Doc, info: &Info, lang: &str) -> View {
    let list = |k: &str| {
        let names = info.n.get(k).into_iter().flat_map(|n| n.split(';'));
        names.map(text::norm_phrase).filter(|s| !s.is_empty()).collect::<Vec<String>>()
    };
    let short = list("short");
    let secondary = [list("default"), list("alt"), short.clone()].concat();
    let cc = e.country(d);
    let mut country_names = Vec::new();
    if let Some(c) = e.country_names(cc) {
        for k in [lang, "default"] {
            if let Some(n) = c.get(k) {
                country_names.push(text::norm_phrase(n));
            }
        }
    }
    let name = localized(&info.n, lang, true).map(|n| text::norm_phrase(n));
    let mut others: Vec<String> = Vec::new();
    for (k, v) in &info.n {
        if matches!(k.as_str(), "default" | "alt" | "old" | "short") {
            continue;
        }
        let names = if k == "official" { list(k) } else { vec![text::norm_phrase(v)] };
        for n in names {
            if Some(&n) != name.as_ref() && !secondary.contains(&n) && !others.contains(&n) {
                others.push(n);
            }
        }
    }
    let old = info.n.get("old").into_iter().flat_map(|n| n.split(';')).map(text::norm_phrase).collect();
    // each once: a municipality called like its county is there twice (`towns_around`), but explains one
    // "Utrecht" of "Dorpsstraat 5, Utrecht, Utrecht", as in the town itself
    let mut terms: Vec<String> = Vec::with_capacity(info.r.len());
    for t in &info.r {
        if !terms.contains(t) {
            terms.push(t.clone());
        }
    }
    View {
        name,
        secondary,
        short,
        old,
        local: info.n.get("default").map(|n| text::norm_phrase(n)).filter(|n| !n.is_empty()),
        others,
        housenumber: info.hn.as_deref().map(text::norm_phrase),
        street: info.s.as_ref().and_then(|s| localized(s, lang, false)).map(|s| text::norm_phrase(s)),
        terms,
        country_code: cc.to_string(),
        country_names,
        importance: e.importance(d),
    }
}

/// How much of the query a result on a street explains, by the street's name that explains the
/// most: a street has a name per language, and people type the one on the sign ("Gedimino pr. 16"
/// with the app in German, where the street is Gediminas-Prospekt). `vw.street` is that name then.
fn rerank_street(w: &Weights, q: &rerank::Query, vw: &mut View, names: &Names) -> f64 {
    let mut rr = rerank::rerank(w, q, vw);
    if names.len() < 2 && !names.values().any(|n| n.contains(';')) {
        return rr;
    }
    // (a street's other names in its own language count less, as a place's do: "Via Garibaldi" for
    // Via Giuseppe Garibaldi isn't quite the street that is just called that)
    let mut others: Vec<(String, f64)> = names
        .iter()
        .filter(|(k, _)| *k != "old")
        .flat_map(|(k, n)| {
            let own = matches!(k.as_str(), "alt" | "loc" | "reg" | "short" | "official");
            let share = if own { 0.9 } else { 1.0 };
            n.split(';').map(move |n| (text::norm_phrase(n), share))
        })
        .filter(|(n, _)| !n.is_empty() && vw.street.as_ref() != Some(n))
        .collect();
    sort_by(&mut others, |a, b| a.0.cmp(&b.0).then(b.1.total_cmp(&a.1)));
    others.dedup_by(|b, a| a.0 == b.0);
    for (name, share) in others {
        let shown = vw.street.replace(name);
        let other = share * rerank::rerank(w, q, vw);
        if other > rr {
            rr = other;
        } else {
            vw.street = shown;
        }
    }
    rr
}

fn word_set<'a>(it: impl Iterator<Item = &'a String>) -> HashSet<String> {
    let mut s = HashSet::new();
    for v in it {
        for w in text::words(v) {
            s.insert(w);
        }
    }
    s
}

/// Location score for the candidate selection: Photon's exp decay (1 within the bias
/// radius), but falling slightly inside the radius too, so that of many equal candidates
/// (house numbers of common street names) the nearest are kept.
fn decay(b: &Bias, lon: f64, lat: f64) -> f64 {
    let d = dist_km(b.lon, b.lat, lon, lat);
    if d <= b.radius { 1.0 - 0.1 * d / b.radius } else { 0.9 * ((d - b.radius) * b.neg_decay).exp() }
}

/// Candidates are scored in two steps like Photon: a selection score (what OpenSearch ranks
/// by: text + importance + location, the latter two scaled by IMPORTANCE_FACTOR) keeps the
/// best `limit * 1.5`; those are ranked by text match, reranker, importance and location bias.
#[allow(clippy::too_many_arguments)]
fn score(
    e: &dyn Index,
    p: &SearchParams,
    ctx: &Ctx,
    q: &rerank::Query,
    found: &HashMap<u32, Found>,
    readings: &[(usize, String, Vec<String>)],
    bias: Option<&Bias>,
    short: bool,
    fuzzy: bool,
) -> Answer<Scored> {
    let w = e.weights();
    let missing = Missing::default();
    struct Cand {
        target: Target,
        lon: f64,
        lat: f64,
        imp: f64,
        cov: f64,
        /// BM25-like text score (rarity of the matched words)
        tx: f64,
        rr: f64,
        sel: f64,
        /// taken off the final score: for being far away (`far_typed`), and the typos in a house's
        /// address
        less: f64,
        /// `rr`, or 1 for one of the kind of place asked for
        called: f64,
        /// every query word matched (word or prefix)
        all: bool,
        /// `rr` as far as it says that the place searched for is found (`rerank_shown`)
        sure: f64,
        /// a street, and whether its whole name was typed
        street: Option<bool>,
        /// Photon's object type "other"
        other: bool,
        /// name + feature class of ways/areas: segments of one feature share its importance
        group: Option<(String, &'static str)>,
        /// the query names the result's city (locality, district): not just its county/state
        city: Option<Named>,
        /// normalized name (documents) or "street number" (houses)
        key: String,
        /// what it shares its importance with (`city_group`)
        what: String,
        /// km from the map's centre, and whether it is in another country
        place: (f64, bool),
        /// a town, or a county or state with its extent (`town_first`)
        lies: Lies,
    }
    // the house numbers typed, each with its readings in order: "12a" and 12 for "12 a",
    // "14/1", "14-1", 14 and 1 for "14 1" (a number read with the next word is one number with
    // it); (number, reading)
    let query = ctx.query;
    let mut hn_wanted: Vec<(usize, String)> = Vec::new();
    let mut hn_of: Vec<usize> = (0..query.words.len()).collect();
    for (i, hn, _) in readings {
        if query.number_words().get(*i) != Some(hn) && i + 1 < hn_of.len() {
            hn_of[i + 1] = hn_of[*i];
        }
        hn_wanted.push((hn_of.get(*i).copied().unwrap_or(*i), text::norm_housenumber(hn)));
    }
    let codes = airport_codes_count(p);
    let wimp = if bias.is_some() { p.scale } else { 1.0 };
    let idf = Idf::new(e, &missing, &query.words)?;
    let all_words: f64 = idf.name_word.iter().sum();
    let home_cc = ctx.home;
    // "kino", "hastane": one around the map, not the memorial or the suburb called just that (as
    // typed: "Hotel, Alemania" is also searched as "hotel", in Germany)
    let kind_tags = asks_for_kind(e, p);
    // km from the map's centre, and whether it is in another country (nothing if we don't know
    // ours, at sea: only a kind of place is one around there too)
    let place = |d: &Doc, lon: f64, lat: f64| -> (f64, bool) {
        let Some((blon, blat)) = p.bias.filter(|_| kind_tags.is_some() || home_cc.is_some()) else {
            return (0.0, false);
        };
        (dist_km(blon, blat, lon, lat), home_cc.is_some_and(|home| e.country(d) != home))
    };
    // what a place abroad loses of its score
    let border = |(km, abroad): (f64, bool), lon: f64, lat: f64, imp: f64| -> f64 {
        if !abroad {
            return 0.0;
        }
        let unknown = 1.0 - ramp(imp, w.known, w.known_by);
        match bias {
            Some(b) => w.abroad * b.score(lon, lat) * ramp(km, 50.0, 50.0) * unknown,
            None => w.abroad_weak * unknown,
        }
    };
    let qlen = q.norm.chars().count();
    // less from 8 letters on, nothing from 12: that is hardly the start of another name
    let short_name = 1.0 - ramp(qlen as f64, 8.0, 4.0);
    // on a wide map all in view is near
    let far_spot_km = bias.map_or(w.far_km, |b| b.radius.clamp(w.far_spot_km, w.far_km));
    // what is this far away loses this much when the word asks for one of a kind
    let far_kind =
        |km: f64| w.far_kind * (1.0 + km / (w.kind_km + bias.map_or(w.far_km, |b| b.radius))).ln();
    // what a little-known place loses for being far away while the word may go on, unless the
    // query names its city ("aok hof")
    let far_typed = |km: f64, town: Town, geo: bool, city: bool, rr: f64, imp: f64| -> f64 {
        let unknown = 1.0 - ramp(imp, w.known, w.known_by);
        if kind_tags.is_some() {
            return match town {
                Town::Called => ramp(km, w.far_km, w.kind_by) * unknown,
                Town::Begun => ramp(km, far_spot_km, w.kind_by) * unknown,
                // (the national library is one of the kind, however well known)
                Town::No => far_kind(km),
            };
        }
        // three letters begin the names of countless villages ("Hnojné"), "Drogh" those of few;
        // with the continent in view, nothing whose name isn't complete yet is too far away
        let begun = rr < 0.95 && (far_spot_km >= w.far_km || geo && qlen > w.short_len);
        if !ctx.last_partial || begun || city {
            return 0.0;
        }
        let far_km = if geo { w.far_km } else { far_spot_km };
        w.far_typed * ramp(km, far_km, 300.0) * short_name * unknown
    };
    let sel = |text: f64, rr: f64, imp: f64, lon: f64, lat: f64, other: bool| {
        let mut s = w.sel_text * text + w.sel_rerank * rr + w.sel_factor * wimp * imp;
        if let Some(b) = bias {
            s += w.sel_factor * (1.0 - wimp) * decay(b, lon, lat);
        }
        if short && !other {
            s += w.short;
        }
        s
    };
    // … and for not being of the kind asked for: a pub called "Airport Tavern"
    let other_kind = |(k, v): (&str, &str), imp: f64| -> f64 {
        let less = if (k, v) == ("building", "yes") { w.some_building } else { w.other_kind };
        // (a village called like it isn't meant because its article is read a lot: Piscina, "swimming pool")
        let small = k == "place" && !matches!(v, "city" | "town" | "county" | "state" | "region" | "country" | "island");
        let imp = if small { 0.0 } else { imp };
        match kind_tags {
            Some(tags) if !kinds::is_one(tags, k, v) => less * (1.0 - ramp(imp, w.known, w.known_by)),
            _ => 0.0,
        }
    };
    // one of the kind counts as called just that, whatever its name
    let one_of_kind = |(k, v): (&str, &str)| {
        w.kind_name > 0.0 && !fuzzy && kind_tags.is_some_and(|tags| kinds::is_one(tags, k, v))
    };
    let kind_imp = |(k, v): (&str, &str)| if one_of_kind((k, v)) && kinds::everyday(k, v) { w.kind_imp } else { 1.0 };
    // Pre-selection without the documents' details (which query found it, importance, location):
    // those are the largest part of an index and rarely in memory.
    let postcodes = e.rules().postcodes(query);
    let postcode_words: HashSet<&String> =
        postcodes.iter().flat_map(|&(i, n)| &query.words[i..i + n]).collect();
    let postcodes: Vec<String> = postcodes.iter().map(|&(i, n)| query.words[i..i + n].concat()).collect();
    let pc_query = !postcodes.is_empty();
    let mut docs: Vec<(u32, Found, Doc)> = Vec::with_capacity(found.len());
    for (&id, fl) in found {
        if let Some(d) = missing.now(e.doc(id))?.flatten() {
            docs.push((id, *fl, d));
        }
    }
    missing.check()?;
    // a shop, a doctor or an office around the map is called what was typed ("hno" in the next
    // towns); a street or a hamlet isn't enough to put off "Hnojnice"
    let called_near = !fuzzy
        && docs.iter().any(|(_, fl, d)| {
            fl.rank == 3
                && d.flags & model::F_HIDDEN == 0
                && e.kv(d).0 != "highway"
                && !geographic(e.kv(d).0)
                && place(d, model::dec_coord(d.lon), model::dec_coord(d.lat)).0 <= w.called_km
        });
    let pre: Vec<(f64, u32, Found, Doc)> = docs
        .into_iter()
        .map(|(id, fl, d)| {
            let (lon, lat) = (model::dec_coord(d.lon), model::dec_coord(d.lat));
            let rank = if one_of_kind(e.kv(&d)) { 3 } else { fl.rank };
            let mut s = w.pre[rank as usize] + w.sel_factor * wimp * kind_imp(e.kv(&d)) * e.importance(&d);
            if let Some(b) = bias {
                s += w.sel_factor * (1.0 - wimp) * decay(b, lon, lat);
            }
            s -= w.sel_factor * border(place(&d, lon, lat), lon, lat, e.importance(&d));
            if !matches!(e.kv(&d), ("place", "city" | "town")) {
                s -= w.sel_factor * other_kind(e.kv(&d), e.importance(&d));
                // (of the kind or not: else the streets as far away would push the castle out)
                if kind_tags.is_some() {
                    s -= w.sel_factor * far_kind(place(&d, lon, lat).0);
                }
            }
            if pc_query && d.flags & model::F_POSTCODE != 0 {
                s += 50.0;
            }
            (s, id, fl, d)
        })
        .collect();
    // streets that may have the typed house number get their own quota
    let pre_n = (p.limit.max(6) * w.pre_n).max(40);
    let (mut streets, mut rest): (Vec<_>, Vec<_>) =
        pre.into_iter().partition(|(_, _, fl, d)| fl.hn && d.flags & model::F_HAS_HN != 0);
    // the best-known names with the typed words always stay, among them the places of exactly
    // that name (`best_known`, below): dozens of streets around the map score more here
    if rest.len() > pre_n {
        let mut known: Vec<(f64, usize)> = (0..rest.len())
            .filter(|&i| rest[i].2.rank == 3)
            .map(|i| (e.importance(&rest[i].3), i))
            .filter(|&(imp, _)| imp >= w.known_from)
            .collect();
        sort_by(&mut known, |a, b| b.0.total_cmp(&a.0).then(rest[a.1].1.cmp(&rest[b.1].1)));
        for &(_, i) in known.iter().take(w.best_known * 2) {
            rest[i].0 += 50.0;
        }
        // half the places are for what is of the kind asked for: dozens of towns begin with "Castel"
        let mut alike: Vec<usize> = (0..rest.len()).filter(|&i| one_of_kind(e.kv(&rest[i].3))).collect();
        sort_by(&mut alike, |&a, &b| rest[b].0.total_cmp(&rest[a].0).then(rest[a].1.cmp(&rest[b].1)));
        for &i in alike.iter().take(pre_n / 2) {
            // (more than any distance takes off)
            rest[i].0 += 1e6;
        }
    }
    for (list, n) in [(&mut streets, pre_n), (&mut rest, pre_n)] {
        keep_first(list, n, |a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
    }
    let pre = streets.into_iter().chain(rest);
    let mut cands: Vec<Cand> = Vec::with_capacity(pre_n * 2);
    let mut off_phrase: HashSet<u32> = HashSet::new();
    let mut part_cache: HashMap<u32, Vec<String>> = HashMap::new();
    // an address: which of its streets and houses are in the town typed
    let mut in_town = (!fuzzy && !readings.is_empty())
        .then(|| town::Found::new(readings, (&postcode_words, &postcodes), &ctx.same));
    for (_, id, fl, d) in pre {
        let fl = &fl;
        let (lon, lat) = (model::dec_coord(d.lon), model::dec_coord(d.lat));
        if let Some(b) = p.bbox
            && (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3])
        {
            continue;
        }
        let Some(mut info) = missing.now(e.info(id))?.flatten() else { continue };
        let (k, v) = e.kv(&d);
        if !tags_pass(&p.tags, k, v) {
            continue;
        }
        if !codes {
            info.n.retain(|k, _| k != "iata" && k != "icao");
        }
        if fuzzy {
            only_typed_right(&mut info.n, &query.words);
        }
        // (a house's street is this document)
        if !ctx.phrases.is_empty() {
            let names: Vec<String> = info.n.values().map(|n| format!(" {} ", text::norm_phrase(n))).collect();
            if !ctx
                .phrases
                .iter()
                .all(|alt| alt.iter().any(|ph| names.iter().any(|n| n.contains(ph.as_str()))))
            {
                off_phrase.insert(id);
                continue;
            }
        }
        let name_words = word_set(info.n.values());
        // A whole word or prefix in the name wins before address words are consulted.
        // For those names, avoid building a second set from the street and every locality.
        let mut ctx_words = HashSet::new();
        let unseen = |k: &str| k == "short" || k == "official";
        let shown_first = !fuzzy && !ctx.same.is_empty() && info.n.keys().any(|k| unseen(k));
        if fuzzy
            || shown_first
            || !query.words.iter().all(|w| name_words.iter().any(|n| n.starts_with(w.as_str())))
        {
            ctx_words = word_set(info.s.iter().flat_map(|s| s.values()));
            for t in &info.r {
                ctx_words.extend(t.split(' ').map(str::to_string));
            }
        }
        let (mut m, mut corrected) =
            matches(&query.words, &ctx.same, ctx.last_partial, &name_words, &ctx_words, fuzzy);
        // in other words ("st" for "saint") the names on the map decide when they have them all:
        // "Rue Saint-Antoine", officially "rue St. Antoinne"
        if shown_first {
            let shown = word_set(info.n.iter().filter(|(k, _)| !unseen(k)).map(|(_, n)| n));
            let by_shown = matches(&query.words, &ctx.same, ctx.last_partial, &shown, &ctx_words, false);
            if !by_shown.0.iter().any(|k| matches!(k, Match::None)) {
                (m, corrected) = by_shown;
            }
        }
        if fl.joined {
            let Some((first, count)) = info.h else { continue };
            let mut has = false;
            for (_, hn, _) in readings.iter().filter(|(_, hn, _)| has_addition(hn)) {
                has |= missing.now(find_hn(e, first, count, hn))?.flatten().is_some();
            }
            if !has {
                continue;
            }
        }
        // reranked as written in the name ("bd" in "Boulevard …")
        let as_named = (!fuzzy && corrected != query.words).then(|| q.with(corrected.join(" ")));
        // (a house number typed is no typo of a postcode)
        let as_named = as_named.or_else(|| {
            (fuzzy && fl.hn && corrected != query.words).then(|| {
                let mut words = corrected.clone();
                for (n, _) in &hn_wanted {
                    if let (Some(w), Some(typed)) = (words.get_mut(*n), query.words.get(*n)) {
                        w.clone_from(typed);
                    }
                }
                q.with(words.join(" "))
            })
        });
        let q = as_named.as_ref().unwrap_or(q);
        let qq = format!(" {} ", q.norm);
        let cov = coverage(&m, ctx.last_partial);
        let text_sel = idf.score(&m, ctx.last_partial);
        // the same over the complete words only (not the one being typed), for the final score
        let done = m.len().saturating_sub(ctx.typing);
        let text_done = idf.score(&m[..done], false);
        let imp = e.importance(&d);
        let hidden = d.flags & model::F_HIDDEN != 0;
        // an exact house number on this street: the address as its own candidate, for each
        // number typed that the street has ("Rue du 9 mai 1944 50B": 50B, not only 9), its
        // first reading the street has ("12 a": 12a, not 12 too)
        let slips =
            if fuzzy && fl.hn { slips(&query.words, &m, &hn_wanted, ctx.last_partial) } else { Some(0) };
        if let (true, Some(slips)) = (fl.hn && d.flags & model::F_HAS_HN != 0, slips) {
            let less = w.slip * f64::from(slips);
            if let Some((first, count)) = info.h {
                // the street's whole name is in the query: in the selection as much as a city
                // named in it, so that "Rue de Strassen 14" isn't crowded out by the numbers 14
                // of the town of Strassen ("Rue de la Chapelle 14, Strassen")
                let whole_street = whole_name(&info.n, &qq);
                let street_sel = if whole_street { w.sel_city } else { 0.0 };
                let mut his: Vec<(u64, usize)> = Vec::new();
                let mut highest = 0;
                let mut done: Vec<usize> = Vec::new();
                for (reading, (n, want)) in hn_wanted.iter().enumerate() {
                    if !done.contains(n)
                        && let Some(i) = missing.now(find_hn(e, first, count, want))?.flatten()
                    {
                        his.push((i, reading));
                        done.push(*n);
                    }
                }
                // a number typed that the street has no house of its own for: the range that
                // covers it ("8B": the house "8A-8C"), after every reading as written ("12 a":
                // the street's 12, not the "10-14" that covers 12a)
                for (reading, (n, want)) in hn_wanted.iter().enumerate() {
                    if !done.contains(n) {
                        let other = match countries::two_numbers(e.country(&d)) {
                            true => missing.now(find_hn_of_two(e, first, count, want))?.flatten(),
                            false => None,
                        };
                        let other = match other {
                            None => match missing.now(find_hn_range(e, first, count, want))? {
                                Some(Ok(i)) => Some(i),
                                Some(Err(n)) => {
                                    highest = n.max(highest);
                                    None
                                }
                                None => None,
                            },
                            some => some,
                        };
                        if let Some(i) = other {
                            his.push((i, reading));
                            done.push(*n);
                        }
                    }
                }
                sort(&mut his);
                his.dedup_by_key(|h| h.0);
                let has: Vec<usize> =
                    (0..hn_wanted.len()).filter(|&r| done.contains(&hn_wanted[r].0)).collect();
                if let (true, Some(town)) = (has.len() < hn_wanted.len(), &mut in_town) {
                    // (a conscription number, "1234/12", says nothing about the street)
                    let highest = if countries::two_numbers(e.country(&d)) { 0 } else { highest };
                    town.lacks(id, &info.n, &qq, has, highest);
                }
                for (i, reading) in his {
                    if let Some(h) = missing.now(e.house(i))?.flatten() {
                        let mut vw = view(e, &d, &info, &p.lang);
                        vw.street = vw.name.take();
                        vw.secondary.clear();
                        vw.others.clear();
                        vw.old.clear();
                        let number = h.number.as_str();
                        vw.housenumber = Some(text::norm_phrase(number));
                        // typed with a Latin letter for the Cyrillic or Greek one
                        if let Some(l) = translit::latin(number, "").map(|l| text::norm_phrase(&l))
                            && qq.contains(&format!(" {l} "))
                        {
                            vw.housenumber = Some(l);
                        }
                        if let Some(pc) = &h.postcode {
                            vw.terms.push(text::norm_phrase(pc));
                            vw.terms.push(text::norm_postcode(pc));
                        }

                        let (hlon, hlat) = (model::dec_coord(h.lon), model::dec_coord(h.lat));
                        let rr = rerank_street(w, q, &mut vw, &info.n);
                        let street_name = vw.street.clone().unwrap_or_default();
                        let hkey = format!("{street_name} {}", vw.housenumber.as_deref().unwrap_or(""));
                        let hparts = <[_; 2]>::from(missing.now(e.house_parts(i))?.unwrap_or_default());
                        let around = towns_around(e, &missing, &info, q, &street_name, &mut part_cache)?;
                        let hcity = if city_named(e, &missing, &info, q, &street_name, &mut part_cache)?
                            || hparts
                                .iter()
                                .flatten()
                                .any(|n| names_in_query(n.values(), q, &street_name))
                        {
                            Some(Named::Town)
                        } else if around.is_empty() {
                            None
                        } else if whole_street && city_named(e, &missing, &info, q, "", &mut part_cache)? {
                            // a street called like its village, and the municipality: the whole address
                            // ("Kremsbrücke 2 Krems in Kärnten")
                            Some(Named::Town)
                        } else {
                            Some(Named::Around)
                        };
                        if let Some(town) = &mut in_town {
                            let house = (Target::Hn(i), hlon, hlat, h.postcode.clone());
                            let street = (id, &info, &name_words, whole_street);
                            town.house(e, &missing, house, reading, street, (&hparts, &around))?;
                        }
                        // houses have (almost) no importance of their own, as in Photon: of
                        // many "Schulstraße 29" the nearest wins
                        let himp = w.hn_imp * imp;
                        cands.push(Cand {
                            target: Target::Hn(i),
                            lon: hlon,
                            lat: hlat,
                            imp: himp,
                            cov: 1.0,
                            tx: idf.name_word.iter().take(query.words.len().saturating_sub(ctx.typing)).sum(),
                            rr,
                            sel: sel(all_words, rr, himp, hlon, hlat, false)
                                + w.addr * w.sel_factor
                                + street_sel
                                - w.sel_rerank * less
                                - w.sel_factor * border(place(&d, hlon, hlat), hlon, hlat, himp),
                            called: rr,
                            less: less + far_typed(place(&d, hlon, hlat).0, Town::No, true, hcity.is_some(), rr, himp),
                            all: true,
                            sure: rr,
                            street: None,
                            other: false,
                            group: None,
                            city: hcity,
                            key: hkey,
                            what: String::new(),
                            place: place(&d, hlon, hlat),
                            lies: Lies::No,
                        });
                    }
                }
            }
        }
        if let (true, true, Some(town)) = (fl.hn, d.flags & model::F_HAS_HN == 0, &mut in_town) {
            town.lacks(id, &info.n, &qq, Vec::new(), 0);
        }
        if hidden || cov <= 0.0 {
            continue;
        }
        // a street merged from several ways: the part nearest to the map view
        let (lon, lat) = match bias {
            Some(b) if !info.pts.is_empty() => info
                .pts
                .iter()
                .map(|p| (p[0] as f64, p[1] as f64))
                .chain([(lon, lat)])
                .min_by(|a, c| dist_km(b.lon, b.lat, a.0, a.1).total_cmp(&dist_km(b.lon, b.lat, c.0, c.1)))
                .unwrap_or((lon, lat)),
            _ => (lon, lat),
        };
        let other = d.kind == 8;
        let mut vw = view(e, &d, &info, &p.lang);
        // a postcode document whose postcode was typed ("97080 Würzburg", "1012 AB")
        let pc_hit = d.flags & model::F_POSTCODE != 0
            && info.n.get("default").is_some_and(|n| {
                let pc = text::norm_postcode(n);
                query.words.contains(&pc)
                    || postcodes.contains(&pc)
                    || text::norm_postcode(&query.words.join("")).starts_with(&pc)
            });
        let (rr, sure) = if fl.sight {
            // A whole name in other words. Keep the text score of the words actually on
            // the map, and give the inferred match the discount of a rewritten query.
            (1.0 - w.split, 1.0 - w.split)
        } else if fuzzy && corrected != query.words {
            // a typo: rerank as if the matched words had been typed
            let rr = typo_rerank(w, &query.words, &corrected, ctx.last_partial, &info.n, &ctx_words, &vw);
            (rr, rr)
        } else {
            let rr = match &info.s {
                Some(street) => rerank_street(w, q, &mut vw, street),
                None => rerank::rerank(w, q, &vw),
            };
            let known = rr < w.strong_near || vw.others.is_empty();
            (rr, if known { rr } else { rr.min(rerank::rerank_shown(w, q, &vw)) })
        };
        let name_n = vw.local.unwrap_or_default();
        let all = fl.sight || m
            .iter()
            .all(|k| matches!(k, Match::NameWord | Match::NamePrefix | Match::CtxWord | Match::CtxPrefix));
        // (a street here only for its houses, `street_filter`, isn't shown: it ends no search)
        let kind = model::kind_name(d.kind);
        let for_houses = fl.hn && !p.layers.is_empty() && !p.layers.iter().any(|l| l == kind);
        let (rr, sure) = if pc_hit { (rr + w.postcode, sure + w.postcode) } else { (rr, sure) };
        // Photon's name.prefix field: the name starts with what was typed ("Hauptstraße" for
        // "Haupt", before "Landpension Haupt"); in the selection only
        let starts = !q.norm.is_empty()
            && std::iter::once(vw.name.as_ref())
                .flatten()
                .chain(&vw.secondary)
                .chain(&vw.others)
                .chain(&vw.old)
                .any(|n| n.starts_with(&q.norm));
        let away = place(&d, lon, lat);
        // also when it has the city in its own name ("IHK Ulm")
        let there = city_named(e, &missing, &info, q, "", &mut part_cache)?
            || !towns_around(e, &missing, &info, q, "", &mut part_cache)?.is_empty();
        // then a village or a sight whose name only begins so is as far away as a shop would be
        let begins = matches!(m.last(), Some(Match::NamePrefix));
        let geo = geographic(k) && !(called_near && begins);
        // (not one a typo leads to, "parks" to Paris, nor by a name that isn't shown: Tübingen is a
        // "Universitätsstadt")
        let town = match (k, v) {
            _ if fuzzy => Town::No,
            ("place", "city" | "town") if rr >= 0.95 => Town::Called,
            ("place", "city" | "town") if vw.name.as_ref().is_some_and(|n| n.starts_with(&q.norm)) => Town::Begun,
            _ => Town::No,
        };
        // (a town shown by that name isn't too much either: near, and a larger one at home when asked for
        // what is meant anywhere)
        let named = matches!(town, Town::Called) && vw.name.as_ref() == Some(&q.norm);
        // (as far away as one of the kind would be: Radnice in Czechia isn't nearer than the next "radnice")
        let unlike = other_kind((k, v), imp)
            + if kind_tags.is_some() && matches!(town, Town::Called) {
                far_kind(away.0) * (1.0 - ramp(imp, w.known, w.known_by))
            } else {
                0.0
            };
        let unlike = match away {
            (_, false) if named && bias.is_none() && imp >= w.kind_town => 0.0,
            (km, _) if named => unlike * ramp(km, 50.0, 50.0),
            _ => unlike,
        };
        let alike = one_of_kind((k, v));
        let called = if alike { 1.0 } else { rr };
        let far = far_typed(away.0, town, geo, there, rr, imp) + unlike;
        let city = if city_named(e, &missing, &info, q, name_n.as_str(), &mut part_cache)? {
            Some(Named::Town)
        } else {
            let around = towns_around(e, &missing, &info, q, name_n.as_str(), &mut part_cache)?;
            (!around.is_empty()).then_some(Named::Around)
        };
        // (after `far_typed`, which asks how well known it is)
        let imp = imp * kind_imp((k, v));
        cands.push(Cand {
            target: Target::Doc(id),
            lon,
            lat,
            imp,
            cov,
            tx: text_done,
            rr,
            sel: sel(text_sel, called, imp, lon, lat, other)
                + if starts || alike { w.sel_start } else { 0.0 }
                + if called >= 0.95 { w.sel_exact } else { 0.0 }
                - w.sel_factor * (border(away, lon, lat, imp) + far),
            less: far,
            called,
            all: all && !for_houses,
            sure,
            // (F_STREET is also a bus stop's: everything OSM has as highway=*)
            street: (kind == "street").then(|| whole_name(&info.n, &qq)),
            other,
            group: feature_class(&info.o, &info.k)
                .and_then(|c| info.n.get("default").map(|_| (name_n.clone(), c))),
            city,
            key: name_n,
            what: match (city.is_some(), kind) {
                (false, _) => String::new(),
                (true, "street") => kind.to_string(),
                _ => sort_of(&info.k, &info.v),
            },
            place: away,
            lies: lies(d.kind, &info, k, e.importance(&d)),
        });
    }
    missing.check()?;
    // the query names the result's city: Photon's collector weighs city terms three times
    // county or state terms
    for c in &mut cands {
        c.sel += match c.city {
            Some(Named::Town) => w.sel_city,
            Some(Named::Around) => w.sel_city_around,
            None => 0.0,
        };
    }
    // houses of other towns, whose district has the name of the town typed, after the street there
    let best_house = cands
        .iter()
        .filter(|c| matches!(c.target, Target::Hn(_)))
        .max_by(|a, b| a.sel.total_cmp(&b.sel).then(b.target.cmp(&a.target)))
        .map(|c| c.target);
    let (before, look) = match &mut in_town {
        Some(town) => town.before(e, best_house)?,
        None => Default::default(),
    };
    // an address or a good name match: no typo search
    let strong = cands.iter().any(|c| matches!(c.target, Target::Hn(_)) || (c.all && c.sure >= w.strong));
    // near the map (anywhere without location bias): an address, or a fair name match
    let near = cands.iter().any(|c| {
        (matches!(c.target, Target::Hn(_)) || (c.all && c.sure >= w.strong_near))
            && bias.is_none_or(|b| decay(b, c.lon, c.lat) >= 0.5)
    });
    let here = |c: &&Cand| c.street.is_some() && bias.is_none_or(|b| decay(b, c.lon, c.lat) >= 0.5);
    let streets = cands.iter().filter(here).filter(|c| c.street == Some(true)).map(|c| c.target).collect();
    sort_by(&mut cands, |a, b| b.sel.total_cmp(&a.sel).then(a.target.cmp(&b.target)));
    // Photon reranks the best `limit * 1.5`; the next ones follow in selection order, as a
    // reserve for when duplicates are removed
    // Photon's index has one document per way, so for a short prefix its candidates are
    // crowded with nearby street segments; we merged those, and keep fewer for short queries
    let ext = if qlen <= w.short_len { w.ext_short } else { w.ext };
    // a few letters typed: what is near the map matters more than how well-known a place is
    let imp_factor =
        if bias.is_some() && ctx.last_partial && qlen <= w.prefix_len { w.imp_prefix } else { 1.0 };
    let keep = ((p.limit.max(6) as f64) * ext).round() as usize;
    let mut keep = keep.max(p.limit);
    // the two best-known places of exactly that name are ranked whatever is around the map:
    // "Krakau" isn't crowded out by the streets and stops called so in the next towns
    let mut known: Vec<usize> =
        (0..cands.len()).filter(|&i| cands[i].rr >= 0.95 && cands[i].imp >= w.known_from).collect();
    sort_by(&mut known, |&a, &b| cands[b].imp.total_cmp(&cands[a].imp).then(a.cmp(&b)));
    known.truncate(w.best_known);
    // … and the best street of the town typed, in addition to the others
    let street = (0..cands.len())
        .filter(|&i| matches!(cands[i].target, Target::Doc(id) if before.streets.contains(&id)))
        .max_by(|&a, &b| cands[a].sel.total_cmp(&cands[b].sel).then(b.cmp(&a)));
    if let Some(i) = street.filter(|i| !known.contains(i)) {
        known.push(i);
        keep += usize::from(i >= keep);
    }
    let head = keep.min(cands.len());
    sort(&mut known);
    for i in known {
        // to the front: the last ones of the head become the first of the reserve
        cands[..=i].rotate_right(1);
    }
    cands.truncate(keep + p.limit * w.reserve);
    // the segments of one feature (same name and class) share the highest importance among
    // them, so that the one nearest to the map comes first
    if w.group_imp > 0.0 {
        let mut best: HashMap<(String, &'static str), f64> = HashMap::new();
        for c in &cands {
            if let Some(g) = &c.group {
                let e = best.entry(g.clone()).or_insert(0.0);
                *e = e.max(c.imp);
            }
        }
        for c in &mut cands {
            if let Some(g) = &c.group {
                c.imp = best[g];
            }
        }
    }
    // a street name typed in full ("Rijksweg", "Bahnhofstraße"): its streets share the
    // highest importance among them, so the one nearest to the map comes first (a primary
    // road elsewhere isn't what someone looking at this area means); only those near enough
    // for the location to count (from far away the best-known one is meant)
    // only from street-level zooms on (someone looking at a neighbourhood) and not for typos
    if let (true, Some(b)) = (w.street_group > 0.0 && p.zoom >= 13 && !fuzzy, bias) {
        let mut best: HashMap<&str, f64> = HashMap::new();
        for c in cands.iter().filter(|c| c.rr >= 0.95) {
            if let Some((name, "highway")) = &c.group {
                let e = best.entry(name.as_str()).or_insert(0.0);
                *e = e.max(c.imp);
            }
        }
        let best: HashMap<String, f64> = best.into_iter().map(|(k, v)| (k.to_string(), v)).collect();
        for c in cands.iter_mut().filter(|c| c.rr >= 0.95 && b.score(c.lon, c.lat) >= w.street_group) {
            if let Some((name, "highway")) = &c.group
                && let Some(&m) = best.get(name)
            {
                c.imp = m;
            }
        }
    }
    // same name and sort in the named city (a bank's branches and its head office): proximity
    // decides, not importance. Not a sight and the stops named after it
    if w.city_group > 0.0 {
        let mut best: HashMap<(String, String), f64> = HashMap::new();
        for c in cands.iter().filter(|c| c.city.is_some() && matches!(c.target, Target::Doc(_)) && !c.key.is_empty()) {
            let e = best.entry((c.key.clone(), c.what.clone())).or_insert(0.0);
            *e = e.max(c.imp);
        }
        for c in cands.iter_mut().filter(|c| c.city.is_some() && matches!(c.target, Target::Doc(_))) {
            if let Some(&m) = best.get(&(c.key.clone(), c.what.clone())) {
                c.imp = m;
            }
        }
    }
    // a named place whose name is the address (a shop called "Hauptstraße 5") before the
    // bare house at that address
    let named: Vec<(String, f64, f64)> = cands
        .iter()
        .filter(|c| matches!(c.target, Target::Doc(_)))
        .map(|c| (text::norm_phrase(&c.key), c.lon, c.lat))
        .collect();
    let shadowed: HashSet<usize> = cands
        .iter()
        .enumerate()
        .filter(|(_, c)| matches!(c.target, Target::Hn(_)))
        .filter(|(_, c)| {
            let k = text::norm_phrase(&c.key);
            named.iter().any(|(n, lon, lat)| *n == k && dist_km(*lon, *lat, c.lon, c.lat) < 0.2)
        })
        .map(|(i, _)| i)
        .collect();
    let max_cov = cands[..head].iter().map(|c| c.cov).fold(0.0, f64::max).max(1e-9);
    let max_tx = cands[..head].iter().map(|c| c.tx).fold(0.0, f64::max).max(1e-9);
    let mut hits: Vec<Hit> = cands
        .iter()
        .enumerate()
        .map(|(rank, c)| {
            // Photon's whole-name match (field.name.full) weighs a lot in its text score
            let text = w.text * c.cov / max_cov
                + w.text_idf * c.tx / max_tx
                + if c.called >= 0.95 && c.target != Target::Hn(0) { w.text_exact } else { 0.0 };
            let loc = bias.map(|b| b.score(c.lon, c.lat)).unwrap_or(0.0);
            let addr = if !matches!(c.target, Target::Hn(_)) {
                0.0
            } else if shadowed.contains(&rank) {
                -0.05
            } else {
                w.addr
            };
            let city = match c.city {
                Some(Named::Town) => w.city,
                Some(Named::Around) => w.city_around,
                None => 0.0,
            };
            // … unless the name is exactly what was typed ("Kall" the town)
            let imp = if c.called >= 0.95 { c.imp } else { c.imp * imp_factor };
            // Photon's short queries demote objects of type "other" (POIs, land use …)
            let kind = if short && !c.other { w.short_final } else { 0.0 };
            let away = border(c.place, c.lon, c.lat, c.imp) + c.less;
            let s = text + c.called + imp + loc + addr + kind + city - away - if rank >= head { 100.0 + rank as f64 } else { 0.0 };
            let debug = p.debug.then(|| {
                let [s, text, rr, imp, loc, addr, away, sel] = [s, text, c.called, imp, loc, addr, away, c.sel].map(thousandths);
                let home = home_cc.unwrap_or("");
                format!("score {s} = text {text} + rerank {rr} + importance {imp} + location {loc} + address {addr} - away {away}; home {home}; selection {sel}")
            });
            Hit { target: c.target, score: s, lon: c.lon, lat: c.lat, debug }
        })
        .collect();
    sort_by(&mut hits, |a, b| b.score.total_cmp(&a.score).then(a.target.cmp(&b.target)));
    street_first(&mut hits, &before);
    let called = cands.iter().filter(|c| !matches!(c.lies, Lies::No));
    town_first(&mut hits, &called.map(|c| (c.target, (c.key.as_str(), c.called, c.lies))).collect(), w.town_first);
    Ok(Scored { hits, strong, near, streets, off_phrase, look })
}

/// Puts the best street of the town typed before the houses of other towns (`town`): it takes the
/// place of the best of them, but stays after houses that are as typed. Those on a street of
/// another name only count if they come before the best one too.
fn street_first(hits: &mut [Hit], before: &town::Before) {
    let elsewhere = |h: &Hit| before.houses.contains(&h.target);
    let Some(first) = hits.iter().position(elsewhere) else { return };
    let house = hits[first].score;
    let is_street = |h: &Hit| matches!(h.target, Target::Doc(id) if before.streets.contains(&id));
    let Some(at) = hits.iter().position(is_street).filter(|&i| hits[i].score <= house) else { return };
    let Target::Doc(street) = hits[at].target else { return };
    let as_typed = |i: usize, h: &Hit| i < first || !before.unlike.contains(&(street, h.target));
    let here = hits[..at].iter().enumerate();
    let here = here.filter(|(i, h)| matches!(h.target, Target::Hn(_)) && !elsewhere(h) && as_typed(*i, h));
    // (before others with the same score)
    let score = here.map(|(_, h)| h.score - 0.001).fold(house + 0.0005, f64::min).max(hits[at].score);
    let less = house - score + 0.001;
    for (i, h) in hits.iter_mut().enumerate() {
        let (was, note) = (h.score, if i == at { "in the town typed" } else { "another town" });
        if i == at {
            h.score = score;
        } else if elsewhere(h) {
            h.score -= less;
        } else {
            continue;
        }
        if let Some(d) = &mut h.debug {
            d.push_str(&format!("; {note}: {:+.3}", h.score - was));
        }
    }
    sort_by(hits, |a, b| b.score.total_cmp(&a.score).then(a.target.cmp(&b.target)));
}

/// What a result is to another of the same name around it or in it.
#[derive(Clone, Copy)]
enum Lies {
    /// a county or state: its extent and importance
    Around([f64; 4], f64),
    /// a city, town or village (no part of one): its importance, and whether it is tagged as less than a town
    In(f64, bool),
    No,
}

fn lies(kind: u8, info: &model::Info, key: &str, importance: f64) -> Lies {
    match (model::kind_name(kind), info.e) {
        _ if !matches!(key, "place" | "boundary") => Lies::No,
        ("county" | "state", Some(e)) => Lies::Around(e, importance),
        ("city", _) => Lies::In(importance, matches!(info.v.as_str(), "village" | "hamlet" | "isolated_dwelling")),
        // (the node of a city whose municipality is another place: Konya)
        ("district", _) if key == "place" && matches!(info.v.as_str(), "city" | "town") => Lies::In(importance, false),
        _ => Lies::No,
    }
}

/// Puts a town before the county or state around it that has its name: "Pisa" is the city, not the middle
/// of its province, 30 km away. Not a place that is much less important than the area (by `less`, a village by
/// half of it): Doubs is the département, not a village on the same river.
fn town_first(hits: &mut [Hit], called: &HashMap<Target, (&str, f64, Lies)>, less: f64) {
    let mut at = 0;
    while at < hits.len() {
        if let Some(&(name, area, Lies::Around(extent, known))) = called.get(&hits[at].target) {
            let town = hits[at + 1..].iter().position(|h| {
                matches!(called.get(&h.target), Some(&(n, typed, Lies::In(importance, village)))
                    if n == name && importance >= known - if village { less / 2.0 } else { less } && typed >= area.min(0.95))
                    && near_extent(Some(extent), h.lon, h.lat)
            });
            if let Some(i) = town {
                // (more than the area's: with typos they are sorted once more)
                let score = hits[at].score + 1e-9;
                hits[at..=at + 1 + i].rotate_right(1);
                hits[at].score = score;
                if let Some(d) = &mut hits[at].debug {
                    d.push_str("; before the area around it");
                }
                at += 1;
            }
        }
        at += 1;
    }
}

/// A number with three decimals. (Rust's own way, exact to any digit, is 5 kB more to download.)
fn thousandths(v: f64) -> String {
    let n = (v * 1000.0).round() as i64;
    format!("{}{}.{:03}", if n < 0 { "-" } else { "" }, n.abs() / 1000, n.abs() % 1000)
}

/// Whether an airport's codes ("FRA", "EDDF", names of their own kind) count as its names: for
/// a query in capitals or a tag-filtered one (the apps' airport lookup, `aeroway:aerodrome`). In small letters "ber"
/// and "ams" are the start of "Berlin" and "Amsterdam", which an exact code match would beat.
fn airport_codes_count(p: &SearchParams) -> bool {
    let q = p.q.trim();
    p.tags.iter().any(|t| t.kind != TagKind::Exclude)
        || ((3..=4).contains(&q.len())
            && q.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
            && q.chars().any(|c| c.is_ascii_uppercase()))
}

/// A typo search corrects words to those of a place's names, but not to its abbreviations and
/// official names, which nobody sees: "hhu düseldorf" is the university, but "Verdun" not the
/// town Verden (Aller), "Verden" for short.
fn only_typed_right(names: &mut Names, words: &[String]) {
    for k in ["short", "official"] {
        let Some(all) = names.remove(k) else { continue };
        let typed = |n: &&str| text::norm_phrase(n).split(' ').all(|w| words.iter().any(|q| q == w));
        let typed: Vec<&str> = all.split(';').filter(typed).collect();
        if !typed.is_empty() {
            names.insert(k.into(), typed.join(";"));
        }
    }
}

/// What `score` found: the hits, whether one matched well (no typo search), whether one near the
/// map did, and the candidates left out for not having the words written apart next to each
/// other (`Ctx.phrases`).
struct Scored {
    hits: Vec<Hit>,
    strong: bool,
    near: bool,
    /// the streets near the map whose whole name was typed
    streets: HashSet<Target>,
    off_phrase: HashSet<u32>,
    /// the houses found are elsewhere, and no candidate is their street in the town typed
    look: Option<town::Look>,
}

/// `score`, with the streets of the town typed that the cheap questions left out: they ask for the
/// most important streets with numbers, whose county may be called like the town. Without a house, also the
/// streets that have no numbers.
#[allow(clippy::too_many_arguments)]
fn score_in_town(
    e: &dyn Index,
    p: &SearchParams,
    ctx: &Ctx,
    q: &rerank::Query,
    found: &mut HashMap<u32, Found>,
    readings: &[(usize, String, Vec<String>)],
    bias: Option<&Bias>,
    short: bool,
) -> Answer<Scored> {
    let scored = score(e, p, ctx, q, found, readings, bias, short, false)?;
    let wanted = |l: &String| l == "street" || l == "house";
    let filtered = !p.tags.is_empty() || !(p.layers.is_empty() || p.layers.iter().any(wanted));
    if filtered || e.out_of_time() {
        return Ok(scored);
    }
    let shown = p.layers.is_empty() || p.layers.iter().any(|l| l == "street");
    if shown && !readings.is_empty() && !scored.hits.iter().any(|h| matches!(h.target, Target::Hn(_))) {
        let mut more = streets_without_numbers(ctx, p, readings)?;
        more.retain(|id| found.get(id).is_none_or(|f| !f.hn || f.joined));
        if more.is_empty() {
            return Ok(scored);
        }
        // (the town typed is theirs: they fit without the house too)
        for id in &more {
            found.entry(*id).or_default().joined = false;
        }
        add(found, more, 1, true);
        return score(e, p, ctx, q, found, readings, bias, short, false);
    }
    let Some(look) = scored.look.as_ref() else { return Ok(scored) };
    let layer = |l: &str| Filter { layers: vec![l.into()], ..ctx.filter.clone() };
    let (city, street) = (layer("city"), layer("street"));
    let country = Some(look.country.as_str());
    let towns = Ask { filter: &city, country, ..ctx.ask(ctx.needs(&look.town, Part::NameWord)) };
    let missing = Missing::default();
    let mut more = Vec::new();
    for id in e.first_k(&towns, 2)?.ids {
        let Some(town) = missing.now(e.doc(id))?.flatten() else { continue };
        let (lon, lat) = (model::dec_coord(town.lon), model::dec_coord(town.lat));
        let mut words = ctx.needs(&look.street, Part::NamePrefix);
        words.extend(ctx.needs(&look.town, Part::Anywhere));
        let cells = Some(Cells::around(lon, lat, 12, 2));
        let streets = Ask { filter: &street, country, cells, ..ctx.ask(words) };
        more.extend(missing.now(e.first_k(&streets, e.weights().k_local))?.unwrap_or_default().ids);
    }
    missing.check()?;
    more.retain(|id| found.get(id).is_none_or(|f| !f.hn));
    if more.is_empty() {
        return Ok(scored);
    }
    add(found, more, 2, true);
    score(e, p, ctx, q, found, readings, bias, short, false)
}

/// Index of the house number `want` (normalized) in a street's block (sorted by normalized number).
pub fn find_hn(e: &dyn Index, first: u64, count: u32, want: &str) -> Answer<Option<u64>> {
    let (mut lo, mut hi) = (0u64, count as u64);
    while lo < hi {
        let mid = (lo + hi) / 2;
        let Some(t) = e.house_number(first + mid)? else { return Ok(None) };
        match t.as_str().cmp(want) {
            std::cmp::Ordering::Less => lo = mid + 1,
            std::cmp::Ordering::Greater => hi = mid,
            std::cmp::Ordering::Equal => return Ok(Some(first + mid)),
        }
    }
    Ok(None)
}

/// Index of the house with two numbers ("1234/12") of which one is `want`.
fn find_hn_of_two(e: &dyn Index, first: u64, count: u32, want: &str) -> Answer<Option<u64>> {
    let mut best = None;
    for i in first..first + count as u64 {
        if let Some(rank) = e.house_number(i)?.and_then(|t| hn_one_of_two(&t, want)) {
            best = best.into_iter().chain([(rank, i)]).min();
        }
    }
    Ok(best.map(|(_, i)| i))
}

/// Index of a house number range in a street's block that covers the house number `want`
/// (normalized; `hn_range_covers`): for a number the street has no house of its own for
/// (`find_hn`), the house of a range ("8B" in "8A-8C"). Reads the block from the start. Without such
/// a range: the highest number of the street (0: it has none that is just a number).
fn find_hn_range(e: &dyn Index, first: u64, count: u32, want: &str) -> Answer<Result<u64, u32>> {
    let mut highest = 0;
    if hn_number(want).is_none() {
        return Ok(Err(highest));
    }
    for i in first..first + count as u64 {
        if let Some(t) = e.house_number(i)? {
            if hn_range_covers(&t, want) {
                return Ok(Ok(i));
            }
            highest = highest.max(hn_number(&t).map_or(0, |n| n.0));
        }
    }
    Ok(Err(highest))
}

/// This is one of its names (`typed` is folded).
fn is_name(names: &Names, typed: &str) -> bool {
    let names = names.values().flat_map(|n| n.split(';')).flat_map(|n| n.split(" - "));
    names.map(text::norm_phrase).any(|n| n == typed)
}

/// The query has one of these names, but with one letter where the name has two of it, or the other way round.
fn is_doubled(names: &Names, query: &str) -> bool {
    let once = |s: &str| {
        let mut s: Vec<char> = s.chars().collect();
        s.dedup();
        format!(" {} ", s.into_iter().collect::<String>())
    };
    let (typed, typed_once) = (format!(" {query} "), once(query));
    let names = names.values().flat_map(|n| n.split(';')).flat_map(|n| n.split(" - ")).map(text::norm_phrase);
    names.filter(|n| !n.is_empty()).any(|n| !typed.contains(&format!(" {n} ")) && typed_once.contains(&once(&n)))
}

/// How far a house may be from the village typed with it, in km.
const VILLAGE_KM: f64 = 10.0;
/// Villages of one name that are looked at: the best known, and as many of the map's country and around the map.
const VILLAGES: usize = 8;

/// The houses "street number village" may mean when no address has all of these words: official registers and
/// the post write a village that OSM's addresses only know as a part of its municipality. The village is a place
/// of its own, so the house is on the street of that name around it.
fn near_village(
    e: &dyn Index,
    p: &SearchParams,
    ctx: &Ctx,
    readings: &[(usize, String, Vec<String>)],
    bias: Option<&Bias>,
) -> Answer<Vec<Hit>> {
    let w = e.weights();
    let layers =
        |l: &[&str]| Filter { layers: l.iter().map(|l| l.to_string()).collect(), ..ctx.filter.clone() };
    let (places, streets) = (layers(&["city", "district", "locality"]), layers(&["street"]));
    let missing = Missing::default();
    // the villages of a split and the streets around them: each once, for all forms of the number ("15-17", "15/17")
    type Near = (Vec<(f64, f64, f64, u32)>, HashMap<u32, Found>);
    let mut asked: HashMap<(&[String], &[String]), Near> = HashMap::new();
    for (i, hn, rest) in readings {
        let n = rest.len();
        // the words after the number, else up to three at the end ("15 Rue Haute Autelbas") or at the start
        let splits: Vec<(&[String], &[String])> = match *i {
            0 => (1..=3.min(n.saturating_sub(1))).map(|k| (&rest[..n - k], &rest[n - k..])).collect(),
            i if i < n => vec![(&rest[..i], &rest[i..])],
            _ => (1..=3.min(n.saturating_sub(1))).map(|k| (&rest[k..], &rest[..k])).collect(),
        };
        for (street, village) in splits {
            if e.out_of_time() {
                missing.check()?;
                return Ok(Vec::new());
            }
            let name = street.join(" ");
            let (at, found) = match asked.entry((street, village)) {
                Entry::Occupied(known) => &*known.into_mut(),
                Entry::Vacant(new) => {
                    let ask = Ask { filter: &places, ..ctx.ask(ctx.needs(village, Part::NameWord)) };
                    let first = missing.now(e.first_k(&ask, VILLAGES))?.unwrap_or_default();
                    let mut ids = first.ids;
                    if !first.all {
                        let home = ctx.home.map(|_| Ask { country: ctx.home, ..ask.clone() });
                        let around = bias.map(|b| Ask { cells: Some(Cells::around(b.lon, b.lat, 10, 1)), ..ask });
                        for ask in home.into_iter().chain(around) {
                            ids.extend(missing.now(e.first_k(&ask, VILLAGES))?.unwrap_or_default().ids);
                        }
                    }
                    sort(&mut ids);
                    ids.dedup();
                    let typed = village.join(" ");
                    let (mut at, mut found) = (Vec::new(), HashMap::new());
                    let mut blocks: Vec<Cells> = Vec::new();
                    for id in ids {
                        let (Some(d), Some(info)) =
                            (missing.now(e.doc(id))?.flatten(), missing.now(e.info(id))?.flatten())
                        else {
                            continue;
                        };
                        if !is_name(&info.n, &typed) {
                            continue;
                        }
                        let (lon, lat) = (model::dec_coord(d.lon), model::dec_coord(d.lat));
                        // of villages with one name that of the map, and of its country
                        let abroad = ctx.home.is_some_and(|h| !info.cc.eq_ignore_ascii_case(h));
                        let here = bias.map_or(0.0, |b| b.score(lon, lat)) - if abroad { w.abroad } else { 0.0 };
                        at.push((lon, lat, here, info.a[2]));
                        let cells = Cells::around(lon, lat, 12, 2);
                        if !blocks.contains(&cells) {
                            blocks.push(cells);
                        }
                    }
                    for cells in blocks {
                        let words = ctx.needs(street, Part::NamePrefix);
                        let ask = Ask { streets: true, filter: &streets, cells: Some(cells), ..ctx.ask(words) };
                        for id in missing.now(e.first_k(&ask, w.k_local))?.unwrap_or_default().ids {
                            // (exactly this street: its houses don't have to be looked for else)
                            if missing.now(e.info(id))?.flatten().is_some_and(|info| is_name(&info.n, &name)) {
                                add(&mut found, vec![id], 2, true);
                            }
                        }
                    }
                    new.insert((at, found))
                }
            };
            if found.is_empty() {
                continue;
            }
            // the address without its village
            let one = [(street.len(), hn.clone(), street.to_vec())];
            let words = [street, std::slice::from_ref(hn)].concat();
            let sctx = Ctx {
                e,
                query: &Words::spaced(words),
                same: Vec::new(),
                whole: false,
                last_partial: false,
                typing: 0,
                phrases: Vec::new(),
                filter: ctx.filter.clone(),
                cells: Vec::new(),
                has_bias: ctx.has_bias,
                home: ctx.home,
            };
            let q = rerank::Query::new(&format!("{name} {hn}"));
            let Some(scored) = missing.now(score(e, p, &sctx, &q, found, &one, bias, false, false))? else {
                continue;
            };
            let best = scored.hits.first().map_or(0.0, |h| h.score);
            let mut hits: Vec<(f64, f64, Hit)> = Vec::new();
            for h in scored.hits {
                let Target::Hn(house) = h.target else { continue };
                let Some(house) = missing.now(e.house(house))?.flatten() else { continue };
                let (lon, lat) = (model::dec_coord(house.lon), model::dec_coord(house.lat));
                let Some(street) = missing.now(e.info(house.street))?.flatten() else { continue };
                // (in the village's own municipality, as far as both are known)
                let away = |town: u32| if town != 0 && street.a[2] != 0 && town != street.a[2] { 0.3 } else { 0.0 };
                let near = at.iter().map(|&(x, y, here, town)| (dist_km(lon, lat, x, y), here - away(town)));
                let near = near.filter(|&(km, _)| km <= VILLAGE_KM);
                if let Some((km, here)) = near.max_by(|a, b| (a.1 - 0.05 * a.0).total_cmp(&(b.1 - 0.05 * b.0))) {
                    hits.push((km, here, h));
                }
            }
            let most = hits.iter().map(|h| h.1).fold(f64::MIN, f64::max);
            if !hits.is_empty() {
                missing.check()?;
                // (the nearest first, whatever their streets' importance)
                return Ok(hits
                    .into_iter()
                    .map(|(km, here, mut h)| {
                        let score = best - w.split - 0.05 * km - (most - here);
                        if let Some(d) = &mut h.debug {
                            d.push_str(&format!("; {km:.1} km from {:?}: {:+.3}", village.join(" "), score - h.score));
                        }
                        h.score = score;
                        h
                    })
                    .collect());
            }
        }
    }
    missing.check()?;
    Ok(Vec::new())
}

/// A house whose own quarter has these words in its name ("fener", "Fener Mah.").
fn in_quarter(e: &dyn Index, h: &Hit, quarter: &[String]) -> Answer<bool> {
    let Target::Hn(i) = h.target else { return Ok(false) };
    let (part, district) = e.house_parts(i)?;
    Ok([part, district].iter().flatten().any(|n| {
        let words = word_set(n.values());
        quarter.iter().all(|w| words.contains(w))
    }))
}

/// Whether the house's town, with its quarters, has all of these words in its names (at least one).
fn in_town<'a>(e: &dyn Index, house: u64, words: impl Iterator<Item = &'a String>) -> Answer<bool> {
    let (part, district) = e.house_parts(house)?;
    let mut names: Vec<Names> = [part, district].into_iter().flatten().collect();
    let street = match e.house(house)? {
        Some(h) => e.info(h.street)?,
        None => None,
    };
    // (locality, district, city)
    for id in street.iter().flat_map(|info| &info.a[..3]).filter(|id| **id != 0) {
        names.extend(e.part(*id)?);
    }
    let town = word_set(names.iter().flat_map(|n| n.values()));
    let mut words = words.peekable();
    Ok(words.peek().is_some() && words.all(|w| town.contains(w)))
}

/// The code of the country a hit is in.
fn country_of(e: &dyn Index, h: &Hit) -> Answer<Option<String>> {
    let id = match h.target {
        Target::Doc(id) => Some(id),
        Target::Hn(i) => e.house(i)?.map(|house| house.street),
    };
    Ok(match id {
        Some(id) => e.info(id)?.map(|info| info.cc),
        None => None,
    })
}

/// Whether a document is one of these postcodes itself (each in one word).
fn is_postcode(e: &dyn Index, id: u32, postcodes: &[String]) -> Answer<bool> {
    if !e.doc(id)?.is_some_and(|d| d.flags & model::F_POSTCODE != 0) {
        return Ok(false);
    }
    let name = e.info(id)?.and_then(|info| info.n.get("default").map(|n| text::norm_postcode(n)));
    Ok(name.is_some_and(|name| postcodes.contains(&name)))
}

/// Puts the hit at `from` before the one at `to`, with a score that keeps it there.
fn move_before(hits: &mut [Hit], from: usize, to: usize) {
    let score = hits[to].score + 1e-9;
    hits[to..=from].rotate_right(1);
    hits[to].score = score;
}

/// "7321 Vejle Kommune": the postcode is the smaller part of it, so it comes before the whole municipality around it.
/// Not before a town whose own postcode it is, "35750 Saint-Gonlay": that is the place typed.
fn postcode_before_its_area(e: &dyn Index, hits: &mut [Hit], postcodes: &[String]) -> Answer<()> {
    // (the first area without this postcode, and the first postcode in it)
    let mut area = None;
    for at in 0..hits.len().min(20) {
        let Target::Doc(id) = hits[at].target else { return Ok(()) };
        let (Some(d), Some(info)) = (e.doc(id)?, e.info(id)?) else { continue };
        match area {
            None if d.flags & model::F_POSTCODE != 0 => return Ok(()),
            None => {
                let wide = matches!(model::kind_name(d.kind), "city" | "district" | "county" | "state");
                let of_it = info.pc.is_some_and(|pc| postcodes.contains(&text::norm_postcode(&pc)));
                area = Some((at, info.e)).filter(|_| wide && !of_it && info.e.is_some());
            }
            Some((to, extent)) if near_extent(extent, hits[at].lon, hits[at].lat) && is_postcode(e, id, postcodes)? => {
                move_before(hits, at, to);
                return Ok(());
            }
            _ => {}
        }
    }
    Ok(())
}

/// The same words, or other ways to write them ("St." and "Sankt").
fn same_name(rules: &Rules, a: &str, b: &str) -> bool {
    a.split(' ').count() == b.split(' ').count()
        && a.split(' ').zip(b.split(' ')).all(|(a, b)| a == b || rules.is_same_word(a, b))
}

/// "St. Lorenzen 71", where the street is "St. Lorenzen" and its houses say "Sankt Lorenzen": the house was only found in
/// other words (`rewritten`), and comes before the street beside it, which has no number 71. Only if both names are the
/// same but for such words: "Calle Mayor 5" is also looked for as "Mayor 5", and finds Plaza Mayor 5.
fn house_before_its_street(e: &dyn Index, hits: &mut [Hit], rewritten: &[Target]) -> Answer<()> {
    let Some(first) = hits.first().cloned() else { return Ok(()) };
    let Target::Doc(id) = first.target else { return Ok(()) };
    if !e.doc(id)?.is_some_and(|d| d.flags & model::F_STREET != 0) {
        return Ok(());
    }
    let Some(at) = hits.iter().position(|h| matches!(h.target, Target::Hn(_))) else { return Ok(()) };
    let beside = dist_km(first.lon, first.lat, hits[at].lon, hits[at].lat) < 1.0;
    if !beside || !rewritten.contains(&hits[at].target) {
        return Ok(());
    }
    let Target::Hn(i) = hits[at].target else { return Ok(()) };
    let Some(house) = e.house(i)? else { return Ok(()) };
    if let (Some(a), Some(b)) = (e.info(id)?, e.info(house.street)?) {
        let names = |n: &Names| n.values().map(|n| text::norm_phrase(n)).collect::<Vec<_>>();
        let theirs = names(&b.n);
        if names(&a.n).iter().any(|a| theirs.iter().any(|b| same_name(e.rules(), a, b))) {
            move_before(hits, at, 0);
        }
    }
    Ok(())
}

/// A house with one of these postcodes (each in one word; a Dutch one also without its letters).
fn has_postcode(e: &dyn Index, h: &Hit, postcodes: &[String]) -> Answer<bool> {
    let Target::Hn(i) = h.target else { return Ok(false) };
    let Some(house) = e.house(i)?.filter(|_| !postcodes.is_empty()) else { return Ok(false) };
    let pc = match house.postcode {
        None => e.info(house.street)?.and_then(|street| street.pc),
        own => own,
    };
    let pc = pc.map(|pc| text::norm_postcode(&pc)).unwrap_or_default();
    Ok(postcodes.iter().any(|p| pc.starts_with(p.as_str())))
}

/// Some of these names (normalized) appear in the query as whole words, and not just because
/// the result's own name has them ("Berliner Dom Berlin" names the city; "Berlin Hbf" doesn't).
/// One of them alone ("Bad Homburg") asks for the city, not for what is in it.
fn names_in_query<'a>(names: impl Iterator<Item = &'a String>, q: &rerank::Query, own: &str) -> bool {
    if !q.norm.contains(' ') {
        return false;
    }
    let qq = format!(" {} ", q.norm);
    let own = format!(" {own} ");
    let names: Vec<String> = names.map(|n| format!(" {} ", text::norm_phrase(n))).collect();
    !names.contains(&qq) && names.iter().any(|n| n != "  " && qq.contains(n) && !own.contains(n))
}

/// One of a street's names is in the query (normalized, between spaces) as a whole.
pub(crate) fn whole_name(names: &Names, query: &str) -> bool {
    names
        .values()
        .flat_map(|n| n.split(';'))
        .flat_map(|n| n.split(" - "))
        .map(text::norm_phrase)
        .any(|n| !n.is_empty() && query.contains(&format!(" {n} ")))
}

/// What the query names of a result's address.
#[derive(Clone, Copy, PartialEq)]
enum Named {
    /// its locality, district or city
    Town,
    /// the municipality its village belongs to
    Around,
}

/// The query names the result's locality, district or city (county and state don't count).
fn city_named(
    e: &dyn Index,
    missing: &Missing,
    info: &Info,
    q: &rerank::Query,
    own: &str,
    cache: &mut HashMap<u32, Vec<String>>,
) -> Answer<bool> {
    if !q.norm.contains(' ') {
        return Ok(false);
    }
    for id in info.a[..3].iter().filter(|id| **id != 0) {
        if names_in_query(part_names(e, missing, cache, *id)?.iter(), q, own) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The names typed that an address has only among its terms (folded), such as the municipality of
/// its village: no name of its county, state or country, nor its postcode. (Antwerpen, a municipality
/// called like its county, is there twice.) None when all that is typed is a name of the address: then
/// the town itself is meant.
fn towns_around(
    e: &dyn Index,
    missing: &Missing,
    info: &Info,
    q: &rerank::Query,
    own: &str,
    cache: &mut HashMap<u32, Vec<String>>,
) -> Answer<Vec<String>> {
    if !q.norm.contains(' ') || info.r.contains(&q.norm) {
        return Ok(Vec::new());
    }
    let (qq, own) = (format!(" {} ", q.norm), format!(" {own} "));
    let cc = info.cc.to_lowercase();
    let pc = info.pc.as_ref().map(|pc| [text::norm_phrase(pc), text::norm_postcode(pc)]);
    let mut named: Vec<String> = Vec::new();
    for t in &info.r {
        let pat = format!(" {t} ");
        let typed = !t.is_empty() && qq.contains(&pat) && !own.contains(&pat);
        if typed && *t != cc && !pc.iter().flatten().any(|pc| pc == t) && !named.contains(t) {
            named.push(t.clone());
        }
    }
    let twice = |t: &String| info.r.iter().filter(|x| *x == t).count() > 1;
    if !named.is_empty()
        && let Some(names) = e.country_names(&cc)
    {
        named.retain(|t| twice(t) || !names.values().any(|n| text::norm_phrase(n) == *t));
    }
    for (i, id) in info.a.iter().enumerate().filter(|(_, id)| **id != 0) {
        if named.is_empty() {
            break;
        }
        let county = i >= 3;
        let names = part_names(e, missing, cache, *id)?;
        named.retain(|t| county && twice(t) || !names.iter().any(|n| text::norm_phrase(n) == *t));
    }
    Ok(named)
}

/// The names of an address part, read once.
fn part_names<'a>(
    e: &dyn Index,
    missing: &Missing,
    cache: &'a mut HashMap<u32, Vec<String>>,
    id: u32,
) -> Answer<&'a [String]> {
    if let Entry::Vacant(new) = cache.entry(id) {
        let names = missing.now(e.part(id))?.flatten().unwrap_or_default();
        new.insert(names.into_values().collect());
    }
    Ok(&cache[&id])
}

/// Feature class for "same feature" rules: ways/areas of linear or area features; place and
/// boundary count as one.
fn feature_class(osm: &str, key: &str) -> Option<&'static str> {
    if !matches!(osm.as_bytes().first(), Some(b'W' | b'R')) {
        return None;
    }
    match key {
        "place" | "boundary" => Some("place"),
        "highway" => Some("highway"),
        "waterway" => Some("waterway"),
        "railway" => Some("railway"),
        "landuse" => Some("landuse"),
        "natural" => Some("natural"),
        "water" => Some("water"),
        "leisure" => Some("leisure"),
        _ => None,
    }
}

/// Whether a town may be meant by the word for a kind of place.
#[derive(Clone, Copy)]
enum Town {
    /// it is called so: Çeşme, "fountain"
    Called,
    /// its name begins so: Bergen, "berge"
    Begun,
    No,
}

/// Villages, mountains, rivers, stations and sights: whoever types their name often means one far
/// away. Not so for what is in every town (a doctor, an office, a shop, a street).
fn geographic(key: &str) -> bool {
    matches!(
        key,
        "place"
            | "boundary"
            | "natural"
            | "water"
            | "waterway"
            | "mountain_pass"
            | "railway"
            | "aeroway"
            | "tourism"
            | "historic"
            | "man_made"
    )
}

/// What may be one of many of the same name in a town is one sort: shops, banks, offices and their
/// grounds. A sight and a stop are of the sort their tag says: "Brandenburger Tor" is a monument,
/// a station, its entrances and bus stops.
fn sort_of(key: &str, value: &str) -> String {
    // (highway: no road here, but a bus stop or a platform)
    let stop = matches!(key, "highway" | "public_transport" | "aerialway")
        || key == "amenity" && matches!(value, "ferry_terminal" | "bus_station" | "taxi");
    if stop || geographic(key) { format!("{key}={value}") } else { String::new() }
}

/// The point lies in the extent ([min lon, max lat, max lon, min lat]) grown by ~200 m.
pub(crate) fn near_extent(e: Option<[f64; 4]>, lon: f64, lat: f64) -> bool {
    e.is_some_and(|[w, n, e, s]| {
        let g = 0.002;
        let gx = g / lat.to_radians().cos().max(0.1);
        lon >= w - gx && lon <= e + gx && lat >= s - g && lat <= n + g
    })
}

/// A county, state or country and a town or part of one in it are two places, whatever their names: the province
/// and the city of Pisa. Unless they are the same area: a city that is a county of its own, a country and its island.
fn town_in_area(area: (u8, Option<[f64; 4]>), town: (u8, Option<[f64; 4]>)) -> bool {
    let wide = |kind: u8| matches!(model::kind_name(kind), "county" | "state" | "country");
    let size = |e: Option<[f64; 4]>| e.map_or(0.0, |[w, n, e, s]| (e - w) * (n - s));
    let settled = matches!(model::kind_name(town.0), "city" | "district" | "locality");
    wide(area.0) && settled && size(area.1) > 2.0 * size(town.1)
}

/// Dedupe (Photon's StreetDupesRemover and same objects), layer filter, limit.
fn finish(e: &dyn Index, p: &SearchParams, hits: Vec<Hit>) -> Answer<Vec<Hit>> {
    struct Kept {
        class: &'static str,
        name: String,
        lon: f64,
        lat: f64,
        extent: Option<[f64; 4]>,
        target: Target,
        kind: u8,
    }
    let w = e.weights();
    let mut kept: Vec<Kept> = Vec::new();
    let mut seen_keys: HashSet<String> = HashSet::new();
    let mut seen: HashSet<(u8, u64)> = HashSet::new();
    let mut seen_osm: HashMap<String, (usize, u32, f64)> = HashMap::new();
    let mut out = Vec::new();
    for h in hits {
        let key = match h.target {
            Target::Doc(id) => (0u8, id as u64),
            // a named place's house number is that place
            Target::Hn(i) => match e.house(i)?.and_then(|h| model::hn_doc(h.osm)) {
                Some(doc) => (0u8, doc as u64),
                None => (1u8, i),
            },
        };
        if !seen.insert(key) {
            continue;
        }
        if let Target::Doc(id) = h.target {
            let Some(d) = e.doc(id)? else { continue };
            let Some(info) = e.info(id)? else { continue };
            // the same OSM object under two categories (e.g. fire_station and fire_service):
            // once; on a tie the later of Nominatim's rows, as Photon answers
            if !info.o.is_empty() {
                if let Some(&(at, other, score)) = seen_osm.get(&info.o) {
                    if (score - h.score).abs() < 1e-9
                        && id > other
                        && out.get(at).map(|o: &Hit| o.target) == Some(Target::Doc(other))
                    {
                        out[at] = h.clone();
                        seen_osm.insert(info.o.clone(), (at, id, score));
                        // the replaced row (e.g. the waterway of a ditch that is also a tree
                        // row) no longer stands for the other segments of its feature
                        kept.retain(|k| k.target != Target::Doc(other));
                    }
                    continue;
                }
                seen_osm.insert(info.o.clone(), (out.len(), id, h.score));
            }
            if !p.layers.is_empty() && !p.layers.iter().any(|l| l == model::kind_name(d.kind)) {
                continue;
            }
            // several ways or areas of one feature with the same name (the segments of a ditch,
            // a district as boundary and as place): one result, so others get the place
            if p.dedupe && w.dupes > 0.0 && matches!(info.o.as_bytes().first(), Some(b'W' | b'R')) {
                let class = feature_class(&info.o, &info.k);
                let kind = d.kind;
                if let (Some(class), Some(name)) = (class, info.n.get("default")) {
                    let name = text::norm_phrase(name);
                    let dup = kept.iter().position(|k: &Kept| {
                        k.class == class
                            && k.name == name
                            && !(town_in_area((k.kind, k.extent), (kind, info.e))
                                || town_in_area((kind, info.e), (k.kind, k.extent)))
                            && (dist_km(k.lon, k.lat, h.lon, h.lat) <= w.dupes
                                || near_extent(k.extent, h.lon, h.lat)
                                || near_extent(info.e, k.lon, k.lat))
                    });
                    if let Some(j) = dup {
                        // of the segments, show the one nearest to the map view
                        // (only near the view: from far away the best-known part is meant)
                        if let Some((blon, blat)) = p.bias.filter(|_| w.dupes_nearest > 0.0 && p.zoom > 4) {
                            let k = &kept[j];
                            let near = 2.2f64.powi(18 - p.zoom) * 0.1 * w.dupes_nearest;
                            let d = dist_km(blon, blat, h.lon, h.lat);
                            if d <= near
                                && d < dist_km(blon, blat, k.lon, k.lat)
                                && let Some(slot) = out.iter_mut().find(|o: &&mut Hit| o.target == k.target)
                            {
                                let score = slot.score;
                                *slot = Hit { score, ..h.clone() };
                                kept[j] = Kept {
                                    class,
                                    name,
                                    lon: h.lon,
                                    lat: h.lat,
                                    extent: info.e,
                                    target: h.target,
                                    kind,
                                };
                            }
                        }
                        continue;
                    }
                    kept.push(Kept { class, name, lon: h.lon, lat: h.lat, extent: info.e, target: h.target, kind });
                }
            }
            if p.dedupe
                && d.flags & model::F_STREET != 0
                && let Some(name) = info.n.get("default")
            {
                let cc = info.cc.clone();
                let mut pc = info.pc.clone().unwrap_or_default();
                if cc == "NL"
                    && let Some(sp) = pc.find(' ')
                {
                    pc.truncate(sp);
                }
                if !seen_keys.insert(format!("{}:{pc}:{name}:{cc}", info.v)) {
                    continue;
                }
            }
        } else if !p.layers.is_empty() && !p.layers.iter().any(|l| l == "house") {
            continue;
        }
        out.push(h);
        if out.len() >= p.limit {
            break;
        }
    }
    Ok(out)
}

pub struct ReverseParams {
    pub lon: f64,
    pub lat: f64,
    pub radius: f64,
    pub limit: usize,
    pub tags: Vec<TagFilter>,
    pub layers: Vec<String>,
    pub extra: Vec<ExtraFilter>,
}

/// Nearest documents and house numbers within the radius (Photon's /reverse: distance order).
/// The `k` nearest items seen so far (a bounded max-heap on distance).
pub struct TopK<T> {
    k: usize,
    heap: std::collections::BinaryHeap<Near<T>>,
}

pub struct Near<T>(f64, T);

impl<T> PartialEq for Near<T> {
    fn eq(&self, o: &Self) -> bool {
        self.0 == o.0
    }
}
impl<T> Eq for Near<T> {}
impl<T> PartialOrd for Near<T> {
    fn partial_cmp(&self, o: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(o))
    }
}
impl<T> Ord for Near<T> {
    fn cmp(&self, o: &Self) -> std::cmp::Ordering {
        self.0.total_cmp(&o.0)
    }
}

impl<T> TopK<T> {
    pub fn new(k: usize) -> TopK<T> {
        TopK { k: k.max(1), heap: std::collections::BinaryHeap::with_capacity(k.max(1) + 1) }
    }
    /// distance of the k-th nearest so far (infinite while fewer than k)
    pub fn bound(&self) -> f64 {
        if self.heap.len() < self.k {
            f64::INFINITY
        } else {
            self.heap.peek().map(|n| n.0).unwrap_or(f64::INFINITY)
        }
    }
    pub fn push(&mut self, d: f64, item: T) {
        if d < self.bound() {
            self.heap.push(Near(d, item));
            if self.heap.len() > self.k {
                self.heap.pop();
            }
        }
    }
    pub fn into_sorted(self) -> Vec<(f64, T)> {
        self.heap.into_sorted_vec().into_iter().map(|Near(d, t)| (d, t)).collect()
    }
}

/// Largest radius served (km): the app asks for at most 25 (meeting point fallback).
pub const MAX_RADIUS_KM: f64 = 50.0;

/// Nearest documents and house numbers within the radius (Photon's /reverse: distance order).
/// Cells are scanned nearest first, keeping only the `limit` nearest, until no cell can hold
/// anything nearer, the radius is exhausted or the request's deadline passed.
pub fn reverse(e: &dyn Index, p: &ReverseParams) -> Answer<Vec<Hit>> {
    let radius = p.radius.clamp(0.0, MAX_RADIUS_KM);
    // with include filters the index's tag terms and map cells find the few matching places
    // faster than scanning every point (house numbers included) around
    // … and so do layer filters without houses (layer=country: few documents, many points)
    let houses = p.layers.is_empty() || p.layers.iter().any(|l| l == "house");
    if p.tags.iter().any(|t| t.kind != TagKind::Exclude && t.key.as_deref() != Some("place")) || !houses {
        return reverse_by_tags(e, p, radius);
    }
    let z = model::REV_ZOOM;
    let (cx, cy) = model::tile(p.lon, p.lat, z);
    // cell size at this latitude (km), for the nearest-first ring order
    // (tiles end at 85.05°: nearer the poles cos(lat) would give thousands of rings)
    let cell_km = 40075.0 * p.lat.clamp(-85.05, 85.05).to_radians().cos() / (1u64 << z) as f64;
    let rings = ((radius / cell_km).ceil() as i64 + 1).min(MAX_RINGS);
    let mut scanned = 0usize;
    let mut best: TopK<(Target, f64, f64)> = TopK::new(p.limit);
    let want_house = p.layers.is_empty() || p.layers.iter().any(|l| l == "house");
    let max = (1i64 << z) - 1;
    let missing = Missing::default();
    let mut points = Vec::new();
    'rings: for ring in 0..=rings {
        // nothing in this ring can be nearer than (ring - 1) cells
        let ring_min = ((ring - 1).max(0) as f64) * cell_km;
        if ring_min > radius || ring_min > best.bound() || scanned > MAX_SCAN || e.out_of_time() {
            break;
        }
        // (what is still to load is most likely nearer than the next rings)
        if missing.any() && ring > 1 {
            break;
        }
        // the ring's columns: full columns at its left and right edge, top and bottom cells
        // in between (each column is one contiguous range in rev.bin)
        let (x0, x1, y0, y1) = (cx as i64 - ring, cx as i64 + ring, cy as i64 - ring, cy as i64 + ring);
        for x in x0.max(0)..=x1.min(max) {
            let spans: &[(i64, i64)] = if x == x0 || x == x1 { &[(y0, y1)] } else { &[(y0, y0), (y1, y1)] };
            for &(ya, yb) in spans {
                let (ya, yb) = (ya.max(0), yb.min(max));
                if ya > yb {
                    continue;
                }
                points.clear();
                missing.now(e.points(x as u32, ya as u32, yb as u32, &mut points))?;
                for r in &points {
                    scanned += 1;
                    let (lon, lat) = (model::dec_coord(r.lon), model::dec_coord(r.lat));
                    let d = dist_km(p.lon, p.lat, lon, lat);
                    if d > radius || d >= best.bound() {
                        continue;
                    }
                    let target = r.target;
                    if let Target::Doc(id) = target {
                        if !p.tags.is_empty() || !p.layers.is_empty() || !p.extra.is_empty() {
                            let Some(doc) = missing.now(e.doc(id))?.flatten() else { continue };
                            let (k, v) = e.kv(&doc);
                            if !tags_pass(&p.tags, k, v) {
                                continue;
                            }
                            if !p.layers.is_empty()
                                && !p.layers.iter().any(|l| l == model::kind_name(doc.kind))
                            {
                                continue;
                            }
                            if missing.now(extras_pass(e, id, &p.extra))? != Some(true) {
                                continue;
                            }
                        }
                    } else {
                        // house numbers have no extra tags
                        if !want_house
                            || !p.extra.is_empty()
                            || !p.tags.is_empty() && !tags_pass(&p.tags, "place", "house")
                        {
                            continue;
                        }
                    }
                    best.push(d, (target, lon, lat));
                }
                if e.out_of_time() {
                    break 'rings;
                }
            }
        }
    }
    missing.check()?;
    Ok(best
        .into_sorted()
        .into_iter()
        .map(|(d, (target, lon, lat))| Hit { target, score: -d, lon, lat, debug: None })
        .collect())
}

/// The country of the place or house nearest to a point (None at sea), for `Index::country_at`.
pub fn nearest_country(e: &dyn Index, lon: f64, lat: f64) -> Answer<Option<String>> {
    let p = ReverseParams {
        lon,
        lat,
        radius: 25.0,
        limit: 1,
        tags: Vec::new(),
        layers: Vec::new(),
        extra: Vec::new(),
    };
    let doc = match reverse(e, &p)?.first().map(|h| h.target) {
        Some(Target::Doc(id)) => Some(id),
        Some(Target::Hn(i)) => e.house(i)?.map(|h| h.street),
        None => None,
    };
    let Some(d) = doc.map(|id| e.doc(id)).transpose()?.flatten() else { return Ok(None) };
    Ok(Some(e.country(&d).to_string()).filter(|cc| !cc.is_empty()))
}

/// Matches of a tag query read at most (bounds the work of huge radii in dense areas).
const MAX_TAG_MATCHES: usize = 50_000;
/// Rings of z16 cells and points scanned at most by a reverse lookup without tags (~25–40 km
/// in DE/NL/BE/LU; far more than the app's 0.3 km).
const MAX_RINGS: i64 = 64;
const MAX_SCAN: usize = 300_000;

/// Cells for a tag query around a point: the finest level whose 3×3 block, or 5×5 block, covers
/// the radius (so 25 km stays on z10 instead of jumping to the much larger z7 cells).
fn tag_cells(lon: f64, lat: f64, radius: f64) -> Cells {
    let size = |z: u32| 40075.0 * lat.clamp(-85.05, 85.05).to_radians().cos() / (1u64 << z) as f64;
    for z in model::CELL_LEVELS.iter().rev().copied() {
        if size(z) >= radius {
            return Cells::around(lon, lat, z, 1);
        }
        if 2.0 * size(z) >= radius {
            return Cells::around(lon, lat, z, 2);
        }
    }
    Cells::around(lon, lat, model::CELL_LEVELS[0], 1)
}

fn reverse_by_tags(e: &dyn Index, p: &ReverseParams, radius: f64) -> Answer<Vec<Hit>> {
    let filter = Filter { tags: p.tags.clone(), layers: p.layers.clone(), ..Filter::default() };
    let ask = Ask {
        words: Vec::new(),
        one_in_name: false,
        streets: false,
        filter: &filter,
        country: None,
        cells: Some(tag_cells(p.lon, p.lat, radius)),
    };
    let missing = Missing::default();
    let mut best: TopK<Hit> = TopK::new(p.limit);
    for (n, id) in e.first_k(&ask, MAX_TAG_MATCHES)?.ids.into_iter().enumerate() {
        if n % 4096 == 4095 && e.out_of_time() {
            break;
        }
        let Some(d) = missing.now(e.doc(id))?.flatten() else { continue };
        let (lon, lat) = (model::dec_coord(d.lon), model::dec_coord(d.lat));
        let dist = dist_km(p.lon, p.lat, lon, lat);
        if dist > radius || dist >= best.bound() {
            continue;
        }
        let (k, v) = e.kv(&d);
        if d.flags & model::F_NO_NEARBY != 0 || !tags_pass(&p.tags, k, v) {
            continue;
        }
        if !p.layers.is_empty() && !p.layers.iter().any(|l| l == model::kind_name(d.kind)) {
            continue;
        }
        if missing.now(extras_pass(e, id, &p.extra))? != Some(true) {
            continue;
        }
        best.push(dist, Hit { target: Target::Doc(id), score: -dist, lon, lat, debug: None });
    }
    missing.check()?;
    Ok(best.into_sorted().into_iter().map(|(_, h)| h).collect())
}

/// Longest query looked at (characters) and most words: Photon-like queries are far shorter,
/// and per-query work grows with the number of words.
pub const MAX_QUERY_CHARS: usize = 200;
pub const MAX_QUERY_WORDS: usize = 20;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_typo_is_corrected_by_one_name_of_a_place() {
        // "brandenburgr" is one edit from "brandenburg" (English name) and from "brandenburger"
        // (local name); the words of all names together correct it to "brandenburg tor"
        let vw = View {
            name: Some("brandenburg gate".into()),
            secondary: vec!["brandenburger tor".into()],
            ..Default::default()
        };
        let names: Names = [("default", "Brandenburger Tor"), ("en", "Brandenburg Gate")]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        let words = vec!["brandenburgr".to_string(), "tor".to_string()];
        let all = vec!["brandenburg".to_string(), "tor".to_string()];
        assert_eq!(typo_rerank(&Weights::default(), &words, &all, false, &names, &HashSet::new(), &vw), 0.95);
        assert!(rerank::rerank(&Weights::default(), &rerank::Query::new("brandenburg tor"), &vw) < 0.5);
    }

    #[test]
    fn top_k_keeps_the_nearest() {
        let mut t = TopK::new(3);
        for (d, x) in [(5.0, 'a'), (1.0, 'b'), (4.0, 'c'), (2.0, 'd'), (3.0, 'e'), (9.0, 'f')] {
            t.push(d, x);
        }
        assert_eq!(t.bound(), 3.0);
        let v: Vec<char> = t.into_sorted().into_iter().map(|(_, x)| x).collect();
        assert_eq!(v, vec!['b', 'd', 'e']);
        assert_eq!(TopK::<u8>::new(2).bound(), f64::INFINITY);
    }

    #[test]
    fn city_in_query() {
        let q = rerank::Query::new("Berliner Dom Berlin");
        let berlin = ["Berlin".to_string()];
        assert!(names_in_query(berlin.iter(), &q, "berliner dom"));
        // the name itself has the city word: not a city match
        assert!(!names_in_query(berlin.iter(), &rerank::Query::new("Berlin Hbf"), "berlin hauptbahnhof"));
        // one word: no city named
        assert!(!names_in_query(berlin.iter(), &rerank::Query::new("Berlin"), "berliner dom"));
        // whole words only
        let q = rerank::Query::new("Rewe Bergheim");
        assert!(!names_in_query(["Berg".to_string()].iter(), &q, "rewe"));
    }

    #[test]
    fn tag_cells_stay_fine() {
        // 25 km at 51°: 5×5 z10 cells (~24.5 km each), not 3×3 z7
        let c = tag_cells(7.0, 51.0, 25.0);
        assert_eq!((c.z, c.iter().count()), (10, 25));
        assert_eq!(tag_cells(7.0, 51.0, 1.0).z, 14);
    }

    #[test]
    fn tag_filters() {
        let f = |s: &str| TagFilter::parse(s).unwrap();
        let x = |s: &str| ExtraFilter::parse(s);
        assert_eq!(
            x("cuisine:pizza,italian"),
            Some(ExtraFilter(vec![("cuisine".into(), vec!["pizza".into(), "italian".into()])]))
        );
        assert_eq!(
            x("diet:vegan:yes,only|cuisine:vegan"),
            Some(ExtraFilter(vec![
                ("diet:vegan".into(), vec!["yes".into(), "only".into()]),
                ("cuisine".into(), vec!["vegan".into()])
            ]))
        );
        assert_eq!(x("cuisine"), None);
        assert_eq!(x("cuisine:"), None);
        assert_eq!(x(":pizza"), None);
        let tags = |kv: &[(&str, &str)]| kv.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        let pizza = x("cuisine:pizza").unwrap();
        assert!(pizza.passes(&tags(&[("cuisine", "italian; Pizza")])));
        assert!(!pizza.passes(&tags(&[("cuisine", "pizzeria")])));
        assert!(!pizza.passes(&tags(&[("name", "pizza")])));
        let vegan = x("diet:vegan:yes,only|cuisine:vegan").unwrap();
        assert!(vegan.passes(&tags(&[("diet:vegan", "only")])));
        assert!(vegan.passes(&tags(&[("cuisine", "vegan")])));
        assert!(!vegan.passes(&tags(&[("diet:vegan", "no")])));
        assert_eq!(f("amenity:restaurant").kind, TagKind::Include);
        assert_eq!(f("amenity:!restaurant").kind, TagKind::ExcludeValue);
        assert_eq!(f("!amenity").kind, TagKind::Exclude);
        assert_eq!(f(":restaurant").key, None);
        assert!(TagFilter::parse("a:b:c").is_none());
        let fs = vec![f("amenity:restaurant"), f("amenity:cafe")];
        assert!(tags_pass(&fs, "amenity", "cafe"));
        assert!(!tags_pass(&fs, "amenity", "bar"));
        assert!(tags_pass(&[f("!shop")], "amenity", "bar"));
        assert!(!tags_pass(&[f("!shop")], "shop", "bakery"));
        assert!(tags_pass(&[f("amenity:!bar")], "amenity", "pub"));
        assert!(!tags_pass(&[f("amenity:!bar")], "amenity", "bar"));
        assert!(tags_pass(&[], "x", "y"));
    }

    #[test]
    fn street_words_written_apart() {
        let w = Words::new;
        // (the server trims the query: its last word is always being typed; the helper
        // takes both)
        let split = |s: &str| split_street_words(&w(s), !s.ends_with(' '), false).map(|v| v.0.words.join(" "));
        assert_eq!(split("Rastatterstraße").as_deref(), Some("rastatter strasse"));
        assert_eq!(split("Rastatterstraße ").as_deref(), Some("rastatter strasse"));
        assert_eq!(split("Rastatterstraße 5").as_deref(), Some("rastatter strasse 5"));
        assert_eq!(split("Frankfurterallee Berlin").as_deref(), Some("frankfurter allee berlin"));
        assert_eq!(split("Kölnerweg").as_deref(), Some("kolner weg"));
        assert_eq!(split("Frankfurterlandstraße").as_deref(), Some("frankfurter landstrasse"));
        assert_eq!(split("Bremerheerstraße").as_deref(), Some("bremer heerstrasse"));
        // the abbreviation of a complete word when nothing matched well as typed
        let abbr = |s: &str| split_street_words(&w(s), true, true).map(|v| v.0.words.join(" "));
        assert_eq!(abbr("Rastatterstr 7").as_deref(), Some("rastatter str 7"));
        assert_eq!(abbr("Frankfurterlandstr 12").as_deref(), Some("frankfurter landstr 12"));
        assert_eq!(split("Frankfurterlandstr").as_deref(), Some("frankfurter landstr"));
        // a complete street word as a whole word, the one being typed as a prefix
        let both = split_street_words(&w("Rastatterstraße Kölnerweg"), true, false).unwrap().1;
        assert_eq!(both, vec![vec![" rastatter strasse "], vec![" kolner weg"]]);
        // a complete abbreviation: as written or the street word, as whole words
        let abbreviated = split_street_words(&w("Bremerstr Bremen"), true, true).unwrap().1;
        assert_eq!(abbreviated, vec![vec![" bremer str ", " bremer strasse "]]);
        assert_eq!(abbr("Berlinerpl 7"), None);
        // no more than MAX_QUERY_WORDS words
        let many: Vec<String> =
            std::iter::repeat_n("rastatterstrasse".to_string(), MAX_QUERY_WORDS - 1).collect();
        assert_eq!(split_street_words(&Words::spaced(many), true, false).map(|v| v.0.words.len()), Some(MAX_QUERY_WORDS));
        let full: Vec<String> =
            std::iter::repeat_n("rastatterstrasse".to_string(), MAX_QUERY_WORDS).collect();
        assert_eq!(split_street_words(&Words::spaced(full), true, false), None);
        // while it is being typed: the start of a street word
        assert_eq!(split("rastatterstr").as_deref(), Some("rastatter str"));
        assert_eq!(split("Berlinerplat").as_deref(), Some("berliner plat"));
        assert_eq!(split("Berlinerpla"), None);
        assert_eq!(split("rastatterstr "), None);
        assert_eq!(split("Daimlerstr 6"), None);
        assert_eq!(split("Amsterdam"), None);
        // not after a stem ending in -er, too short a stem or street word, or already apart
        assert_eq!(split("Hauptstraße"), None);
        assert_eq!(split("Rastatterst"), None);
        assert_eq!(split("Merweg"), None);
        assert_eq!(split("Rastatter Straße"), None);
        assert_eq!(split("Wasserburg"), None);
    }

    #[test]
    fn german_spellings_apply_to_names_but_not_house_numbers() {
        let rules = Rules::of(&["nl", "de"]);
        let readings = |s: &str| hn_readings(&Words::new(s), &rules);
        let r = readings("Koelner Straße 13-AE, Muenchen");
        assert_eq!(r, readings("Kölner Straße 13-ae, München"));
        assert_eq!(r[0].1, "13-ae");
        assert_eq!(r[0].2, ["kolner", "strasse", "munchen"]);
        let joined = Words::new("Koelnerstrasse 13-AE, Muenchen");
        let (split, _) = split_street_words(&joined, true, false).unwrap();
        assert_eq!(r, hn_readings(&split, &rules));
        assert!(!r.iter().any(|x| matches!(x.1.as_str(), "13a" | "13/a" | "13-a")));
        assert!(readings("Hauptstraße 5-Koeln").iter().any(|x| x.1 == "5" && x.2 == ["hauptstrasse", "koln"]));
    }

    #[test]
    fn house_number_readings() {
        let rules = Rules::of(&["de", "nl", "be", "lu", "at", "ch", "li"]);
        let w = |s: &str| Words::new(s);
        let hn_readings = |q: &Words| hn_readings(q, &rules);
        let r = hn_readings(&w("Hauptstr 5 Köln"));
        assert_eq!(r[0].1, "5");
        assert_eq!(r[0].2, vec!["hauptstr", "koln"]);
        let r = hn_readings(&w("Damrak 1, 1012 LG Amsterdam"));
        assert!(r.iter().any(|x| x.1 == "1" && x.2 == vec!["damrak", "amsterdam"]));
        let r = hn_readings(&w("Hauptstraße 12 a"));
        assert_eq!(r[0].1, "12a");
        assert!(r.iter().any(|x| x.1 == "12" && x.2.contains(&"a".to_string())));
        let r = hn_readings(&w("Kasteeleplein 69 's-Gravenzande"));
        assert!(r.iter().any(|x| x.1 == "69" && x.2.contains(&"gravenzande".to_string())));
        assert!(hn_readings(&w("10115")).is_empty());
        assert!(hn_readings(&w("16 Rue de la Loi")).iter().any(|x| x.1 == "16"));
        let r = hn_readings(&w("Schießwasen 14/1 Waldstetten"));
        assert_eq!(
            (r[0].1.as_str(), &r[0].2),
            ("14/1", &vec!["schiesswasen".to_string(), "waldstetten".to_string()])
        );
        assert!(r.iter().any(|x| x.1 == "14-1") && r.iter().any(|x| x.1 == "14"));
        // a street named with a number keeps its readings ("Straße 7 1")
        assert!(
            hn_readings(&w("Straße 7 1 Berlin")).iter().any(|x| x.1 == "1" && x.2.contains(&"7".to_string()))
        );
        // also with a postcode, after the readings of "7/12" and "7-12"
        assert!(
            hn_readings(&w("Straße 7 12 13059 Berlin"))
                .iter()
                .any(|x| x.1 == "12" && x.2.contains(&"7".to_string()))
        );
        // two years in the name, each also read as a postcode: the number after them still
        // has its reading
        let r = hn_readings(&w("Allée de la Jeunesse Sacrifiée 1940-1945 22A, Alzingen"));
        assert!(r.iter().any(|x| x.1 == "22a" && x.2.contains(&"1945".to_string())), "{r:?}");
        let r = hn_readings(&w("Rue du 9 mai 1944 50B, 5880 Hesperange"));
        assert!(r.iter().any(|x| x.1 == "50b" && x.2.contains(&"1944".to_string())), "{r:?}");
        // ranges with letters, as OSM writes them in one number
        let r = hn_readings(&w("Lëtzebuergerstrooss 8A-8C, Frisange"));
        assert_eq!(
            (r[0].1.as_str(), &r[0].2),
            ("8a-8c", &vec!["letzeburgerstrooss".to_string(), "frisange".to_string()])
        );
        assert_eq!(hn_readings(&w("Hauptstraße 12-14a Köln"))[0].1, "12-14a");
        assert_eq!(hn_readings(&w("Hauptstraße 5a-c Köln"))[0].1, "5a-c");
        // … and additions: the whole number, and still the number alone ("Hauptstraße 5-Köln")
        for (typed, hn) in [("13-ZW", "13-zw"), ("5a-H58", "5a-h58"), ("580-GB35", "580-gb35"), ("14-BIS", "14-bis")] {
            let r = hn_readings(&w(&format!("Hoofdstraat {typed}, Haarlem")));
            assert!(r.iter().any(|x| x.1 == hn && x.2 == ["hoofdstraat", "haarlem"]), "{typed}: {r:?}");
        }
        assert!(hn_readings(&w("Hauptstraße 5-Köln")).iter().any(|x| x.1 == "5" && x.2 == ["hauptstrasse", "koln"]));
        assert!(!hn_readings(&w("Hauptstraße 5 - Köln")).iter().any(|x| x.1.contains('-')));
        // … but not a letter after a number without one ("12 a" above), nor a postcode
        assert!(!hn_readings(&w("Hauptstraße 12a 50667 Köln")).iter().any(|x| x.1.contains('-')));
        // the house of a flat's number, after the numbers written with a slash
        let r = hn_readings(&w("Mariahilfer Straße 12/3/5, 1060 Wien"));
        assert!(r.iter().any(|x| x.1 == "12" && x.2 == ["mariahilfer", "strasse", "wien"]), "{r:?}");
        assert!(!hn_readings(&w("Straße 12 3")).iter().any(|x| x.1 == "12" && x.2 == ["strasse"]));
        // French "12 bis" (both readings: in "12 Ter Apel" the "ter" belongs to the place)
        let r = hn_readings(&w("12 bis Place Carnot, Paris"));
        assert_eq!((r[0].1.as_str(), r[0].2.join(" ")), ("12bis", "place carnot paris".to_string()));
        assert_eq!(hn_readings(&w("Rue Haute 12 ter"))[0].1, "12ter");
        let r = hn_readings(&w("Hoofdstraat 12 Ter Apel"));
        assert!(r.iter().any(|x| x.1 == "12" && x.2.contains(&"ter".to_string())));
    }

    #[test]
    fn a_streets_own_number_is_no_house_number() {
        let rules = Rules::of(&["tr", "sk"]);
        let numbers = |s: &str| -> Vec<String> {
            let mut n: Vec<String> = hn_readings(&Words::new(s), &rules).into_iter().map(|r| r.1).collect();
            n.dedup();
            n
        };
        assert_eq!(numbers("1974. Sokak 22"), ["22"]);
        assert_eq!(numbers("13051 sokak 2, Balıkesir"), ["2"]);
        assert_eq!(numbers("641/1. Sk. No:8 Diyarbakır"), ["8"]);
        assert_eq!(numbers("4800/A Sokak 5"), ["5"]);
        assert!(numbers("20. Sokak, Burhaniye").is_empty());
        // … but "SK" may be the country
        assert_eq!(numbers("Hlavná 12 SK Bratislava"), ["12"]);
        assert_eq!(numbers("Hlavná 12, 811 01 SK"), ["12"]);
    }

    #[test]
    fn house_number_readings_elsewhere() {
        let rules = Rules::of(&["cz", "gb", "hu", "bg", "is"]);
        let r = |s: &str| hn_readings(&Words::new(s), &rules);
        // a postcode's words are no house numbers
        let p = r("Vinohradská 12, 110 00 Praha");
        assert!(p.iter().all(|x| x.1 == "12") && p.iter().any(|x| x.2 == ["vinohradska", "praha"]), "{p:?}");
        let p = r("10 Downing Street, London SW1A 2AA");
        assert!(p.iter().all(|x| x.1 == "10") && p.iter().any(|x| x.2 == ["downing", "street", "london"]));
        let p = r("Laugavegur 1, 101 Reykjavík");
        assert!(p.iter().any(|x| x.1 == "1" && x.2 == ["laugavegur", "reykjavik"]), "{p:?}");
        // … but two numbers with a slash are
        assert_eq!(r("Vinohradská 123/45 Praha")[0].1, "123/45");
        assert!(r("Fő utca 84/B").iter().any(|x| x.1 == "84/b"));
        assert_eq!(
            (r("Sõpruse 19h/5")[0].1.as_str(), r("Brīvības iela 49 k-2")[0].1.as_str()),
            ("19h/5", "49k-2")
        );
        assert_eq!(
            (r("Младост бл. 62")[0].1.as_str(), &r("Младост бл. 62")[0].2),
            ("бл.62", &vec!["младост".to_string()])
        );
        assert_eq!((hn_one_of_two("1234/12", "12"), hn_one_of_two("1234/12", "1234")), (Some(0), Some(1)));
        assert_eq!((hn_one_of_two("1234/12", "123"), hn_one_of_two("12", "12")), (None, None));
    }

    #[test]
    fn house_number_ranges_cover_their_numbers() {
        assert!(hn_range_covers("8a-8c", "8a"));
        assert!(hn_range_covers("8a-8c", "8b"));
        assert!(hn_range_covers("8a-8c", "8c"));
        assert!(hn_range_covers("8a-8c", "8"));
        assert!(!hn_range_covers("8a-8c", "8d"));
        assert!(!hn_range_covers("8a-8c", "9"));
        assert!(hn_range_covers("5a-c", "5b"));
        assert!(!hn_range_covers("5a-c", "6"));
        // one side of the street
        assert!(
            hn_range_covers("12-16", "12")
                && hn_range_covers("12-16", "14")
                && hn_range_covers("12-16", "16")
        );
        assert!(
            !hn_range_covers("12-16", "13")
                && !hn_range_covers("12-16", "13a")
                && !hn_range_covers("12-16", "18")
        );
        assert!(hn_range_covers("12-16", "14a"));
        // both sides
        assert!(hn_range_covers("12-15", "13"));
        // no range: a sub-number, the wrong way round, a block, not a number
        assert!(!hn_range_covers("14/1", "14"));
        // one house on two plots, but no flat
        assert!(
            hn_range_covers("30/31", "30")
                && hn_range_covers("30/31", "31")
                && hn_range_covers("12/14", "14")
        );
        assert!(
            !hn_range_covers("12/14", "13")
                && !hn_range_covers("31/5", "31")
                && !hn_range_covers("5/31", "31")
        );
        assert!(!hn_range_covers("12-1", "5"));
        assert!(!hn_range_covers("1-99", "51"));
        assert!(!hn_range_covers("12-h", "12"));
        assert!(!hn_range_covers("8a-8c", "8a-8c"));
    }

    #[test]
    fn location_bias_like_photon() {
        let b = Bias::new(6.95, 50.94, 14, 0.3);
        let near = b.score(6.951, 50.94);
        let far = b.score(7.5, 50.94);
        assert!(near > 0.69 && near <= 0.7);
        assert!(far < near && far > 0.0);
        assert_eq!(local_levels(50.0, 14), vec![14, 12]);
        assert_eq!(local_levels(50.0, 11), vec![10, 7, 14, 12]);
        assert_eq!(local_levels(50.0, 8), vec![7, 4, 14, 12, 10]);
        assert_eq!(Cells::around(6.95, 50.94, 10, 1).iter().count(), 9);
        // not past the edge of the world
        assert_eq!(Cells::around(-180.0, 85.0, 4, 1), Cells { z: 4, x: (0, 1), y: (0, 1) });
    }

    #[test]
    fn word_matches_and_coverage() {
        let set = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<HashSet<String>>();
        let names = set(&["hauptbahnhof", "koln"]);
        let ctx = set(&["50667", "koln", "nordrhein", "westfalen"]);
        let w = |s: &str| text::words_folded(&text::fold(s), false);
        let (m, _) = matches(&w("Köln Hauptb"), &[], true, &names, &ctx, false);
        assert_eq!(m, vec![Match::NameWord, Match::NamePrefix]);
        assert!((coverage(&m, true) - 0.9).abs() < 1e-9);
        let (m, _) = matches(&w("Hauptbahnhof Nordrhein"), &[], false, &names, &ctx, false);
        assert_eq!(m, vec![Match::NameWord, Match::CtxWord]);
        // typos only in fuzzy mode, with the corrected word
        let (m, c) = matches(&w("Hauptbanhof"), &[], false, &names, &ctx, true);
        assert_eq!(m, vec![Match::NameFuzzy(1)]);
        assert_eq!(c, vec!["hauptbahnhof"]);
        let (m, _) = matches(&w("Hauptbanhof"), &[], false, &names, &ctx, false);
        assert_eq!(m, vec![Match::None]);
    }

    #[test]
    fn typos_allowed_by_length() {
        assert_eq!((auto_distance("ab"), auto_distance("koln"), auto_distance("hauptbahnhof")), (0, 1, 2));
    }

    #[test]
    fn localized_names() {
        let mut n = Names::new();
        n.insert("default".into(), "Bruxelles - Brussel".into());
        n.insert("nl".into(), "Brussel".into());
        assert_eq!(localized(&n, "nl", true).unwrap(), "Brussel");
        assert_eq!(localized(&n, "de", true).unwrap(), "Bruxelles - Brussel");
    }
}

/// The Android app's port (core/offline/search) must read addresses exactly like this: both
/// check themselves against testdata/address-vectors.json. `GEOCODER_WRITE_VECTORS=1` rewrites
/// the file from this implementation after a change here or in countries.json.
#[cfg(test)]
mod address_vectors {
    use super::*;

    const INPUTS: &[(&str, &[&str])] = &[
        (
            "de nl be lu at ch li",
            &[
                "Damrak 1, 1012 LG Amsterdam",
                "Damrak 1 1012lg",
                "Straße 7 12 13059 Berlin",
                "Hauptstr. 5a, 50667 Köln",
                "Allée de la Jeunesse Sacrifiée 1940-1945 22A, Alzingen",
                "Rue du 9 mai 1944 50B, 5880 Hesperange",
                "Münzgasse 9/1 Tübingen",
                "Bd de Waterloo 12 bte 3, 1000 Bruxelles",
                "Mariahilfer Straße 12/3/5, 1060 Wien",
                "Hospitaalstraat 31, 9940 Sleidinge",
                "Hospitaalstraat 31 a Sleidinge 9940",
                "9940 Sleidinge, Hospitaalstraat 31",
                "Hauptstraße 8A-8C",
                "Haupt Straße 12 a",
                "St. Gallen",
                "Berlin",
                "Hoofdstraat 12 Ter Apel",
            ],
        ),
        (
            "cz sk pl hu ro bg gr",
            &[
                "Vinohradská 1234/12, 110 00 Praha 1",
                "ulice Vinohradská 12, 11000 Praha",
                "Hlavná č. 12, 811 01 Bratislava",
                "Lhota č.ev. 681",
                "Masarykova 5 602 00 Brno",
                "ul. Długa 5 m. 3, 31-000 Kraków",
                "ul. Kutina 21/9, Hruštín",
                "ul. Polna 35/1 m. 2",
                "Fő u. 84/B, 1011 Budapest",
                "Str. Lungă nr. 12, ap. 5, Brașov",
                "Младост бл. 62, София",
                "ул. Витоша 10, 1000 София",
                "Ερμού 10, 104 31 Αθήνα",
                "b-dul Unirii 3",
            ],
        ),
        (
            "gb ie dk se no fi is fo",
            &[
                "Flat 3, 10 Downing Street, London SW1A 2AA",
                "10 Downing St SW1A2AA",
                "1 High Street, Horsforth, Leeds LS18 4AP",
                "1 Grafton Street, Dublin, D02 X285",
                "Vesterbro Gade 12, 2. tv, 1620 København",
                "Sveavägen 44, 114 55 Stockholm",
                "Laugavegur 1, 101 Reykjavík",
                "Laugavegur 101",
                "Gl. Kongevej 5",
                "Storgata 12, Bø",
                "Storgata 12, H0201, 2406 Elverum",
            ],
        ),
        (
            "ch li",
            &[
                "Hauptstrasse 10 Reinach AG",
                "Hauptstrasse 10, 5734 Reinach (AG)",
                "Oxnerweg 15 Mauren FL",
                "Rue du Simplon 9 St-Maurice VS",
                "AG Weser",
                "Hauptstrasse 10 ge",
                "Hauptstrasse 10 Luzern",
            ],
        ),
        (
            "tr sk",
            &[
                "1974 Sokak 22, 07160 Antalya",
                "Fener Mah. 1974. Sk. No:22/3 07160 Muratpaşa/Antalya",
                "641/1. Sk. No:8 Diyarbakır",
                "68-37. Sokak 2, Sivas",
                "4800/A sokak 5",
                "13051 sokak 2",
                "13051 Sk.",
                "3 Nolu Cadde 2 Milas",
                "Atatürk Cad. No:12/D Kat:2 Daire:5 Kadıköy/İstanbul",
                "Lara Cad. No:5, Eski Fener Mah. Antalya",
                "ATATÜRK CD. 12/A IĞDIR",
                "19 Mayıs Mah. 6. Cd. No:6 Çerkezköy",
                "Hlavná 12, 811 01 SK",
                "Hlavná 12 SK",
            ],
        ),
        (
            "ge am",
            &[
                "შოთა რუსთაველის ქ. 19ა, 4600 ქუთაისი",
                "Rustavelis gamziri 5, 0108 Tbilisi",
                "მე-2 ქუჩა 6, გოდოგანი",
                "Աբովյան փ. 3/1, 0001 Երևան",
                "Abovyan poghots 3, Yerevan",
                "улица Абовяна 3, Ереван",
            ],
        ),
        (
            "es pt it fr ad mt ee lv lt ua",
            &[
                "C/ Mayor 1, 3º B, 28013 Madrid",
                "Avda. de Francia",
                "Ermou 10, Atina, Yunanistan",
                "5 Rue du Lac 1003 Lausanne",
                "Calle Mayor s/n, Madrid",
                "Plaza Mayor 3, Vic",
                "Calle Mayor 94-90, Vic",
                "Rua Augusta 24, 1100-053 Lisboa",
                "Rua 17 de Setembro 2, 1º Esq., Amadora",
                "P.za Roma 3, 00184 Roma",
                "12 bis rue de la Paix, 75002 Paris",
                "Carrer Major 1, AD500 Andorra la Vella",
                "Triq ir-Repubblika 1, Valletta VLT 1117",
                "Sõpruse 19h/5, Tallinn",
                "Brīvības iela 49 k-2, Rīga, LV-1050",
                "Gedimino pr. 1, LT-01103 Vilnius",
                "вул. Хрещатик 1, Київ, 01001",
            ],
        ),
    ];

    fn vectors() -> serde_json::Value {
        let mut all = Vec::new();
        for (countries, queries) in INPUTS {
            let words =
                [("francia", "fr"), ("yunanistan", "gr")].map(|(n, cc)| (n.to_string(), cc.to_string()));
            let rules = Rules::of(&countries.split(' ').collect::<Vec<_>>()).with_country_words(words.into());
            for q in *queries {
                let w = Words::new(q);
                let mut words = |r: crate::countries::Rewrite| {
                    let same: std::collections::BTreeMap<_, _> = r.same.into_iter().collect();
                    let whole = r.whole.then(|| whole_readings(&r.words, &rules));
                    let mut v = serde_json::json!({
                        "whole": whole, "words": r.words.words, "seps": r.words.seps.iter().collect::<String>(), "same": same,
                        "country": r.country,
                    });
                    if !r.quarter.is_empty() {
                        v["quarter"] = serde_json::json!(r.quarter);
                    }
                    if let Some(postcode) = r.postcode {
                        v["postcode"] = serde_json::json!(postcode);
                    }
                    v
                };
                all.push(serde_json::json!({
                    "in": q,
                    "countries": countries,
                    "seps": w.seps.iter().collect::<String>(),
                    "postcodes": rules.postcodes(&w).into_iter().map(|(i, n)| w.words[i..i + n].join(" ")).collect::<Vec<_>>(),
                    "readings": hn_readings(&w, &rules),
                    "rewrites": rules.rewrites(&w).into_iter().map(&mut words).collect::<Vec<_>>(),
                }));
            }
        }
        serde_json::Value::Array(all)
    }

    #[test]
    fn match_the_shared_vectors() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/testdata/address-vectors.json");
        let mine = vectors();
        if std::env::var_os("GEOCODER_WRITE_VECTORS").is_some() {
            std::fs::write(path, serde_json::to_string_pretty(&mine).unwrap() + "\n").unwrap();
        }
        let file: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(file, mine, "address-vectors.json is out of date: GEOCODER_WRITE_VECTORS=1");
    }
}
