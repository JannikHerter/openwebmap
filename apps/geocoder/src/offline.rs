//! The search index of an offline region for the Android app (ADR 0014): the documents of the
//! built index whose point lies in a box, written as one SQLite file. The app searches it with
//! a port of search.rs (apps/android/…/core/offline/search), so it holds what that port reads:
//!
//! - `meta`   format, languages, country names, how its countries write addresses (their rows
//!            of countries.json), the key=value table, counts
//! - `rec`    fixed 16-byte records per document (lon, lat, importance, kv, kind, flags), zlib-
//!            compressed chunks of `REC_CHUNK` documents: the phone keeps them in memory for the
//!            pre-selection, like the server's docs.bin
//! - `doc`    the documents' details (names, street, address parts, postcode, extra tags …) as
//!            JSON lines, `DOC_BLOCK` documents per zlib-compressed row
//! - `part`, `pc`  address parts (names per language) and house numbers' postcodes
//! - `hn`     the house numbers of the streets of `DOC_BLOCK` documents per zlib-compressed
//!            row, each street's as in the server's hn.bin (sorted by normalized number)
//! - `nw`     name words → their documents (and how many); a word's id is its rank in `nw`'s
//!            order; `wl` lists the words by id (for typos)
//! - `npx`    name prefixes of 1–3 characters → documents
//! - `cw`     address words (street, address parts, postcode, country) → documents
//! - `cpx`    address prefixes of 1–3 characters → documents
//! - `rev`    documents and streets with house numbers per z16 cell (reverse geocoding)
//! - `tri`    three-character chunks of the name words → word ids (typos at any position)
//!
//! Document ids are the server's renumbered: still in importance order. Posting lists are
//! ascending ids, delta-encoded as varints after a byte 0, or 1 when zlib-compressed (see
//! `encode_postings`), split into rows of `POSTING_CHUNK` ids (Android reads a row through a
//! window of 2 MB).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::{self, Write};
use std::path::Path;

use flate2::Compression;
use flate2::write::ZlibEncoder;
use rusqlite::{Connection, params};
use serde::Serialize;
use tantivy::schema::IndexRecordOption;
use tantivy::{DocSet, TERMINATED, Term};

use crate::countries;
use crate::dump::Names;
use crate::engine::Engine;
use crate::store::{self, Info};
use crate::text;

/// Version of the file's layout. The app reads the formats it knows; `regions.json` names it.
/// 2: house numbers with their own OSM object (`HN_OSM`) and `HN_NAMED`.
pub const FORMAT: u32 = 2;
pub const REC_SIZE: usize = 16;
pub const REC_CHUNK: usize = 65_536;
pub const DOC_BLOCK: usize = 64;
pub const WORD_BLOCK: usize = 256;
pub const POSTING_CHUNK: usize = 65_536;
/// Posting lists longer than this many bytes are stored compressed.
pub const POSTING_ZLIB_FROM: usize = 256;

pub struct Options {
    /// west, south, east, north
    pub bbox: [f64; 4],
    pub region: String,
}

/// A document's details as the app reads them (store::Info without what the app rebuilds:
/// the rescoring terms come from the address parts; key and value from the kv table).
#[derive(Serialize)]
struct Doc {
    #[serde(skip_serializing_if = "String::is_empty")]
    o: String,
    #[serde(skip_serializing_if = "Names::is_empty")]
    n: Names,
    #[serde(skip_serializing_if = "Option::is_none")]
    hn: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    s: Option<Names>,
    /// part ids (this file's) of locality, district, city, county, state; 0 = none
    a: [u32; 5],
    /// the towns its address names besides these parts, folded: a village's municipality (`around`)
    #[serde(skip_serializing_if = "Vec::is_empty")]
    m: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pc: Option<String>,
    cc: String,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    x: BTreeMap<String, String>,
    /// extent [min lon, max lat, max lon, min lat], 1e-6 degrees
    #[serde(skip_serializing_if = "Option::is_none")]
    e: Option<[i32; 4]>,
    /// how many house numbers the street has (in `hn`)
    #[serde(skip_serializing_if = "is_zero")]
    h: u32,
    /// centroids of the other ways merged into this street, 1e-6 degrees
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pts: Vec<[i32; 2]>,
}

fn sql(e: rusqlite::Error) -> io::Error {
    io::Error::other(e)
}

fn is_zero(v: &u32) -> bool {
    *v == 0
}

fn micro(v: f64) -> i32 {
    (v * 1e6).round() as i32
}

