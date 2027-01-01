//! Port of Photon 1.3's QueryReranker: how much of the query a result's name and address
//! explain. Returns 0..1 (1 = the localized name is the query). Strings are compared after
//! `text::norm_phrase`, so "Köln" matches "koeln" and punctuation doesn't matter.

use crate::text::{self, norm_phrase};
use crate::weights::Weights;

#[derive(Default, Debug)]
pub struct View {
    /// name in the request language (with Photon's fallbacks), normalized
    pub name: Option<String>,
    /// default, alt and short names (normalized, split at ';')
    pub secondary: Vec<String>,
    /// those of them that are short names (short_name: "KaDeWe", "TUM")
    pub short: Vec<String>,
    /// the default name, the one on the map (normalized)
    pub local: Option<String>,
    /// the names in the other indexed languages (normalized)
    pub others: Vec<String>,
    /// former names (old_name, normalized, split at ';')
    pub old: Vec<String>,
    pub housenumber: Option<String>,
    pub street: Option<String>,
    /// city, state, county, district (request language), postcode (+ without space), city,
    /// state, county (default language): normalized
    pub terms: Vec<String>,
    pub country_code: String,
    pub country_names: Vec<String>,
    pub importance: f64,
}

pub struct Query {
    pub norm: String,
    pub multi_term: bool,
    pub full: bool,
    /// typed without small letters ("TUM")
    pub capitals: bool,
}

impl Query {
    pub fn new(raw: &str) -> Query {
        Query {
            norm: norm_phrase(raw),
            multi_term: raw.contains(','),
            full: raw.ends_with(' '),
            capitals: !raw.chars().any(char::is_lowercase),
        }
    }

    /// The same query in other words (normalized).
    pub fn with(&self, norm: String) -> Query {
        Query { norm, ..*self }
    }
}

/// Up to so many letters a short name only counts as one in capitals: "tum" and "ber" are as
/// likely the start of another name.
const SHORT_LETTERS: usize = 4;

fn len(s: &str) -> f64 {
    s.chars().count() as f64
}

/// Removes " term " (keeping one space) from todo if present.
fn take(todo: &mut String, term: &str) -> bool {
    if term.is_empty() {
        return false;
    }
    let pat = format!(" {term} ");
    if let Some(i) = text::find(todo, &pat) {
        todo.replace_range(i + 1..i + pat.len(), "");
        true
    } else {
        false
    }
}

fn blank(todo: &str) -> bool {
    todo.trim().is_empty()
}

fn match_main(todo: &mut String, name: Option<&str>) -> f64 {
    let Some(name) = name else { return 0.0 };
    if take(todo, name) {
        return len(name);
    }
    let words: Vec<&str> = name.split(' ').filter(|w| !w.is_empty()).collect();
    let mut m = 0.0;
    if words.len() > 1 {
        for w in words {
            if take(todo, w) {
                m += len(w);
            }
        }
    }
    m * 0.6
}

fn match_country(todo: &mut String, name: &str) -> f64 {
    if name.is_empty() {
        return 0.0;
    }
    let pat = format!(" {name} ");
    if pat.len() < todo.len() {
        if todo.starts_with(&pat) {
            todo.replace_range(0..pat.len() - 1, "");
            return len(name);
        }
        if todo.ends_with(&pat) {
            let at = todo.len() - pat.len() + 1;
            todo.replace_range(at.., "");
            return len(name);
        }
    }
    0.0
}

fn match_housenumber(todo: &mut String, hn: Option<&str>) -> f64 {
    let Some(hn) = hn else { return 0.0 };
    if take(todo, hn) {
        return len(hn);
    }
    if let Some(sp) = hn.find(' ') {
        let pat = format!(" {} ", &hn[..sp]);
        if let Some(i) = text::find(todo, &pat)
            && i > 0
        {
            todo.replace_range(i + 1..i + 1 + sp, "");
            return 0.5 * sp as f64;
        }
    }
    0.0
}

