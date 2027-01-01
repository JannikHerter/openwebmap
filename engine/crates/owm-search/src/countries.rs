//! How addresses are written in each European country: `countries.json`, one row per ISO code,
//! instead of special cases in the search. The Android app has a port of this file
//! (core/offline/search/AddressRules.kt), the apps have the address orders
//! (packages/shared/src/addresses.ts, core/text/AddressOrder.kt); tests compare them.
//!
//! - `postcodes`: patterns of "9" (a digit), "a" (any letter), "x" (either) and other letters as
//!   themselves ("lv-9999"). A space or dash in one may be left out ("11000" for "110 00").
//! - `address`: the order of number (n), street (s), postcode (z) and city (c) where it isn't
//!   "s n, z c". Only the apps use it.
//! - `languages`: languages spoken there whose names (`name:sv` in Finland) are searched besides
//!   the local name and the index's own languages.
//! - `omit`: generic street words that OSM's names leave out ("ulica Długa" is "Długa").
//! - `kinds`: the words for each kind of street in the country's languages and their
//!   abbreviations ("avenida avinguda etorbidea av"): registers and people write "Avenida", OSM
//!   "Avinguda". The first line is the plain street, which a name without any of them is too.
//! - `same`: other ways to write one word, the full one first ("boulevard bd").
//! - `glued`: street words written in one with the name ("Vesterbrogade").
//! - `two_numbers`: houses have two numbers, "1234/12" (Czech conscription and street number),
//!   and either is used alone.
//! - `blocks`: words that are part of a house number ("бл. 62").
//! - `numbered`: words behind a street's own number, where streets have numbers for names
//!   ("1974. Sokak", "641/1 Sk."): that number is no house number and no postcode.
//! - `quarters`: words behind the name of a quarter in an address ("Fener Mah."): a street through
//!   several quarters has one of them in the index, so its houses are asked for theirs.
//! - `letters`: the letters of a canton or the country that people and the post write behind a town, and the
//!   word of the address they stand for ("ag aargau": "Reinach AG"). Only this way round: "Luzern" isn't
//!   Luxembourg's LU. The word is one of the local name, which every index has.
//! - `flats`: patterns, as for postcodes, of a flat's own number (Norway's "H0201": 2nd floor, 1st door).
//! - `municipality`: the `admin_level` of municipalities ("LAU" in the table of
//!   https://wiki.openstreetmap.org/wiki/Tag:boundary=administrative). Only the build needs it: with it a
//!   village's municipality counts as its address's town. (Not Denmark's: "Roskilde Kommune" is no name
//!   people type. Towns that are a district of their own, such as Linz, have a lower level: not known here.)
//!
//! Only the rows of the countries in the index apply, so a country's rules can't change another
//! region's answers.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::OnceLock;

use serde_json::Value;

use crate::json;
use crate::model::{Meta, Names};
use crate::text;

const TABLE: &str = include_str!("countries.json");

#[derive(Default)]
struct Country {
    postcodes: Vec<String>,
    languages: Vec<String>,
    omit: Vec<String>,
    kinds: Vec<String>,
    same: Vec<String>,
    glued: Vec<String>,
    two_numbers: bool,
    blocks: Vec<String>,
    flats: Vec<String>,
    numbered: Vec<String>,
    quarters: Vec<String>,
    municipality: Option<u8>,
    letters: Vec<String>,
}

impl Country {
    /// (`address` is for the apps.)
    fn new(row: &Value) -> Country {
        let list = |name: &str| texts(&row[name]);
        Country {
            postcodes: list("postcodes"),
            languages: list("languages"),
            omit: list("omit"),
            kinds: list("kinds"),
            same: list("same"),
            glued: list("glued"),
            two_numbers: row["two_numbers"] == true,
            blocks: list("blocks"),
            flats: list("flats"),
            numbered: list("numbered"),
            quarters: list("quarters"),
            municipality: row["municipality"].as_f64().map(|level| level as u8),
            letters: list("letters"),
        }
    }
}

/// The texts of a JSON list; none if it is something else.
pub(crate) fn texts(list: &Value) -> Vec<String> {
    list.as_array().into_iter().flatten().filter_map(|v| Some(v.as_str()?.to_string())).collect()
}

fn table() -> &'static BTreeMap<String, Country> {
    static T: OnceLock<BTreeMap<String, Country>> = OnceLock::new();
    T.get_or_init(|| {
        let table: Value = json::read(TABLE).unwrap_or_default();
        table.as_object().into_iter().flatten().map(|(cc, row)| (cc.clone(), Country::new(row))).collect()
    })
}

/// The words of a folded query and what stands before each: ' ', ',', '/', '-' or '.'.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Words {
    pub words: Vec<String>,
    pub seps: Vec<char>,
    // Only allocated if a number part differs before German folding ("13-AE" vs "13-A").
    number_words: Option<Vec<String>>,
}

impl Words {
    pub fn new(raw: &str) -> Words {
        let folded = text::fold_letters(raw);
        let mut out = Words::default();
        let mut at = 0;
        for w in text::words_folded(&folded, false) {
            let start = folded[at..].find(w.as_str()).map(|i| at + i).unwrap_or(at);
            let gap = &folded[at..start];
            let mut sep = [',', '/', '-', '.'].into_iter().find(|c| gap.contains(*c)).unwrap_or(' ');
            // ("ul. Długa": a dot and a space separate words like a space does)
            if sep != ',' && gap.chars().any(char::is_whitespace) {
                sep = ' ';
            }
            at = start + w.len();
            // The same word can be the addition in "5-Koeln" or the town "Köln".
            if w.contains('e') {
                let name = text::german_digraphs(&w);
                let number = name != w
                    && (w.starts_with(|c: char| c.is_ascii_digit())
                        || (matches!(sep, '-' | '/') && out.words.last().is_some_and(|s| is_hn_word(s))));
                out.push(name, sep, number.then_some(w));
            } else {
                out.push(w, sep, None);
            }
        }
        out
    }

