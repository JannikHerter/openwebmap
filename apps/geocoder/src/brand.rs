//! Chains and brands: "IKEA", "Aldi", "Albert Heijn" mean the stores of that brand, nearest
//! first (`/brand`), not the tower, bus stop or car-sharing spot that also carries the name.
//!
//! OSM tags chain stores with `brand` (editors take it from the name-suggestion-index), so
//! the index gets a `brand:<key>` term for every document with a `brand` tag. Some chains are
//! mostly mapped by name only (in Germany two thirds of the banks named "Sparkasse" have no
//! `brand`): a document whose name is a brand's key and whose class (`amenity=bank`) is one of
//! that brand's own classes gets the term too, a bus stop or car park of that name doesn't.
//! The brands' classes are counted while the dumps are parsed (`BrandStats`).
//!
//! A query is a brand when its words begin the key of brands with enough documents (see
//! `select`); `/brand` then answers the nearest of their documents, one per site.

use std::collections::HashMap;

use tantivy::Term;
use tantivy::query::{BooleanQuery, Occur, Query, TermQuery};
use tantivy::schema::IndexRecordOption;

use crate::dump::Place;
use crate::engine::Engine;
use crate::search::{Hit, Target, dist_km, past_deadline};
use crate::store;
use crate::text;

/// Prefix of the brand terms in the tag field.
pub const TERM_PREFIX: &str = "brand:";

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