/// A house's number and street (0 and todo unchanged without its number): the number first,
/// then the street, as in Photon. Unlike Photon, when the street's name has the number in it
/// too ("Rue du 9 mai 1944 9", "9 Rue du 9 mai 1944") the whole name is taken first and the
/// number from what is left, if that explains more: the number first would take the name's 9.
fn match_address(todo: &mut String, hn: Option<&str>, street: Option<&str>) -> f64 {
    let mut by_hn = todo.clone();
    let mut m = match_housenumber(&mut by_hn, hn);
    if m > 0.0 {
        m += match_main(&mut by_hn, street);
    }
    if let Some(street) = street {
        let mut by_street = todo.clone();
        if take(&mut by_street, street) {
            let n = match_housenumber(&mut by_street, hn);
            if n > 0.0 && len(street) + n > m {
                *todo = by_street;
                return len(street) + n;
            }
        }
    }
    if m > 0.0 {
        *todo = by_hn;
    }
    m
}

pub fn rerank(w: &Weights, q: &Query, r: &View) -> f64 {
    score(w, q, r, true)
}

/// The score without `parts` of names in other languages. They say which place is the better one,
/// not that the place searched for is found: that must not end the search.
pub fn rerank_shown(w: &Weights, q: &Query, r: &View) -> f64 {
    score(w, q, r, false)
}

fn score(w: &Weights, q: &Query, r: &View, parts: bool) -> f64 {
    let query = q.norm.as_str();
    if query.is_empty() {
        return 0.0;
    }
    // one of the place's other names, whole
    let other_exact = || {
        r.secondary.iter().chain(&r.others).any(|n| query == n).then(|| {
            let start = !q.capitals && query.chars().count() <= SHORT_LETTERS;
            if start && r.short.iter().any(|n| query == n) { w.short_start } else { 0.95 }
        })
    };
    if let Some(name) = &r.name
        && !q.multi_term
    {
        if query == name {
            return 1.0;
        }
        // the query is the place's own name, the one on the map ("Museumsinsel" for
        // "Museum Island" in English, "Hofbräuhaus" for "Hofbräuhaus am Platzl"): as exact
        // as the name in the request language, or a station named only "Museumsinsel"
        // would be a better match
        if r.local.as_deref() == Some(query) {
            return w.local_exact;
        }
        // … or one of its other names, whole ("Avenue Clemenceau" for "Avenue Clemenceau -
        // Clemenceaulaan", its name in French), before the start of this one (but "burg" is
        // the start of "Burg (Spreewald)" more than its short name)
        if let Some(exact) = other_exact().filter(|s| *s >= 0.95) {
            return exact;
        }
        if let Some(rest) = name.strip_prefix(query) {
            if rest.starts_with(' ') {
                return 0.9;
            }
            if !q.full {
                return 0.8;
            }
        }
    }
    // the query is the name in another language or an alternative name (not in Photon's
    // reranker, which gets this from OpenSearch's text score); exactly before the start of
    // another one ("BER", the airport's code, before its English name "Berlin Brandenburg …")
    if !q.multi_term {
        let exact = other_exact().unwrap_or(0.0);
        if exact >= 0.95 {
            return exact;
        }
        // a name the place no longer has: not an exact match, or a well-known place far away
        // once called "Löwen" comes before the hotel "Löwen" next to the map
        if r.old.iter().any(|n| query == n) {
            return w.old_exact;
        }
        for n in r.secondary.iter().chain(&r.others).chain(&r.old).filter(|n| query != *n) {
            if let Some(rest) = n.strip_prefix(query) {
                if rest.starts_with(' ') {
                    return exact.max(0.85);
                }
                if !q.full {
                    return exact.max(0.75);
                }
            }
        }
        if exact > 0.0 {
            return exact;
        }
    }
    let qlen = len(query);
    let mut matches = 0.0;
    let mut todo = format!(" {query} ");
    let mut cc = match_country(&mut todo, &r.country_code);
    for c in &r.country_names {
        if cc > 0.0 {
            break;
        }
        cc = match_country(&mut todo, c);
    }
    matches += 0.85 * cc;
    let of = |matches: f64| if matches == 0.0 { 0.5 * r.importance } else { 0.8 * matches / qlen };
    let hn = match_address(&mut todo, r.housenumber.as_deref(), r.street.as_deref());
    if hn > 0.0 {
        matches += hn;
        let names = r.name.iter().chain(&r.secondary).map(String::as_str);
        of(matches + match_terms(&mut todo, names.chain(r.terms.iter().map(String::as_str))))
    } else {
        let terms = || r.street.iter().chain(&r.terms).map(String::as_str);
        let before = todo.clone();
        let mut main = match_main(&mut todo, r.name.as_deref());
        for n in &r.secondary {
            if main > 0.0 {
                break;
            }
            main = match_main(&mut todo, Some(n)) * 0.9;
        }
        let mut best = of(matches + main + match_terms(&mut todo, terms()));
        // part of its name in another language, if that explains more of the query: "Rustaveli
        // Avenue" for Shota Rustaveli Avenue, which is Rustaweli-Allee in German
        for n in r.others.iter().filter(|_| parts) {
            let mut rest = before.clone();
            let other = match_main(&mut rest, Some(n)) * 0.9;
            if other > 0.0 {
                best = best.max(of(matches + other + match_terms(&mut rest, terms())));
            }
        }
        best
    }
}