    pub(crate) fn spaced(words: Vec<String>) -> Self {
        Words { seps: vec![' '; words.len()], words, ..Default::default() }
    }

    pub(crate) fn number_words(&self) -> &[String] {
        self.number_words.as_deref().unwrap_or(&self.words)
    }

    pub(crate) fn push(&mut self, word: String, sep: char, number: Option<String>) {
        if let Some(number) = number {
            self.number_words.get_or_insert_with(|| self.words.clone()).push(number);
        } else if let Some(numbers) = &mut self.number_words {
            numbers.push(word.clone());
        }
        self.words.push(word);
        self.seps.push(sep);
    }

    fn join_last(&mut self, w: &str) {
        self.words.last_mut().unwrap().push_str(w);
        if let Some(numbers) = &mut self.number_words {
            numbers.last_mut().unwrap().push_str(w);
        }
    }

    /// Keep a word's spelling with it when a rewrite drops or inserts other words.
    pub(crate) fn push_from(&mut self, q: &Words, i: usize) {
        let number = q.number_words.as_ref().map(|words| words[i].clone());
        self.push(q.words[i].clone(), q.seps[i], number);
    }

    pub fn truncate(&mut self, n: usize) {
        self.words.truncate(n);
        self.seps.truncate(n);
        if let Some(numbers) = &mut self.number_words {
            numbers.truncate(n);
        }
    }
}

/// A postcode pattern: its parts and what stands between them (' ' or '-').
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct Pattern {
    parts: Vec<String>,
    sep: char,
}

impl Pattern {
    fn new(p: &str) -> Pattern {
        let sep = if p.contains('-') { '-' } else { ' ' };
        Pattern { parts: p.split(sep).map(str::to_string).collect(), sep }
    }

    fn part_matches(pattern: &str, word: &str) -> bool {
        pattern.len() == word.len()
            && pattern.bytes().zip(word.bytes()).all(|(p, c)| match p {
                b'9' => c.is_ascii_digit(),
                b'a' => c.is_ascii_lowercase(),
                b'x' => c.is_ascii_alphanumeric(),
                _ => p == c,
            })
            // four letters after "A99" are a word, not the end of an Eircode
            && (!pattern.contains('x') || word.bytes().any(|c| c.is_ascii_digit()))
    }

    /// How many of the words from `i` on are this postcode.
    fn matches(&self, w: &Words, i: usize) -> Option<usize> {
        let n = self.parts.len();
        if n > 1 && Self::part_matches(&self.parts.concat(), &w.words[i]) {
            return Some(1);
        }
        let fits = i + n <= w.words.len()
            && (0..n).all(|k| {
                Self::part_matches(&self.parts[k], &w.words[i + k]) && (k == 0 || w.seps[i + k] == self.sep)
            });
        fits.then_some(n)
    }

    /// Malta's "VLT 1117": any word before a number looks like one ("Rue du Lac 1003 Lausanne").
    fn any_word(&self) -> bool {
        self.parts.len() > 1 && self.parts[0].bytes().all(|b| b == b'a')
    }

    fn digits_only(&self) -> bool {
        self.parts.iter().all(|p| p.bytes().all(|b| b == b'9'))
    }
}

/// A house-number-looking word: digits with up to 3 letters ("12", "12a", "3bis").
pub fn is_hn_word(w: &str) -> bool {
    let digits = w.chars().take_while(|c| c.is_ascii_digit()).count();
    let letters = w.chars().count() - digits;
    (1..=5).contains(&digits)
        && w.chars().skip(digits).all(|c| c.is_alphabetic())
        && letters <= 3
        && !(digits == 4 && letters == 2)
}

/// Words before a house number: "no. 12", "č. 12", "nr 12", "№ 12", "αρ. 12".
const NUMBER_WORDS: [&str; 12] = ["n", "no", "nr", "nro", "num", "numero", "c", "cp", "br", "бр", "αρ", "д"];

/// Words before a flat's, floor's or staircase's number ("Flat 3", "byt 5", "piso 2").
const UNIT_WORDS: [&str; 28] = [
    "flat",
    "apt",
    "apartment",
    "unit",
    "floor",
    "byt",
    "lok",
    "lokal",
    "mieszkanie",
    "piso",
    "puerta",
    "escalera",
    "esc",
    "scala",
    "interno",
    "int",
    "appt",
    "etage",
    "kv",
    "кв",
    "ап",
    "ет",
    "вх",
    "bus",
    "bte",
    "ap",
    "kat",
    "daire",
];

/// Suffixes of a house number that are written apart ("12 bis").
pub const NUMBER_SUFFIXES: [&str; 3] = ["bis", "ter", "quater"];

/// The rules of an index's countries together.
#[derive(Default)]
pub struct Rules {
    postcodes: Vec<Pattern>,
    omit: HashSet<String>,
    same: HashMap<String, Vec<String>>,
    glued: HashSet<String>,
    blocks: HashSet<String>,
    flats: Vec<String>,
    numbered: HashSet<String>,
    quarters: HashSet<String>,
    letters: HashMap<String, Vec<String>>,
    /// `country_words`
    countries: BTreeMap<String, String>,
}

