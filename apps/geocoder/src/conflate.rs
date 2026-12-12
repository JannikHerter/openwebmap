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
//!   the same street key and attaches it to that street;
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

use crate::dump::Names;
use crate::engine::Engine;
use crate::search::{cells_around_n, dist_km, find_hn};
use crate::store::{self, Info};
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

/// The names a street document is known by (all languages and alt/old names).
fn street_names(info: &Info) -> Vec<String> {
    name_keys(info.n.values())
}

/// A candidate OSM street for an address.
#[derive(Clone)]
struct Street {
    doc: u32,
    dist: f64,
    /// postcode of the nearest OSM house of this street, if one is near
    pc: Option<String>,
}

const NEAR_KM: f64 = 0.15;
const SAME_SPOT_KM: f64 = 0.03;
const STREET_KM: f64 = 1.0;

pub struct Conflater<'a> {
    e: &'a Engine,
    searcher: Searcher,
    /// street names and country by document id (a few hundred per address are looked at)
    names: HashMap<u32, (Vec<String>, String)>,
    /// address of a named place by document id, None if it has none
    places: HashMap<u32, Option<PlaceAddr>>,
}

/// The address a named place carries itself (addr:street + addr:housenumber).
struct PlaceAddr {
    /// normalised house numbers ("1;3" is two)
    numbers: Vec<String>,
    streets: Vec<String>,
    cc: String,
}

