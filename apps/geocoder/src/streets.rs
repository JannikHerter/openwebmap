//! Whether two street names of a country are the same street, written differently by the
//! official register and by OSM (for `conflate`): "CALLE PARRA" and "Carrer de la Parra",
//! "Kolodvorska" and "Kolodvorska ulica", "VIA XXV APRILE" and "Via 25 Aprile".
//!
//! A name is a kind of street ("via", none: a street) and its other words without the articles
//! and prepositions. Two names are the same when both agree: "Via Roma" isn't "Piazza Roma".
//!
//! Only countries in `rules` are compared this way. The seven whose registers we read
//! ourselves compare whole names (docs/data-sources/addresses.md#pipeline).

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use crate::text;

/// How a country writes its street names and house numbers.
pub struct Rules {
    /// word → the kind of street it stands for, the same for its translations
    kinds: HashMap<String, &'static str>,
    small: HashSet<String>,
    /// word → the spelling that stands for it (`SAME`)
    same: HashMap<String, String>,
    romance: bool,
    /// "236/70": the number of the building in its town and that on its street, either will do
    pub two_numbers: bool,
}

/// Each line: a kind and the words for it. The kind of a plain street is "street", which a
/// name without any such word is too.
type Kinds = &'static [(&'static str, &'static str)];

const ITALIAN: Kinds = &[
    ("street", "via"),
    ("avenue", "viale"),
    ("square", "piazza"),
    ("little square", "piazzetta"),
    ("large square", "piazzale"),
    ("lane", "vicolo vico"),
    ("corso", "corso"),
    ("largo", "largo"),
    ("road", "strada str"),
    ("contrada", "contrada contra cda"),
    ("place", "localita loc frazione fraz borgata regione"),
];
/// Spain's streets have a Spanish name in the register and often a Catalan, Galician or Basque
/// one in OSM.
const SPANISH: Kinds = &[
    ("street", "calle carrer rua kalea c cl"),
    ("avenue", "avenida avinguda etorbidea av avda"),
    ("square", "plaza plaça praza enparantza pl pza"),
    ("promenade", "paseo passeig pasealekua po"),
    ("path", "camino cami camiño bidea"),
    ("highway", "carretera estrada errepidea ctra"),
    ("crossing", "travesia travessia travessera"),
    ("passage", "pasaje passatge pasaxe"),
    ("round", "ronda"),
    ("estate", "urbanizacion urbanitzacio urb"),
    ("place", "lugar barrio barri aldea caserio partida"),
    ("alley", "calleja callejon carrero"),
];
const PORTUGUESE: Kinds = &[
    ("street", "rua r"),
    ("avenue", "avenida av"),
    ("square", "praça pc"),
    ("little square", "praceta pct"),
    ("largo", "largo lg"),
    ("crossing", "travessa tv"),
    ("road", "estrada estr"),
    ("path", "caminho cam"),
    ("lane", "beco bc"),
    ("alley", "calçada cc"),
    ("dead end", "impasse imp"),
    ("alameda", "alameda al"),
    ("estate", "urbanização urb"),
    ("place", "lugar lug bairro br"),
];
const FRENCH: Kinds = &[
    ("street", "rue r"),
    ("avenue", "avenue av"),
    ("boulevard", "boulevard bd bvd"),
    ("square", "place pl"),
    ("path", "chemin che chem"),
    ("road", "route rte"),
    ("dead end", "impasse imp"),
    ("alley", "allee allees all"),
    ("quay", "quai"),
    ("place", "lieudit lotissement lot hameau ham"),
];
const POLISH: Kinds = &[
    ("street", "ulica ul"),
    ("avenue", "aleja aleje al"),
    ("square", "plac pl"),
    ("estate", "osiedle os"),
];
const SLOVAK: Kinds = &[
    ("street", "ulica ul"),
    ("square", "namestie nam"),
    ("avenue", "trieda tr"),
];
const CROATIAN_SLOVENE: Kinds = &[
    ("street", "ulica ul"),
    ("road", "cesta c"),
    ("square", "trg"),
    ("path", "put pot"),
    ("branch", "odvojak"),
];
const ESTONIAN: Kinds =
    &[("street", "tanav tn"), ("road", "tee"), ("highway", "maantee mnt"), ("boulevard", "puiestee pst")];

/// (no one-letter words, they are initials: "Via A. Manzoni"; "d'" and "l'" go in `street`)
const SMALL: &str = "al alla alle ai agli da dal dalla das de del della delle dei degli dello dels des di do dos du \
    el els en il in la las le les lo los nel na os sulla";