/// A query rewritten for a second search: its words, and other ways to write some of them.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Rewrite {
    pub words: Words,
    pub same: Vec<(String, Vec<String>)>,
    /// only places in this country, which the query named ("Lizbon, Portekiz")
    pub country: Option<String>,
    /// "35/5" is one house's number, not number 35 (or 5) with a flat
    pub whole: bool,
    /// left out of the words: only houses in this quarter
    pub quarter: Vec<String>,
    /// the town is left out of the words: only houses with this postcode (in one word)
    pub postcode: Option<String>,
}

impl Rules {
    pub fn of<S: AsRef<str>>(codes: &[S]) -> Rules {
        let mut r = Rules::default();
        let mut codes: Vec<&str> = codes.iter().map(AsRef::as_ref).collect();
        crate::sort::sort(&mut codes);
        codes.dedup();
        for c in codes.into_iter().filter_map(|c| table().get(c)) {
            for p in c.postcodes.iter().map(|p| Pattern::new(p)) {
                if !r.postcodes.contains(&p) {
                    r.postcodes.push(p);
                }
            }
            let fold = |w: &String| text::fold(w);
            r.glued.extend(c.glued.iter().map(fold));
            r.blocks.extend(c.blocks.iter().map(fold));
            r.flats.extend(c.flats.iter().cloned());
            r.numbered.extend(c.numbered.iter().map(fold));
            r.quarters.extend(c.quarters.iter().map(fold));
            for (letters, word) in c.letters.iter().filter_map(|l| l.split_once(' ')) {
                r.letters.entry(text::fold(letters)).or_default().push(text::fold(word));
            }
            let omit: Vec<String> = c.omit.iter().map(fold).collect();
            r.omit.extend(omit.iter().cloned());
            for group in c.kinds.iter().chain(&c.same) {
                let words: Vec<String> = group.split(' ').map(text::fold).collect();
                if words.iter().any(|w| omit.contains(w)) {
                    r.omit.extend(words.iter().cloned());
                }
                for w in words.iter().filter(|_| words.len() > 1) {
                    let others = r.same.entry(w.clone()).or_default();
                    for o in words.iter().filter(|o| *o != w) {
                        if !others.contains(o) {
                            others.push(o.clone());
                        }
                    }
                }
            }
        }
        // the longest first: "9999 aa" before "9999"
        crate::sort::sort_by(&mut r.postcodes, |a, b| b.parts.len().cmp(&a.parts.len()));
        r
    }

    pub fn with_country_words(self, countries: BTreeMap<String, String>) -> Rules {
        Rules { countries, ..self }
    }

    /// The query without the country at its end, and that country's code.
    fn without_country(&self, q: &Words) -> Option<(Words, String)> {
        (1..q.words.len().min(5)).rev().find_map(|n| {
            let at = q.words.len() - n;
            let code = self.countries.get(&q.words[at..].join(" "))?;
            let mut rest = q.clone();
            rest.truncate(at);
            Some((rest, code.clone()))
        })
    }

    /// Which words are a street's own number: the 1974 of "1974. Sokak 22", 641 and 1 in "641/1 Sk.",
    /// 4800 and a in "4800/A Sokak".
    pub fn street_numbers(&self, w: &Words) -> Vec<bool> {
        let mut out = vec![false; w.words.len()];
        let digit = |i: usize| w.words[i].starts_with(|c: char| c.is_ascii_digit());
        let split = |i: usize| {
            let part = |j: usize, n: usize| {
                w.words.get(j).is_some_and(|x| x.len() == n && x.bytes().all(|b| b.is_ascii_digit()))
            };
            part(i, 3) && part(i + 1, 2) && w.seps[i + 1] == ' '
        };
        let house = |i: usize| is_hn_word(&w.words[i]) && w.words[i].len() < 5 && !split(i) && !split(i - 1);
        for (i, x) in w.words.iter().enumerate().skip(1) {
            // ("SK" may be the country, "Hlavná 12, 811 01 SK": two letters only before a house number)
            let street = self.numbered.contains(x) && (x.len() > 2 || (i + 1..w.words.len()).any(house));
            if !street || !matches!(w.seps[i], ' ' | '.') {
                continue;
            }
            let mut at = i - 1;
            let letter = w.words[at].chars().count() == 1
                && at > 0
                && matches!(w.seps[at], '/' | '-')
                && digit(at - 1);
            if !digit(at) && !letter {
                continue;
            }
            out[at] = true;
            while at > 0 && matches!(w.seps[at], '/' | '-') && digit(at - 1) {
                at -= 1;
                out[at] = true;
            }
        }
        out
    }

    /// The postcodes among the words: (first word, number of words).
    pub fn postcodes(&self, w: &Words) -> Vec<(usize, usize)> {
        let mut out = Vec::new();
        let streets = self.street_numbers(w);
        let mut i = 0;
        while i < w.words.len() {
            // ("13051 Sokak")
            if streets[i] {
                i += 1;
                continue;
            }
            let n = self.postcodes.iter().find_map(|p| {
                let n = p.matches(w, i)?;
                // "1234/12" is a house number
                if w.seps[i] == '/' || w.seps.get(i + n) == Some(&'/') {
                    return None;
                }
                if n > 1 && p.any_word() && w.seps.get(i + n).is_some_and(|s| *s != ',') {
                    return None;
                }
                // three digits (Iceland, Faroe Islands) are a house number as well: a postcode
                // only behind one and before the town ("Laugavegur 1, 101 Reykjavík")
                let short = p.digits_only() && p.parts.concat().len() < 4;
                let behind = w.words[..i].iter().any(|x| is_hn_word(x));
                let before = w.words.get(i + 1).is_some_and(|x| x.chars().all(char::is_alphabetic));
                (!short || (behind && before)).then_some(n)
            });
            match n {
                Some(n) => {
                    out.push((i, n));
                    i += n;
                }
                None => i += 1,
            }
        }
        out
    }