impl<'a> Conflater<'a> {
    pub fn new(e: &'a Engine) -> Conflater<'a> {
        Conflater { e, searcher: e.searcher(), names: HashMap::new(), places: HashMap::new() }
    }

    /// Whether the street document is in the address's country (a street across the border is
    /// another street, its houses another country's), and whether it has one of these names.
    fn street_match(&mut self, id: u32, keys: &[String], cc: &str) -> (bool, bool) {
        if self.names.len() > 200_000 {
            self.names.clear();
        }
        let e = self.e;
        let (names, street_cc) = self.names.entry(id).or_insert_with(|| {
            e.doc(id).and_then(|d| e.info(&d)).map(|i| (street_names(&i), i.cc.clone())).unwrap_or_default()
        });
        let country = street_cc.eq_ignore_ascii_case(cc);
        (country, country && same_name(keys, names))
    }

    /// Whether the named place `id` (not a street) has this address as its own: the same number
    /// and a street of this name (in any of its languages), in the address's country. Its house
    /// number has no reverse point of its own (the place's point stands for it), and it may sit
    /// under another street than the one the address matches (an addr:city that differs from
    /// the street's city), so it is compared here. Unlike a house, a named place with the
    /// number on a street of another name doesn't count at the same spot: a search by the
    /// register's name (Luxembourgish "Waler Strooss" where OSM has "Route de Wahl") would no
    /// longer find the address (about 100 of Luxembourg's register).
    fn place_has(&mut self, id: u32, want: &str, keys: &[String], cc: &str) -> bool {
        if self.places.len() > 200_000 {
            self.places.clear();
        }
        let e = self.e;
        let place = self.places.entry(id).or_insert_with(|| {
            let info = e.doc(id).and_then(|d| e.info(&d))?;
            let (hn, streets) = (info.hn.as_ref()?, info.s.as_ref()?);
            let numbers: Vec<String> =
                hn.split([';', ',']).map(text::norm_housenumber).filter(|n| !n.is_empty()).collect();
            Some(PlaceAddr { numbers, streets: name_keys(streets.values()), cc: info.cc })
        });
        place.as_ref().is_some_and(|p| {
            p.cc.eq_ignore_ascii_case(cc)
                && p.numbers.iter().any(|n| n == want)
                && same_name(keys, &p.streets)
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

    /// OSM streets of this name around the point, from the text index (for streets without
    /// houses near the address): the nearest within STREET_KM of its extent or ways.
    fn street_by_name(&mut self, a: &Address, keys: &[String]) -> Option<Street> {
        let f = &self.e.fields;
        let mut best: Option<Street> = None;
        for name in a.s.values() {
            let words = text::words(name);
            if words.is_empty() {
                continue;
            }
            let mut must: Vec<(Occur, Box<dyn Query>)> = words
                .iter()
                .map(|w| {
                    let q: Box<dyn Query> =
                        Box::new(TermQuery::new(Term::from_field_text(f.nf, w), IndexRecordOption::Basic));
                    (Occur::Must, q)
                })
                .collect();
            let cells: Vec<(Occur, Box<dyn Query>)> = cells_around_n(a.lon, a.lat, 12, 1)
                .iter()
                .map(|c| {
                    let q: Box<dyn Query> =
                        Box::new(TermQuery::new(Term::from_field_text(f.g, c), IndexRecordOption::Basic));
                    (Occur::Should, q)
                })
                .collect();
            must.push((Occur::Must, Box::new(BooleanQuery::new(cells))));
            must.push((
                Occur::Must,
                Box::new(TermQuery::new(Term::from_field_text(f.t, "street"), IndexRecordOption::Basic)),
            ));
            let q = BooleanQuery::new(must);
            for id in self.e.all(&self.searcher, &q, 500) {
                let Some(d) = self.e.doc(id) else { continue };
                let Some(info) = self.e.info(&d) else { continue };
                if !info.cc.eq_ignore_ascii_case(&a.c) || !same_name(keys, &street_names(&info)) {
                    continue;
                }
                if d.flags & store::F_HIDDEN != 0 && !self.has_osm_house(&info) {
                    continue;
                }
                let mut dist = dist_km(a.lon, a.lat, store::dec_coord(d.lon), store::dec_coord(d.lat));
                if let Some([w, n, e, s]) = info.e {
                    let (clon, clat) = (a.lon.clamp(w, e), a.lat.clamp(s, n));
                    dist = dist.min(dist_km(a.lon, a.lat, clon, clat));
                }
                for p in &info.pts {
                    dist = dist.min(dist_km(a.lon, a.lat, p[0] as f64, p[1] as f64));
                }
                if dist <= STREET_KM && best.as_ref().is_none_or(|b| dist < b.dist) {
                    best = Some(Street { doc: id, dist, pc: None });
                }
            }
            if best.is_some() {
                break;
            }
        }
        best
    }

    pub fn conflate(&mut self, a: &Address) -> Outcome {
        let want = text::norm_housenumber(&a.n);
        let keys = name_keys(a.s.values());
        if want.is_empty() || keys.is_empty() || !a.lon.is_finite() || !a.lat.is_finite() {
            return Outcome::Bad;
        }
        // 1. houses (and street points) around the address
        let mut near: Vec<(store::Rev, f64)> = Vec::new();
        self.points_near(a.lon, a.lat, NEAR_KM, |r, d| near.push((r, d)));
        near.sort_by(|x, y| x.1.total_cmp(&y.1));
        let mut street: Option<Street> = None;
        for (r, d) in near {
            if r.r & store::REV_HN != 0 {
                let Some(h) = self.e.hn((r.r & !store::REV_HN) as u64) else { continue };
                // only OSM's houses count: the index may hold register houses of an earlier
                // import, which this run has to write again (they have no OSM id), and which
                // must not lend it their street either
                if h.osm == 0 {
                    continue;
                }
                let (same_country, same_street) = self.street_match(h.street, &keys, &a.c);
                if same_country
                    && text::norm_housenumber(&self.e.hn_text(&h)) == want
                    && (same_street || d <= SAME_SPOT_KM)
                {
                    return Outcome::DupNear;
                }
                if same_street && street.is_none() {
                    street = Some(Street {
                        doc: h.street,
                        dist: d,
                        pc: self.e.string(h.postcode).map(str::to_string),
                    });
                }
            } else {
                let Some(doc) = self.e.doc(r.r) else { continue };
                if doc.flags & store::F_STREET == 0 {
                    if self.place_has(r.r, &want, &keys, &a.c) {
                        return Outcome::DupNear;
                    }
                } else if street.is_none() && self.street_match(r.r, &keys, &a.c).1 {
                    street = Some(Street { doc: r.r, dist: d, pc: None });
                }
            }
        }
        // 2. the street further away
        if street.is_none() {
            street = self.street_by_name(a, &keys);
        }
        let Some(st) = street else { return Outcome::Own(self.own_line(a)) };
        let Some(d) = self.e.doc(st.doc) else { return Outcome::Own(self.own_line(a)) };
        let Some(info) = self.e.info(&d) else { return Outcome::Own(self.own_line(a)) };
        // 3. the number elsewhere on that street (a long street, the house mapped at its entrance)
        if let Some((first, count)) = info.h {
            if let Some(i) = find_hn(self.e, first, count, &want) {
                if let Some(h) = self.e.hn(i).filter(|h| h.osm != 0) {
                    if dist_km(a.lon, a.lat, store::dec_coord(h.lon), store::dec_coord(h.lat)) <= 1.5 {
                        return Outcome::DupStreet;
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
                .map(|part| {
                    s.spawn(move || {
                        let mut c = Conflater::new(e);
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
