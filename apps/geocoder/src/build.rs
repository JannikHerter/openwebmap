//! Index builder: streams a Photon dump (stdin), memory bounded by `--mem-mb` (external sorts),
//! so the planet can be built on a machine with a few GB of RAM and enough temporary disk.
//! (Outside that bound: the distinct postcodes and long house numbers, ~100 bytes each, see
//! `strings` in step 2.)
//!
//! 1. parse: named places → sorter A (streets keyed by country/city/name, the rest by a serial);
//!    house numbers → sorter A under their street's key
//! 2. group by key: ways of a street that touch are merged into one document, house numbers are
//!    attached to the nearest of them (or to a hidden street made from their addr:street);
//!    house numbers are written to hn.bin; documents → sorter B by descending importance
//! 3. documents in importance order get ids 0, 1, 2 …: docs.bin, info.bin (first uncompressed in
//!    the temporary directory), the tantivy index; their points and their house numbers →
//!    sorter C by z16 cell
//! 4. info.bin compressed with a dictionary trained on a sample of its records
//! 5. hn.bin packed in blocks
//! 6. rev.bin from sorter C

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufWriter, Write};
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Once, mpsc};
use std::thread;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use tantivy::schema::{Field, IndexRecordOption, NumericOptions, Schema, TextFieldIndexing, TextOptions};
use tantivy::tokenizer::{TextAnalyzer, WhitespaceTokenizer};
use tantivy::{Index, IndexSettings, IndexSortByField, Order, TantivyDocument};

use crate::brand::{self, BrandClasses, BrandStats};
use crate::countries::indexed_names;
use crate::dump::{self, Config, Item, Names, Place};
use crate::extsort::Sorter;
use crate::names;
use crate::store::{self, DocRec, HnRec, Info, Meta, Rev};
use crate::text;

pub struct Options {
    pub out: PathBuf,
    pub tmp: PathBuf,
    pub mem_mb: usize,
    pub threads: usize,
    pub languages: Vec<String>,
    /// more languages for towns, regions, countries and well-known places
    pub place_languages: Vec<String>,
    pub extra_tags: Vec<String>,
    /// fail when more than this share of the input lines can't be parsed (truncated dump)
    pub max_bad_ratio: f64,
    /// names for objects without one: JSON lines (names.rs)
    pub names: Option<PathBuf>,
}

/// Index fields (see `Fields::new`).
pub struct Fields {
    pub n: Field,
    pub nf: Field,
    pub c: Field,
    pub cf: Field,
    pub t: Field,
    pub g: Field,
    pub id: Field,
}

pub const TOKENIZER: &str = "ws";

impl Fields {
    pub fn schema() -> Schema {
        let mut b = Schema::builder();
        let text = TextOptions::default().set_indexing_options(
            TextFieldIndexing::default()
                .set_tokenizer(TOKENIZER)
                .set_index_option(IndexRecordOption::Basic)
                .set_fieldnorms(false),
        );
        // n: name prefixes, nf: name words, c / cf: the same for address and context
        for f in ["n", "nf", "c", "cf"] {
            b.add_text_field(f, text.clone());
        }
        // t: tags (osm key/value, type, flags), g: geo cells
        b.add_text_field("t", text.clone());
        b.add_text_field("g", text);
        b.add_u64_field("id", NumericOptions::default().set_fast());
        b.build()
    }

    pub fn new(schema: &Schema) -> Fields {
        let f = |n: &str| schema.get_field(n).expect("field");
        Fields { n: f("n"), nf: f("nf"), c: f("c"), cf: f("cf"), t: f("t"), g: f("g"), id: f("id") }
    }
}

pub fn register_tokenizer(index: &Index) {
    index.tokenizers().register(TOKENIZER, TextAnalyzer::from(WhitespaceTokenizer::default()));
}

/// A house number on its way to hn.bin
#[derive(Serialize, Deserialize, Clone)]
struct HnTmp {
    hn: String,
    lon: f64,
    lat: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pc: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    o: String,
    /// the house's own locality and district (they can differ from its street's)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ld: Option<(Option<Names>, Option<Names>)>,
    /// sort key of the named place that has this house number (its document)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pk: Option<String>,
}

/// What a parser thread makes of one dump line, ready for sorter A.
enum Parsed {
    Header(String),
    Countries(Vec<(String, Names)>),
    Place {
        /// street key of its house numbers
        hn_key: Option<String>,
        /// "H…" records
        hns: Vec<String>,
        /// "A…" record: the address (the first in the dump per street key is kept, `AddrRank`)
        addr: String,
        /// sort key (None: a serial) and "P…" record of a named place
        place: Option<(Option<String>, String)>,
        /// a document's brand keys and its class, for `BrandStats`
        brands: Vec<(String, String)>,
        dropped: bool,
        /// dump line and item number: a deterministic order (the parser threads finish in any)
        line: u64,
        item: usize,
    },
    Bad(String),
}

fn parse_for_sort(line: &str, cfg: &Config, extra_names: &names::Names, line_no: u64) -> Vec<Parsed> {
    let items = match dump::parse_line(line, cfg) {
        Ok(i) => i,
        Err(e) => return vec![Parsed::Bad(e.to_string())],
    };
    items
        .into_iter()
        .enumerate()
        .filter_map(|(k, item)| match item {
            Item::Header { data_timestamp } => Some(Parsed::Header(data_timestamp)),
            Item::Countries(c) => Some(Parsed::Countries(c)),
            Item::Other => None,
            Item::Place(mut p) => {
                extra_names.visit(&mut p, line_no, k);
                let named = !p.names.is_empty();
                // unnamed shops, ATMs … with an address: documents too (found by category
                // and reverse lookups, like in Photon); plain houses stay house numbers only
                let poi = !named
                    && p.housenumber.is_some()
                    && !matches!(p.key.as_str(), "building" | "place" | "entrance" | "addr");
                let is_doc = named || poi;
                // the document's sort key: streets by country/city/name, the rest by dump line
                let doc_key = if is_street(&p) {
                    p.names.get("default").map(|name| street_key(&p.country, city_name(&p), name))
                } else {
                    None
                }
                .unwrap_or_else(|| format!("u\x1f{line_no:012}-{k:03}"));
                let mut hn_key = None;
                let mut hns = Vec::new();
                let mut addr = String::new();
                let mut dropped = false;
                if let Some(hn) = &p.housenumber {
                    if let Some(street) = street_name(&p) {
                        hn_key = Some(street_key(&p.country, city_name(&p), street));
                        // one record per number of "1;3" / "1,3" lists (PhotonDocAddressSet)
                        for one in
                            hn.split([';', ',']).map(str::trim).filter(|s| !s.is_empty() && s.len() < 20)
                        {
                            let rec = HnTmp {
                                hn: one.to_string(),
                                lon: p.lon,
                                lat: p.lat,
                                pc: p.postcode.clone(),
                                o: p.osm.clone(),
                                ld: (p.parts[1].is_some() || p.parts[2].is_some())
                                    .then(|| (p.parts[1].clone(), p.parts[2].clone())),
                                // a named place at this address: the house number is that place
                                pk: (is_doc && doc_key.starts_with('u')).then(|| doc_key.clone()),
                            };
                            hns.push(format!("H{}", serde_json::to_string(&rec).unwrap_or_default()));
                        }
                        let mut a = (*p).clone();
                        a.names.clear();
                        a.extra.clear();
                        a.housenumber = None;
                        let json = serde_json::to_string(&a).unwrap_or_default();
                        addr = format!("A{}{json}", AddrRank::new(line_no, k).sort_prefix());
                    } else if !named {
                        dropped = true;
                    }
                }
                let brands = if is_doc {
                    let kv = format!("{}={}", p.key, p.value);
                    brand::of_place(&p).into_iter().map(|b| (b, kv.clone())).collect()
                } else {
                    Vec::new()
                };
                let place = is_doc
                    .then(|| (Some(doc_key), format!("P{}", serde_json::to_string(&p).unwrap_or_default())));
                Some(Parsed::Place { hn_key, hns, addr, place, brands, dropped, line: line_no, item: k })
            }
        })
        .collect()
}