    /// Whether a word only says that something is a street ("ulica", "Street"), and names may lack it.
    pub fn is_street_word(&self, w: &str) -> bool {
        self.omit.contains(w)
    }

    /// Two ways to write one word: "bd" and "boulevard".
    pub fn is_same_word(&self, a: &str, b: &str) -> bool {
        self.same.get(a).is_some_and(|others| others.iter().any(|o| o == b))
    }

    /// "бл" of "бл. 62": part of the house number.
    pub fn is_block(&self, w: &str) -> bool {
        self.blocks.contains(w)
    }

    /// The query in other words, for when nothing matched it as typed: what an address says
    /// besides street, house number and town left out (the flat, "no.", "s/n"), abbreviations
    /// written out and the other way round; then without the generic street words OSM's names
    /// don't have; then with a street word written in one with the name before it. A country
    /// named in a language its places aren't found in ("Almanya") is taken off and looked in last: it
    /// may be the street's name ("Avda. de Francia").
    pub fn rewrites(&self, typed: &Words) -> Vec<Rewrite> {
        let mut out = Vec::new();
        self.rewrites_in(typed, typed, None, &mut out);
        if let Some((q, cc)) = self.without_country(typed) {
            self.rewrites_in(typed, &q, Some(cc), &mut out);
        }
        out
    }

    fn rewrites_in(&self, typed: &Words, q: &Words, country: Option<String>, out: &mut Vec<Rewrite>) {
        let same = |w: &Words| -> Vec<(String, Vec<String>)> {
            let mut out: Vec<(String, Vec<String>)> = Vec::new();
            for (i, x) in w.words.iter().enumerate() {
                let mut others = self.same.get(x).cloned().unwrap_or_default();
                // (behind a town: not "AG Weser" or "Hauptstrasse 10 ge")
                if i > 0 && w.words[i - 1].chars().all(char::is_alphabetic) {
                    others.extend(self.letters.get(x).into_iter().flatten().cloned());
                }
                if !others.is_empty() && !out.iter().any(|(y, _)| y == x) {
                    out.push((x.clone(), others));
                }
            }
            out
        };
        let mut add = |w: Words, whole: bool, quarter: Vec<String>, postcode: Option<String>| {
            let r = Rewrite { same: same(&w), words: w, country: country.clone(), whole, quarter, postcode };
            let new = r.words.words != typed.words || !r.same.is_empty();
            if new
                && !out
                    .iter()
                    .any(|x| x.words.words == r.words.words && x.country == r.country && x.whole == whole)
            {
                out.push(r);
            }
        };
        // "ul. Kutina 21/9", "Calle de Mercedes 16-14": a house of that number before number 21,
        // flat 9 (the postcode "31-000" is none)
        let pcs = self.postcodes(q);
        let pair = (1..q.words.len())
            .any(|i| is_number_pair(q, i) && !pcs.iter().any(|&(a, n)| (a..a + n).contains(&i)));
        for whole in [true, false].into_iter().filter(|w| pair || !w) {
            let plain = self.without_extras(q, whole);
            add(plain.clone(), whole, Vec::new(), None);
            let mut short = Words::default();
            for i in (0..plain.words.len()).filter(|&i| !self.omit.contains(&plain.words[i])) {
                short.push_from(&plain, i);
            }
            let short = Some(short).filter(|s| has_name(&s.words));
            if let Some(short) = &short {
                add(short.clone(), whole, Vec::new(), None);
            }
            let mut glued = Words::default();
            for (i, (w, s)) in plain.words.iter().zip(&plain.seps).enumerate() {
                let before = i > 0 && plain.words[i - 1].chars().all(char::is_alphabetic);
                if before && *s == ' ' && self.glued.contains(w) {
                    glued.join_last(w);
                } else {
                    glued.push_from(&plain, i);
                }
            }
            add(glued, whole, Vec::new(), None);
            if let Some((rest, quarter)) = self.without_quarter(&plain) {
                add(rest, whole, quarter, None);
            }
            for q in [Some(plain), short].into_iter().flatten() {
                if let Some((rest, postcode)) = self.without_town(&q) {
                    add(rest, whole, Vec::new(), Some(postcode));
                }
            }
        }
    }

    /// "Fener Mah. Lara Cad. 5": the address without its quarter, and the quarter's name.
    fn without_quarter(&self, q: &Words) -> Option<(Words, Vec<String>)> {
        let digit = |i: usize| q.words[i].starts_with(|c: char| c.is_ascii_digit());
        let end = (1..q.words.len()).find(|&i| self.quarters.contains(&q.words[i]))?;
        let mut at = end;
        while at > 0 && end - at < 4 && (at == end || q.seps[at] != ',') && !digit(at - 1) {
            at -= 1;
        }
        // ("19 Mayıs Mah. …" begins with a number, "Lara Cad. 5 Fener Mah." doesn't)
        if at == 1 && digit(0) && q.seps[1] != ',' {
            at = 0;
        }
        let mut rest = Words::default();
        for i in (0..q.words.len()).filter(|i| !(at..=end).contains(i)) {
            rest.push_from(q, i);
        }
        (at < end && !rest.words.is_empty()).then(|| (rest, q.words[at..end].to_vec()))
    }