/// Spellings of one word, the first (in full) stands for all of them.
const SAME: &[&str] = &[
    "santa sta",
    "santo sto",
    "sainte ste",
    "saint st",
    "doctor dr dtor doutor dottor dottore dott docteur doktor doktora",
    "doctora dra doutora dottoressa",
    "general gral gen generale generala",
    "comandante cmdt",
    "marques mq",
    "frei fr",
    "francisco fco",
    "maria ma",
    "padre pe",
    "nuestra ntra",
    "nossa nsa",
    "senora sra senhora",
    "plaza pza",
    "fratelli flli",
    "monsignor msr mons monsignore monsenor monsenhor",
    "onorevole onle",
    // Catalan and Spanish: "Pi i Margall", "Pi y Margall"
    "i y",
    // "1º de Maio" (folded: "1o")
    "1 1o primeiro primero primo",
];
/// Abbreviations that are the beginning of their word, in any of the languages and cases:
/// "ing" is "ingegner" and "ingeniero", "sv" "svateho" and "svetog".
const BEGINNINGS: &str = "alm arq cap cav comend cons cor eng inf ing inz ks marq prof sv sw ten visc";

fn build(kinds: Kinds, romance: bool, two_numbers: bool) -> Rules {
    let key = |w: &str| text::norm_phrase(w).replace(' ', "");
    Rules {
        kinds: kinds.iter().flat_map(|(k, words)| words.split(' ').map(move |w| (key(w), *k))).collect(),
        // (not elsewhere: "Primorska I" and "Primorska II" are two streets)
        small: if romance { SMALL.split_whitespace().map(key).collect() } else { HashSet::new() },
        same: SAME
            .iter()
            .flat_map(|l| l.split(' ').map(|w| (key(w), key(l.split(' ').next().unwrap_or_default()))))
            .collect(),
        romance,
        two_numbers,
    }
}

static RULES: LazyLock<HashMap<&'static str, Rules>> = LazyLock::new(|| {
    [
        ("it", ITALIAN, true, false),
        ("es", SPANISH, true, false),
        ("pt", PORTUGUESE, true, false),
        ("fr", FRENCH, true, false),
        ("pl", POLISH, false, false),
        ("sk", SLOVAK, false, true),
        ("hr", CROATIAN_SLOVENE, false, false),
        ("si", CROATIAN_SLOVENE, false, false),
        ("ee", ESTONIAN, false, false),
        ("fi", &[], false, false),
        ("is", &[], false, false),
    ]
    .into_iter()
    .map(|(cc, kinds, romance, two)| (cc, build(kinds, romance, two)))
    .collect()
});

pub fn rules(cc: &str) -> Option<&'static Rules> {
    RULES.get(cc.to_ascii_lowercase().as_str())
}

/// A street name taken apart.
#[derive(Debug, Clone, PartialEq)]
pub struct Street {
    kind: &'static str,
    words: Vec<String>,
}

/// "XXV" → "25" (I, V and X: nobody numbers a street's name higher).
fn roman(w: &str) -> Option<String> {
    if w.len() < 2 || !w.bytes().all(|b| matches!(b, b'i' | b'v' | b'x')) {
        return None;
    }
    let v: Vec<i32> = w.bytes().map(|b| if b == b'i' { 1 } else if b == b'v' { 5 } else { 10 }).collect();
    let n: i32 = (0..v.len()).map(|i| if v.get(i + 1).is_some_and(|n| *n > v[i]) { -v[i] } else { v[i] }).sum();
    Some(n.to_string())
}

impl Rules {
    /// The name's kind and words; None when only a kind is left ("Largo").
    pub fn street(&self, name: &str) -> Option<Street> {
        let mut folded = text::fold(name);
        if self.romance {
            folded = without_elisions(&folded);
        }
        let words = text::words_folded(&folded, false);
        let n = words.len();
        // the kind is the first or the last word: "Ulica Rade Končara", "Vinogradska ulica"
        let at = [0, n.saturating_sub(1)].into_iter().find(|&i| words.get(i).is_some_and(|w| self.kinds.contains_key(w)));
        let kind = at.map_or("street", |i| self.kinds[&words[i]]);
        let mut words: Vec<String> =
            words.into_iter().enumerate().filter(|(i, _)| Some(*i) != at).map(|(_, w)| w).collect();
        // (not the only word of a name: "Via Dei")
        if words.iter().any(|w| !self.small.contains(w)) {
            words.retain(|w| !self.small.contains(w));
        }
        let words: Vec<String> =
            words.into_iter().map(|w| self.same.get(&w).cloned().or_else(|| roman(&w)).unwrap_or(w)).collect();
        (!words.is_empty()).then_some(Street { kind, words })
    }

