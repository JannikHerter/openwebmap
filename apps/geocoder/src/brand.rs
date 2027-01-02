//! Chains and brands: "IKEA", "Aldi", "Albert Heijn" mean the stores of that brand, nearest
//! first (`/brand`), not the tower, bus stop or car-sharing spot that also carries the name.
//!
//! OSM tags chain stores with `brand` (editors take it from the name-suggestion-index), so
//! the index gets a `brand:<key>` term for every document with a `brand` tag. Some big chains
//! are mostly mapped by name only (in Germany two thirds of the banks named "Sparkasse" have no
//! `brand`): a document whose name is such a brand's key and whose class (`amenity=bank`) is
//! one of that brand's own classes gets a `brandname:<key>` term, a bus stop or car park of
//! that name doesn't. The brands' classes are counted while the dumps are parsed (`BrandStats`).
//!
//! A query is a chain when its key is the brand of enough tagged documents (see `select`):
//! many surnames and words are also the brand of a few bakeries or kitchen shops ("Wolf": 15,
//! "Schmidt": 8), and those mean the local "Wolf Apotheke" or "Schmidt Theater" far more often.
//! `/brand` then answers the nearest documents of the chain's own class, one per site, and
//! nothing when even the nearest is far away ("Praxis", a Dutch DIY chain, typed in Munich).

use std::collections::HashMap;

use tantivy::Term;
use tantivy::query::{BooleanQuery, Occur, Query, TermQuery};
use tantivy::schema::IndexRecordOption;

use crate::deadline;
use crate::dump::Place;
use crate::engine::Engine;
use crate::search::{Hit, Target, dist_km};
use crate::store;
use crate::text;

/// Prefix of the brand terms of tagged documents in the tag field.
pub const TERM_PREFIX: &str = "brand:";
/// Prefix of the brand terms of documents that only carry a big brand's name.
pub const NAME_PREFIX: &str = "brandname:";