/// Which address record of a street becomes the template of its hidden streets (their names,
/// address parts and terms): the first in the dump, by line and item. The smallest wins. It
/// must not depend on the order the records arrive in: the parser threads finish in any, and
/// two builds of the same dump have to give the same index. (Not the address with the most
/// `street:xx` names: those are often another street's, the one Nominatim put a house under
/// whose own street has no way.)
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct AddrRank {
    line: u64,
    item: u32,
}

impl AddrRank {
    /// Length of `sort_prefix`
    const PREFIX: usize = 24;

    fn new(line: u64, item: usize) -> AddrRank {
        AddrRank { line, item: item as u32 }
    }

    /// In front of an "A…" record's JSON: the records of a group sort by rank.
    fn sort_prefix(&self) -> String {
        format!("{:016x}{:08x}", self.line, self.item)
    }
}

/// A document on its way to the index
#[derive(Serialize, Deserialize)]
struct DocTmp {
    p: Place,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    h: Option<(u64, u32)>,
    #[serde(default)]
    f: u8,
    /// centroids of the other ways merged into this street (reverse geocoding finds them)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pts: Vec<(f64, f64)>,
    /// sort key of a named place with a house number: its house number records point to it
    #[serde(default, skip_serializing_if = "Option::is_none")]
    key: Option<String>,
    /// its record in hnstreets.bin (a street with house numbers)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hs: Option<u64>,
}

fn street_name(p: &Place) -> Option<&str> {
    p.parts[0].as_ref().and_then(|n| n.get("default")).map(String::as_str)
}

fn city_name(p: &Place) -> &str {
    p.parts[3].as_ref().and_then(|n| n.get("default")).map(String::as_str).unwrap_or("")
}

fn street_key(cc: &str, city: &str, street: &str) -> String {
    format!("s\x1f{cc}\x1f{}\x1f{}", text::norm_phrase(city), text::norm_phrase(street))
}

fn is_street(p: &Place) -> bool {
    p.key == "highway" || p.kind == "street"
}

fn importance_key(imp: f64, serial: u64) -> String {
    // descending importance: smaller key first
    format!("{:016x}{serial:012x}", u64::MAX - imp.max(0.0).to_bits())
}

fn log(start: &Instant, msg: &str) {
    let peak = PEAK_ANON_MB.load(Ordering::Relaxed);
    eprintln!("[{:7.1}s {:5.0} MB, peak {peak:5} MB] {msg}", start.elapsed().as_secs_f64(), rss_mb("VmRSS:"));
}

/// The highest RssAnon (the process's own memory) and RssFile (pages of memory-mapped files:
/// tantivy reads its segments that way, and the kernel drops them under pressure) seen, in MB.
/// VmHWM is their highest sum, so it says little about what the build needs.
static PEAK_ANON_MB: AtomicU64 = AtomicU64::new(0);
static PEAK_FILE_MB: AtomicU64 = AtomicU64::new(0);

fn sample_rss() {
    static START: Once = Once::new();
    START.call_once(|| {
        thread::spawn(|| {
            loop {
                PEAK_ANON_MB.fetch_max(rss_mb("RssAnon:") as u64, Ordering::Relaxed);
                PEAK_FILE_MB.fetch_max(rss_mb("RssFile:") as u64, Ordering::Relaxed);
                thread::sleep(std::time::Duration::from_millis(100));
            }
        });
    });
}

fn rss_mb(key: &str) -> f64 {
    fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| {
            s.lines()
                .find(|l| l.starts_with(key))
                .and_then(|l| l.split_whitespace().nth(1)?.parse::<f64>().ok())
        })
        .map(|kb| kb / 1024.0)
        .unwrap_or(0.0)
}

pub fn peak_rss_mb() -> f64 {
    rss_mb("VmHWM:")
}