/// Names without the languages that only repeat the default name (the app falls back to it).
fn compact_names(n: &Names) -> Names {
    let default = n.get("default");
    n.iter()
        .filter(|(k, v)| k.as_str() == "default" || Some(*v) != default)
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

pub fn put_varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push((v as u8) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn zigzag(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}

/// Ascending ids as deltas.
fn varint_postings(ids: &[u32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(ids.len() * 2);
    let mut prev = 0u32;
    for (i, &id) in ids.iter().enumerate() {
        put_varint(&mut out, if i == 0 { id as u64 } else { (id - prev) as u64 });
        prev = id;
    }
    out
}

/// A posting list: a byte 0 and the varints, or 1 and the varints zlib-compressed (long lists:
/// the dense ones of common words are mostly runs of small gaps).
pub fn encode_postings(ids: &[u32]) -> Vec<u8> {
    let raw = varint_postings(ids);
    if raw.len() > POSTING_ZLIB_FROM {
        if let Ok(z) = zlib(&raw) {
            if z.len() < raw.len() {
                let mut out = Vec::with_capacity(z.len() + 1);
                out.push(1);
                out.extend(z);
                return out;
            }
        }
    }
    let mut out = Vec::with_capacity(raw.len() + 1);
    out.push(0);
    out.extend(raw);
    out
}

fn zlib(bytes: &[u8]) -> io::Result<Vec<u8>> {
    let mut z = ZlibEncoder::new(Vec::with_capacity(bytes.len() / 3), Compression::best());
    z.write_all(bytes)?;
    z.finish()
}

/// Interned strings with 1-based ids (0 = none).
#[derive(Default)]
struct Interner {
    ids: HashMap<String, u32>,
    list: Vec<String>,
}

impl Interner {
    fn id(&mut self, s: String) -> u32 {
        if let Some(&id) = self.ids.get(&s) {
            return id;
        }
        self.list.push(s.clone());
        let id = self.list.len() as u32;
        self.ids.insert(s, id);
        id
    }
}

/// Postings in memory: word → ascending document ids (documents arrive in id order).
#[derive(Default)]
struct Postings(HashMap<String, Vec<u32>>);

impl Postings {
    fn add(&mut self, word: &str, id: u32) {
        let v = self.0.entry(word.to_string()).or_default();
        if v.last() != Some(&id) {
            v.push(id);
        }
    }

    /// Sorted by word (byte order, as SQLite compares TEXT).
    fn sorted(self) -> Vec<(String, Vec<u32>)> {
        let mut v: Vec<(String, Vec<u32>)> = self.0.into_iter().collect();
        v.sort_by(|a, b| a.0.cmp(&b.0));
        v
    }
}

/// The first `n` characters of a word; None if it is shorter.
fn first_chars(w: &str, n: usize) -> Option<&str> {
    match w.char_indices().nth(n) {
        Some((i, _)) => Some(&w[..i]),
        None => (w.chars().count() == n).then_some(w),
    }
}

/// The three-character chunks of a word, padded with \u{1} at both ends ("munchen":
/// "\u{1}mu", "mun" … "en\u{1}"), as the app splits a typed word.
pub fn trigrams(w: &str) -> Vec<String> {
    let chars: Vec<char> = std::iter::once('\u{1}').chain(w.chars()).chain(std::iter::once('\u{1}')).collect();
    let mut out: Vec<String> = chars.windows(3).map(|c| c.iter().collect()).collect();
    out.sort();
    out.dedup();
    out
}

/// One house number of a street.
struct HnRow {
    text: String,
    /// 1e-7 degrees (the server's)
    lon: i32,
    lat: i32,
    pc: u32,
    place: u32,
    loc: u32,
    dist: u32,
    /// its own OSM object (`osm_key`: id * 4 + type, 1 N, 2 W, 3 R), 0: none
    osm: u64,
    /// a named place's number whose place is not in the region (`osm` is the place's), or a
    /// house's second address: no answer to a reverse lookup (the server's reverse index has
    /// neither)
    named: bool,
}

const HN_PC: u8 = 1;
pub(crate) const HN_PLACE: u8 = 2;
const HN_PARTS: u8 = 4;
const HN_OSM: u8 = 8;
pub(crate) const HN_NAMED: u8 = 16;

/// A house number's own OSM object as one number for the file: id * 4 + type (1 N, 2 W, 3 R).
fn osm_key(osm: u64) -> u64 {
    match store::dec_osm(osm) {
        Some((_, id)) => id * 4 + (osm >> 62),
        None => 0,
    }
}

/// A street's house numbers: count, then per number its text, its position (zigzag deltas in
/// 1e-6 degrees from the previous one, the first from the street's point), a flags byte and
/// what the flags say is there: a postcode other than the previous number's (`HN_PC`: pc id,
/// 0 = none), the named place it is (`HN_PLACE`: document id), its own locality and district
/// other than the previous number's (`HN_PARTS`: two part ids, 0 = none), its own OSM object
/// (`HN_OSM`: zigzag delta of its `osm_key` from the previous number's with one, the first from 0),
/// and `HN_NAMED` (no data) for a named place's number whose place is outside the region, and
/// for a house's second address.
fn encode_hns(b: &mut Vec<u8>, street_lon: i32, street_lat: i32, rows: &[HnRow]) {
    put_varint(b, rows.len() as u64);
    let six = |v: i32| (v as f64 / 10.0).round() as i64;
    let (mut plon, mut plat) = (six(street_lon), six(street_lat));
    let (mut ppc, mut ploc, mut pdist) = (0u32, 0u32, 0u32);
    let mut posm = 0u64;
    for r in rows {
        put_varint(b, r.text.len() as u64);
        b.extend_from_slice(r.text.as_bytes());
        let (lon, lat) = (six(r.lon), six(r.lat));
        put_varint(b, zigzag(lon - plon));
        put_varint(b, zigzag(lat - plat));
        (plon, plat) = (lon, lat);
        let mut flags = 0u8;
        if r.pc != ppc {
            flags |= HN_PC;
        }
        if r.place != 0 {
            flags |= HN_PLACE;
        }
        if (r.loc, r.dist) != (ploc, pdist) {
            flags |= HN_PARTS;
        }
        if r.osm != 0 {
            flags |= HN_OSM;
        }
        if r.named {
            flags |= HN_NAMED;
        }
        b.push(flags);
        if flags & HN_PC != 0 {
            put_varint(b, r.pc as u64);
        }
        if flags & HN_PLACE != 0 {
            put_varint(b, (r.place - 1) as u64);
        }
        if flags & HN_PARTS != 0 {
            put_varint(b, r.loc as u64);
            put_varint(b, r.dist as u64);
        }
        if flags & HN_OSM != 0 {
            put_varint(b, zigzag(r.osm as i64 - posm as i64));
            posm = r.osm;
        }
        (ppc, ploc, pdist) = (r.pc, r.loc, r.dist);
    }
}

const SCHEMA: &str = "
CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE rec(i INTEGER PRIMARY KEY, z BLOB NOT NULL);
CREATE TABLE doc(b INTEGER PRIMARY KEY, z BLOB NOT NULL);
CREATE TABLE part(id INTEGER PRIMARY KEY, j TEXT NOT NULL);
CREATE TABLE pc(id INTEGER PRIMARY KEY, s TEXT NOT NULL);
CREATE TABLE hn(b INTEGER PRIMARY KEY, z BLOB NOT NULL);
CREATE TABLE nw(w TEXT NOT NULL, k INTEGER NOT NULL, n INTEGER NOT NULL, p BLOB NOT NULL, PRIMARY KEY(w, k)) WITHOUT ROWID;
CREATE TABLE wl(b INTEGER PRIMARY KEY, z BLOB NOT NULL);
CREATE TABLE npx(w TEXT NOT NULL, k INTEGER NOT NULL, n INTEGER NOT NULL, p BLOB NOT NULL, PRIMARY KEY(w, k)) WITHOUT ROWID;
CREATE TABLE cw(w TEXT NOT NULL, k INTEGER NOT NULL, n INTEGER NOT NULL, p BLOB NOT NULL, PRIMARY KEY(w, k)) WITHOUT ROWID;
CREATE TABLE cpx(w TEXT NOT NULL, k INTEGER NOT NULL, n INTEGER NOT NULL, p BLOB NOT NULL, PRIMARY KEY(w, k)) WITHOUT ROWID;
CREATE TABLE rev(c INTEGER PRIMARY KEY, d BLOB NOT NULL, s BLOB NOT NULL);
CREATE TABLE tri(t TEXT PRIMARY KEY, p BLOB NOT NULL) WITHOUT ROWID;
";

/// Words with their postings into `table(w, k, n, p)`: `n` is the word's number of documents,
/// `k` the row of its list.
fn write_postings(db: &Connection, table: &str, words: &[(String, Vec<u32>)]) -> io::Result<()> {
    let mut st = db.prepare(&format!("INSERT INTO {table}(w, k, n, p) VALUES (?1, ?2, ?3, ?4)")).map_err(sql)?;
    for (w, all) in words {
        for (k, chunk) in all.chunks(POSTING_CHUNK).enumerate() {
            st.execute(params![w, k as i64, all.len() as i64, encode_postings(chunk)]).map_err(sql)?;
        }
    }
    Ok(())
}

/// An address part's names, read once per part.
fn part_names<'a>(e: &Engine, id: u32, cache: &'a mut HashMap<u32, Option<Names>>) -> Option<&'a Names> {
    if id == 0 {
        return None;
    }
    cache.entry(id).or_insert_with(|| e.part(id)).as_ref()
}

/// The towns that an address names besides its parts: what its terms (`build.rs` address_terms) have more than the
/// app makes itself from the parts, the postcode and the country. A municipality called like its county is there twice,
/// so it stays.
fn around(e: &Engine, info: &Info, cache: &mut HashMap<u32, Option<Names>>) -> Vec<String> {
    let mut own: HashSet<String> = HashSet::from([info.cc.to_lowercase()]);
    for id in info.a {
        own.extend(part_names(e, id, cache).into_iter().flat_map(|n| n.values()).map(|v| text::norm_phrase(v)));
    }
    let country = e.meta.countries.get(&info.cc.to_lowercase()).into_iter().flat_map(|n| n.values());
    own.extend(country.map(|v| text::norm_phrase(v)));
    own.extend(info.pc.iter().flat_map(|pc| [text::norm_phrase(pc), text::norm_postcode(pc)]));
    info.r.iter().filter(|t| !own.remove(*t)).cloned().collect()
}

/// All documents that might be in a region, in server id order. A street can be in several
/// cells. Its other house cells have their own terms so a cut also finds streets across the
/// border. The exact point and house checks below still decide membership.
fn candidates(e: &Engine, [west, south, east, north]: [f64; 4]) -> io::Result<Option<Vec<u32>>> {
    let z = store::OFFLINE_ZOOM;
    if e.meta.offline_zoom != z {
        return Ok(None); // earlier indexes need the full scan
    }
    // The text index uses the unrounded centre, docs.bin rounds to 1e-7 degrees. A point
    // that rounds onto a box edge can be in the next cell.
    let pad = 1.0 / store::COORD_SCALE;
    let (x0, y0) = store::tile(west - pad, north + pad, z);
    let (x1, y1) = store::tile(east + pad, south - pad, z);
    if x0 > x1 || y0 > y1 || (x1 - x0 + 1) * (y1 - y0 + 1) > 65_536 {
        return Ok(None); // for a continental box just scan, avoid millions of dictionary lookups
    }
    let mut ids = Vec::new();
    for seg in e.searcher().segment_readers() {
        let inv = seg.inverted_index(e.fields.g).map_err(io::Error::other)?;
        let rank = seg.fast_fields().u64("id").map_err(io::Error::other)?;
        for x in x0..=x1 {
            for y in y0..=y1 {
                for key in [store::cell_term(z, x, y), store::house_cell_term(x, y)] {
                    let term = Term::from_field_text(e.fields.g, &key);
                    let Some(mut docs) = inv.read_postings(&term, IndexRecordOption::Basic)? else { continue };
                    while docs.doc() != TERMINATED {
                        let id = rank.first(docs.doc()).filter(|&id| id < e.meta.docs)
                            .ok_or_else(|| io::Error::other("invalid document id in location grid"))?;
                        ids.push(id as u32);
                        docs.advance();
                    }
                }
            }
        }
    }
    ids.sort_unstable();
    ids.dedup();
    Ok(Some(ids))
}

/// Writes the region search index of the documents in `opts.bbox` to `out` (replaced).
pub fn write(e: &Engine, out: &Path, opts: &Options) -> io::Result<Stats> {
    let [west, south, east, north] = opts.bbox;
    let inside = |d: &store::DocRec| {
        let (lon, lat) = (store::dec_coord(d.lon), store::dec_coord(d.lat));
        lon >= west && lon <= east && lat >= south && lat <= north
    };
    // a street whose point is outside the box but some of its house numbers inside is in the
    // region too: an address in the box is found in it (wherever the street's point is: a long
    // road's can be tens of kilometres away). Of a street only what is in the box is in the
    // region, as the map and the routes end there: its numbers there, its points there, its
    // extent cut to the box. Its own point outside: the first of its points in the box, else
    // one of its numbers there (then no point of the street for reverse lookups, which find
    // its numbers instead: the number, not the bare street, is the address there)
    let number_inside = |h: &store::Hn| {
        let (lon, lat) = (store::dec_coord(h.lon), store::dec_coord(h.lat));
        lon >= west && lon <= east && lat >= south && lat <= north
    };
    let numbers_inside = |d: &store::DocRec| {
        let Some((first, count)) = e.info(d).and_then(|i| i.h) else { return false };
        (first..first + count as u64).any(|i| e.hn(i).is_some_and(|h| number_inside(&h)))
    };
    // The position in this sorted list is the new id. Keep one id per regional document,
    // instead of a lookup table as large as the entire server index.
    let selected = |id| {
        e.doc(id).is_some_and(|d| inside(&d) || (d.flags & store::F_HAS_HN != 0 && numbers_inside(&d)))
    };
    let ids = match candidates(e, opts.bbox)? {
        Some(mut ids) => {
            ids.retain(|&id| selected(id));
            ids
        }
        None => (0..e.n_docs).filter(|&id| selected(id)).collect(),
    };
    let n = ids.len() as u32;
    if n == 0 {
        return Err(io::Error::other(format!("no documents in {:?}", opts.bbox)));
    }
    let _ = std::fs::remove_file(out);
    let mut db = Connection::open(out).map_err(sql)?;
    db.execute_batch("PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA page_size=65536;").map_err(sql)?;
    db.execute_batch(SCHEMA).map_err(sql)?;
    let tx = db.transaction().map_err(sql)?;

    let mut kv = Interner::default();
    let mut parts = Interner::default();
    let mut pcs = Interner::default();
    let part_of = |names: Option<Names>, parts: &mut Interner| -> io::Result<u32> {
        match names {
            Some(n) if !n.is_empty() => Ok(parts.id(serde_json::to_string(&compact_names(&n))?)),
            _ => Ok(0),
        }
    };
    let mut names = Postings::default();
    let mut prefixes = Postings::default();
    let mut ctx = Postings::default();
    let mut ctx_prefixes = Postings::default();
    let mut part_cache: HashMap<u32, Option<Names>> = HashMap::new();
    let mut around_cache: HashMap<(u32, [u32; 5]), Vec<String>> = HashMap::new();
    let mut ccs: BTreeSet<String> = BTreeSet::new();
    let mut rev_docs: BTreeMap<u32, Vec<u32>> = BTreeMap::new();
    let mut rev_streets: BTreeMap<u32, BTreeSet<u32>> = BTreeMap::new();
    let mut rec_buf: Vec<u8> = Vec::with_capacity(REC_CHUNK * REC_SIZE);
    let mut block: Vec<Doc> = Vec::with_capacity(DOC_BLOCK);
    // house numbers of the block's streets: (index in the block, encoded numbers)
    let mut hn_block: Vec<u8> = Vec::new();
    let mut hn_streets = 0u64;
    let mut stats = Stats { docs: n as u64, ..Default::default() };
    {
        let mut rec_stmt = tx.prepare("INSERT INTO rec(i, z) VALUES (?1, ?2)").map_err(sql)?;
        let mut doc_stmt = tx.prepare("INSERT INTO doc(b, z) VALUES (?1, ?2)").map_err(sql)?;
        let mut hn_stmt = tx.prepare("INSERT INTO hn(b, z) VALUES (?1, ?2)").map_err(sql)?;
        let mut flush = |block: &mut Vec<Doc>, hn_block: &mut Vec<u8>, hn_streets: &mut u64, b: u32, stats: &mut Stats| -> io::Result<()> {
            // one JSON object per line: the app parses only the document it needs
            let mut json = Vec::new();
            for d in block.iter() {
                serde_json::to_writer(&mut json, d)?;
                json.push(b'\n');
            }
            stats.doc_json += json.len() as u64;
            let z = zlib(&json)?;
            stats.doc_bytes += z.len() as u64;
            doc_stmt.execute(params![b, z]).map_err(sql)?;
            block.clear();
            if *hn_streets > 0 {
                let mut row = Vec::with_capacity(hn_block.len() + 4);
                put_varint(&mut row, *hn_streets);
                row.extend_from_slice(hn_block);
                let z = zlib(&row)?;
                stats.hn_bytes += z.len() as u64;
                hn_stmt.execute(params![b, z]).map_err(sql)?;
            }
            hn_block.clear();
            *hn_streets = 0;
            Ok(())
        };
        for (id, &old) in ids.iter().enumerate() {
            let id = id as u32;
            let d = e.doc(old).ok_or_else(|| io::Error::other("document vanished"))?;
            let info: Info = e.info(&d).ok_or_else(|| io::Error::other(format!("document {old} has no details")))?;
            // its point and points in the box (see above), and whether it has numbers there
            let in_box = |lon: f64, lat: f64| lon >= west && lon <= east && lat >= south && lat <= north;
            let first_inside = info
                .h
                .and_then(|(first, count)| (first..first + count as u64).filter_map(|i| e.hn(i)).find(|h| number_inside(h)));
            let (plon, plat) = if inside(&d) { (d.lon, d.lat) } else { first_inside.map_or((d.lon, d.lat), |h| (h.lon, h.lat)) };
            let flags = if first_inside.is_none() { d.flags & !store::F_HAS_HN } else { d.flags };
            let pts: Vec<[f32; 2]> = info.pts.iter().copied().filter(|p| in_box(p[0] as f64, p[1] as f64)).collect();
            let (plon, plat, anchored) = if inside(&d) {
                (plon, plat, false)
            } else if let Some(p) = pts.first() {
                (store::enc_coord(p[0] as f64), store::enc_coord(p[1] as f64), false)
            } else {
                (plon, plat, true)
            };
            // Photon's extent [minLon, maxLat, maxLon, minLat], cut to the box
            let extent = info.e.and_then(|[w, n, e, s]| {
                let cut = [w.max(west), n.min(north), e.min(east), s.max(south)];
                (cut[0] <= cut[2] && cut[3] <= cut[1]).then_some(cut)
            });
            let (k, v) = e.kv(&d);
            let kv_id = kv.id(format!("{k}={v}")) - 1;
            if kv_id > u16::MAX as u32 {
                return Err(io::Error::other("more than 65536 key=value pairs in the region"));
            }
            rec_buf.extend_from_slice(&plon.to_le_bytes());
            rec_buf.extend_from_slice(&plat.to_le_bytes());
            // (as the server's search counts it: a phone doesn't know the whole country)
            rec_buf.extend_from_slice(&(e.importance(&d) as f32).to_le_bytes());
            rec_buf.extend_from_slice(&(kv_id as u16).to_le_bytes());
            rec_buf.push(d.kind);
            rec_buf.push(flags);
            if rec_buf.len() == REC_CHUNK * REC_SIZE {
                rec_stmt.execute(params![(id as usize / REC_CHUNK) as i64, zlib(&rec_buf)?]).map_err(sql)?;
                rec_buf.clear();
            }
            // name words and their first characters (the server's nf and n fields)
            let mut nw: BTreeSet<String> = BTreeSet::new();
            for v in info.n.values() {
                nw.extend(text::words(v));
            }
            for w in &nw {
                names.add(w, id);
                for len in 1..=3 {
                    if let Some(p) = first_chars(w, len) {
                        prefixes.add(p, id);
                    }
                }
            }
            // address words as in the server's `c` field (build.rs index_doc): the street (not
            // a street's own), the address parts, the municipality around them, the postcode, the
            // country's names and code (not the other "context" names, which the built index
            // doesn't keep)
            let mut cw: BTreeSet<String> = BTreeSet::new();
            for names in info.s.iter() {
                for v in names.values() {
                    cw.extend(text::words(v));
                }
            }
            for pid in &info.a {
                if let Some(names) = part_names(e, *pid, &mut part_cache) {
                    for v in names.values() {
                        cw.extend(text::words(v));
                    }
                }
            }
            // (the same for all documents of an address: the same words may be one's county and another's municipality)
            let m = match info.t {
                0 => &Vec::new(),
                t => around_cache.entry((t, info.a)).or_insert_with(|| around(e, &info, &mut part_cache)),
            };
            cw.extend(m.iter().flat_map(|n| text::words(n)));
            if let Some(pc) = &info.pc {
                cw.extend(text::words(pc));
                cw.insert(text::norm_postcode(pc));
            }
            let cc = info.cc.to_lowercase();
            if !ccs.contains(&cc) {
                ccs.insert(cc.clone());
            }
            if let Some(cn) = e.meta.countries.get(&cc) {
                for v in countries::indexed_names(&e.meta, &cc, cn).values() {
                    cw.extend(text::words(v));
                }
            }
            if !cc.is_empty() {
                cw.insert(cc);
            }
            if d.flags & store::F_CATEGORY_ONLY != 0 {
                cw.clear();
            }
            let mut cpx: BTreeSet<&str> = BTreeSet::new();
            for w in &cw {
                ctx.add(w, id);
                for len in 1..=3 {
                    if let Some(p) = first_chars(w, len) {
                        cpx.insert(p);
                    }
                }
            }
            for p in cpx {
                ctx_prefixes.add(p, id);
            }
            // reverse points (map cells the app computes from the records: their tiles)
            let (lon, lat) = (store::dec_coord(plon), store::dec_coord(plat));
            if d.flags & (store::F_HIDDEN | store::F_CATEGORY_ONLY) == 0 && !anchored {
                let pts = pts.iter().map(|p| (p[0] as f64, p[1] as f64));
                for (plon, plat) in std::iter::once((lon, lat)).chain(pts) {
                    let (x, y) = store::tile(plon, plat, store::REV_ZOOM);
                    let v = rev_docs.entry(store::rev_cell(x, y)).or_default();
                    if v.last() != Some(&id) {
                        v.push(id);
                    }
                }
            }
            // house numbers
            let mut hn_count = 0u32;
            if let Some((first, count)) = info.h {
                let mut rows = Vec::with_capacity(count as usize);
                for i in first..first + count as u64 {
                    let Some(h) = e.hn(i) else { continue };
                    if !number_inside(&h) {
                        continue;
                    }
                    let place = store::hn_doc(h.osm)
                        .and_then(|doc| ids.binary_search(&doc).ok())
                        .map(|x| x as u32 + 1)
                        .unwrap_or(0);
                    // a named place's number, its place outside the region: it stands for the
                    // place (its OSM object, as in the region the place is in: one result where
                    // two regions overlap)
                    let named = h.osm & store::HN_DOC != 0 && place == 0;
                    let osm = if named && store::dec_osm(h.osm).is_none() {
                        store::hn_doc(h.osm)
                            .and_then(|doc| e.doc(doc))
                            .and_then(|pd| e.info(&pd))
                            .map(|pi| osm_key(store::enc_osm(&pi.o)))
                            .unwrap_or(0)
                    } else {
                        osm_key(h.osm)
                    };
                    let (hloc, hdist) = e.hn_parts(i);
                    let pc = e.string(h.postcode).map(|s| pcs.id(s.to_string())).unwrap_or(0);
                    rows.push(HnRow {
                        text: e.hn_text(&h),
                        lon: h.lon,
                        lat: h.lat,
                        pc,
                        place,
                        loc: part_of(hloc, &mut parts)?,
                        dist: part_of(hdist, &mut parts)?,
                        osm,
                        named,
                    });
                    // as the server's reverse index: not a named place's number (the place has
                    // its own point), whether its place is in the region or not, nor a second address
                    if h.osm & store::HN_DOC == 0 {
                        let (x, y) = store::tile(store::dec_coord(h.lon), store::dec_coord(h.lat), store::REV_ZOOM);
                        rev_streets.entry(store::rev_cell(x, y)).or_default().insert(id);
                    }
                }
                hn_count = rows.len() as u32;
                stats.housenumbers += rows.len() as u64;
                if !rows.is_empty() {
                    put_varint(&mut hn_block, (id as usize % DOC_BLOCK) as u64);
                    encode_hns(&mut hn_block, plon, plat, &rows);
                    hn_streets += 1;
                }
            }
            let mut a = [0u32; 5];
            for (slot, pid) in a.iter_mut().zip(info.a.iter()) {
                *slot = part_of(e.part(*pid), &mut parts)?;
            }
            block.push(Doc {
                o: info.o,
                n: compact_names(&info.n),
                hn: info.hn,
                s: info.s.as_ref().map(compact_names),
                a,
                m: m.clone(),
                pc: info.pc,
                cc: info.cc,
                x: info.x,
                e: extent.map(|x| x.map(micro)),
                h: hn_count,
                pts: pts.iter().map(|p| [micro(p[0] as f64), micro(p[1] as f64)]).collect(),
            });
            if block.len() == DOC_BLOCK {
                flush(&mut block, &mut hn_block, &mut hn_streets, id / DOC_BLOCK as u32, &mut stats)?;
            }
        }
        if !rec_buf.is_empty() {
            rec_stmt.execute(params![((n as usize - 1) / REC_CHUNK) as i64, zlib(&rec_buf)?]).map_err(sql)?;
        }
        if !block.is_empty() {
            flush(&mut block, &mut hn_block, &mut hn_streets, (n - 1) / DOC_BLOCK as u32, &mut stats)?;
        }
    }
    {
        let mut st = tx.prepare("INSERT INTO part(id, j) VALUES (?1, ?2)").map_err(sql)?;
        for (i, j) in parts.list.iter().enumerate() {
            st.execute(params![i as i64 + 1, j]).map_err(sql)?;
        }
        let mut st = tx.prepare("INSERT INTO pc(id, s) VALUES (?1, ?2)").map_err(sql)?;
        for (i, s) in pcs.list.iter().enumerate() {
            st.execute(params![i as i64 + 1, s]).map_err(sql)?;
        }
    }
    let names = names.sorted();
    stats.name_words = names.len() as u64;
    write_postings(&tx, "nw", &names)?;
    let ctx = ctx.sorted();
    stats.ctx_words = ctx.len() as u64;
    write_postings(&tx, "cw", &ctx)?;
    write_postings(&tx, "npx", &prefixes.sorted())?;
    write_postings(&tx, "cpx", &ctx_prefixes.sorted())?;
    {
        // the name words by id (their rank), for the typo search
        let mut st = tx.prepare("INSERT INTO wl(b, z) VALUES (?1, ?2)").map_err(sql)?;
        for (b, chunk) in names.chunks(WORD_BLOCK).enumerate() {
            let joined: Vec<&str> = chunk.iter().map(|(w, _)| w.as_str()).collect();
            st.execute(params![b as i64, zlib(joined.join("\n").as_bytes())?]).map_err(sql)?;
        }
        // typos: the chunks of every name word long enough to have one (search.rs auto_distance)
        let mut tri: HashMap<String, Vec<u32>> = HashMap::new();
        for (id, (w, _)) in names.iter().enumerate() {
            if w.chars().count() < 3 {
                continue;
            }
            for t in trigrams(w) {
                tri.entry(t).or_default().push(id as u32);
            }
        }
        stats.trigrams = tri.len() as u64;
        let mut st = tx.prepare("INSERT INTO tri(t, p) VALUES (?1, ?2)").map_err(sql)?;
        let mut sorted: Vec<(String, Vec<u32>)> = tri.into_iter().collect();
        sorted.sort_by(|a, b| a.0.cmp(&b.0));
        for (t, list) in sorted {
            st.execute(params![t, encode_postings(&list)]).map_err(sql)?;
        }
        let mut st = tx.prepare("INSERT INTO rev(c, d, s) VALUES (?1, ?2, ?3)").map_err(sql)?;
        let all: BTreeSet<u32> = rev_docs.keys().chain(rev_streets.keys()).copied().collect();
        for c in all {
            let d = rev_docs.get(&c).map(|v| encode_postings(v)).unwrap_or_default();
            let s: Vec<u32> = rev_streets.get(&c).map(|s| s.iter().copied().collect()).unwrap_or_default();
            st.execute(params![c as i64, d, encode_postings(&s)]).map_err(sql)?;
        }
    }
    let mut country_words = countries::country_words(&e.meta);
    country_words.retain(|_, cc| ccs.contains(cc));
    let country_names: BTreeMap<String, Names> =
        e.meta.countries.iter().map(|(k, v)| (k.clone(), compact_names(v))).collect();
    let meta: Vec<(&str, String)> = vec![
        ("format", FORMAT.to_string()),
        ("region", opts.region.clone()),
        ("bbox", serde_json::to_string(&opts.bbox)?),
        ("languages", serde_json::to_string(&e.meta.languages)?),
        ("countries", serde_json::to_string(&country_names)?),
        // the app searches by its region's countries' rules
        ("address_rules", countries::rows(&ccs)),
        ("place_languages", serde_json::to_string(&e.meta.place_languages)?),
        ("country_words", serde_json::to_string(&country_words)?),
        ("kv", serde_json::to_string(&kv.list)?),
        ("docs", n.to_string()),
        ("doc_block", DOC_BLOCK.to_string()),
        ("word_block", WORD_BLOCK.to_string()),
        ("words", stats.name_words.to_string()),
        ("housenumbers", stats.housenumbers.to_string()),
        ("data_timestamp", e.meta.data_timestamp.clone()),
        ("built", e.meta.built.clone()),
    ];
    {
        let mut st = tx.prepare("INSERT INTO meta(k, v) VALUES (?1, ?2)").map_err(sql)?;
        for (k, v) in meta {
            st.execute(params![k, v]).map_err(sql)?;
        }
    }
    tx.commit().map_err(sql)?;
    db.execute_batch("VACUUM;").map_err(sql)?;
    drop(db);
    stats.bytes = std::fs::metadata(out)?.len();
    Ok(stats)
}

#[derive(Default, Debug)]
pub struct Stats {
    pub docs: u64,
    pub housenumbers: u64,
    pub name_words: u64,
    pub ctx_words: u64,
    pub trigrams: u64,
    pub doc_json: u64,
    pub doc_bytes: u64,
    pub hn_bytes: u64,
    pub bytes: u64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn varints_and_postings() {
        let mut b = Vec::new();
        put_varint(&mut b, 300);
        assert_eq!(b, vec![0xAC, 0x02]);
        assert_eq!(encode_postings(&[3, 5, 200]), vec![0, 3, 2, 195, 1]);
        assert_eq!(zigzag(-1), 1);
        assert_eq!(zigzag(1), 2);
    }

    #[test]
    fn chunks_of_words() {
        assert_eq!(trigrams("munchen"), vec!["\u{1}mu", "che", "en\u{1}", "hen", "mun", "nch", "unc"]);
        // a typo in the first letter keeps most chunks
        let a: BTreeSet<String> = trigrams("munchen").into_iter().collect();
        let b: BTreeSet<String> = trigrams("nunchen").into_iter().collect();
        assert_eq!(a.intersection(&b).count(), 5);
        assert_eq!(first_chars("köln", 2), Some("kö"));
        assert_eq!(first_chars("ab", 3), None);
        assert_eq!(first_chars("abc", 3), Some("abc"));
    }

    #[test]
    fn names_keep_only_other_spellings() {
        let n: Names = [("default", "Köln"), ("de", "Köln"), ("fr", "Cologne")]
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        let c = compact_names(&n);
        assert_eq!(c.len(), 2);
        assert_eq!(c.get("fr").map(String::as_str), Some("Cologne"));
    }

    #[test]
    fn house_numbers_encode_only_what_changes() {
        let row = |text: &str, pc: u32| HnRow { text: text.into(), lon: 100, lat: 200, pc, place: 0, loc: 0, dist: 0, osm: 0, named: false };
        let mut b = Vec::new();
        encode_hns(&mut b, 100, 200, &[row("1", 3), row("2", 3)]);
        // count; "1", 0, 0, flags pc, pc 3; "2", 0, 0, no flags
        assert_eq!(b, vec![2, 1, b'1', 0, 0, HN_PC, 3, 1, b'2', 0, 0, 0]);
        // own OSM objects: node 5 (key 21), then node 6 (key 25): +4 from the previous one
        let mut b = Vec::new();
        encode_hns(&mut b, 100, 200, &[HnRow { osm: 21, ..row("1", 0) }, HnRow { osm: 25, ..row("2", 0) }]);
        assert_eq!(b, vec![2, 1, b'1', 0, 0, HN_OSM, 42, 1, b'2', 0, 0, HN_OSM, 8]);
        assert_eq!(osm_key(store::enc_osm("N5")), 21);
        assert_eq!(osm_key(store::enc_osm("W7")), 30);
        assert_eq!(osm_key(store::HN_DOC | 3), 0);
        // a named place's number of a place outside the region
        let mut b = Vec::new();
        encode_hns(&mut b, 100, 200, &[HnRow { osm: 21, named: true, ..row("1", 0) }]);
        assert_eq!(b, vec![1, 1, b'1', 0, 0, HN_OSM | HN_NAMED, 42]);
    }
}