    /// "Hospitaalstraat 31, 9940 Sleidinge": the address without its town, and the postcode. The
    /// post's town is often a village that the map only knows as part of a municipality.
    fn without_town(&self, q: &Words) -> Option<(Words, String)> {
        let digit = |i: &usize| q.words[*i].starts_with(|c: char| c.is_ascii_digit());
        let &(at, n) = self.postcodes(q).last()?;
        // behind the postcode, up to a comma or a number ("9940 Sleidinge, Hospitaalstraat 31")
        let behind =
            at + n..(at + n..q.words.len()).find(|i| q.seps[*i] == ',' || digit(i)).unwrap_or(q.words.len());
        // or before it, from the comma behind the house number, or right behind that if the street
        // is before it ("31 High Street, Sleidinge 9940", "Hospitaalstraat 31 Sleidinge 9940")
        let town = if behind.is_empty() {
            let number = (0..at).rev().find(digit)?;
            let comma = (number + 1..at).find(|i| q.seps[*i] == ',');
            // (the "a" of "31 a" is the number's)
            let word = (number + 1..at).find(|i| q.words[*i].chars().count() > 1);
            comma.or(word.filter(|_| number > 0))?..at
        } else {
            behind
        };
        let mut rest = Words::default();
        for i in (0..q.words.len()).filter(|i| !town.contains(i)) {
            rest.push_from(q, i);
        }
        let street = (0..q.words.len()).filter(|i| !town.contains(i) && !(at..at + n).contains(i));
        let street: Vec<String> = street.map(|i| q.words[i].clone()).collect();
        let number = street.iter().any(|w| is_hn_word(w));
        (!town.is_empty() && number && has_name(&street)).then(|| (rest, q.words[at..at + n].concat()))
    }

    /// Without what an address says besides street, house number, postcode and town; with
    /// `whole`, "12/3" stays the house's number.
    fn without_extras(&self, q: &Words, whole: bool) -> Words {
        // abbreviations split at a dot, dash or slash in one: "P.za", "b-dul", "s/n"
        let mut w = Words::default();
        for (i, (x, s)) in q.words.iter().zip(&q.seps).enumerate() {
            if matches!(s, '.' | '-' | '/')
                && let Some(last) = w.words.last()
            {
                let one = format!("{last}{x}");
                if one == "sn" || NUMBER_WORDS.contains(&one.as_str()) || self.same.contains_key(&one) {
                    w.join_last(x);
                    continue;
                }
            }
            w.push_from(q, i);
        }
        let digit = |x: &str| x.starts_with(|c: char| c.is_ascii_digit());
        let pcs = self.postcodes(&w);
        let in_pc = |i: usize| pcs.iter().any(|&(a, n)| (a..a + n).contains(&i));
        let streets = self.street_numbers(&w);
        let mut keep = vec![true; w.words.len()];
        let mut flat = false;
        let mut i = 0;
        while i < w.words.len() {
            let x = w.words[i].as_str();
            let next = w.words.get(i + 1).map(String::as_str);
            let number_next = next.is_some_and(digit) && !in_pc(i + 1);
            if in_pc(i) || streets[i] {
                // (never a flat's number, and nothing behind a street's is one)
            } else if (x == "sn" && !q.words.iter().any(|y| y == "sn"))
                || x == "snc"
                || (i > 0 && self.flats.iter().any(|p| Pattern::part_matches(p, x)))
            {
                keep[i] = false;
            } else if UNIT_WORDS.contains(&x) && number_next {
                keep[i] = false;
                keep[i + 1] = false;
                i += 1;
            } else if NUMBER_WORDS.contains(&x)
                && i > 0
                && (number_next || next.is_some_and(|n| self.is_block(n)))
            {
                keep[i] = false;
            } else if whole && is_number_pair(&w, i + 1) {
                // (what is behind the number's second half)
            } else if is_hn_word(x) && i > 0 && !flat {
                // the floor and door behind it: "12, 2. tv", "1, 3º B", "5 m. 3"
                let end = (i + 1..w.words.len())
                    .find(|&j| {
                        let y = &w.words[j];
                        in_pc(j) || y.chars().count() > 3 || (w.seps[j] == ',' && !digit(y))
                    })
                    .unwrap_or(w.words.len());
                // (none behind the 17 of "Rua 17 de Setembro 2, 1º Esq.")
                flat = (i + 1..end).any(|j| digit(&w.words[j]));
                if flat {
                    // ("27/D Kat:2": the letter belongs to the number)
                    let letter = w.words.get(i + 1).is_some_and(|y| y.chars().count() == 1 && !digit(y))
                        && matches!(w.seps[i + 1], '/' | '-');
                    keep[i + 1 + usize::from(letter)..end].fill(false);
                    i = end - 1;
                }
            }
            i += 1;
        }
        let mut out = Words::default();
        for (i, keep) in keep.into_iter().enumerate() {
            if keep {
                out.push_from(&w, i);
            }
        }
        out
    }
}

/// Whether one of the words may be a street's name: no number and no single letter.
fn has_name(words: &[String]) -> bool {
    words.iter().any(|w| w.chars().count() > 1 && w.chars().all(char::is_alphabetic))
}

/// Whether word `i` is the second half of a number written with a slash or dash ("35/5", "94-90").
pub fn is_number_pair(q: &Words, i: usize) -> bool {
    i > 0
        && i < q.words.len()
        && matches!(q.seps[i], '/' | '-')
        && is_hn_word(&q.words[i - 1])
        && is_hn_word(&q.words[i])
}

/// The rows of the table for these countries, as JSON (an offline region's rules).
pub fn rows(codes: &BTreeSet<String>) -> String {
    let mut all: BTreeMap<String, Value> = serde_json::from_str(TABLE).expect("countries.json");
    all.retain(|cc, _| codes.contains(cc));
    serde_json::to_string(&all).expect("countries.json")
}