pub fn build(input: impl BufRead, opts: &Options) -> io::Result<()> {
    let start = Instant::now();
    sample_rss();
    if opts.out.join("meta.json").exists() {
        return Err(io::Error::other(format!(
            "{} already holds an index: build into a new directory",
            opts.out.display()
        )));
    }
    fs::create_dir_all(&opts.out)?;
    fs::create_dir_all(&opts.tmp)?;
    let mem = opts.mem_mb << 20;
    let cfg = Config {
        languages: opts.languages.clone(),
        place_languages: opts.place_languages.clone(),
        extra_tags: opts.extra_tags.iter().cloned().collect(),
    };

    let extra_names = match &opts.names {
        Some(path) => names::Names::parse(&fs::read_to_string(path)?)?,
        None => names::Names::default(),
    };

    // ---- 1. parse (worker threads) ----
    let sa = Sorter::new(&opts.tmp, "a", mem / 2);
    let workers = opts.threads.clamp(1, 16);
    let (work_tx, work_rx) = mpsc::sync_channel::<(u64, Vec<String>)>(workers * 2);
    let work_rx = Arc::new(Mutex::new(work_rx));
    let (res_tx, res_rx) = mpsc::sync_channel::<Vec<Parsed>>(workers * 2);
    type ParseOut = (Sorter, [u64; 5], BTreeMap<String, Names>, String, BrandStats);
    let (sa, stats, countries, data_timestamp, brands) = thread::scope(|scope| -> io::Result<ParseOut> {
        for _ in 0..workers {
            let (rx, tx, cfg, extra_names) = (work_rx.clone(), res_tx.clone(), &cfg, &extra_names);
            scope.spawn(move || {
                loop {
                    let batch = match rx.lock().unwrap().recv() {
                        Ok(b) => b,
                        Err(_) => break,
                    };
                    let (first, lines) = batch;
                    let mut out: Vec<Parsed> = Vec::new();
                    for (i, l) in lines.iter().enumerate() {
                        out.extend(parse_for_sort(l, cfg, extra_names, first + i as u64));
                    }
                    if tx.send(out).is_err() {
                        break;
                    }
                }
            });
        }
        drop(res_tx);
        // the consumer owns the sorter; this thread reads the input
        let consumer =
            scope.spawn(move || -> io::Result<ParseOut> {
                let mut sa = sa;
                let mut brand_stats = BrandStats::default();
                // the earliest address sent per street (bounded): an earlier one is sent too, so
                // the first in the dump is always among them, whatever order they arrive in
                let mut addr_sent: HashMap<String, AddrRank> = HashMap::new();
                let addr_cap = (mem / 16 / 128).max(10_000);
                let mut st = [0u64; 5]; // places, house numbers, dropped, bad, items
                let mut countries = BTreeMap::new();
                let mut ts = String::new();
                for batch in res_rx {
                    for item in batch {
                        st[4] += 1;
                        if st[4] % 2_000_000 == 0 {
                            log(
                                &start,
                                &format!("parse: {} items, {} places, {} house numbers", st[4], st[0], st[1]),
                            );
                        }
                        match item {
                            Parsed::Bad(e) => {
                                st[3] += 1;
                                if st[3] <= 5 {
                                    eprintln!("bad line: {e}");
                                }
                            }
                            Parsed::Header(t) => {
                                if ts.is_empty() || t < ts {
                                    ts = t;
                                }
                            }
                            Parsed::Countries(cs) => {
                                for (cc, names) in cs {
                                    countries.entry(cc).or_insert_with(Names::new).extend(names);
                                }
                            }
                            Parsed::Place { hn_key, hns, addr, place, brands, dropped, line, item } => {
                                for (b, kv) in brands {
                                    brand_stats.add(&b, &kv);
                                }
                                if dropped {
                                    st[2] += 1;
                                }
                                if let Some(key) = hn_key {
                                    let addr_rank = AddrRank::new(line, item);
                                    if addr_sent.get(&key).is_none_or(|sent| addr_rank < *sent) {
                                        if addr_sent.len() > addr_cap {
                                            addr_sent.clear();
                                        }
                                        addr_sent.insert(key.clone(), addr_rank);
                                        sa.push(key.clone(), addr)?;
                                    }
                                    st[1] += hns.len() as u64;
                                    for h in hns {
                                        sa.push(key.clone(), h)?;
                                    }
                                }
                                if let Some((key, payload)) = place {
                                    let key = key.unwrap_or_else(|| format!("u\x1f{line:012}-{item:03}"));
                                    sa.push(key, payload)?;
                                    st[0] += 1;
                                }
                            }
                        }
                    }
                }
                Ok((sa, st, countries, ts, brand_stats))
            });
        let mut n_lines = 0u64;
        let mut n_invalid = 0u64;
        let mut batch = Vec::with_capacity(1024);
        let mut input = input;
        let mut buf = Vec::new();
        loop {
            buf.clear();
            if input.read_until(b'\n', &mut buf)? == 0 {
                break;
            }
            while matches!(buf.last(), Some(b'\n' | b'\r')) {
                buf.pop();
            }
            n_lines += 1;
            // a line that isn't UTF-8 counts as bad (and is not parsed); its number still counts
            let line = match String::from_utf8(std::mem::take(&mut buf)) {
                Ok(l) => l,
                Err(_) => {
                    n_invalid += 1;
                    String::new()
                }
            };
            batch.push(line);
            if batch.len() == 1024 {
                let first = n_lines - batch.len() as u64;
                if work_tx.send((first, std::mem::replace(&mut batch, Vec::with_capacity(1024)))).is_err() {
                    break;
                }
            }
        }
        if !batch.is_empty() {
            let _ = work_tx.send((n_lines - batch.len() as u64, batch));
        }
        drop(work_tx);
        let (sorter, st, c, ts, b) =
            consumer.join().map_err(|_| io::Error::other("parser thread panicked"))??;
        Ok((sorter, [n_lines, st[0], st[1], st[2], st[3] + n_invalid], c, ts, b))
    })?;
    let [n_lines, n_places, n_hn, n_dropped, n_bad] = stats;
    log(
        &start,
        &format!(
            "parsed {n_lines} lines: {n_places} named places, {n_hn} house numbers, {n_dropped} unnamed without street dropped, {n_bad} bad lines"
        ),
    );
    if n_lines == 0 || n_bad as f64 > opts.max_bad_ratio * n_lines as f64 {
        return Err(io::Error::other(format!(
            "{n_bad} of {n_lines} input lines could not be parsed (limit {}): truncated or wrong dump?",
            opts.max_bad_ratio
        )));
    }

    let mut sa = sa;
    if extra_names.len() > 0 {
        let (n_names, mut added) = (extra_names.len(), 0u64);
        for p in extra_names.missing() {
            added += 1;
            sa.push(format!("u\x1f{:012}-000", n_lines + added), format!("P{}", serde_json::to_string(&p)?))?;
        }
        log(&start, &format!("{n_names} names from other sources, {added} of them for places not in the dump"));
    }

    let brand_classes = brands.classes();
    log(&start, &format!("{} brands with classes of their own", brand_classes.len()));

    // ---- 2. group streets, write house numbers ----
    let mut sb = Sorter::new(&opts.tmp, "b", mem / 2);
    // fixed-size records first (patched below), packed into hn.bin at the end
    let hn_path = opts.tmp.join("hn.tmp");
    let mut hn_out = BufWriter::with_capacity(1 << 20, File::create(&hn_path)?);
    let mut hn_count = 0u64;
    // Every postcode and long house number once, however many there are (no cap on the
    // lookups, ~100 bytes of memory each): a house number record has 24 bits for the id, which
    // is room for the distinct ones, not for one per house number
    let mut strings = Interner::create(&opts.out, "strings", usize::MAX)?;
    // per house number: id + 1 of its own [locality, district] in hnparts.bin/idx, 0 = none
    // (24 bits as well: every pair once)
    let mut hn_parts = Interner::create(&opts.out, "hnparts", usize::MAX)?;
    // per street with house numbers: its first house number (and, from step 3, its document)
    let hs_path = opts.out.join("hnstreets.bin");
    let mut hn_streets = (BufWriter::with_capacity(1 << 20, File::create(&hs_path)?), 0u64);
    // house number index of named places (by the place's sort key), and the places' ids (step 3)
    let mut links = Sorter::new(&opts.tmp, "d", mem / 16);
    let mut merged = sa.finish()?;
    let mut group_key = String::new();
    let mut group: Vec<String> = Vec::new();
    let mut serial2 = 0u64;
    let (mut n_streets, mut n_hidden, mut n_register_dupes) = (0u64, 0u64, 0u64);
    // the largest group is held in memory at once (its size doesn't depend on --mem-mb)
    let mut largest = (0usize, 0usize, String::new());
    loop {
        let next = merged.next_pair()?;
        let done = next.is_none();
        let same = next.as_ref().is_some_and(|(k, _)| *k == group_key);
        if !same && !group.is_empty() {
            let bytes: usize = group.iter().map(String::len).sum();
            if bytes > largest.1 {
                largest = (group.len(), bytes, group_key.replace('\x1f', "/"));
            }
            let docs = finish_group(
                &group_key,
                std::mem::take(&mut group),
                &mut hn_out,
                &mut hn_count,
                &mut strings,
                &mut hn_parts,
                &mut hn_streets,
                &mut links,
                &mut n_register_dupes,
            )?;
            for d in docs {
                serial2 += 1;
                if d.f & store::F_STREET != 0 {
                    n_streets += 1;
                }
                if d.f & store::F_HIDDEN != 0 {
                    n_hidden += 1;
                }
                sb.push(importance_key(d.p.importance, serial2), serde_json::to_string(&d)?)?;
            }
        }
        if done {
            break;
        }
        let (k, p) = next.unwrap();
        if !same {
            group_key = k;
        }
        group.push(p);
    }
    drop(merged);
    hn_out.flush()?;
    hn_streets.0.flush()?;
    let n_hn_streets = hn_streets.1;
    drop(hn_streets);
    hn_parts.finish()?;
    drop(hn_out);
    log(
        &start,
        &format!(
            "grouped: {serial2} documents ({n_streets} streets, {n_hidden} hidden), {hn_count} house numbers ({n_register_dupes} register duplicates dropped); largest group {} records, {} MB ({})",
            largest.0,
            largest.1 >> 20,
            largest.2
        ),
    );

    // ---- 3. documents in importance order ----
    let schema = Fields::schema();
    let fields = Fields::new(&schema);
    let tdir = opts.out.join("tantivy");
    if tdir.exists() {
        fs::remove_dir_all(&tdir)?;
    }
    fs::create_dir_all(&tdir)?;
    let settings = IndexSettings {
        sort_by_field: Some(IndexSortByField { field: "id".into(), order: Order::Asc }),
        ..Default::default()
    };
    let index =
        Index::builder().schema(schema).settings(settings).create_in_dir(&tdir).map_err(io::Error::other)?;
    register_tokenizer(&index);
    let writer_mem = (mem / 3).clamp(50 << 20, 4 << 30);
    let threads = opts.threads.clamp(1, 8);
    let mut writer =
        index.writer_with_num_threads::<TantivyDocument>(threads, writer_mem).map_err(io::Error::other)?;
    writer.set_merge_policy(Box::new(tantivy::indexer::NoMergePolicy));

    let hn_file = OpenOptions::new().read(true).write(true).open(&hn_path)?;
    let hs_file = OpenOptions::new().write(true).open(&hs_path)?;
    let mut docs_out = BufWriter::with_capacity(1 << 20, File::create(opts.out.join("docs.bin"))?);
    // info.bin's records, each to be compressed on its own (step 4; until then one zstd stream),
    // and a sample of them for its dictionary
    let info_raw = opts.tmp.join("info.raw.zst");
    let mut info_out =
        BufWriter::with_capacity(1 << 20, zstd::stream::write::Encoder::new(File::create(&info_raw)?, 1)?);
    let sample_every = (serial2 / INFO_SAMPLES).max(1);
    let mut samples: Vec<Vec<u8>> = Vec::new();
    let mut info_off = 0u64;
    // names and address terms: 1/16 of the memory budget for looking them up (about 128 bytes
    // each); one that comes again beyond that only costs disk
    let lookups = (mem / 16 / 128).max(10_000);
    let mut parts = Interner::create(&opts.out, "parts", lookups)?;
    let mut terms = Interner::create(&opts.out, "terms", lookups)?;
    let mut kv_ids: HashMap<String, u32> = HashMap::new();
    let mut meta = Meta {
        version: store::VERSION,
        languages: opts.languages.clone(),
        place_languages: opts.place_languages.clone(),
        countries,
        ..Default::default()
    };
    // (names for the documents: a country's in all languages in each of them would be a sixth
    // of the index, `Rules::rewrites` understands the others)
    let countries: BTreeMap<String, Names> =
        meta.countries.iter().map(|(cc, n)| (cc.clone(), indexed_names(&meta, cc, n))).collect();
    let mut cc_ids: HashMap<String, u16> = HashMap::new();
    let mut sc = Sorter::new(&opts.tmp, "c", mem / 4);
    let mut place_ids = Sorter::new(&opts.tmp, "e", mem / 16);
    let mut merged = sb.finish()?;
    let mut id: u32 = 0;
    let mut buf = Vec::with_capacity(64);
    let mut hn_buf = Vec::new();
    while let Some((_, payload)) = merged.next_pair()? {
        let d: DocTmp = serde_json::from_str(&payload)?;
        let p = &d.p;
        let kv = format!("{}={}", p.key, p.value);
        let next_kv = kv_ids.len() as u32;
        let kv_id = *kv_ids.entry(kv.clone()).or_insert_with(|| {
            meta.kv.push(kv);
            next_kv
        });
        let next_cc = cc_ids.len() as u16;
        let cc_id = *cc_ids.entry(p.country.clone()).or_insert_with(|| {
            meta.country_codes.push(p.country.clone());
            meta.country_docs.push(0);
            meta.country_housenumbers.push(0);
            next_cc
        });
        meta.country_docs[cc_id as usize] += 1;
        let mut a = [0u32; 5];
        for (i, slot) in a.iter_mut().enumerate() {
            if let Some(names) = &p.parts[i + 1] {
                *slot = parts.intern(&serde_json::to_string(names)?)? + 1;
            }
        }
        let address = address_terms(p, &countries);
        let t = if address.is_empty() { 0 } else { terms.intern(&serde_json::to_string(&address)?)? + 1 };
        let info = Info {
            o: p.osm.clone(),
            k: p.key.clone(),
            v: p.value.clone(),
            n: p.names.clone(),
            hn: p.housenumber.clone(),
            s: if d.f & store::F_STREET != 0 { None } else { p.parts[0].clone() },
            a,
            pc: p.postcode.clone(),
            cc: p.country.to_uppercase(),
            x: p.extra.clone(),
            e: p.extent,
            h: d.h,
            r: Vec::new(),
            t,
            pts: d.pts.iter().take(64).map(|&(lon, lat)| [lon as f32, lat as f32]).collect(),
        };
        let json = serde_json::to_vec(&info)?;
        info_out.write_all(&json)?;
        if id as u64 % sample_every == 0 && (samples.len() as u64) < INFO_SAMPLES {
            samples.push(json.clone());
        }
        let rec = DocRec {
            lon: store::enc_coord(p.lon),
            lat: store::enc_coord(p.lat),
            importance: p.importance as f32,
            kv: kv_id,
            info_off,
            info_len: json.len() as u32,
            country: cc_id,
            kind: store::kind_index(&p.kind),
            flags: d.f,
        };
        info_off += json.len() as u64;
        buf.clear();
        rec.write(&mut buf);
        docs_out.write_all(&buf)?;
        let mut doc = index_doc(&fields, p, d.f, id, &countries, &brand_classes);
        // reverse points: the document itself (not hidden streets) and its house numbers
        if d.f & store::F_HIDDEN == 0 {
            for (lon, lat) in std::iter::once((p.lon, p.lat)).chain(d.pts.iter().copied()) {
                let (x, y) = store::tile(lon, lat, store::REV_ZOOM);
                let (elon, elat) = (store::enc_coord(lon), store::enc_coord(lat));
                sc.push(format!("{:08x}", store::rev_cell(x, y)), format!("{elon},{elat},{id}"))?;
            }
        }
        if let Some((first, count)) = d.h {
            meta.country_housenumbers[cc_id as usize] += u64::from(count);
            hn_buf.resize(count as usize * store::HN_SIZE, 0);
            hn_file.read_exact_at(&mut hn_buf, first * store::HN_SIZE as u64)?;
            let centre = store::tile(p.lon, p.lat, store::OFFLINE_ZOOM);
            let mut other_cells = Vec::new();
            for i in 0..count as usize {
                let h = HnRec::read(&hn_buf[i * store::HN_SIZE..(i + 1) * store::HN_SIZE]);
                let (x, y) = store::tile(store::dec_coord(h.lon), store::dec_coord(h.lat), store::REV_ZOOM);
                // Include named places too: their house belongs to this street even though
                // they have no separate house-number entry in the reverse grid.
                let shift = store::REV_ZOOM - store::OFFLINE_ZOOM;
                let cell = (x >> shift, y >> shift);
                if cell != centre {
                    other_cells.push(cell);
                }
                if h.osm == store::HN_DOC_UNLINKED {
                    continue; // a named place's: the place has its own point
                }
                let r = store::REV_HN | (first as u32 + i as u32);
                sc.push(format!("{:08x}", store::rev_cell(x, y)), format!("{},{},{r}", h.lon, h.lat))?;
            }
            other_cells.sort_unstable();
            other_cells.dedup();
            for (x, y) in other_cells {
                doc.add_text(fields.g, store::house_cell_term(x, y));
            }
        }
        writer.add_document(doc).map_err(io::Error::other)?;
        if let Some(k) = d.hs {
            hs_file.write_all_at(&id.to_le_bytes(), k * store::HN_STREET_SIZE as u64 + 4)?;
        }
        if let Some(k) = &d.key {
            place_ids.push(k.clone(), id.to_string())?;
        }
        id = id
            .checked_add(1)
            .filter(|i| *i < u32::MAX)
            .ok_or_else(|| io::Error::other("more than 2^32 documents"))?;
        if id % 1_000_000 == 0 {
            log(&start, &format!("indexed {id} documents"));
        }
    }
    drop(merged);
    docs_out.flush()?;
    drop(docs_out);
    info_out.into_inner().map_err(|e| e.into_error())?.finish()?;
    parts.finish()?;
    terms.finish()?;
    strings.finish()?;
    // how far the capped lookups reached: past them a name or term that comes again is stored
    // again, which only costs disk (a bigger --mem-mb raises the cap)
    for (name, t) in [("names", &parts), ("address terms", &terms)] {
        log(
            &start,
            &format!(
                "{name}: {} stored, {} of them after the lookups were full ({lookups} strings), possibly repeats",
                t.count, t.unchecked
            ),
        );
    }
    log(&start, &format!("indexed {id} documents; committing"));
    writer.commit().map_err(io::Error::other)?;
    let segments = index.searchable_segment_ids().map_err(io::Error::other)?;
    if segments.len() > 1 {
        log(&start, &format!("merging {} segments", segments.len()));
        writer.merge(&segments).wait().map_err(io::Error::other)?;
    }
    writer.wait_merging_threads().map_err(io::Error::other)?;

    // house numbers of named places → those places' documents
    let (mut a, mut b) = (links.finish()?, place_ids.finish()?);
    let (mut x, mut y) = (a.next_pair()?, b.next_pair()?);
    let mut n_links = 0u64;
    while let (Some((ka, va)), Some((kb, vb))) = (&x, &y) {
        match ka.cmp(kb) {
            std::cmp::Ordering::Less => x = a.next_pair()?,
            std::cmp::Ordering::Greater => y = b.next_pair()?,
            std::cmp::Ordering::Equal => {
                let (i, doc) = (va.parse::<u64>().unwrap_or(u64::MAX), vb.parse::<u64>().unwrap_or(0));
                if i < hn_count {
                    let at = i * store::HN_SIZE as u64 + store::HN_OSM_AT as u64;
                    hn_file.write_all_at(&store::osm40(store::HN_DOC | doc)?, at)?;
                    n_links += 1;
                }
                x = a.next_pair()?; // a place can have several numbers ("1;3"): keep y
            }
        }
    }
    drop((a, b));
    log(&start, &format!("{n_links} house numbers point to their named place"));

    // ---- 4. info.bin compressed ----
    let (raw_len, info_len) = compress_info(&opts.out, &info_raw, &samples, opts.threads, id as u64)?;
    drop(samples);
    fs::remove_file(&info_raw)?;
    log(&start, &format!("info.bin: {raw_len} bytes compressed to {info_len}"));

    // ---- 5. house numbers packed ----
    drop(hn_file);
    let hn_bytes = pack_hn(&hn_path, &opts.out, hn_count)?;
    fs::remove_file(&hn_path)?;
    log(&start, &format!("hn.bin: {hn_count} house numbers in {hn_bytes} bytes"));

    // ---- 6. reverse grid ----
    let mut rev_out = BufWriter::with_capacity(1 << 20, File::create(opts.out.join("rev.bin"))?);
    let mut cells_out = BufWriter::with_capacity(1 << 20, File::create(opts.out.join("revcells.bin"))?);
    let mut merged = sc.finish()?;
    let (mut n_rev, mut n_cells) = (0u64, 0u64);
    let mut cell: Vec<Rev> = Vec::new();
    let mut cells_buf = Vec::new();
    loop {
        let next = merged.next_pair()?.map(|(k, v)| {
            let mut it = v.split(',');
            let mut num = || it.next().and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
            Rev {
                cell: u32::from_str_radix(&k, 16).unwrap_or(0),
                lon: num() as i32,
                lat: num() as i32,
                r: num() as u32,
            }
        });
        if cell.first().is_some_and(|c| next.is_none_or(|n| n.cell != c.cell)) {
            buf.clear();
            cells_buf.clear();
            store::write_rev_cell(&cell, n_rev, &mut buf, &mut cells_buf)?;
            rev_out.write_all(&buf)?;
            cells_out.write_all(&cells_buf)?;
            n_rev += cell.len() as u64;
            n_cells += 1;
            cell.clear();
        }
        match next {
            Some(r) => cell.push(r),
            None => break,
        }
    }
    cells_buf.clear();
    store::write_rev_end(n_rev, &mut cells_buf)?;
    cells_out.write_all(&cells_buf)?;
    rev_out.flush()?;
    cells_out.flush()?;
    drop(merged);

    meta.docs = id as u64;
    meta.housenumbers = hn_count;
    meta.rev_points = n_rev;
    meta.rev_cells = n_cells;
    meta.hn_streets = n_hn_streets;
    meta.offline_zoom = store::OFFLINE_ZOOM;
    meta.parts = parts.count;
    meta.strings = strings.count;
    meta.data_timestamp = data_timestamp;
    meta.built = format!(
        "{}",
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
    );
    fs::write(opts.out.join("meta.json"), serde_json::to_vec_pretty(&meta)?)?;
    log(
        &start,
        &format!(
            "done: {id} documents, {hn_count} house numbers, {n_rev} reverse points, peak RSS {:.0} MB (own memory {} MB, mapped files {} MB)",
            peak_rss_mb(),
            PEAK_ANON_MB.load(Ordering::Relaxed),
            PEAK_FILE_MB.load(Ordering::Relaxed)
        ),
    );
    Ok(())
}