/// Branded documents a brand needs before same-named documents of its classes count as its
/// (one shop called "Sparkasse" says nothing about the class of a brand).
const MIN_BRANDED: u32 = 5;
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

    /// The classes of each brand with enough documents.
    ///
    /// The kept strings are copies made by the calling thread, and all of the counts are
    /// dropped: they were allocated by the parser's consumer thread, between its sort buffers,
    /// and a few of them kept alive would keep that thread's freed memory from going back to
    /// the system (measured: +300 MB peak RSS on NL+BE+LU when the counted strings were kept).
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
fn is_beside(kv: &str) -> bool {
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

/// The `brand:` terms of a document: its `brand` tag, or its name when that is a brand's key
/// and the document is of one of the brand's classes.
pub fn terms(p: &Place, classes: &BrandClasses) -> Vec<String> {
    let mut ks = of_place(p);
    if ks.is_empty() {
        if let Some(name) = p.names.get("default") {
            let k = key(name);
            let kv = format!("{}={}", p.key, p.value);
            if classes.0.get(&k).is_some_and(|own| own.contains(&kv)) {
                ks.push(k);
            }
        }
    }
    ks.into_iter().map(|k| format!("{TERM_PREFIX}{k}")).collect()
}

pub struct BrandParams {
    pub q: String,
    pub bias: Option<(f64, f64)>,
    pub limit: usize,
}

/// Documents of a brand read at most (Edeka, the biggest chain in DE: ~5,000).
const MAX_DOCS: usize = 100_000;
/// A brand needs this many documents to be a chain …
const MIN_DOCS: u32 = 3;
/// … spread over more than one site (479 chalets of one holiday park carry its brand).
const MIN_SPREAD_KM: f64 = 3.0;
/// Stores this close to a listed one are the same store mapped twice (IKEA Ludwigsburg: two
/// buildings, 195 m between their middles). Two shops of a chain this close are one entry too
/// (rare: 2 of 270 stores of nine chains), the other is right there.
const SAME_SITE_KM: f64 = 0.2;

/// Brand terms whose key begins with the query's words, with their document counts (summed
/// over segments), in key order.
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

/// The brands a query means: its exact key with at least `MIN_DOCS` documents, together with
/// the longer keys it begins ("sparkasse" → "sparkasse_koblenz", "rewe" → "rewe_to_go",
/// "aldi" → "aldi_nord", "aldi_sud"). Without an exact one nothing: a word that only begins
/// brands is no chain ("deutsche": Post, Bank, Telekom, Bahn …; "post": POST Luxembourg's
/// lockers; "bank": Bank 1 Saar).
pub fn select(q: &str, terms: Vec<(String, u32)>) -> Vec<(String, u32)> {
    let exact = format!("{TERM_PREFIX}{q}");
    if terms.iter().any(|(t, n)| *t == exact && *n >= MIN_DOCS) { terms } else { Vec::new() }
}

/// The nearest documents of the brand the query names (by importance without a location),
/// one per site and only of its main class; empty when the query names no chain.
pub fn stores(e: &Engine, p: &BrandParams) -> Vec<Hit> {
    let capped: String = p.q.chars().take(crate::search::MAX_QUERY_CHARS).collect();
    let q = key(&capped);
    if q.len() < 2 {
        return Vec::new();
    }
    let selected = select(&q, matching_terms(e, &q));
    if selected.is_empty() {
        return Vec::new();
    }
    let f = &e.fields;
    let any: Vec<(Occur, Box<dyn Query>)> = selected
        .iter()
        .map(|(t, _)| {
            let q: Box<dyn Query> =
                Box::new(TermQuery::new(Term::from_field_text(f.t, t), IndexRecordOption::Basic));
            (Occur::Should, q)
        })
        .collect();
    let query = BooleanQuery::new(vec![
        (Occur::Must, Box::new(BooleanQuery::new(any)) as Box<dyn Query>),
        (
            Occur::MustNot,
            Box::new(TermQuery::new(Term::from_field_text(f.t, "hidden"), IndexRecordOption::Basic)),
        ),
    ]);
    let searcher = e.searcher();
    let ids = e.all(&searcher, &query, MAX_DOCS);
    let mut found: Vec<(f64, (u32, f64, f64, u32))> = Vec::with_capacity(ids.len());
    let (mut w, mut s, mut east, mut n) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    let mut class_count: HashMap<u32, u32> = HashMap::new();
    for (i, id) in ids.iter().copied().enumerate() {
        if i % 4096 == 4095 && past_deadline() {
            break;
        }
        let Some(d) = e.doc(id) else { continue };
        let (lon, lat) = (store::dec_coord(d.lon), store::dec_coord(d.lat));
        (w, s, east, n) = (w.min(lon), s.min(lat), east.max(lon), n.max(lat));
        *class_count.entry(d.kv).or_default() += 1;
        // ids are importance ranks: without a location the most important come first
        let rank = match p.bias {
            Some((blon, blat)) => dist_km(blon, blat, lon, lat),
            None => i as f64,
        };
        found.push((rank, (id, lon, lat, d.kv)));
    }
    if ids.len() < MIN_DOCS as usize || dist_km(w, s, east, n) < MIN_SPREAD_KM {
        return Vec::new();
    }
    // the chain's stores only: its fuel stations, not its chargers, ATMs or pick-up points
    let Some(main_class) =
        class_count.iter().max_by_key(|(kv, n)| (**n, std::cmp::Reverse(**kv))).map(|(kv, _)| *kv)
    else {
        return Vec::new();
    };
    found.retain(|(_, (_, _, _, kv))| *kv == main_class);
    found.sort_by(|a, b| a.0.total_cmp(&b.0));
    // several entries of one store (a node and its building): the first
    let mut out: Vec<(f64, (u32, f64, f64, u32))> = Vec::new();
    for (rank, site) in found {
        if out.len() == p.limit {
            break;
        }
        if !out.iter().any(|(_, (_, olon, olat, _))| dist_km(*olon, *olat, site.1, site.2) < SAME_SITE_KM) {
            out.push((rank, site));
        }
    }
    out.into_iter()
        .map(|(rank, (id, lon, lat, _))| Hit { target: Target::Doc(id), score: -rank, lon, lat, debug: None })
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
        // one or two documents are no chain
        assert!(select("post", vec![t("post", 1)]).is_empty());
        assert!(select("x", Vec::new()).is_empty());
    }

    #[test]
    fn name_only_documents_of_the_brands_class() {
        let mut stats = BrandStats::default();
        for _ in 0..8 {
            stats.add("sparkasse", "amenity=bank");
        }
        for _ in 0..2 {
            stats.add("sparkasse", "amenity=atm");
        }
        stats.add("sparkasse", "highway=bus_stop");
        stats.add("one_shop", "shop=bakery");
        let classes = stats.classes();
        let place = |name: &str, k: &str, v: &str, brand: Option<&str>| {
            let mut p = Place { key: k.into(), value: v.into(), ..Default::default() };
            p.names.insert("default".into(), name.into());
            if let Some(b) = brand {
                p.extra.insert("brand".into(), b.into());
            }
            p
        };
        assert_eq!(terms(&place("Sparkasse", "amenity", "bank", None), &classes), ["brand:sparkasse"]);
        assert_eq!(terms(&place("Sparkasse", "amenity", "atm", None), &classes), ["brand:sparkasse"]);
        // the bus stop named after the bank is not the bank
        assert!(terms(&place("Sparkasse", "highway", "bus_stop", None), &classes).is_empty());
        // a brand of a single shop: its name means nothing
        assert!(terms(&place("One Shop", "shop", "bakery", None), &classes).is_empty());
        // the tag always counts, whatever the class
        assert_eq!(
            terms(&place("IKEA Restaurant", "amenity", "fast_food", Some("IKEA")), &classes),
            ["brand:ikea"]
        );
    }
}