/// Words of a brand or query, folded like the index ("Aldi Süd" → "aldi_sud"), apostrophes
/// and dots dropped so "McDonald's" and "mcdonalds" are one key, other punctuation splits
/// words ("dm-drogerie markt" → "dm_drogerie_markt").
pub fn key(s: &str) -> String {
    let folded = text::fold(s);
    let mut words: Vec<String> = Vec::new();
    let mut cur = String::new();
    for c in folded.chars() {
        if matches!(c, '\'' | '’' | '`' | '´' | '.') {
            continue;
        }
        if c.is_alphanumeric() {
            cur.push(c);
        } else if !cur.is_empty() {
            words.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        words.push(cur);
    }
    words.join("_")
}

/// Keys of a `brand` value: OSM lists several with ";".
pub fn keys(brand: &str) -> Vec<String> {
    let mut out: Vec<String> = brand.split(';').map(key).filter(|k| !k.is_empty() && k.len() <= 80).collect();
    out.dedup();
    out
}

/// Branded documents a brand needs before same-named documents of its classes count as its:
/// the big chains (Sparkasse 1,193, Volksbank 521, Rewe 3,820), not the 15 bakeries tagged
/// "Wolf", which would take every bakery called "Wolf" along.
const MIN_BRANDED: u32 = 100;
/// Share of a brand's documents a class needs to be one of its own (Sparkasse: banks 77 %,
/// ATMs 21 %; IKEA: furniture shops, not its restaurants at 3 %).
const MIN_CLASS_SHARE: f64 = 0.1;
/// Brands counted at most (the planet has a few hundred thousand distinct `brand` values;
/// past the cap only brands already seen are counted, which are the frequent ones).
const MAX_BRANDS: usize = 500_000;

/// Documents per brand and class, counted while parsing.
#[derive(Default)]
pub struct BrandStats {
    counts: HashMap<String, HashMap<String, u32>>,
}

impl BrandStats {
    pub fn add(&mut self, brand_key: &str, kv: &str) {
        if self.counts.len() >= MAX_BRANDS && !self.counts.contains_key(brand_key) {
            return;
        }
        *self.counts.entry(brand_key.to_string()).or_default().entry(kv.to_string()).or_default() += 1;
    }

    /// Adds the counts of another parser thread.
    pub fn merge(&mut self, other: BrandStats) {
        for (brand, kvs) in other.counts {
            let own = self.counts.entry(brand).or_default();
            for (kv, n) in kvs {
                *own.entry(kv).or_default() += n;
            }
        }
    }

    /// The classes of each brand with enough documents.
    ///
    /// The kept strings are copies made by the calling thread, and all of the counts are
    /// dropped: they were allocated by the parser threads, between their sort buffers, and a
    /// few of them kept alive would keep those threads' freed memory from going back to the
    /// system (measured: +300 MB peak RSS on NL+BE+LU when the counted strings were kept).
    pub fn classes(self) -> BrandClasses {
        let mut out = HashMap::new();
        for (brand, kvs) in &self.counts {
            let total: u32 = kvs.values().sum();
            if total < MIN_BRANDED {
                continue;
            }
            let own: Vec<String> = kvs
                .iter()
                .filter(|(kv, n)| **n as f64 >= MIN_CLASS_SHARE * total as f64 && !is_beside(kv))
                .map(|(kv, _)| kv.as_str().to_owned())
                .collect();
            if !own.is_empty() {
                out.insert(brand.as_str().to_owned(), own);
            }
        }
        drop(self);
        BrandClasses(out)
    }
}

/// Never a brand's own class for name-only documents: what sits next to a store and is named
/// after it (its car park, bus stop, building, land use).
pub fn is_beside(kv: &str) -> bool {
    let (k, v) = kv.split_once('=').unwrap_or((kv, ""));
    matches!(k, "highway" | "building" | "landuse" | "place" | "public_transport" | "railway" | "man_made")
        || matches!(v, "parking" | "parking_entrance" | "bicycle_parking" | "car_sharing" | "bus_station")
}

/// Brand key → its own classes ("amenity=bank").
#[derive(Default)]
pub struct BrandClasses(HashMap<String, Vec<String>>);

impl BrandClasses {
    pub fn len(&self) -> usize {
        self.0.len()
    }
}

/// The brand of a parsed place for `BrandStats`: (brand keys, its class).
pub fn of_place(p: &Place) -> Vec<String> {
    p.extra.get("brand").map(|b| keys(b)).unwrap_or_default()
}

/// The brand terms of a document: `brand:` its `brand` tag, or `brandname:` its name when
/// that is a big brand's key and the document is of one of the brand's classes.
pub fn terms(p: &Place, classes: &BrandClasses) -> Vec<String> {
    let tagged = of_place(p);
    if !tagged.is_empty() {
        return tagged.into_iter().map(|k| format!("{TERM_PREFIX}{k}")).collect();
    }
    let Some(name) = p.names.get("default") else { return Vec::new() };
    let k = key(name);
    let kv = format!("{}={}", p.key, p.value);
    if classes.0.get(&k).is_some_and(|own| own.contains(&kv)) { vec![format!("{NAME_PREFIX}{k}")] } else { Vec::new() }
}

pub struct BrandParams {
    pub q: String,
    pub bias: Option<(f64, f64)>,
    pub limit: usize,
}

/// Documents of a brand read at most (Edeka, the biggest chain in DE: ~5,000).
const MAX_DOCS: usize = 100_000;
/// Documents tagged with exactly its name a brand needs to be a chain (IKEA 161, dm 2,184,
/// Thalia 320; not the surnames "Wolf" 15, "Fischer" 9, "Schmidt" 8, nor "Max" 9, "Go" 15) …
const MIN_CHAIN: u32 = 20;
/// … spread over more than one site (479 chalets of one holiday park carry its brand).
const MIN_SPREAD_KM: f64 = 3.0;
/// The chain's nearest store must be this close to the location asked about: else the name
/// means something near there (the nearest IKEA is at most 133 km from anywhere in DE, NL, BE
/// and LU; the Dutch DIY chain "Praxis" is 509 km from Munich, where people mean a doctor).
const NEAR_KM: f64 = 150.0;
/// Stores this close to a listed one are the same store mapped twice (IKEA Ludwigsburg: two
/// buildings, 195 m between their middles). Two shops of a chain this close are one entry too
/// (rare: 2 of 270 stores of nine chains), the other is right there.
const SAME_SITE_KM: f64 = 0.2;

/// Brand terms of tagged documents whose key begins with the query's words, with their
/// document counts (summed over segments), in key order.
fn matching_terms(e: &Engine, q: &str) -> Vec<(String, u32)> {
    let prefix = format!("{TERM_PREFIX}{q}");
    let mut found: HashMap<String, u32> = HashMap::new();
    let searcher = e.searcher();
    for seg in searcher.segment_readers() {
        let Ok(inv) = seg.inverted_index(e.fields.t) else { continue };
        let Ok(mut stream) = inv.terms().range().ge(prefix.as_bytes()).into_stream() else { continue };
        while stream.advance() {
            let k = stream.key();
            if !k.starts_with(prefix.as_bytes()) {
                break;
            }
            // whole words: "aldi" begins "aldi_sud", not "aldiana"
            if k.len() > prefix.len() && k[prefix.len()] != b'_' {
                continue;
            }
            let Ok(term) = std::str::from_utf8(k) else { continue };
            *found.entry(term.to_string()).or_default() += stream.value().doc_freq;
        }
    }
    let mut out: Vec<(String, u32)> = found.into_iter().collect();
    out.sort();
    out
}

/// The brands a query means: its exact key with at least `MIN_CHAIN` tagged documents,
/// together with the longer keys it begins ("sparkasse" → "sparkasse_koblenz", "aldi" →
/// "aldi_nord", "aldi_sud"; `stores` keeps only those of the exact key's class, so "max"
/// doesn't take Max Mara along). Without an exact one nothing: a word that only begins brands
/// is no chain ("deutsche": Post, Bank, Telekom, Bahn …; "post": POST Luxembourg's lockers;
/// "bank": Bank 1 Saar).
pub fn select(q: &str, terms: Vec<(String, u32)>) -> Vec<(String, u32)> {
    let exact = format!("{TERM_PREFIX}{q}");
    if terms.iter().any(|(t, n)| *t == exact && *n >= MIN_CHAIN) { terms } else { Vec::new() }
}

/// The documents of a chain.
pub struct Chain {
    pub query: Box<dyn Query>,
    /// Only those of this class (key=value) are its stores: the one most documents tagged with
    /// exactly its name have. Shell's fuel stations, not its chargers or ATMs; "max": Max's
    /// clothes shops, not the longer "Max Mara"'s (also clothes shops, but the exact brand has
    /// the most).
    pub class: u32,
}

/// The chain the query names, if it names one. `read`: how many of its documents are looked at,
/// at most, to tell its class.
pub fn chain(e: &Engine, query: &str, read: usize) -> Option<Chain> {
    let capped: String = query.chars().take(crate::search::MAX_QUERY_CHARS).collect();
    let q = key(&capped);
    if q.len() < 2 {
        return None;
    }
    let selected = select(&q, matching_terms(e, &q));
    if selected.is_empty() {
        return None;
    }
    let f = &e.fields;
    let term = |t: &str| -> Box<dyn Query> {
        Box::new(TermQuery::new(Term::from_field_text(f.t, t), IndexRecordOption::Basic))
    };
    let shown = |q: Box<dyn Query>| BooleanQuery::new(vec![(Occur::Must, q), (Occur::MustNot, term("hidden"))]);
    let tagged = e.first_k(&e.searcher(), &shown(term(&format!("{TERM_PREFIX}{q}"))), MAX_DOCS);
    let mut class_count: HashMap<u32, u32> = HashMap::new();
    for id in tagged.iter().step_by(tagged.len().div_ceil(read).max(1)) {
        if let Some(d) = e.doc(*id) {
            *class_count.entry(d.kv).or_default() += 1;
        }
    }
    let class = class_count.iter().max_by_key(|(kv, n)| (**n, std::cmp::Reverse(**kv))).map(|(kv, _)| *kv)?;
    // the brand's documents, those mapped by name only too
    let any: Vec<(Occur, Box<dyn Query>)> = selected
        .iter()
        .flat_map(|(t, _)| {
            let k = &t[TERM_PREFIX.len()..];
            [term(t), term(&format!("{NAME_PREFIX}{k}"))]
        })
        .map(|q| (Occur::Should, q))
        .collect();
    Some(Chain { query: Box::new(shown(Box::new(BooleanQuery::new(any)))), class })
}

/// The stores of the chain the query names, most important first: (id, longitude, latitude).
fn documents(e: &Engine, query: &str) -> Vec<(u32, f64, f64)> {
    let Some(chain) = chain(e, query, MAX_DOCS) else { return Vec::new() };
    let ids = e.first_k(&e.searcher(), chain.query.as_ref(), MAX_DOCS);
    let mut found = Vec::with_capacity(ids.len());
    let (mut w, mut s, mut east, mut n) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for (i, id) in ids.iter().copied().enumerate() {
        if i % 4096 == 4095 && deadline::past() {
            break;
        }
        let Some(d) = e.doc(id) else { continue };
        if d.kv != chain.class {
            continue;
        }
        let (lon, lat) = (store::dec_coord(d.lon), store::dec_coord(d.lat));
        (w, s, east, n) = (w.min(lon), s.min(lat), east.max(lon), n.max(lat));
        found.push((id, lon, lat));
    }
    if found.is_empty() || dist_km(w, s, east, n) < MIN_SPREAD_KM {
        return Vec::new();
    }
    found
}

/// The nearest documents of the chain the query names (by importance without a location),
/// one per site; empty when the query names no chain, or when its nearest store is farther than
/// `NEAR_KM` from the location.
pub fn stores(e: &Engine, p: &BrandParams) -> Vec<Hit> {
    let mut found: Vec<(f64, (u32, f64, f64))> = documents(e, &p.q)
        .into_iter()
        .enumerate()
        .map(|(i, (id, lon, lat))| match p.bias {
            Some((blon, blat)) => (dist_km(blon, blat, lon, lat), (id, lon, lat)),
            None => (i as f64, (id, lon, lat)),
        })
        .collect();
    found.sort_by(|a, b| a.0.total_cmp(&b.0));
    if p.bias.is_some() && found.first().is_some_and(|f| f.0 > NEAR_KM) {
        return Vec::new();
    }
    // several entries of one store (a node and its building): the first
    let mut out: Vec<(f64, (u32, f64, f64))> = Vec::new();
    for (rank, site) in found {
        if out.len() == p.limit {
            break;
        }
        if !out.iter().any(|(_, (_, olon, olat))| dist_km(*olon, *olat, site.1, site.2) < SAME_SITE_KM) {
            out.push((rank, site));
        }
    }
    out.into_iter()
        .map(|(rank, (id, lon, lat))| Hit { target: Target::Doc(id), score: -rank, lon, lat, debug: None })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_fold_like_people_type() {
        assert_eq!(key("McDonald's"), "mcdonalds");
        assert_eq!(key("mcdonalds"), "mcdonalds");
        assert_eq!(key("ALDI SÜD"), "aldi_sud");
        assert_eq!(key("Aldi Süd"), "aldi_sud");
        assert_eq!(key("dm-drogerie markt"), "dm_drogerie_markt");
        assert_eq!(key("Albert  Heijn "), "albert_heijn");
        assert_eq!(key("Ernsting’s family"), "ernstings_family");
        assert_eq!(keys("Shell;Shell Recharge"), vec!["shell", "shell_recharge"]);
        assert!(keys(" ; ").is_empty());
    }

    fn t(k: &str, n: u32) -> (String, u32) {
        (format!("{TERM_PREFIX}{k}"), n)
    }

    #[test]
    fn selects_the_brands_a_query_means() {
        // an exact brand takes its longer keys along
        let sel = select("sparkasse", vec![t("sparkasse", 1193), t("sparkasse_koblenz", 18)]);
        assert_eq!(sel.len(), 2);
        // Aldi: plain "Aldi" (NL, BE, a few in DE) takes Aldi Nord and Aldi Süd along
        let sel = select("aldi", vec![t("aldi", 974), t("aldi_nord", 2225), t("aldi_sud", 2007)]);
        assert_eq!(sel.len(), 3);
        // a word that only begins brands is none, however they are spread
        assert!(select("post", vec![t("post_luxembourg", 120)]).is_empty());
        assert!(select("bank", vec![t("bank_1_saar", 18), t("bank_fur_kirche_und_diakonie", 1)]).is_empty());
        let deutsche = vec![
            t("deutsche_post", 942),
            t("deutsche_bank", 550),
            t("deutsche_telekom", 549),
            t("deutsche_bahn", 451),
        ];
        assert!(select("deutsche", deutsche).is_empty());
        // a few documents are no chain: surnames and words that a few bakeries or shops carry
        assert!(select("post", vec![t("post", 1)]).is_empty());
        assert!(select("wolf", vec![t("wolf", 15)]).is_empty());
        assert!(select("max", vec![t("max", 9), t("max_mara", 23)]).is_empty());
        assert_eq!(select("ikea", vec![t("ikea", 161)]).len(), 1);
        assert!(select("x", Vec::new()).is_empty());
    }

    #[test]
    fn name_only_documents_of_the_brands_class() {
        let mut stats = BrandStats::default();
        for _ in 0..80 {
            stats.add("sparkasse", "amenity=bank");
        }
        for _ in 0..20 {
            stats.add("sparkasse", "amenity=atm");
        }
        stats.add("sparkasse", "highway=bus_stop");
        stats.add("one_shop", "shop=bakery");
        // a small chain of bakeries called after a surname
        for _ in 0..15 {
            stats.add("wolf", "shop=bakery");
        }
        let classes = stats.classes();
        let place = |name: &str, k: &str, v: &str, brand: Option<&str>| {
            let mut p = Place { key: k.into(), value: v.into(), ..Default::default() };
            p.names.insert("default".into(), name.into());
            if let Some(b) = brand {
                p.extra.insert("brand".into(), b.into());
            }
            p
        };
        assert_eq!(terms(&place("Sparkasse", "amenity", "bank", None), &classes), ["brandname:sparkasse"]);
        assert_eq!(terms(&place("Sparkasse", "amenity", "atm", None), &classes), ["brandname:sparkasse"]);
        // the bus stop named after the bank is not the bank
        assert!(terms(&place("Sparkasse", "highway", "bus_stop", None), &classes).is_empty());
        // a brand of a single shop or a few: its name means nothing (every bakery called "Wolf"
        // isn't one of the 15 tagged "Wolf")
        assert!(terms(&place("One Shop", "shop", "bakery", None), &classes).is_empty());
        assert!(terms(&place("Wolf", "shop", "bakery", None), &classes).is_empty());
        // the tag always counts, whatever the class
        assert_eq!(
            terms(&place("IKEA Restaurant", "amenity", "fast_food", Some("IKEA")), &classes),
            ["brand:ikea"]
        );
    }
}