/// Turns one key group into documents: streets merged, house numbers attached.
fn finish_group(
    key: &str,
    recs: Vec<String>,
    hn_out: &mut BufWriter<File>,
    hn_count: &mut u64,
    strings: &mut Interner,
    hn_parts: &mut Interner,
    hn_streets: &mut (BufWriter<File>, u64),
    links: &mut Sorter,
    n_register_dupes: &mut u64,
) -> io::Result<Vec<DocTmp>> {
    let mut places: Vec<Place> = Vec::new();
    let mut hns: Vec<HnTmp> = Vec::new();
    let mut template: Option<Place> = None;
    // a deterministic order (the parser threads deliver in any order); the address records
    // come in the order of the dump, the first is the template
    let mut recs = recs;
    recs.sort_unstable();
    for r in recs {
        match r.as_bytes().first() {
            Some(b'P') => places.push(serde_json::from_str(&r[1..])?),
            Some(b'H') => hns.push(serde_json::from_str(&r[1..])?),
            Some(b'A') if template.is_none() => {
                template = Some(serde_json::from_str(&r[1 + AddrRank::PREFIX..])?)
            }
            _ => {}
        }
    }
    let flags_of = |p: &Place| {
        let mut f = 0;
        if is_street(p) {
            f |= store::F_STREET;
        }
        if p.value == "postcode" {
            f |= store::F_POSTCODE;
        }
        f
    };
    if !key.starts_with("s\x1f") {
        return Ok(places
            .into_iter()
            .map(|p| DocTmp {
                f: flags_of(&p),
                key: p.housenumber.is_some().then(|| key.to_string()),
                p,
                h: None,
                pts: Vec::new(),
                hs: None,
            })
            .collect());
    }
    // street ways → clusters of ways whose boxes (grown by ~300 m) touch
    let grow = 0.003;
    let boxes: Vec<[f64; 4]> = places
        .iter()
        .map(|p| match p.extent {
            Some([w, n, e, s]) => [w - grow, s - grow, e + grow, n + grow],
            None => [p.lon - grow, p.lat - grow, p.lon + grow, p.lat + grow],
        })
        .collect();
    let mut cluster: Vec<usize> = (0..places.len()).collect();
    fn root(c: &mut [usize], mut i: usize) -> usize {
        while c[i] != i {
            c[i] = c[c[i]];
            i = c[i];
        }
        i
    }
    let n = places.len();
    if n <= 3000 {
        for i in 0..n {
            for j in i + 1..n {
                let (a, b) = (&boxes[i], &boxes[j]);
                if a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3] {
                    let (ri, rj) = (root(&mut cluster, i), root(&mut cluster, j));
                    if ri != rj {
                        cluster[ri] = rj;
                    }
                }
            }
        }
    }
    let mut groups: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for i in 0..n {
        let r = root(&mut cluster, i);
        groups.entry(r).or_default().push(i);
    }
    let mut docs: Vec<DocTmp> = Vec::new();
    let mut gbox: Vec<[f64; 4]> = Vec::new();
    for members in groups.values() {
        let best =
            *members.iter().max_by(|a, b| places[**a].importance.total_cmp(&places[**b].importance)).unwrap();
        let mut p = places[best].clone();
        let mut bb = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
        // the ways of a street don't all carry the same name:xx tags: keep every one
        for &m in members {
            for (k, v) in &places[m].names {
                p.names.entry(k.clone()).or_insert_with(|| v.clone());
            }
        }
        for &m in members {
            let q = &places[m];
            let [w, nn, e, s] = q.extent.unwrap_or([q.lon, q.lat, q.lon, q.lat]);
            bb = [bb[0].min(w), bb[1].min(s), bb[2].max(e), bb[3].max(nn)];
        }
        if members.len() > 1 && bb[2] > bb[0] && bb[3] > bb[1] {
            p.extent = Some([bb[0], bb[3], bb[2], bb[1]]);
        }
        gbox.push(bb);
        let pts = members.iter().filter(|&&m| m != best).map(|&m| (places[m].lon, places[m].lat)).collect();
        docs.push(DocTmp { f: flags_of(&p), p, h: None, pts, key: None, hs: None });
    }
    // house numbers → nearest cluster within ~1.5 km, else a hidden street
    let dist = |b: &[f64; 4], lon: f64, lat: f64| {
        let dx = (lon - lon.clamp(b[0], b[2])) * (lat.to_radians().cos());
        let dy = lat - lat.clamp(b[1], b[3]);
        (dx * dx + dy * dy).sqrt() * 111.32
    };
    let mut assigned: Vec<Vec<HnTmp>> = vec![Vec::new(); docs.len()];
    let mut orphans: Vec<HnTmp> = Vec::new();
    for h in hns {
        let best = gbox
            .iter()
            .enumerate()
            .map(|(i, b)| (i, dist(b, h.lon, h.lat)))
            .min_by(|a, b| a.1.total_cmp(&b.1));
        match best {
            Some((i, d)) if d <= 1.5 => assigned[i].push(h),
            _ => orphans.push(h),
        }
    }
    if !orphans.is_empty() {
        // one hidden street per ~3 km cell of orphans
        let mut cells: BTreeMap<(i64, i64), Vec<HnTmp>> = BTreeMap::new();
        for h in orphans {
            cells.entry(((h.lon / 0.04).floor() as i64, (h.lat / 0.027).floor() as i64)).or_default().push(h);
        }
        for (_, list) in cells {
            let Some(mut p) = template.clone() else { continue };
            let Some(street) = p.parts[0].take() else { continue };
            p.names = street;
            p.osm = String::new();
            p.key = "highway".into();
            p.value = "residential".into();
            p.kind = "street".into();
            p.importance = 0.0;
            p.postcode = list.iter().find_map(|h| h.pc.clone());
            p.extra.clear();
            p.extent = None;
            let (sx, sy) = list.iter().fold((0.0, 0.0), |(x, y), h| (x + h.lon, y + h.lat));
            p.lon = sx / list.len() as f64;
            p.lat = sy / list.len() as f64;
            docs.push(DocTmp {
                p,
                h: None,
                f: store::F_STREET | store::F_HIDDEN,
                pts: Vec::new(),
                key: None,
                hs: None,
            });
            assigned.push(list);
        }
    }
    let mut buf = Vec::with_capacity(store::HN_SIZE);
    for (doc, list) in docs.iter_mut().zip(assigned) {
        if list.is_empty() {
            continue;
        }
        let first = *hn_count;
        let mut list = dedupe_register(list, n_register_dupes);
        list.sort_by(|a, b| text::norm_housenumber(&a.hn).cmp(&text::norm_housenumber(&b.hn)));
        if first >= 1 << 32 {
            return Err(io::Error::other("more than 2^32 house numbers"));
        }
        hn_streets.0.write_all(&(first as u32).to_le_bytes())?;
        hn_streets.0.write_all(&u32::MAX.to_le_bytes())?;
        doc.hs = Some(hn_streets.1);
        hn_streets.1 += 1;
        for h in &list {
            let mut hb = [0u8; 4];
            if h.hn.len() <= 4 {
                hb[..h.hn.len()].copy_from_slice(h.hn.as_bytes());
            } else {
                hb[0] = 0xFF;
                hb[1..4].copy_from_slice(&string_id(strings, &h.hn)?.to_le_bytes()[..3]);
            }
            let pc = match &h.pc {
                Some(pc) => string_id(strings, pc)?,
                None => u32::MAX,
            };
            if *hn_count >= store::REV_HN as u64 {
                return Err(io::Error::other(
                    "more than 2^31 house numbers: the reverse grid can't address them",
                ));
            }
            // the house number of a named place: patched to point to its document after step 3
            if let Some(pk) = &h.pk {
                links.push(pk.clone(), hn_count.to_string())?;
            }
            let parts_id = match &h.ld {
                Some(ld) => hn_parts.intern(&serde_json::to_string(ld)?)? + 1,
                None => 0,
            };
            let rec = HnRec {
                lon: store::enc_coord(h.lon),
                lat: store::enc_coord(h.lat),
                osm: if h.pk.is_some() { store::HN_DOC_UNLINKED } else { store::enc_osm(&h.o) },
                hn: hb,
                postcode: pc,
                parts: parts_id,
            };
            buf.clear();
            rec.write(&mut buf)?;
            hn_out.write_all(&buf)?;
            *hn_count += 1;
        }
        doc.h = Some((first, list.len() as u32));
        doc.f |= store::F_HAS_HN;
    }
    Ok(docs)
}

