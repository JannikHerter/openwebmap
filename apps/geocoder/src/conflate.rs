//! Official address registers → house numbers the OSM index lacks (docs/data-sources/addresses.md).
//!
//!   geocoder conflate --index DIR [--threads N] < addresses.jsonl > extra.jsonl
//!
//! Reads `Address` lines (apps/geocoder/addresses/convert.ts) and an index built from the OSM
//! dumps (the live one is fine: it is only read, and its register houses from the previous
//! import don't count), and writes a Photon dump line for each address OSM doesn't have. `geocoder build` reads those after the dumps:
//!
//! - an address whose number is already a house of the same street within 150 m, or any house
//!   within 30 m, or a number of the matching OSM street, is skipped (OSM wins); so is one whose
//!   number and street a named place within 150 m has as its address (a shop, a school with
//!   addr:street and addr:housenumber);
//! - otherwise, if an OSM street of that name is within 1 km, the house gets that street's
//!   address (street name, locality … state as Nominatim has them), so the build puts it under
//!   the same street key and attaches it to that street (in countries whose registers and OSM
//!   write street names differently, `streets::rules` says which are the same);
//! - otherwise it keeps the register's names and becomes part of a hidden street (like OSM
//!   houses whose addr:street has no way).
//!
//! The build drops a register house whose number its street already has from OSM, so a house
//! a newer dump than this index added doesn't come twice (`build::dedupe_register`). A house
//! the newer dump no longer has stays skipped until the next import compares with it.

use std::collections::HashMap;
use std::io::{self, BufRead, Write};

use serde::Deserialize;
use serde_json::{Map, Value, json};
use tantivy::query::{BooleanQuery, Occur, Query, TermQuery};
use tantivy::schema::IndexRecordOption;
use tantivy::{Searcher, Term};

use owm_search::index::Cells;

use crate::dump::Names;
use crate::engine::Engine;
use crate::index::cell_terms;
use crate::search::{dist_km, find_hn};
use crate::store::{self, Info};
use crate::streets::{self, Rules};
use crate::text;

/// One line of the converter's output (registers.ts `Address`).
#[derive(Deserialize, Debug, Clone)]
pub struct Address {
    pub c: String,
    pub s: Names,
    pub n: String,
    #[serde(default)]
    pub pc: Option<String>,
    pub city: Names,
    #[serde(default)]
    pub loc: Option<String>,
    pub lon: f64,
    pub lat: f64,
}

#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct Stats {
    pub read: u64,
    pub bad: u64,
    /// the number is a house nearby (same street within 150 m, or any street within 30 m), or
    /// the address of a named place of the same street within 150 m
    pub dup_near: u64,
    /// the number is a house of the matching OSM street further away
    pub dup_street: u64,
    /// written under an OSM street's address
    pub matched: u64,
    /// written with the register's own names (no OSM street of that name within 1 km)
    pub own: u64,
}

#[derive(Debug, PartialEq)]
pub enum Outcome {
    Bad,
    DupNear,
    DupStreet,
    Matched(String),
    Own(String),
}

/// How a street name compares: folded words, and the same without spaces ("Neustadt Allee" =
/// "Neustadt-Allee" = "Neustadtallee").
fn name_keys<'a>(names: impl Iterator<Item = &'a String>) -> Vec<String> {
    let mut out = Vec::new();
    for n in names {
        let p = text::norm_phrase(n);
        if p.is_empty() {
            continue;
        }
        out.push(p.replace(' ', ""));
    }
    out.sort();
    out.dedup();
    out
}

fn same_name(a: &[String], b: &[String]) -> bool {
    a.iter().any(|x| b.contains(x))
}

/// A street's names to compare: as they are, and taken apart where the country has `Rules`.
#[derive(Default)]
struct StreetNames {
    keys: Vec<String>,
    parts: Vec<streets::Street>,
}

/// How well a street's name fits.
#[derive(Clone, Copy, PartialEq, PartialOrd)]
enum Fit {
    No,
    /// another spelling of it (`streets::Street::same`)
    Similar,
    Same,
}