    /// The words of a street name to look its OSM street up by: those both spellings have.
    pub fn search_words(&self, s: &Street) -> Vec<String> {
        let last = s.words.len().saturating_sub(1);
        let changed = |i: usize, w: &str| {
            w.bytes().all(|b| b.is_ascii_digit())
                || i < last
                    && (self.same.contains_key(w) || BEGINNINGS.split(' ').any(|b| w.starts_with(b)))
        };
        let words = s.words.iter().enumerate();
        words.filter(|(i, w)| w.chars().count() > 1 && !changed(*i, w)).map(|(_, w)| w.clone()).collect()
    }
}

/// "dell'acqua d'azeglio" → "dell'acqua azeglio": an article or preposition of one letter.
fn without_elisions(s: &str) -> String {
    let c: Vec<char> = s.chars().collect();
    let elided = |i: usize| {
        matches!(c[i], 'd' | 'l')
            && matches!(c.get(i + 1), Some('\'' | '’' | '`'))
            && (i == 0 || !c[i - 1].is_alphanumeric())
    };
    (0..c.len()).map(|i| if elided(i) { ' ' } else { c[i] }).collect()
}

/// The same word, or one is the other's initial ("J BENAVENTE") or its abbreviation.
fn same_word(a: &str, b: &str) -> bool {
    let short_of = |a: &str, b: &str| {
        b.starts_with(a)
            && (a.chars().count() == 1 && a.chars().all(char::is_alphabetic) || BEGINNINGS.split(' ').any(|w| w == a))
    };
    // ("Via I Maggio"; only here, since an "I." may be an initial too)
    a == b || short_of(a, b) || short_of(b, a) || matches!((a, b), ("1", "i") | ("i", "1"))
}

impl Street {
    pub fn same(&self, o: &Street) -> bool {
        if self.kind != o.kind {
            return false;
        }
        if self.words.concat() == o.words.concat() {
            return true;
        }
        // the surname first: "Via Battisti Cesare"
        let sorted = |s: &Street| {
            let mut w = s.words.clone();
            w.sort_unstable();
            w
        };
        if self.words.len() == o.words.len() && sorted(self) == sorted(o) {
            return true;
        }
        // with initials: the last word in full, and one word that isn't short ("D João II")
        self.words.len() == o.words.len()
            && self.words.last() == o.words.last()
            && self.words.iter().zip(&o.words).all(|(a, b)| same_word(a, b))
            && self.words.iter().zip(&o.words).any(|(a, b)| a == b && a.chars().count() > 2)
    }
}

/// A house number to compare: "157/E", "157 e" and "157e" are one.
pub fn number_key(n: &str) -> String {
    let n: Vec<char> = text::norm_housenumber(n).chars().collect();
    (0..n.len())
        .filter(|&i| {
            let between = i > 0 && n[i - 1].is_ascii_digit() && n.get(i + 1).is_some_and(|c| c.is_alphabetic());
            !(matches!(n[i], '/' | '-' | '.') && between)
        })
        .map(|i| n[i])
        .collect()
}

impl Rules {
    /// Whether `a` and `b` (`number_key`) are one house's number.
    pub fn same_number(&self, a: &str, b: &str) -> bool {
        if a == b {
            return true;
        }
        if !self.two_numbers {
            return false;
        }
        // "236/70" is also "236" and "70", but not "236/12"
        match (a.split_once('/'), b.split_once('/')) {
            (Some((x, y)), None) => x == b || y == b,
            (None, Some((x, y))) => x == a || y == a,
            _ => false,
        }
    }