/// A house number from an address register (`geocoder conflate`): no OSM object of its own.
fn is_register(h: &HnTmp) -> bool {
    h.o.is_empty() && h.pk.is_none()
}

/// Drops the register house numbers of one street that OSM has too (the same number within
/// 1.5 km: OSM wins), and repeated register numbers within 50 m. `conflate` already skipped
/// what the index it read had; this catches what a newer dump added since.
fn dedupe_register(list: Vec<HnTmp>, dropped: &mut u64) -> Vec<HnTmp> {
    if !list.iter().any(is_register) {
        return list;
    }
    let near = |a: &HnTmp, b: &HnTmp, km: f64| crate::search::dist_km(a.lon, a.lat, b.lon, b.lat) <= km;
    let mut by_number: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, h) in list.iter().enumerate() {
        by_number.entry(text::norm_housenumber(&h.hn)).or_default().push(i);
    }
    let mut keep = vec![true; list.len()];
    for idx in by_number.values().filter(|v| v.len() > 1) {
        for (k, &i) in idx.iter().enumerate() {
            if !is_register(&list[i]) {
                continue;
            }
            let osm = idx.iter().any(|&j| !is_register(&list[j]) && near(&list[i], &list[j], 1.5));
            let earlier =
                idx[..k].iter().any(|&j| keep[j] && is_register(&list[j]) && near(&list[i], &list[j], 0.05));
            if osm || earlier {
                keep[i] = false;
                *dropped += 1;
            }
        }
    }
    list.into_iter().zip(keep).filter_map(|(h, k)| k.then_some(h)).collect()
}