impl StreetNames {
    fn new<'a>(names: impl Iterator<Item = &'a String> + Clone, rules: Option<&Rules>) -> StreetNames {
        StreetNames {
            keys: name_keys(names.clone()),
            parts: rules.map(|r| names.filter_map(|n| r.street(n)).collect()).unwrap_or_default(),
        }
    }

    fn fit(&self, o: &StreetNames) -> Fit {
        if same_name(&self.keys, &o.keys) {
            Fit::Same
        } else if self.parts.iter().any(|a| o.parts.iter().any(|b| a.same(b))) {
            Fit::Similar
        } else {
            Fit::No
        }
    }
}

/// A candidate OSM street for an address.
#[derive(Clone)]
struct Street {
    doc: u32,
    dist: f64,
    fit: Fit,
    /// postcode of the nearest OSM house of this street, if one is near
    pc: Option<String>,
}

/// A street of the text index that has an address's street name, and where it runs.
struct Named {
    doc: u32,
    fit: Fit,
    lon: f64,
    lat: f64,
    extent: Option<[f64; 4]>,
    pts: Vec<[f64; 2]>,
}

const NEAR_KM: f64 = 0.15;
const SAME_SPOT_KM: f64 = 0.03;
const STREET_KM: f64 = 1.0;

pub struct Conflater<'a> {
    e: &'a Engine,
    searcher: Searcher,
    /// street names and country by document id (a few hundred per address are looked at)
    names: HashMap<u32, (StreetNames, String)>,
    /// address of a named place by document id, None if it has none
    places: HashMap<u32, Option<PlaceAddr>>,
    /// the streets of the last name looked up, by country, names and index cell: a register
    /// sorted by street asks for each once
    last: Option<(String, Vec<Named>)>,
}

/// The address a named place carries itself (addr:street + addr:housenumber).
struct PlaceAddr {
    /// normalised house numbers ("1;3" is two)
    numbers: Vec<String>,
    streets: StreetNames,
    cc: String,
}