    /// The ways a street's list of numbers may have this one (as `text::norm_housenumber` writes them).
    pub fn number_spellings(&self, n: &str) -> Vec<String> {
        let key = number_key(n);
        let mut out = vec![text::norm_housenumber(n), key.clone()];
        if let Some(i) = key.find(|c: char| !c.is_ascii_digit()).filter(|&i| i > 0) {
            if key[i..].starts_with(char::is_alphabetic) {
                out.push(format!("{}/{}", &key[..i], &key[i..]));
            }
        }
        if let Some((a, b)) = key.split_once('/').filter(|_| self.two_numbers) {
            out.extend([a.to_string(), b.to_string()]);
        }
        out.dedup();
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn same(cc: &str, a: &str, b: &str) -> bool {
        let r = rules(cc).unwrap();
        r.street(a).unwrap().same(&r.street(b).unwrap())
    }

    #[test]
    fn finds_the_street_under_another_spelling() {
        assert!(same("es", "Calle Parra", "Carrer de la Parra"));
        assert!(same("es", "Avenida Catalunya", "Avinguda de Catalunya"));
        assert!(same("es", "Calle J Benavente", "Calle Jacinto Benavente"));
        assert!(same("hr", "Kolodvorska", "Kolodvorska ulica"));
        assert!(same("hr", "Rade Končara", "Ulica Rade Končara"));
        assert!(same("it", "Via XXV Aprile", "Via 25 Aprile"));
        assert!(same("it", "Via S. Narno della Valle", "Via San Narno della Valle"));
        // initials that are small words too, elisions, abbreviations of each language
        assert!(same("it", "Via A. Manzoni", "Via Alessandro Manzoni"));
        assert!(same("it", "Via Ing. Rossi", "Via Ingegner Rossi"));
        assert!(same("it", "Via D'Azeglio", "Via Azeglio"));
        assert!(same("it", "Via Battisti Cesare", "Via Cesare Battisti"));
        assert!(same("es", "Carrer Església", "Carrer de l'Església"));
        assert!(same("es", "Calle Olivars", "Carrer dels Olivars"));
        assert!(same("es", "Calle Pi y Margall", "Carrer de Pi i Margall"));
        assert!(same("es", "Calle Ntra Sra del Pilar", "Calle Nuestra Señora del Pilar"));
        assert!(same("it", "Via I Maggio", "Via 1 Maggio") && same("it", "Via I Maggio", "Via Primo Maggio"));
        assert!(same("pt", "Rua S João", "Rua de São João"));
        assert!(same("pt", "Rua D João II", "Rua Dom João II"));
        assert!(same("pt", "Rua 1 de Maio", "Rua 1º de Maio") && same("pt", "Rua 1 Maio", "Rua Primeiro de Maio"));
        assert!(same("pt", "Rua Dr António Sá", "Rua Doutor António Sá"));
        assert!(same("hr", "Ulica sv. Nikole", "Ulica svetog Nikole"));
        assert!(same("pl", "Kwiatowa", "ulica Kwiatowa"));
    }

    #[test]
    fn looks_a_street_up_by_the_words_of_every_spelling() {
        let words = |cc: &str, name: &str| {
            let r = rules(cc).unwrap();
            r.search_words(&r.street(name).unwrap())
        };
        assert_eq!(words("es", "Calle Ntra Sra del Pilar"), ["pilar"]);
        assert_eq!(words("es", "Calle Nuestra Señora del Pilar"), ["pilar"]);
        assert_eq!(words("it", "Via Gen. A. Manzoni"), ["manzoni"]);
        assert_eq!(words("it", "Via Genova"), ["genova"]);
    }

    #[test]
    fn keeps_other_streets_apart() {
        assert!(!same("it", "Via Roma", "Piazza Roma"));
        assert!(!same("it", "Vicolo Roma", "Roma"));
        assert!(!same("es", "Calle San Juan", "Calle Alto de San Juan"));
        assert!(!same("it", "Via Giuseppe Verdi", "Via Giovanni Verdi"));
        assert!(!same("it", "Via A. Volta", "Via E. Volta") && !same("es", "Calle A Norte", "Calle E Norte"));
        assert!(!same("it", "Via 2 Giugno", "Via 25 Giugno"));
        // an initial isn't enough of a name
        assert!(!same("it", "Via A", "Via Aurelia") && !same("it", "Via A", "Via E"));
        assert!(!same("it", "Traversa II Roma", "Traversa III Roma"));
        assert!(!same("hr", "Primorska I", "Primorska II") && !same("hr", "Primorska I", "Primorska"));
        // only a kind: nothing to compare
        assert!(rules("it").unwrap().street("Largo").is_none());
        assert!(rules("de").is_none() && rules("nl").is_none() && rules("be").is_none());
    }

    #[test]
    fn compares_house_numbers() {
        let it = rules("it").unwrap();
        assert!(it.same_number(&number_key("157/E"), &number_key("157 e")));
        assert!(!it.same_number(&number_key("15/2"), &number_key("152")));
        assert!(!it.same_number(&number_key("15/2"), &number_key("15")));
        let sk = rules("sk").unwrap();
        assert!(sk.same_number("236/70", "70") && sk.same_number("236", "236/70"));
        assert!(!sk.same_number("236/70", "236/12"));
        assert_eq!(it.number_spellings("7A"), ["7a", "7/a"]);
        assert_eq!(sk.number_spellings("236/70"), ["236/70", "236", "70"]);
    }
}