/// A strings id that fits a house number record.
fn string_id(strings: &mut Interner, s: &str) -> io::Result<u32> {
    let id = strings.intern(s)?;
    if id > store::HN_MAX_ID {
        return Err(io::Error::other("more than 2^24 postcodes and long house numbers"));
    }
    Ok(id)
}

/// Records sampled from info.bin to train its dictionary, its size and the compression level
/// (measured on DE + NL + BE + LU: level 19 is ~10 % smaller than 3; a larger dictionary
/// gains little).
const INFO_SAMPLES: u64 = 100_000;
const INFO_DICT_SIZE: usize = 112_640;
const INFO_LEVEL: i32 = 19;

/// Writes info.bin: the records of `raw` (a zstd stream of them in docs.bin's order) each
/// compressed on its own with a dictionary trained on `samples` (none for a tiny index), without
/// the frame's magic number; docs.bin's offsets and lengths are rewritten. Returns the raw and
/// compressed sizes.
fn compress_info(
    out: &Path,
    raw: &Path,
    samples: &[Vec<u8>],
    threads: usize,
    n_docs: u64,
) -> io::Result<(u64, u64)> {
    use zstd::zstd_safe::{CCtx, CDict, CParameter};
    let dict =
        if samples.len() >= 100 { zstd::dict::from_samples(samples, INFO_DICT_SIZE).ok() } else { None };
    let dict = dict.unwrap_or_default();
    fs::write(out.join("info.dict"), &dict)?;
    let cdict = (!dict.is_empty()).then(|| CDict::create(&dict, INFO_LEVEL));
    let docs = OpenOptions::new().read(true).write(true).open(out.join("docs.bin"))?;
    let mut raw = zstd::stream::read::Decoder::new(File::open(raw)?)?;
    let mut info_out = BufWriter::with_capacity(1 << 20, File::create(out.join("info.bin"))?);
    let (mut raw_len, mut off) = (0u64, 0u64);
    let threads = threads.clamp(1, 16);
    let zerr = |c: usize| io::Error::other(format!("zstd: {}", zstd::zstd_safe::get_error_name(c)));
    let mut first = 0u64;
    let mut buf = Vec::new();
    let mut data = Vec::new();
    while first < n_docs {
        let n = (n_docs - first).min(1 << 16) as usize;
        buf.resize(n * store::DOC_SIZE, 0);
        docs.read_exact_at(&mut buf, first * store::DOC_SIZE as u64)?;
        let mut recs: Vec<DocRec> = buf.chunks(store::DOC_SIZE).map(DocRec::read).collect();
        let start = recs[0].info_off;
        let end = recs[n - 1].info_off + recs[n - 1].info_len as u64;
        if start != raw_len {
            return Err(io::Error::other("docs.bin's records are not in info order"));
        }
        data.resize((end - start) as usize, 0);
        io::Read::read_exact(&mut raw, &mut data)?;
        raw_len += end - start;
        let (data, cdict) = (&data, &cdict);
        let packed: Vec<Vec<u8>> = thread::scope(|scope| {
            let jobs: Vec<_> = recs
                .chunks(n.div_ceil(threads))
                .map(|chunk| {
                    scope.spawn(move || -> io::Result<Vec<Vec<u8>>> {
                        let mut c = CCtx::create();
                        for p in [
                            CParameter::ChecksumFlag(false),
                            CParameter::DictIdFlag(false),
                            CParameter::ContentSizeFlag(true),
                            CParameter::CompressionLevel(INFO_LEVEL),
                        ] {
                            c.set_parameter(p).map_err(zerr)?;
                        }
                        if let Some(d) = cdict {
                            c.ref_cdict(d).map_err(zerr)?;
                        }
                        let mut dst = Vec::new();
                        chunk
                            .iter()
                            .map(|r| {
                                let at = (r.info_off - start) as usize;
                                let src = &data[at..at + r.info_len as usize];
                                dst.clear();
                                dst.reserve(zstd::zstd_safe::compress_bound(src.len()));
                                c.compress2(&mut dst, src).map_err(zerr)?;
                                if dst.get(..4) != Some(&crate::engine::ZSTD_MAGIC[..]) {
                                    return Err(io::Error::other("zstd frame without magic number"));
                                }
                                Ok(dst[4..].to_vec())
                            })
                            .collect()
                    })
                })
                .collect();
            jobs.into_iter()
                .map(|j| j.join().map_err(|_| io::Error::other("compression thread panicked"))?)
                .collect::<io::Result<Vec<_>>>()
                .map(|v| v.into_iter().flatten().collect())
        })?;
        buf.clear();
        for (r, z) in recs.iter_mut().zip(&packed) {
            info_out.write_all(z)?;
            r.info_off = off;
            r.info_len = z.len() as u32;
            off += z.len() as u64;
            r.write(&mut buf);
        }
        docs.write_all_at(&buf, first * store::DOC_SIZE as u64)?;
        first += n as u64;
    }
    info_out.flush()?;
    Ok((raw_len, off))
}