impl<'a> Conflater<'a> {
    pub fn new(e: &'a Engine) -> Conflater<'a> {
        Conflater { e, searcher: e.searcher(), names: HashMap::new(), places: HashMap::new(), last: None }
    }

    /// Whether the street document is in the address's country (a street across the border is
    /// another street, its houses another country's), and how well one of its names fits.
    fn street_match(&mut self, id: u32, keys: &StreetNames, cc: &str) -> (bool, Fit) {
        if self.names.len() > 200_000 {
            self.names.clear();
        }
        let e = self.e;
        let (names, street_cc) = self.names.entry(id).or_insert_with(|| {
            e.doc(id).and_then(|d| e.info(&d))
                .map(|i| (StreetNames::new(i.n.values(), streets::rules(&i.cc)), i.cc.clone()))
                .unwrap_or_default()
        });
        let country = street_cc.eq_ignore_ascii_case(cc);
        (country, if country { keys.fit(names) } else { Fit::No })
    }

    /// Whether the named place `id` (not a street) has this address as its own: the same number
    /// and a street of this name (in any of its languages), in the address's country. Its house
    /// number has no reverse point of its own (the place's point stands for it), and it may sit
    /// under another street than the one the address matches (an addr:city that differs from
    /// the street's city), so it is compared here. Unlike a house, a named place with the
    /// number on a street of another name doesn't count at the same spot: a search by the
    /// register's name (Luxembourgish "Waler Strooss" where OSM has "Route de Wahl") would no
    /// longer find the address (about 100 of Luxembourg's register).
    fn place_has(&mut self, id: u32, same_number: impl Fn(&str) -> bool, keys: &StreetNames, cc: &str) -> bool {
        if self.places.len() > 200_000 {
            self.places.clear();
        }
        let e = self.e;
        let place = self.places.entry(id).or_insert_with(|| {
            let info = e.doc(id).and_then(|d| e.info(&d))?;
            let (hn, names) = (info.hn.as_ref()?, info.s.as_ref()?);
            let numbers: Vec<String> =
                hn.split([';', ',']).map(text::norm_housenumber).filter(|n| !n.is_empty()).collect();
            Some(PlaceAddr { numbers, streets: StreetNames::new(names.values(), streets::rules(&info.cc)), cc: info.cc })
        });
        place.as_ref().is_some_and(|p| {
            p.cc.eq_ignore_ascii_case(cc)
                && p.numbers.iter().any(|n| same_number(n))
                && keys.fit(&p.streets) != Fit::No
        })
    }

    /// A hidden street of an earlier import's register houses alone is no OSM street: the
    /// register's own names (which may have changed since) decide its address.
    fn has_osm_house(&self, info: &Info) -> bool {
        let Some((first, count)) = info.h else { return false };
        (first..first + count as u64).any(|i| self.e.hn(i).is_some_and(|h| h.osm != 0))
    }

    /// Calls `f` with every point of rev.bin within `km` of the point (a box of z16 cells).
    fn points_near(&self, lon: f64, lat: f64, km: f64, mut f: impl FnMut(store::Rev, f64)) {
        let dlat = km / 111.32;
        let dlon = km / (111.32 * lat.to_radians().cos().max(0.01));
        let (x0, y0) = store::tile(lon - dlon, lat + dlat, store::REV_ZOOM);
        let (x1, y1) = store::tile(lon + dlon, lat - dlat, store::REV_ZOOM);
        for x in x0..=x1 {
            for r in self.e.rev_column(x, y0, y1) {
                let d = dist_km(lon, lat, store::dec_coord(r.lon), store::dec_coord(r.lat));
                if d <= km {
                    f(r, d);
                }
            }
        }
    }

    /// The OSM streets with one of these names in the index cells around the address.
    fn streets_named(&self, a: &Address, keys: &StreetNames, rules: Option<&Rules>) -> Vec<Named> {
        let f = &self.e.fields;
        // the words to look for: a whole name's, or those that every spelling of it has
        let mut wanted: Vec<Vec<String>> = a.s.values().map(|n| text::words(n)).collect();
        if let Some(r) = rules {
            wanted.extend(keys.parts.iter().map(|p| r.search_words(p)));
        }
        wanted.retain(|w| !w.is_empty());
        wanted.dedup();
        let term = |field, text: &str| -> Box<dyn Query> {
            Box::new(TermQuery::new(Term::from_field_text(field, text), IndexRecordOption::Basic))
        };
        let mut out: Vec<Named> = Vec::new();
        for words in wanted {
            let mut must: Vec<(Occur, Box<dyn Query>)> =
                words.iter().map(|w| (Occur::Must, term(f.nf, w))).collect();
            let cells: Vec<(Occur, Box<dyn Query>)> =
                cell_terms(Cells::around(a.lon, a.lat, 12, 1)).iter().map(|c| (Occur::Should, term(f.g, c))).collect();
            must.push((Occur::Must, Box::new(BooleanQuery::new(cells))));
            must.push((Occur::Must, term(f.t, "street")));
            for id in self.e.first_k(&self.searcher, &BooleanQuery::new(must), 500) {
                if out.iter().any(|n| n.doc == id) {
                    continue;
                }
                let Some(d) = self.e.doc(id) else { continue };
                let Some(info) = self.e.info(&d) else { continue };
                if !info.cc.eq_ignore_ascii_case(&a.c) {
                    continue;
                }
                let fit = keys.fit(&StreetNames::new(info.n.values(), rules));
                if fit == Fit::No || d.flags & store::F_HIDDEN != 0 && !self.has_osm_house(&info) {
                    continue;
                }
                out.push(Named {
                    doc: id,
                    fit,
                    lon: store::dec_coord(d.lon),
                    lat: store::dec_coord(d.lat),
                    extent: info.e,
                    pts: info.pts.iter().map(|p| [p[0] as f64, p[1] as f64]).collect(),
                });
            }
        }
        out
    }

    /// OSM streets of this name around the point, from the text index (for streets without
    /// houses near the address): the nearest within STREET_KM of its extent or ways, one of
    /// exactly this name first.
    fn street_by_name(&mut self, a: &Address, keys: &StreetNames, rules: Option<&Rules>) -> Option<Street> {
        let (x, y) = store::tile(a.lon, a.lat, 12);
        let key = format!("{} {x} {y} {:?}", a.c, a.s);
        if self.last.as_ref().is_none_or(|(k, _)| *k != key) {
            self.last = Some((key, self.streets_named(a, keys, rules)));
        }
        let mut best: Option<Street> = None;
        for n in &self.last.as_ref()?.1 {
            let mut dist = dist_km(a.lon, a.lat, n.lon, n.lat);
            if let Some([w, north, e, s]) = n.extent {
                dist = dist.min(dist_km(a.lon, a.lat, a.lon.clamp(w, e), a.lat.clamp(s, north)));
            }
            for p in &n.pts {
                dist = dist.min(dist_km(a.lon, a.lat, p[0], p[1]));
            }
            if dist <= STREET_KM && best.as_ref().is_none_or(|b| n.fit > b.fit || n.fit == b.fit && dist < b.dist) {
                best = Some(Street { doc: n.doc, dist, fit: n.fit, pc: None });
            }
        }
        best
    }

    pub fn conflate(&mut self, a: &Address) -> Outcome {
        let rules = streets::rules(&a.c);
        let want = text::norm_housenumber(&a.n);
        let want_key = streets::number_key(&a.n);
        let same_number = |have: &str| match rules {
            Some(r) => r.same_number(&want_key, &streets::number_key(have)),
            None => text::norm_housenumber(have) == want,
        };
        let keys = StreetNames::new(a.s.values(), rules);
        if want.is_empty() || keys.keys.is_empty() || !a.lon.is_finite() || !a.lat.is_finite() {
            return Outcome::Bad;
        }
        // 1. houses (and street points) around the address
        let mut near: Vec<(store::Rev, f64)> = Vec::new();
        self.points_near(a.lon, a.lat, NEAR_KM, |r, d| near.push((r, d)));
        near.sort_by(|x, y| x.1.total_cmp(&y.1));
        // the nearest street of this name; one with another spelling only without it
        let mut street: Option<Street> = None;
        let better = |street: &Option<Street>, fit: Fit| street.as_ref().map_or(Fit::No, |s| s.fit) < fit;
        for (r, d) in near {
            if r.r & store::REV_HN != 0 {
                let Some(h) = self.e.hn((r.r & !store::REV_HN) as u64) else { continue };
                // only OSM's houses count: the index may hold register houses of an earlier
                // import, which this run has to write again (they have no OSM id), and which
                // must not lend it their street either
                if h.osm == 0 {
                    continue;
                }
                let (same_country, fit) = self.street_match(h.street, &keys, &a.c);
                if same_country
                    && (fit != Fit::No || d <= SAME_SPOT_KM)
                    && same_number(&self.e.hn_text(&h))
                {
                    return Outcome::DupNear;
                }
                if better(&street, fit) {
                    let pc = self.e.string(h.postcode).map(str::to_string);
                    street = Some(Street { doc: h.street, dist: d, fit, pc });
                }
            } else {
                let Some(doc) = self.e.doc(r.r) else { continue };
                if doc.flags & store::F_STREET == 0 {
                    if self.place_has(r.r, &same_number, &keys, &a.c) {
                        return Outcome::DupNear;
                    }
                } else {
                    let fit = self.street_match(r.r, &keys, &a.c).1;
                    if better(&street, fit) {
                        street = Some(Street { doc: r.r, dist: d, fit, pc: None });
                    }
                }
            }
        }
        // 2. the street further away
        if street.is_none() {
            street = self.street_by_name(a, &keys, rules);
        }
        let Some(st) = street else { return Outcome::Own(self.own_line(a)) };
        let Some(d) = self.e.doc(st.doc) else { return Outcome::Own(self.own_line(a)) };
        let Some(info) = self.e.info(&d) else { return Outcome::Own(self.own_line(a)) };
        // 3. the number elsewhere on that street (a long street, the house mapped at its entrance)
        if let Some((first, count)) = info.h {
            for n in rules.map_or_else(|| vec![want.clone()], |r| r.number_spellings(&a.n)) {
                if let Ok(Some(i)) = find_hn(self.e, first, count, &n) {
                    if let Some(h) = self.e.hn(i).filter(|h| h.osm != 0) {
                        if dist_km(a.lon, a.lat, store::dec_coord(h.lon), store::dec_coord(h.lat)) <= 1.5 {
                            return Outcome::DupStreet;
                        }
                    }
                }
            }
        }
        Outcome::Matched(self.matched_line(a, &info, st.pc))
    }

    /// A house under the OSM street's address: the same street key in the build.
    fn matched_line(&self, a: &Address, info: &Info, pc: Option<String>) -> String {
        let mut addr = Map::new();
        put_names(&mut addr, "street", &info.n);
        for (i, key) in ["neighbourhood", "suburb", "city", "county", "state"].iter().enumerate() {
            if let Some(names) = self.e.part(info.a[i]) {
                put_names(&mut addr, key, &names);
            }
        }
        let pc = a.pc.clone().or(pc);
        dump_line(a, addr, pc.as_deref(), &info.cc)
    }

    fn own_line(&self, a: &Address) -> String {
        let mut addr = Map::new();
        put_names(&mut addr, "street", &a.s);
        put_names(&mut addr, "city", &a.city);
        if let Some(loc) = a.loc.as_ref().filter(|l| !l.is_empty()) {
            addr.insert("suburb".into(), json!(loc));
        }
        dump_line(a, addr, a.pc.as_deref(), &a.c)
    }
}

/// "street": default name, "street:fr": French name … (Photon's address keys)
fn put_names(addr: &mut Map<String, Value>, key: &str, names: &Names) {
    for (lang, v) in names {
        match lang.as_str() {
            "default" => {
                addr.insert(key.to_string(), json!(v));
            }
            l if l.len() == 2 => {
                addr.insert(format!("{key}:{l}"), json!(v));
            }
            _ => {}
        }
    }
}

fn dump_line(a: &Address, addr: Map<String, Value>, pc: Option<&str>, cc: &str) -> String {
    let mut place = json!({
        "osm_key": "place",
        "osm_value": "house",
        "address_type": "house",
        "housenumber": a.n,
        "address": addr,
        "country_code": cc.to_lowercase(),
        "centroid": [a.lon, a.lat],
    });
    if let Some(pc) = pc {
        place["postcode"] = json!(pc);
    }
    // "type" first: the dump reader tells line types by their first bytes (dump::line_type)
    format!("{{\"type\":\"Place\",\"content\":[{place}]}}")
}

/// Conflates every line of `input`, writes the kept ones to `out`. Parallel in batches; the
/// output keeps the input's order.
pub fn run(e: &Engine, input: impl BufRead, mut out: impl Write, threads: usize) -> io::Result<Stats> {
    let threads = threads.clamp(1, 32);
    // kept for the whole run, with what they have looked up
    let mut conflaters: Vec<Conflater> = (0..threads).map(|_| Conflater::new(e)).collect();
    let mut st = Stats::default();
    let mut lines = input.lines();
    loop {
        let mut batch: Vec<String> = Vec::with_capacity(16_384);
        for l in lines.by_ref() {
            batch.push(l?);
            if batch.len() == 16_384 {
                break;
            }
        }
        if batch.is_empty() {
            break;
        }
        let chunk = batch.len().div_ceil(threads);
        let results: Vec<Vec<Outcome>> = std::thread::scope(|s| {
            let handles: Vec<_> = batch
                .chunks(chunk)
                .zip(&mut conflaters)
                .map(|(part, c)| {
                    s.spawn(move || {
                        part.iter()
                            .map(|l| match serde_json::from_str::<Address>(l) {
                                Ok(a) => c.conflate(&a),
                                Err(_) => Outcome::Bad,
                            })
                            .collect()
                    })
                })
                .collect();
            handles.into_iter().map(|h| h.join()).collect::<Result<Vec<_>, _>>()
        })
        .map_err(|_| io::Error::other("a conflate thread panicked"))?;
        for o in results.into_iter().flatten() {
            st.read += 1;
            match o {
                Outcome::Bad => st.bad += 1,
                Outcome::DupNear => st.dup_near += 1,
                Outcome::DupStreet => st.dup_street += 1,
                Outcome::Matched(l) => {
                    st.matched += 1;
                    writeln!(out, "{l}")?;
                }
                Outcome::Own(l) => {
                    st.own += 1;
                    writeln!(out, "{l}")?;
                }
            }
        }
        if st.read % 1_000_000 < 16_384 {
            eprintln!("conflate: {st:?}");
        }
    }
    out.flush()?;
    Ok(st)
}