/// What the words left of the query are worth that are in the place's address: a whole part of it,
/// or a word of one.
fn match_terms<'a>(todo: &mut String, terms: impl Iterator<Item = &'a str>) -> f64 {
    let mut matches = 0.0;
    let mut rematch: Vec<&str> = Vec::new();
    for term in terms {
        if blank(todo) {
            return matches;
        }
        if term.is_empty() {
            continue;
        }
        if take(todo, term) {
            matches += 0.8 * len(term);
            continue;
        }
        rematch.extend(term.split(' ').filter(|w| !w.is_empty()));
    }
    for w in todo.split(' ').filter(|w| !w.is_empty()) {
        if rematch.iter().any(|t| t.starts_with(w)) {
            matches += 0.4 * len(w);
        }
    }
    matches
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rerank(q: &Query, v: &View) -> f64 {
        super::rerank(&Weights::default(), q, v)
    }

    fn view(name: &str) -> View {
        View { name: Some(norm_phrase(name)), ..Default::default() }
    }

    #[test]
    fn exact_and_prefix_names() {
        assert_eq!(rerank(&Query::new("Berlin"), &view("Berlin")), 1.0);
        assert_eq!(rerank(&Query::new("berlin"), &view("Berlin Hauptbahnhof")), 0.9);
        assert_eq!(rerank(&Query::new("Berl"), &view("Berlin")), 0.8);
        assert!(rerank(&Query::new("Hauptbahnhof Berlin"), &view("Berlin Hauptbahnhof")) > 0.4);
    }

    #[test]
    fn names_in_other_languages() {
        let v =
            View { name: Some("dam square".into()), others: vec!["damplatz".into()], ..Default::default() };
        assert_eq!(rerank(&Query::new("Damplatz"), &v), 0.95);
        assert_eq!(rerank(&Query::new("Dampl"), &v), 0.75);
        // exactly one of them, though another starts with the query
        let v =
            View { others: vec!["berlin brandenburg airport".into(), "ber".into()], ..Default::default() };
        assert_eq!(rerank(&Query::new("BER"), &v), 0.95);
        // … also the shown one, in a town with two languages
        let v = View {
            others: vec![norm_phrase("Avenue Clemenceau"), norm_phrase("Clemenceaulaan")],
            ..view("Avenue Clemenceau - Clemenceaulaan")
        };
        assert_eq!(rerank(&Query::new("Avenue Clemenceau"), &v), 0.95);
        assert_eq!(rerank(&Query::new("Avenue Clem"), &v), 0.8);
        // the local name (on the map) as exact as the name in the request language (but for ties)
        let v = View {
            name: Some("museum island".into()),
            secondary: vec!["museumsinsel".into()],
            local: Some("museumsinsel".into()),
            ..Default::default()
        };
        assert_eq!(rerank(&Query::new("Museumsinsel"), &v), 0.999);
        let v2 = View {
            name: Some("hofbrauhaus am platzl".into()),
            local: Some("hofbrauhaus".into()),
            ..Default::default()
        };
        assert_eq!(rerank(&Query::new("Hofbräuhaus"), &v2), 0.999);
        assert_eq!(
            rerank(&Query::new("Museumsinsel,"), &v),
            rerank(&Query::new("Museumsinsel,"), &View { local: None, ..v })
        );
    }

    #[test]
    fn part_of_a_name_in_another_language() {
        let street = View {
            others: vec![norm_phrase("Shota Rustaveli Avenue"), norm_phrase("shota rustavelis gamziri")],
            terms: vec![norm_phrase("Tiflis")],
            ..view("Rustaweli-Allee")
        };
        let theatre = View {
            others: vec![norm_phrase("Rustaveli National Theatre")],
            street: Some(norm_phrase("Rustaweli-Allee")),
            ..view("რუსთაველის თეატრი")
        };
        for q in ["Rustaveli Avenue", "Rustaveli Avenue, Tiflis", "Rustaveli Avenue Tiflis"] {
            let q = Query::new(q);
            assert!(rerank(&q, &street) > rerank(&q, &theatre), "{}", q.norm);
        }
        // a little less than the same part of the name shown
        let shown = View { others: Vec::new(), ..view("Shota Rustaveli Avenue") };
        let q = Query::new("Rustaveli Avenue");
        assert!(rerank(&q, &street) < rerank(&q, &shown));
        assert!(rerank(&q, &street) > 0.8 * rerank(&q, &shown));
        // (it orders the places, but ends no search)
        assert_eq!(rerank_shown(&Weights::default(), &Query::new("Rustaveli Avenue"), &street), 0.0);
        // the name shown and the town explain more than the other name, which has the town in it
        let hotel = || View { terms: vec!["berlin".into()], ..view("Hilton") };
        let named = View { others: vec![norm_phrase("Berlin Hilton Hotel")], ..hotel() };
        let berlin = Query::new("Hilton Berlin");
        assert_eq!(rerank(&berlin, &named), rerank(&berlin, &hotel()));
        // nor does it make a well-known place less that nothing else of the query matches
        let museum = || View { importance: 0.6, ..view("Μουσείο") };
        let named = View { others: vec![norm_phrase("Modern Art Museum")], ..museum() };
        assert!(rerank(&Query::new("art museu"), &named) >= rerank(&Query::new("art museu"), &museum()));
        // the name shown keeps its score when it explains as much
        let both =
            View { others: vec![norm_phrase("Avenue Rustaveli Shota")], ..view("Shota Rustaveli Avenue") };
        assert_eq!(rerank(&q, &both), rerank(&q, &shown));
    }

    #[test]
    fn short_names() {
        let v = |name: &str, short: &str| View {
            secondary: vec![norm_phrase(name), norm_phrase(short)],
            short: vec![norm_phrase(short)],
            ..view(name)
        };
        let store = v("Kaufhaus des Westens", "KaDeWe");
        // as exact as a name in another language, however it is typed
        assert_eq!(rerank(&Query::new("KaDeWe"), &store), 0.95);
        assert_eq!(rerank(&Query::new("kadewe"), &store), 0.95);
        assert_eq!(rerank(&Query::new("KaDe"), &store), 0.75);
        // … with the town
        let store = View { terms: vec!["berlin".into()], ..store };
        assert!(rerank(&Query::new("KaDeWe Berlin"), &store) > 0.6);
        // a few letters are one in capitals, else the start of a name ("Tumblingerstraße")
        let uni = v("Technische Universität München", "TUM");
        assert_eq!(rerank(&Query::new("TUM"), &uni), 0.95);
        assert_eq!(rerank(&Query::new("tum"), &uni), rerank(&Query::new("tum"), &view("Tumblingerstraße")));
        assert_eq!(rerank(&Query::new("Tum"), &uni), 0.8);
        // … which never counts less than without it
        assert_eq!(rerank(&Query::new("burg"), &v("Burg (Spreewald)", "Burg")), 0.9);
        let eth =
            View { name: Some("swiss federal institute of technology".into()), ..v("ETH Zürich", "ETH") };
        assert_eq!(rerank(&Query::new("eth"), &eth), 0.85);
    }

    #[test]
    fn old_names() {
        let v = View {
            name: Some(norm_phrase("Institut für theatrale Zukunftsforschung")),
            old: vec![norm_phrase("Löwen")],
            ..Default::default()
        };
        // below an exact match (0.95 and up), as a current name that starts with the query
        assert_eq!(rerank(&Query::new("Löwen"), &v), 0.9);
        assert_eq!(rerank(&Query::new("Löw"), &v), 0.75);
    }

    #[test]
    fn addresses() {
        let v = View {
            housenumber: Some("5".into()),
            street: Some(norm_phrase("Hauptstraße")),
            terms: vec![norm_phrase("Köln"), "50667".into()],
            ..Default::default()
        };
        let full = rerank(&Query::new("Hauptstraße 5 Köln"), &v);
        let partial = rerank(&Query::new("Hauptstraße 7 Köln"), &v);
        assert!(full > 0.65, "{full}");
        assert!(partial < full);
        // typed prefix of the city
        assert!(rerank(&Query::new("Hauptstraße 5 Kö"), &v) > partial);
    }

    #[test]
    fn house_number_in_the_street_name() {
        let house = |hn: &str| View {
            housenumber: Some(hn.into()),
            street: Some(norm_phrase("Rue du 9 mai 1944")),
            terms: vec![norm_phrase("Hesperange")],
            ..Default::default()
        };
        let street = View { name: Some(norm_phrase("Rue du 9 mai 1944")), ..Default::default() };
        // the 9 typed after (or before) the name is the house's, the name keeps its own 9
        // (as well as another number on that street is)
        for (q, other) in [
            ("Rue du 9 mai 1944 9", "Rue du 9 mai 1944 8"),
            ("9 Rue du 9 mai 1944", "8 Rue du 9 mai 1944"),
            ("Rue du 9 mai 1944 9, Hesperange", "Rue du 9 mai 1944 8, Hesperange"),
        ] {
            let h = rerank(&Query::new(q), &house("9"));
            assert_eq!(h, rerank(&Query::new(other), &house("8")), "{q}");
            assert!(h > rerank(&Query::new(q), &street), "{q}");
        }
        // the street's number alone isn't the house's
        assert!(
            rerank(&Query::new("Rue du 9 mai 1944"), &house("9"))
                < rerank(&Query::new("Rue du 9 mai 1944"), &street)
        );
    }

    #[test]
    fn country_and_city_terms() {
        let v = View {
            name: Some("hauptbahnhof".into()),
            terms: vec!["koln".into()],
            country_code: "de".into(),
            country_names: vec!["deutschland".into()],
            ..Default::default()
        };
        assert!(rerank(&Query::new("Hauptbahnhof Köln"), &v) > 0.7);
        assert!(rerank(&Query::new("Hauptbahnhof Köln Deutschland"), &v) > 0.65);
        assert_eq!(rerank(&Query::new("xyz"), &View { importance: 0.4, ..Default::default() }), 0.2);
    }
}