/// Packs the fixed-size house number records of `tmp` into hn.bin and hnblocks.bin; returns
/// hn.bin's size.
fn pack_hn(tmp: &Path, out: &Path, n: u64) -> io::Result<u64> {
    let mut input = io::BufReader::with_capacity(1 << 20, File::open(tmp)?);
    let mut hn_out = BufWriter::with_capacity(1 << 20, File::create(out.join("hn.bin"))?);
    let mut blocks_out = BufWriter::with_capacity(1 << 20, File::create(out.join("hnblocks.bin"))?);
    let mut rec = [0u8; store::HN_SIZE];
    let mut block: Vec<HnRec> = Vec::with_capacity(store::HN_BLOCK);
    let mut buf = Vec::new();
    let mut off = 0u64;
    for i in 0..n {
        io::Read::read_exact(&mut input, &mut rec)?;
        block.push(HnRec::read(&rec));
        if block.len() == store::HN_BLOCK || i + 1 == n {
            buf.clear();
            store::pack_hn_block(&block, &mut buf)?;
            blocks_out.write_all(&off.to_le_bytes())?;
            hn_out.write_all(&buf)?;
            off += buf.len() as u64;
            block.clear();
        }
    }
    blocks_out.write_all(&off.to_le_bytes())?;
    hn_out.flush()?;
    blocks_out.flush()?;
    Ok(off)
}