/// A country's names that its places are found by: those in the languages every place has and
/// its own, not the ones of `Meta.place_languages`.
pub fn indexed_names(meta: &Meta, cc: &str, names: &Names) -> Names {
    let more = |l: &String| meta.place_languages.contains(l) && !meta.languages.contains(l);
    names
        .iter()
        .filter(|(l, _)| !more(l) || languages(cc).contains(l))
        .map(|(l, n)| (l.clone(), n.clone()))
        .collect()
}

/// The other names of the index's countries, folded, and their codes: "almanya" → "de".
pub fn country_words(meta: &Meta) -> BTreeMap<String, String> {
    let mut indexed = HashSet::new();
    let mut out: BTreeMap<String, String> = BTreeMap::new();
    let mut unclear = HashSet::new();
    let key = |n: &String| text::words(n).join(" ");
    let countries = || meta.country_codes.iter().filter_map(|cc| Some((cc, meta.countries.get(cc)?)));
    for (cc, names) in countries() {
        indexed.extend(indexed_names(meta, cc, names).values().map(key));
    }
    for (cc, names) in countries() {
        for n in names.iter().filter(|(l, _)| meta.place_languages.contains(l)).map(|(_, n)| key(n)) {
            if n.is_empty() || indexed.contains(&n) {
                continue;
            }
            if out.insert(n.clone(), cc.clone()).is_some_and(|other| other != *cc) {
                unclear.insert(n);
            }
        }
    }
    out.retain(|n, _| !unclear.contains(n));
    out
}

/// The languages spoken there, besides the local names' own.
pub fn languages(cc: &str) -> &'static [String] {
    table().get(cc).map(|c| c.languages.as_slice()).unwrap_or(&[])
}

/// Houses there have two numbers, "1234/12", and either is used alone (Czechia, Slovakia).
pub fn two_numbers(cc: &str) -> bool {
    table().get(cc).is_some_and(|c| c.two_numbers)
}