/// What the rescoring compares query words with, besides names and the postcode (added when
/// read: Info.t): address parts in all languages, the country. Sorted, without duplicates.
fn address_terms(p: &Place, countries: &BTreeMap<String, Names>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for names in p.parts[1..].iter().flatten() {
        out.extend(names.values().map(|v| text::norm_phrase(v)));
    }
    if let Some(c) = countries.get(&p.country) {
        out.extend(c.values().map(|v| text::norm_phrase(v)));
    }
    out.push(p.country.clone());
    out.retain(|s| !s.is_empty());
    out.sort();
    out.dedup();
    out
}

fn add_words(s: &str, full: &mut Vec<String>, pre: &mut Vec<String>) {
    for w in text::words(s) {
        text::prefixes(&w, pre);
        full.push(w);
    }
}

fn index_doc(
    f: &Fields,
    p: &Place,
    flags: u8,
    id: u32,
    countries: &BTreeMap<String, Names>,
    brands: &BrandClasses,
) -> TantivyDocument {
    let (mut nf, mut n) = (Vec::new(), Vec::new());
    for v in p.names.values() {
        add_words(v, &mut nf, &mut n);
    }
    let (mut cf, mut c) = (Vec::new(), Vec::new());
    let first_part = if flags & store::F_STREET != 0 { 1 } else { 0 };
    for names in p.parts[first_part..].iter().flatten() {
        for v in names.values() {
            add_words(v, &mut cf, &mut c);
        }
    }
    for v in &p.context {
        add_words(v, &mut cf, &mut c);
    }
    if let Some(pc) = &p.postcode {
        add_words(pc, &mut cf, &mut c);
        let joined = text::norm_postcode(pc);
        text::prefixes(&joined, &mut c);
        cf.push(joined);
    }
    if let Some(cn) = countries.get(&p.country) {
        for v in cn.values() {
            add_words(v, &mut cf, &mut c);
        }
    }
    if !p.country.is_empty() {
        text::prefixes(&p.country, &mut c);
        cf.push(p.country.clone());
    }
    for v in [&mut n, &mut nf, &mut c, &mut cf] {
        v.sort();
        v.dedup();
    }
    let clean = |s: &str| s.replace(char::is_whitespace, "_");
    let mut tags = vec![
        format!("k:{}", clean(&p.key)),
        format!("v:{}", clean(&p.value)),
        format!("kv:{}={}", clean(&p.key), clean(&p.value)),
        format!("type:{}", p.kind),
    ];
    if flags & store::F_STREET != 0 {
        tags.push("street".into());
    }
    if flags & store::F_HIDDEN != 0 {
        tags.push("hidden".into());
    }
    if flags & store::F_HAS_HN != 0 {
        tags.push("hn".into());
    }
    if flags & store::F_POSTCODE != 0 {
        tags.push("postcode".into());
    }
    if !p.country.is_empty() {
        tags.push(format!("cc:{}", p.country));
    }
    tags.extend(brand::terms(p, brands));
    let mut cells = Vec::new();
    for z in store::CELL_LEVELS {
        let (x, y) = store::tile(p.lon, p.lat, z);
        cells.push(store::cell_term(z, x, y));
    }
    let mut doc = TantivyDocument::default();
    doc.add_text(f.n, n.join(" "));
    doc.add_text(f.nf, nf.join(" "));
    doc.add_text(f.c, c.join(" "));
    doc.add_text(f.cf, cf.join(" "));
    doc.add_text(f.t, tags.join(" "));
    doc.add_text(f.g, cells.join(" "));
    doc.add_u64(f.id, id as u64);
    doc
}

/// Variable-length strings, each stored once while the lookups have room (`cap` strings;
/// beyond it, a new string is stored again each time it comes, under a new id).
pub struct Interner {
    data: BufWriter<File>,
    idx: BufWriter<File>,
    off: u64,
    map: HashMap<String, u32>,
    /// strings kept in `map` for looking up
    cap: usize,
    pub count: u64,
    /// strings stored after the lookups were full: each may repeat an earlier one
    pub unchecked: u64,
}

impl Interner {
    fn create(dir: &Path, name: &str, cap: usize) -> io::Result<Interner> {
        let mut idx = BufWriter::new(File::create(dir.join(format!("{name}.idx")))?);
        idx.write_all(&0u64.to_le_bytes())?;
        Ok(Interner {
            data: BufWriter::new(File::create(dir.join(format!("{name}.bin")))?),
            idx,
            off: 0,
            map: HashMap::new(),
            cap,
            count: 0,
            unchecked: 0,
        })
    }

    fn intern(&mut self, s: &str) -> io::Result<u32> {
        if let Some(&i) = self.map.get(s) {
            return Ok(i);
        }
        let i = self.count as u32;
        self.data.write_all(s.as_bytes())?;
        self.off += s.len() as u64;
        self.idx.write_all(&self.off.to_le_bytes())?;
        self.count += 1;
        if self.map.len() < self.cap {
            self.map.insert(s.to_string(), i);
        } else {
            self.unchecked += 1;
        }
        Ok(i)
    }

    fn finish(&mut self) -> io::Result<()> {
        self.data.flush()?;
        self.idx.flush()?;
        self.map = HashMap::new();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_interner_without_a_cap_gives_a_string_one_id() {
        let dir = std::env::temp_dir().join(format!("owm-interner-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // room to look up 3 strings: the fourth and fifth get a new id each time they come
        let mut capped = Interner::create(&dir, "capped", 3).unwrap();
        let mut all = Interner::create(&dir, "all", usize::MAX).unwrap();
        for round in 0..3u32 {
            for i in 0..5u32 {
                let s = format!("postcode {i}");
                assert_eq!(all.intern(&s).unwrap(), i);
                let id = capped.intern(&s).unwrap();
                assert_eq!(id, if i < 3 || round == 0 { i } else { 3 + 2 * round + (i - 3) });
            }
        }
        assert_eq!(all.count, 5);
        assert_eq!(capped.count, 9);
        // the six stored past the three lookups: two new ones and their four repeats
        assert_eq!((all.unchecked, capped.unchecked), (0, 6));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