/// The `admin_level` of the country's municipalities, if the table has it.
pub fn municipality(cc: &str) -> Option<u8> {
    table().get(cc).and_then(|c| c.municipality)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(codes: &[&str], q: &str) -> Vec<String> {
        let w = Words::new(q);
        Rules::of(codes).postcodes(&w).into_iter().map(|(i, n)| w.words[i..i + n].join(" ")).collect()
    }

    /// `Country::new` leaves out what it doesn't know: a slip in the table would go unseen.
    #[test]
    fn the_table_has_only_known_fields() {
        const LISTS: [&str; 11] = [
            "postcodes",
            "languages",
            "omit",
            "kinds",
            "same",
            "glued",
            "blocks",
            "flats",
            "numbered",
            "quarters",
            "letters",
        ];
        let table: BTreeMap<String, BTreeMap<String, Value>> = serde_json::from_str(TABLE).unwrap();
        assert_eq!(table.len(), super::table().len());
        for (cc, row) in table {
            assert!(row.contains_key("postcodes"), "{cc}");
            for (name, v) in row {
                let good = match name.as_str() {
                    "address" => v.is_string(),
                    "two_numbers" => v.is_boolean(),
                    "municipality" => v.as_u64().is_some_and(|level| (2..=11).contains(&level)),
                    n => LISTS.contains(&n) && v.as_array().is_some_and(|l| l.iter().all(Value::is_string)),
                };
                assert!(good, "{cc}: {name}");
            }
        }
    }

    fn all() -> Vec<&'static str> {
        table().keys().map(String::as_str).collect()
    }

    #[test]
    fn house_number_words() {
        assert!(is_hn_word("12") && is_hn_word("12a") && is_hn_word("3bis"));
        assert!(!is_hn_word("1012lg") && !is_hn_word("a12") && !is_hn_word("123456"));
    }

    #[test]
    fn separators_between_words() {
        let w = Words::new("ul. Długa 12/3, 31-000 Kraków");
        assert_eq!(w.words, ["ul", "dluga", "12", "3", "31", "000", "krakow"]);
        assert_eq!(w.seps, [' ', ' ', ' ', '/', ',', '-', ' ']);
        assert_eq!(Words::new("P.za Roma").seps, [' ', '.', ' ']);
    }

    #[test]
    fn a_country_named_in_another_language() {
        let names =
            |n: &[(&str, &str)]| n.iter().map(|(l, n)| (l.to_string(), n.to_string())).collect::<Names>();
        let meta = Meta {
            languages: vec!["de".into(), "en".into()],
            place_languages: vec!["tr".into(), "pl".into(), "it".into()],
            country_codes: vec!["de".into(), "gb".into(), "it".into()],
            countries: [
                (
                    "de",
                    names(&[
                        ("default", "Deutschland"),
                        ("en", "Germany"),
                        ("tr", "Almanya"),
                        ("pl", "Niemcy"),
                    ]),
                ),
                (
                    "gb",
                    names(&[("default", "United Kingdom"), ("tr", "Birleşik Krallık"), ("pl", "Germany")]),
                ),
                (
                    "it",
                    names(&[("default", "Italia"), ("it", "Italia"), ("de", "Italien"), ("tr", "İtalya")]),
                ),
                ("fr", names(&[("tr", "Fransa")])),
            ]
            .into_iter()
            .map(|(cc, n)| (cc.to_string(), n))
            .collect(),
            ..Default::default()
        };
        // (its places have "Germany" and "Italia", France isn't in the index)
        let words = country_words(&meta);
        let all: Vec<_> = words.iter().map(|(n, cc)| format!("{n}={cc}")).collect();
        assert_eq!(all, ["almanya=de", "birlesik krallik=gb", "italya=it", "niemcy=de"]);
        let rules = Rules::of(&["de"]).with_country_words(words);
        let r = rules.rewrites(&Words::new("Hauptstraße 5, Heidelberg, Almanya"));
        let last = r.last().unwrap();
        assert_eq!(
            (last.words.words.join(" ").as_str(), last.country.as_deref()),
            ("hauptstrasse 5 heidelberg", Some("de"))
        );
        assert_eq!(
            rules.rewrites(&Words::new("Londra Birleşik Krallık")).last().unwrap().country.as_deref(),
            Some("gb")
        );
        // … or the street's name
        let spain = Rules::of(&["es"]).with_country_words([("francia".to_string(), "fr".to_string())].into());
        let r = &spain.rewrites(&Words::new("Avda. de Francia"))[0];
        assert!(r.words.words == ["avda", "de", "francia"] && r.country.is_none() && !r.same.is_empty());
        // the country itself, and a name with the word in it
        assert!(rules.rewrites(&Words::new("Almanya")).iter().all(|r| r.country.is_none()));
        assert!(rules.rewrites(&Words::new("Almanya Caddesi")).iter().all(|r| r.country.is_none()));
    }

    /// Each country's postcodes, in an index of all of Europe.
    #[test]
    fn postcodes_of_every_country() {
        for (q, pc) in [
            ("Vinohradská 12, 110 00 Praha", "110 00"),
            ("Hlavná 5, 811 01 Bratislava", "811 01"),
            ("Sveavägen 44, 114 55 Stockholm", "114 55"),
            ("Ermou 10, 104 31 Athina", "104 31"),
            ("Marszałkowska 10, 00-950 Warszawa", "00 950"),
            ("Rua Augusta 24, 1000-001 Lisboa", "1000 001"),
            ("10 Downing Street, London SW1A 2AA", "sw1a 2aa"),
            ("1 High Street, Leeds LS1 4AP", "ls1 4ap"),
            ("1 Grafton Street, Dublin, D02 X285", "d02 x285"),
            ("Brīvības iela 1, Rīga, LV-1050", "lv 1050"),
            ("Carrer Major 1, AD500 Andorra la Vella", "ad500"),
            ("Strada Puskin 1, MD-2001 Chisinau", "md 2001"),
            ("Triq ir-Repubblika 1, Valletta VLT 1117", "vlt 1117"),
            ("Gedimino pr. 1, LT-01103 Vilnius", "lt 01103"),
            ("Laugavegur 1, 101 Reykjavík", "101"),
            ("Calea Victoriei 1, 010101 București", "010101"),
            ("Damrak 1, 1012 LG Amsterdam", "1012 lg"),
            ("Damrak 1, 1012LG Amsterdam", "1012lg"),
            ("Vinohradská 12, 11000 Praha", "11000"),
            ("Calle Mayor 1, 28013 Madrid", "28013"),
        ] {
            assert_eq!(found(&all(), q), [pc], "{q}");
        }
    }

    #[test]
    fn what_is_no_postcode() {
        // a house number with two numbers, a number with a flat, a range
        assert!(found(&all(), "Vinohradská 123/45 Praha").is_empty());
        assert!(found(&all(), "Długa 12 101").is_empty());
        assert!(found(&all(), "Laugavegur 101").is_empty());
        assert!(found(&all(), "101 Reykjavík").is_empty());
        // Malta's "VLT 1117" and a street's last word
        assert_eq!(found(&["mt", "ch"], "5 Rue du Lac 1003 Lausanne"), ["1003"]);
        // Ireland's A99 and a word
        assert!(found(&all(), "A99 Nord").is_empty());
        // only the rules of the index's countries
        assert!(found(&["de", "nl"], "Ermou 10, 104 31 Athina").is_empty());
        assert_eq!(found(&["de"], "Damrak 1, 1012 LG Amsterdam"), Vec::<String>::new());
    }

    #[test]
    fn addresses_without_their_town() {
        let without =
            |q: &str| Rules::of(&all()).without_town(&Words::new(q)).map(|(w, pc)| (w.words.join(" "), pc));
        for (q, rest, pc) in [
            ("Hospitaalstraat 31, 9940 Sleidinge", "hospitaalstraat 31 9940", "9940"),
            ("Hospitaalstraat 31 9940 Sleidinge", "hospitaalstraat 31 9940", "9940"),
            ("9940 Sleidinge, Hospitaalstraat 31", "9940 hospitaalstraat 31", "9940"),
            ("Hospitaalstraat 31 a Sleidinge 9940", "hospitaalstraat 31 a 9940", "9940"),
            ("12 Rue du 8 Mai 1945, 57100 Thionville", "12 ru du 8 mai 1945 57100", "57100"),
            ("1 High Street, Horsforth, Leeds LS18 4AP", "1 high street ls18 4ap", "ls184ap"),
            ("Marszałkowska 10, 00-950 Warszawa", "marszalkowska 10 00 950", "00950"),
        ] {
            assert_eq!(without(q), Some((rest.into(), pc.into())), "{q}");
        }
        // no town, no number, no street, or no telling where the town begins
        for q in [
            "Hospitaalstraat 31, 9940",
            "1300 Wavre",
            "9940 Sleidinge 31",
            "1 High Street Leeds LS18 4AP",
            "Hospitaalstraat 31, Sleidinge",
        ] {
            assert_eq!(without(q), None, "{q}");
        }
    }

    fn rewritten(q: &str) -> Vec<String> {
        Rules::of(&all()).rewrites(&Words::new(q)).into_iter().map(|r| r.words.words.join(" ")).collect()
    }

    #[test]
    fn addresses_in_other_words() {
        assert_eq!(rewritten("ul. Długa 5 m. 3, 31-000 Kraków")[1], "dluga 5 31 000 krakow");
        assert_eq!(
            rewritten("Vesterbrogade 12, 2. tv, 1620 København")[0],
            "vesterbrogade 12 1620 kobenhavn"
        );
        assert_eq!(rewritten("Calle Mayor 1, 3º B, 28013 Madrid")[0], "calle mayor 1 28013 madrid");
        assert_eq!(rewritten("Rua 17 de Setembro 2, 1º Esq., Amadora")[0], "rua 17 de setembro 2 amadora");
        assert_eq!(rewritten("Calle Mayor s/n, Madrid")[0], "calle mayor madrid");
        assert_eq!(rewritten("Storgata 12, H0201, 2406 Elverum")[0], "storgata 12 2406 elverum");
        assert_eq!(rewritten("Flat 3, 12 High Street, London")[0], "12 high street london");
        assert_eq!(rewritten("Hlavná č. 12")[0], "hlavna 12");
        assert_eq!(rewritten("P.za Roma 3")[0], "pza roma 3");
        assert!(rewritten("Vesterbro Gade 12").contains(&text::fold("vesterbrogade 12")));
        // a row's words are its own: Cyprus leaves out "street", Malta's "St." isn't it
        let r = Rules::of(&["cy", "mt", "se"]);
        assert!(r.omit.contains("street") && !r.omit.contains("sankt"), "{:?}", r.omit);
        // a short town stays
        assert_eq!(rewritten("Storgata 12, Bø").first().map(String::as_str), None);
        assert!(rewritten("Berlin").is_empty());
        // the street's own word is all there is
        assert!(!rewritten("Ulica").contains(&String::new()));
    }

    #[test]
    fn other_ways_to_write_a_word() {
        let r = Rules::of(&["fr"]).rewrites(&Words::new("bd St-Michel 5"));
        assert_eq!(
            r[0].same[0],
            ("bd".into(), vec!["boulevard".into(), "bvd".into(), "bld".into(), "blvd".into()])
        );
        assert_eq!(r[0].same[1], ("st".into(), vec!["saint".into()]));
    }

    #[test]
    fn letters_behind_a_town() {
        let same = |q: &str| {
            Rules::of(&["ch", "li", "lu"]).rewrites(&Words::new(q)).into_iter().next().map(|r| r.same)
        };
        let of = |letters: &str, word: &str| Some(vec![(letters.to_string(), vec![word.to_string()])]);
        assert_eq!(same("Hauptstrasse 10 Reinach AG"), of("ag", "aargau"));
        assert_eq!(same("Hauptstrasse 10, 5734 Reinach (AG)"), of("ag", "aargau"));
        assert_eq!(same("Oxnerweg 15 Mauren FL"), of("fl", "liechtenstein"));
        // at the start, behind a number, and the canton's name, which has no other way to write it
        for q in ["AG Weser", "Hauptstrasse 10 ge", "Hauptstrasse 10 Luzern"] {
            assert_eq!(same(q), None, "{q}");
        }
    }

    #[test]
    fn numbered_streets() {
        let rules = Rules::of(&["tr", "sk"]);
        let first = |q: &str| rules.rewrites(&Words::new(q))[0].words.words.join(" ");
        assert_eq!(first("1974. Sk. No:22 Antalya"), "1974 sk 22 antalya");
        assert_eq!(first("641/1. Sk. No:8 Diyarbakır"), "641 1 sk 8 diyarbakir");
        assert_eq!(
            first("Fener Mah. 1974. Sk. No:22 D:3 07160 Antalya"),
            "fener mah 1974 sk 22 07160 antalya"
        );
        // without the quarter's "Mah.", which OSM's names often don't have
        let all: Vec<String> = rules
            .rewrites(&Words::new("Fener Mah. 1974. Sk. No:22 Antalya"))
            .iter()
            .map(|r| r.words.words.join(" "))
            .collect();
        assert!(all.contains(&"fener 1974 sk 22 antalya".to_string()), "{all:?}");
        // … then without the quarter, which the house has to be in
        let quarter = |q: &str| {
            let r = rules.rewrites(&Words::new(q)).into_iter().find(|r| !r.quarter.is_empty()).unwrap();
            (r.words.words.join(" "), r.quarter.join(" "))
        };
        let of = |a: &str, b: &str| (a.to_string(), b.to_string());
        assert_eq!(quarter("Fener Mah. 1974. Sk. No:22 Antalya"), of("1974 sk 22 antalya", "fener"));
        assert_eq!(quarter("19 Mayıs Mah. Lara Cad. No:5 Antalya"), of("lara cad 5 antalya", "19 mayis"));
        assert_eq!(
            quarter("Lara Cad. No:5, Eski Fener Mah. Antalya"),
            of("lara cad 5 antalya", "eski fener")
        );
        // a letter of the number stays, the floor and flat don't
        assert_eq!(first("Lara Cad. No:27/D Kat:2 Daire:5 Antalya"), "lara cad 27 d antalya");
        let postcodes = |q: &str| rules.postcodes(&Words::new(q)).len();
        assert_eq!(postcodes("13051 Sokak 2, Bandırma"), 0);
        assert_eq!(postcodes("13051 Sokak 2, 10200 Bandırma"), 1);
        assert_eq!(postcodes("Hlavná 12, 811 01 SK"), 1);
    }

    #[test]
    fn two_house_numbers() {
        assert!(two_numbers("cz") && two_numbers("sk") && !two_numbers("de") && !two_numbers("xx"));
    }
}
