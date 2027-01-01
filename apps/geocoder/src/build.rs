//! Index builder: streams a Photon dump (stdin), every phase on all threads, memory bounded by
//! `--mem-mb` (external sorts), so all of Europe is built in minutes on a machine with 4 cores
//! and the planet on one with a few GB of RAM. (Outside that bound, growing with the region:
//! the distinct addresses with their names, see [`Addresses`], the distinct postcodes and long
//! house numbers, the facility ids during parsing, and 16 bytes per named place with a house number.)
//!
//! 1. parse: named places → sorter B, a street's ways and the house numbers → sorter A under
//!    the street's key (country/city/name)
//! 2. group by street: ways that touch are merged into one document, house numbers are
//!    attached to the nearest of them (or to a hidden street made from their addr:street) and
//!    written to temporary files in the order of hn.bin; the streets → sorter B
//! 3. sorter B is in order of descending importance: documents get ids 0, 1, 2 … → docs.bin,
//!    info.bin (compressed with a dictionary trained on a sample), the text index; their points
//!    → sorter C by z16 cell
//! 4. hn.bin packed in blocks, its points → sorter C; the text index's segments merged
//! 5. rev.bin from sorter C
//!
//! The threads take their work in any order, but two builds of the same dump give the same
//! index: whatever is numbered or chosen goes by the order of the dump or of the texts, never
//! by which thread came first.

use std::cmp::Ordering as CmpOrdering;
use std::collections::{BTreeMap, BinaryHeap, HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Mutex, Once, mpsc};
use std::thread;
use std::time::Instant;

use tantivy::directory::MmapDirectory;
use tantivy::indexer::{SingleSegmentIndexWriter, merge_filtered_segments};
use tantivy::schema::{Field, IndexRecordOption, NumericOptions, Schema, TextFieldIndexing, TextOptions};
use tantivy::tokenizer::{TextAnalyzer, WhitespaceTokenizer};
use tantivy::{Index, IndexSettings, TantivyDocument};

use crate::brand::{self, BrandClasses, BrandStats};
use crate::countries::{self, indexed_names};
use crate::dump::{self, Config, Item, Names, Place};
use crate::extsort::{Runs, Writer};
use crate::facilities;
use crate::names;
use crate::scratch::Scratch;
use crate::store::{self, DocRec, HnRec, Info, Meta, Rev};
use crate::text;
use crate::wire::{self, Reader};

pub struct Options {
    pub out: PathBuf,
    pub tmp: PathBuf,
    pub mem_mb: usize,
    pub threads: usize,
    pub languages: Vec<String>,
    /// more languages for towns, villages, regions, countries and well-known places
    pub place_languages: Vec<String>,
    pub extra_tags: Vec<String>,
    /// fail when more than this share of the input lines can't be parsed (truncated dump)
    pub max_bad_ratio: f64,
    /// names for objects without one: JSON lines (names.rs)
    pub names: Option<PathBuf>,
    /// Facilities and their access tags from the OSM extract (facilities.rs).
    pub facilities: Option<PathBuf>,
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

fn other(e: impl Into<Box<dyn std::error::Error + Send + Sync>>) -> io::Error {
    io::Error::other(e)
}

/// `f(0..n)` on up to `threads` threads, the results in order; the first error ends it.
fn par_map<T: Send>(
    threads: usize,
    n: usize,
    f: impl Fn(usize) -> io::Result<T> + Sync,
) -> io::Result<Vec<T>> {
    let next = AtomicUsize::new(0);
    let done: Vec<Mutex<Option<T>>> = (0..n).map(|_| Mutex::new(None)).collect();
    thread::scope(|scope| {
        let workers: Vec<_> = (0..threads.clamp(1, n.max(1)))
            .map(|_| {
                scope.spawn(|| {
                    loop {
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        if i >= n {
                            return Ok(());
                        }
                        match f(i) {
                            Ok(v) => *done[i].lock().unwrap() = Some(v),
                            Err(e) => {
                                next.store(n, Ordering::Relaxed);
                                return Err(e);
                            }
                        }
                    }
                })
            })
            .collect();
        workers.into_iter().try_for_each(|w| w.join().map_err(|_| other("a build thread panicked"))?)
    })?;
    Ok(done.into_iter().filter_map(|m| m.into_inner().unwrap()).collect())
}

/// Texts with ids, shared by the threads. The ids come in the order the threads ask, so they
/// are provisional: nothing that is written may depend on them.
#[derive(Default)]
struct Ids(Mutex<HashMap<Box<[u8]>, u32>>);

/// A thread's own view of [`Ids`], which answers most lookups without the lock.
struct LocalIds<'a> {
    ids: &'a Ids,
    seen: HashMap<Box<[u8]>, u32>,
}

impl Ids {
    fn local(&self) -> LocalIds<'_> {
        LocalIds { ids: self, seen: HashMap::new() }
    }

    /// The texts by id.
    fn into_list(self) -> Vec<Box<[u8]>> {
        let map = self.0.into_inner().unwrap();
        let mut list = vec![Box::default(); map.len()];
        for (k, i) in map {
            list[i as usize] = k;
        }
        list
    }
}

impl LocalIds<'_> {
    fn get(&mut self, key: &[u8]) -> u32 {
        if let Some(&i) = self.seen.get(key) {
            return i;
        }
        let mut map = self.ids.0.lock().unwrap();
        let next = map.len() as u32;
        let i = *map.entry(key.into()).or_insert(next);
        drop(map);
        if self.seen.len() >= 200_000 {
            self.seen.clear();
        }
        self.seen.insert(key.into(), i);
        i
    }
}

/// Where a place is in the dump: line and item, 48 and 16 bits.
fn place_id(line: u64, item: usize) -> u64 {
    line << 16 | (item as u64).min(0xFFFF)
}

/// A place in a sort run, without its address (`addr`: provisional id) but for the street.
fn put_place(out: &mut Vec<u8>, p: &Place, addr: u32) {
    let put_names = |out: &mut Vec<u8>, names: &BTreeMap<String, String>| {
        wire::put_varint(out, names.len() as u64);
        for (k, v) in names {
            wire::put_str(out, k);
            wire::put_str(out, v);
        }
    };
    for s in [&p.osm, &p.key, &p.value] {
        wire::put_str(out, s);
    }
    out.push(store::kind_index(&p.kind));
    out.extend_from_slice(&p.importance.to_le_bytes());
    put_names(out, &p.names);
    wire::put_opt_str(out, p.housenumber.as_deref());
    // (an address part is never an empty map)
    put_names(out, p.parts[0].as_ref().unwrap_or(&Names::new()));
    wire::put_varint(out, p.context.len() as u64);
    for c in &p.context {
        wire::put_str(out, c);
    }
    wire::put_opt_str(out, p.postcode.as_deref());
    wire::put_point(out, p.lon, p.lat);
    match p.extent {
        None => out.push(0),
        Some([w, n, e, s]) => {
            out.push(1);
            wire::put_point(out, w, n);
            wire::put_point(out, e, s);
        }
    }
    put_names(out, &p.extra);
    wire::put_varint(out, addr as u64);
}

/// The place (its address parts but the street, and its country, are in the address) and its
/// address.
fn read_place(r: &mut Reader) -> io::Result<(Place, u32)> {
    let read_names = |r: &mut Reader| -> io::Result<Names> {
        (0..r.varint()?).map(|_| Ok((r.str()?.to_string(), r.str()?.to_string()))).collect()
    };
    let mut p = Place {
        osm: r.str()?.into(),
        key: r.str()?.into(),
        value: r.str()?.into(),
        kind: store::kind_name(r.u8()?).into(),
        importance: r.f64()?,
        names: read_names(r)?,
        housenumber: r.opt_str()?.map(str::to_string),
        ..Default::default()
    };
    p.parts[0] = Some(read_names(r)?).filter(|n| !n.is_empty());
    p.context = (0..r.varint()?).map(|_| Ok(r.str()?.to_string())).collect::<io::Result<_>>()?;
    p.postcode = r.opt_str()?.map(str::to_string);
    (p.lon, p.lat) = r.point()?;
    if r.u8()? != 0 {
        let ((w, n), (e, s)) = (r.point()?, r.point()?);
        p.extent = Some([w, n, e, s]);
    }
    p.extra = read_names(r)?;
    Ok((p, r.u32()?))
}

/// A house number on its way to hn.bin
#[derive(Clone, Debug, PartialEq)]
struct HnTmp {
    hn: String,
    lon: f64,
    lat: f64,
    pc: Option<String>,
    /// `store::enc_osm`, 0: none
    osm: u64,
    /// `place_id` of the named place that has this house number (its document)
    place: Option<u64>,
    /// the house's own locality and district (they can differ from its street's): ids + 1 of
    /// the address parts, 0 = none
    ld: (u32, u32),
}

// records of sorter A: a kind, then
/// `AddrRank` and the address (a place without name, number and tags)
const R_ADDRESS: u8 = b'A';
/// a house number
const R_HOUSE: u8 = b'H';
/// `place_id` and the way of a street
const R_WAY: u8 = b'P';

fn put_house(out: &mut Vec<u8>, hn: &str, p: &Place, place: Option<u64>, addr: u32) {
    out.push(R_HOUSE);
    wire::put_str(out, hn);
    wire::put_point(out, p.lon, p.lat);
    wire::put_opt_str(out, p.postcode.as_deref());
    let osm = if p.on_line { store::HN_ON_LINE } else { store::enc_osm(&p.osm) };
    let osm = match p.second {
        true if osm >> 62 == 0 => store::HN_DOC_UNLINKED,
        true => osm | store::HN_DOC,
        false => osm,
    };
    wire::put_varint(out, osm << 2 | osm >> 62);
    wire::put_varint(out, place.map_or(0, |p| p + 1));
    wire::put_varint(out, addr as u64);
}

fn read_house(r: &mut Reader, addresses: &Addresses) -> io::Result<HnTmp> {
    let hn = r.str()?.to_string();
    let (lon, lat) = r.point()?;
    let pc = r.opt_str()?.map(str::to_string);
    let osm = r.varint()?;
    let place = r.varint()?.checked_sub(1);
    let a = &addresses.list[r.u32()? as usize].parts;
    Ok(HnTmp { hn, lon, lat, pc, osm: osm >> 2 | osm << 62, place, ld: (a[0], a[1]) })
}

/// Which address record of a street becomes the template of its hidden streets (their names,
/// address parts and terms): the first in the dump, by line and item. The smallest wins. It
/// must not depend on the order the records arrive in: the parser threads finish in any, and
/// two builds of the same dump have to give the same index. (Not the address with the most
/// `street:xx` names: those are often another street's, the one Nominatim put a house under
/// whose own street has no way.)
type AddrRank = u64;

/// House numbers of a document: in the temporary file of a group partition, numbered from its
/// start, and the street's number there.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Houses {
    partition: u32,
    first: u32,
    count: u32,
    street: u32,
}

/// A document on its way to the index
struct Doc {
    p: Place,
    addr: u32,
    f: u8,
    houses: Option<Houses>,
    /// centroids of the other ways merged into this street (reverse geocoding finds them)
    pts: Vec<(f64, f64)>,
    /// the offline cells its house numbers are in, besides its own
    cells: Vec<(u32, u32)>,
}

impl Doc {
    fn new(p: Place, addr: u32) -> Doc {
        Doc { f: flags_of(&p), p, addr, houses: None, pts: Vec::new(), cells: Vec::new() }
    }

    fn write(&self, out: &mut Vec<u8>) {
        out.clear();
        out.push(self.f);
        match self.houses {
            None => out.push(0),
            Some(h) => {
                out.push(1);
                for v in [h.partition, h.first, h.count, h.street] {
                    wire::put_varint(out, v as u64);
                }
            }
        }
        wire::put_varint(out, self.pts.len() as u64);
        for &(lon, lat) in &self.pts {
            wire::put_point(out, lon, lat);
        }
        wire::put_varint(out, self.cells.len() as u64);
        for &(x, y) in &self.cells {
            wire::put_varint(out, x as u64);
            wire::put_varint(out, y as u64);
        }
        put_place(out, &self.p, self.addr);
    }

    fn read(b: &[u8]) -> io::Result<Doc> {
        let mut r = Reader::new(b);
        let f = r.u8()?;
        let houses = match r.u8()? {
            0 => None,
            _ => Some(Houses { partition: r.u32()?, first: r.u32()?, count: r.u32()?, street: r.u32()? }),
        };
        let pts = (0..r.varint()?).map(|_| r.point()).collect::<io::Result<_>>()?;
        let cells = (0..r.varint()?).map(|_| Ok((r.u32()?, r.u32()?))).collect::<io::Result<_>>()?;
        let (p, addr) = read_place(&mut r)?;
        Ok(Doc { p, addr, f, houses, pts, cells })
    }
}

fn flags_of(p: &Place) -> u8 {
    let mut f = 0;
    if is_street(p) {
        f |= store::F_STREET;
    }
    if p.names.is_empty() && p.housenumber.is_none() && facilities::id(&p.osm, &p.key, &p.value).is_some() {
        f |= store::F_CATEGORY_ONLY;
    }
    if p.value == "postcode" {
        f |= store::F_POSTCODE;
    }
    f
}

/// Key of a document in sorter B: descending importance, then the streets by their key (`a`:
/// group partition, `b`: number in it), then the other places by the dump (`a`: 0, `b`:
/// `place_id`).
fn doc_key(importance: f64, street: bool, a: u32, b: u64) -> [u8; 21] {
    let mut k = [0u8; 21];
    k[..8].copy_from_slice(&(u64::MAX - importance.max(0.0).to_bits()).to_be_bytes());
    k[8] = u8::from(!street);
    k[9..13].copy_from_slice(&a.to_be_bytes());
    k[13..].copy_from_slice(&b.to_be_bytes());
    k
}

/// A sample of the documents, for info.bin's dictionary and to split sorter B evenly: those
/// with the smallest hashes of what identifies them, so the same whichever thread has them.
#[derive(Default)]
struct Samples(BinaryHeap<(u64, [u8; 21], Vec<u8>)>);

impl Samples {
    fn add(&mut self, id: &[u8], key: &[u8; 21], doc: &[u8]) {
        // FNV-1a, and its high bits mixed down
        let h =
            id.iter().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ *b as u64).wrapping_mul(0x100_0000_01b3));
        let h = (h ^ h >> 32).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        if self.0.len() < INFO_SAMPLES {
            self.0.push((h, *key, doc.to_vec()));
        } else if self.0.peek().is_some_and(|max| h < max.0) {
            self.0.pop();
            self.0.push((h, *key, doc.to_vec()));
        }
    }

    fn merge(all: impl IntoIterator<Item = Samples>) -> Samples {
        let mut list: Vec<_> = all.into_iter().flat_map(|s| s.0).collect();
        list.sort_unstable();
        list.truncate(INFO_SAMPLES);
        Samples(list.into())
    }
}

fn street_name(p: &Place) -> Option<&str> {
    p.parts[0].as_ref().and_then(|n| n.get("default")).map(String::as_str)
}

fn city_name(p: &Place) -> &str {
    p.parts[3].as_ref().and_then(|n| n.get("default")).map(String::as_str).unwrap_or("")
}

/// (city and street as `norm_phrase` writes them)
fn street_key(cc: &str, city: &str, street: &str) -> String {
    format!("{cc}\x1f{city}\x1f{street}")
}

fn is_street(p: &Place) -> bool {
    p.key == "highway" || p.kind == "street"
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

/// `norm_phrase` of the names seen lately: most houses of a street or town follow each other.
#[derive(Default)]
struct NormCache(HashMap<String, String>);

impl NormCache {
    fn get(&mut self, s: &str) -> &str {
        if self.0.len() >= 50_000 && !self.0.contains_key(s) {
            self.0.clear();
        }
        // (two lookups: `entry` would need a copy of the text each time)
        if !self.0.contains_key(s) {
            self.0.insert(s.to_string(), text::norm_phrase(s));
        }
        &self.0[s]
    }
}

/// What a parser thread counts.
#[derive(Default)]
struct Parsed {
    facilities: Vec<(facilities::Id, u64, bool)>,
    places: u64,
    houses: u64,
    dropped: u64,
    bad: u64,
    countries: Vec<(u64, String, Names)>,
    timestamp: String,
    brands: BrandStats,
    samples: Samples,
    municipalities: Municipalities,
}

/// The names of the dump's municipalities (`countries::municipality`): what tells a village's
/// municipality from the other names in an address's context, such as another street's. Kept as
/// hashes, 8 bytes instead of a text.
#[derive(Default)]
struct Municipalities {
    /// the county and state of each municipality of a name (0 = the dump says none)
    places: HashMap<u64, Vec<[u64; 2]>>,
    /// names of larger areas: France's arrondissements are called like their main town
    larger: HashSet<u64>,
}

impl Municipalities {
    fn hash(country: &str, name: &str) -> u64 {
        let mut h = DefaultHasher::new();
        (country, text::norm_phrase(name)).hash(&mut h);
        h.finish()
    }

    /// A county and a state, by their default names.
    fn within(country: &str, parts: [Option<&Names>; 2]) -> [u64; 2] {
        parts.map(|p| p.and_then(|n| n.get("default")).map_or(0, |n| Self::hash(country, n)))
    }

    fn add(&mut self, p: &Place) {
        let (Some(level), Some(own)) = (p.level, countries::municipality(&p.country)) else { return };
        // (often the same in many languages)
        let names: HashSet<u64> = p.names.values().map(|n| Self::hash(&p.country, n)).collect();
        match level.cmp(&own) {
            CmpOrdering::Less => self.larger.extend(names),
            CmpOrdering::Equal => {
                // (`Place.parts` has the street before `Address.parts`)
                let at = Self::within(&p.country, [COUNTY, STATE].map(|i| p.parts[i + 1].as_ref()));
                for n in names {
                    self.places.entry(n).or_default().push(at);
                }
            }
            CmpOrdering::Greater => {}
        }
    }

    fn merge(&mut self, other: Municipalities) {
        for (name, at) in other.places {
            self.places.entry(name).or_default().extend(at);
        }
        self.larger.extend(other.larger);
    }

    /// A municipality of this name (its hash) is in this county or, where one of the two has no county, in
    /// this state. (Halle in Zoersel is a village, though there is a town of Halle in another province.)
    fn is_in(&self, name: u64, [county, state]: [u64; 2]) -> bool {
        let same = |a: u64, b: u64| a == 0 || b == 0 || a == b;
        self.places.get(&name).is_some_and(|all| {
            all.iter().any(|[c, s]| if *c != 0 && county != 0 { *c == county } else { same(*s, state) })
        })
    }

    /// The municipality among `names`, the further ones of an address with these parts: folded, the longer
    /// names first, as the rescoring takes them out of the query one after another. Of one with two names
    /// ("Spiere-Helkijn - Espierres-Helchin") also each of them, but not of a road "Smiltene - Gulbene".
    ///
    /// None if the address has its municipality already: then "Versailles" in an address of Vélizy is the
    /// arrondissement. In a village (Ougrée in Seraing) that may be there besides the municipality; the
    /// one without a larger namesake is meant.
    fn among(
        &self,
        country: &str,
        names: &[String],
        parts: impl FnOnce() -> io::Result<[Option<Names>; 5]>,
    ) -> io::Result<Vec<String>> {
        let mut found: Vec<(&String, u64)> = names
            .iter()
            .map(|n| (n, Self::hash(country, n)))
            .filter(|(_, h)| self.places.contains_key(h))
            .collect();
        if found.is_empty() {
            return Ok(Vec::new());
        }
        let parts = parts()?;
        let at = Self::within(country, [COUNTY, STATE].map(|i| parts[i].as_ref()));
        let mut own = parts[..=CITY].iter().flatten().filter_map(|n| n.get("default"));
        if own.any(|n| self.is_in(Self::hash(country, n), at)) {
            return Ok(Vec::new());
        }
        // ("other" has names of streets too, and one of them is a town's somewhere)
        found.retain(|(_, h)| self.is_in(*h, at));
        if found.iter().any(|(_, h)| !self.larger.contains(h)) {
            found.retain(|(_, h)| !self.larger.contains(h));
        }
        let halves = |n: &String| {
            let halves = n.split(" - ").flat_map(|s| s.split(" / ")).map(text::norm_phrase);
            halves.chain([text::norm_phrase(n)]).collect::<Vec<_>>()
        };
        let mut out: Vec<String> = found.into_iter().flat_map(|(n, _)| halves(n)).collect();
        out.retain(|n| n.chars().any(char::is_alphabetic));
        out.sort_unstable_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
        out.dedup();
        Ok(out)
    }
}

/// The parser threads' shared state.
struct Parse<'a> {
    cfg: &'a Config,
    extra_names: &'a names::Names,
    parts: &'a Ids,
    countries: &'a Ids,
    areas: &'a Ids,
    addresses: &'a Ids,
    ways_and_houses: &'a Runs,
    docs: &'a Runs,
    /// sort buffer of one thread for one of the two sorters
    buffer: usize,
    /// addresses a thread remembers to have sent
    addr_cap: usize,
    /// dump bytes a thread takes at once (whole lines)
    chunk: usize,
}

struct Parser<'a> {
    s: &'a Parse<'a>,
    parts: LocalIds<'a>,
    countries: LocalIds<'a>,
    areas: LocalIds<'a>,
    addresses: LocalIds<'a>,
    a: Writer<'a>,
    b: Writer<'a>,
    norm: NormCache,
    /// the earliest address sent per street (bounded): an earlier one is sent too, so the first
    /// in the dump is always among them, whichever thread has it
    addr_sent: HashMap<String, AddrRank>,
    buf: Vec<u8>,
    out: Parsed,
}

impl<'a> Parser<'a> {
    fn new(s: &'a Parse<'a>) -> Parser<'a> {
        Parser {
            s,
            parts: s.parts.local(),
            countries: s.countries.local(),
            areas: s.areas.local(),
            addresses: s.addresses.local(),
            a: s.ways_and_houses.writer(s.buffer),
            b: s.docs.writer(s.buffer),
            norm: NormCache::default(),
            addr_sent: HashMap::new(),
            buf: Vec::new(),
            out: Parsed::default(),
        }
    }

    fn finish(self) -> io::Result<Parsed> {
        self.a.finish()?;
        self.b.finish()?;
        Ok(self.out)
    }

    /// Whole lines of the dump, the first being line `first`.
    fn lines(&mut self, first: u64, lines: &[u8]) -> io::Result<()> {
        let lines = lines.strip_suffix(b"\n").unwrap_or(lines);
        let mut from = 0;
        let ends = memchr::memchr_iter(b'\n', lines).chain([lines.len()]);
        for (i, end) in ends.enumerate() {
            let line = &lines[from..end];
            from = end + 1;
            let end = line.iter().rposition(|b| *b != b'\r').map_or(0, |i| i + 1);
            self.line(first + i as u64, &line[..end])?;
        }
        Ok(())
    }

    fn line(&mut self, line_no: u64, line: &[u8]) -> io::Result<()> {
        let bad = |out: &mut Parsed, e: &dyn std::fmt::Display| {
            out.bad += 1;
            if out.bad <= 3 {
                eprintln!("bad line {}: {e}", line_no + 1);
            }
        };
        let items = match std::str::from_utf8(line) {
            Ok(l) => dump::parse_line(l, self.s.cfg),
            Err(e) => {
                bad(&mut self.out, &e);
                return Ok(());
            }
        };
        let items = match items {
            Ok(i) => i,
            Err(e) => {
                bad(&mut self.out, &e);
                return Ok(());
            }
        };
        // the last record that isn't another address of the one before
        let mut first = None;
        for (k, item) in items.into_iter().enumerate() {
            match item {
                Item::Other => {}
                Item::Header { data_timestamp: t } => {
                    if self.out.timestamp.is_empty() || t < self.out.timestamp {
                        self.out.timestamp = t;
                    }
                }
                Item::Countries(c) => {
                    self.out.countries.extend(c.into_iter().map(|(cc, names)| (line_no, cc, names)))
                }
                Item::Place(mut p) => {
                    self.s.extra_names.visit(&mut p, line_no, k);
                    let id = place_id(line_no, k);
                    if !p.second {
                        first = Some(id);
                    }
                    self.place(*p, id, first.filter(|f| *f != id))?;
                }
            }
        }
        Ok(())
    }

    /// The provisional id of a place's address: its parts but the street, and the country.
    fn address(&mut self, p: &Place) -> io::Result<u32> {
        let mut key = [0u8; 28];
        for (slot, names) in key.chunks_mut(4).zip(&p.parts[1..]) {
            if let Some(names) = names {
                self.buf.clear();
                serde_json::to_writer(&mut self.buf, names)?;
                slot.copy_from_slice(&(self.parts.get(&self.buf) + 1).to_le_bytes());
            }
        }
        key[20..24].copy_from_slice(&self.countries.get(p.country.as_bytes()).to_le_bytes());
        if !p.areas.is_empty() {
            self.buf.clear();
            serde_json::to_writer(&mut self.buf, &p.areas)?;
            key[24..].copy_from_slice(&(self.areas.get(&self.buf) + 1).to_le_bytes());
        }
        Ok(self.addresses.get(&key))
    }

    /// `first`: of a place's second address the document with its first one.
    fn place(&mut self, mut p: Place, id: u64, first: Option<u64>) -> io::Result<()> {
        let named = !p.names.is_empty();
        // unnamed shops, ATMs … with an address: documents too (found by category and reverse
        // lookups, like in Photon); plain houses stay house numbers only
        let poi = !named
            && p.housenumber.is_some()
            && !matches!(p.key.as_str(), "building" | "place" | "entrance" | "addr")
            // (a corridor in a building is no place of its own, but may have the building's address)
            && !(p.key == "highway" && p.value == "corridor");
        let facility = facilities::id(&p.osm, &p.key, &p.value);
        if let Some(fid) = facility.filter(|_| first.is_none()) {
            self.out.facilities.push((fid, id, facilities::public(&p.value, &p.extra)));
        }
        let is_doc = named || poi || facility.is_some();
        if !is_doc && p.housenumber.is_none() {
            return Ok(());
        }
        self.out.municipalities.add(&p);
        let addr = self.address(&p)?;
        // a street's way is merged with its others (sorter A), anything else is a document
        let way = is_doc && is_street(&p) && p.names.contains_key("default");
        let key = |norm: &mut NormCache, street: &str| {
            let city = norm.get(city_name(&p)).to_string();
            street_key(&p.country, &city, norm.get(street))
        };
        let houses = p.housenumber.as_deref().zip(street_name(&p));
        let hn_key = houses.map(|(_, street)| key(&mut self.norm, street));
        let way_key = way.then(|| key(&mut self.norm, &p.names["default"]));
        if let (Some((hn, _)), Some(key)) = (houses, &hn_key) {
            // a named place at this address: the house number is that place
            let place = (is_doc && !way).then_some(first.unwrap_or(id));
            // one record per number of "1;3" / "1,3" lists (PhotonDocAddressSet)
            for one in hn.split([';', ',']).map(str::trim).filter(|s| !s.is_empty() && s.len() < 20) {
                self.buf.clear();
                put_house(&mut self.buf, one, &p, place, addr);
                self.a.push(key.as_bytes(), &self.buf)?;
                self.out.houses += 1;
            }
        } else if p.housenumber.is_some() && !named {
            self.out.dropped += 1;
        }
        let is_doc = is_doc && first.is_none();
        if is_doc {
            let kv = format!("{}={}", p.key, p.value);
            if named || poi {
                for b in brand::of_place(&p) {
                    self.out.brands.add(&b, &kv);
                }
            }
            self.out.places += 1;
            if let Some(key) = way_key {
                self.buf.clear();
                self.buf.push(R_WAY);
                wire::put_varint(&mut self.buf, id);
                put_place(&mut self.buf, &p, addr);
                self.a.push(key.as_bytes(), &self.buf)?;
            }
        }
        if let Some(key) = hn_key {
            if self.addr_sent.get(&key).is_none_or(|sent| id < *sent) {
                let doc = (is_doc && !way).then(|| p.clone());
                p.osm.clear();
                p.names.clear();
                p.extra.clear();
                p.extent = None;
                p.housenumber = None;
                self.buf.clear();
                self.buf.push(R_ADDRESS);
                self.buf.extend_from_slice(&id.to_be_bytes());
                put_place(&mut self.buf, &p, addr);
                self.a.push(key.as_bytes(), &self.buf)?;
                if self.addr_sent.len() >= self.s.addr_cap {
                    self.addr_sent.clear();
                }
                self.addr_sent.insert(key, id);
                return doc.map_or(Ok(()), |p| self.document(p, addr, id));
            }
        }
        if is_doc && !way { self.document(p, addr, id) } else { Ok(()) }
    }

    fn document(&mut self, p: Place, addr: u32, id: u64) -> io::Result<()> {
        let key = doc_key(p.importance, false, 0, id);
        Doc::new(p, addr).write(&mut self.buf);
        self.out.samples.add(&id.to_be_bytes(), &key, &self.buf);
        self.b.push(&key, &self.buf)
    }
}

/// Dump bytes a parser thread takes at once at most (whole lines).
const CHUNK: usize = 4 << 20;

/// Step 1: reads the dump and parses it on all threads. Returns the number of lines.
fn parse(
    input: impl Read,
    shared: &Parse,
    threads: usize,
    start: &Instant,
) -> io::Result<(u64, Vec<Parsed>)> {
    let (mut input, chunk) = (input, shared.chunk);
    let (work_tx, work_rx) = mpsc::sync_channel::<(u64, Vec<u8>)>(threads * 2);
    // (behind an Arc of its own: when every parser has failed, sending fails too)
    let work_rx = std::sync::Arc::new(Mutex::new(work_rx));
    // used buffers come back: a new one costs a page fault per 4 KB
    let (free_tx, free_rx) = mpsc::channel::<Vec<u8>>();
    thread::scope(|scope| {
        let workers: Vec<_> = (0..threads)
            .map(|_| {
                let (rx, free) = (work_rx.clone(), free_tx.clone());
                scope.spawn(move || -> io::Result<Parsed> {
                    let mut parser = Parser::new(shared);
                    loop {
                        let next = rx.lock().unwrap().recv();
                        let Ok((first, lines)) = next else { return parser.finish() };
                        parser.lines(first, &lines)?;
                        let _ = free.send(lines);
                    }
                })
            })
            .collect();
        drop((work_rx, free_tx));
        let (mut n_lines, mut bytes, mut logged) = (0u64, 0u64, 0u64);
        let mut rest: Vec<u8> = Vec::new();
        loop {
            let mut buf = free_rx.try_recv().unwrap_or_default();
            buf.clear();
            buf.append(&mut rest);
            // (more than a chunk only for a line that is longer)
            let end = loop {
                let had = buf.len();
                let n = (&mut input)
                    .take(chunk.saturating_sub(had).max(chunk / 4) as u64)
                    .read_to_end(&mut buf)?;
                bytes += n as u64;
                if n == 0 {
                    break None;
                }
                if buf.len() >= chunk
                    && let Some(i) = memchr::memrchr(b'\n', &buf[had..])
                {
                    break Some(had + i + 1);
                }
            };
            if let Some(end) = end {
                rest.extend_from_slice(&buf[end..]);
                buf.truncate(end);
            }
            let first = n_lines;
            n_lines += memchr::memchr_iter(b'\n', &buf).count() as u64;
            n_lines += u64::from(end.is_none() && buf.last().is_some_and(|b| *b != b'\n'));
            if !buf.is_empty() && work_tx.send((first, buf)).is_err() {
                break; // the parsers failed: their error comes below
            }
            if n_lines / 10_000_000 > logged {
                logged = n_lines / 10_000_000;
                log(start, &format!("parse: {n_lines} lines, {} GB", bytes >> 30));
            }
            if end.is_none() {
                break;
            }
        }
        drop(work_tx);
        let parsed = workers
            .into_iter()
            .map(|w| w.join().map_err(|_| other("parser thread panicked"))?)
            .collect::<io::Result<Vec<_>>>()?;
        Ok((n_lines, parsed))
    })
}

/// The city, county and state among an address's parts (`Address.parts`).
const CITY: usize = 2;
const COUNTY: usize = 3;
const STATE: usize = 4;

/// An address: the parts of a place but its street, its country, and the names that may be areas
/// besides them (`Place::areas`). Many places share one.
struct Address {
    /// ids + 1 in parts.bin of locality, district, city, county, state (0 = none)
    parts: [u32; 5],
    /// id + 1 in terms.bin
    terms: u32,
    /// index into `Addresses.countries`
    country: u32,
    /// id + 1 of the other names (0 = none): only the municipality among them is kept, in the terms
    areas: u32,
}

/// The distinct addresses of the dump, in memory: ~60 bytes each, and ~300 for each of their
/// distinct parts (7 countries: 0.3 million addresses, 0.2 million parts).
struct Addresses {
    /// by the provisional id
    list: Vec<Address>,
    /// the names of each part as JSON, as in parts.bin
    parts: Vec<Box<[u8]>>,
    /// what the text index gets for a part: name words and their prefixes (`Words`)
    words: Vec<Words>,
    countries: Vec<Country>,
}

struct Country {
    code: String,
    words: Words,
}

/// The words of some names, and their prefixes, each as one text with spaces between them.
struct Words {
    full: Box<str>,
    prefixes: Box<str>,
}

impl Words {
    fn new<'a>(names: impl Iterator<Item = &'a String>) -> Words {
        let (mut full, mut pre) = (Vec::new(), Vec::new());
        for v in names {
            add_words(v, &mut full, &mut pre);
        }
        for v in [&mut full, &mut pre] {
            v.sort_unstable();
            v.dedup();
        }
        Words { full: full.join(" ").into(), prefixes: pre.join(" ").into() }
    }
}

/// Between step 1 and 2: gives the address parts their ids, the ones most addresses have (a
/// country's states and counties) first, and writes parts.bin and terms.bin.
fn number_addresses(
    parts: Ids,
    codes: Ids,
    areas: Ids,
    municipalities: Municipalities,
    addresses: Ids,
    countries: &BTreeMap<String, Names>,
    opts: &Options,
) -> io::Result<(Addresses, u64, u64)> {
    let parts = parts.into_list();
    let codes: Vec<String> =
        codes.into_list().into_iter().map(|c| String::from_utf8_lossy(&c).into_owned()).collect();
    let mut list: Vec<Address> = addresses
        .into_list()
        .into_iter()
        .map(|k| {
            let u = |i: usize| u32::from_le_bytes(k[i * 4..i * 4 + 4].try_into().unwrap());
            Address { parts: [u(0), u(1), u(2), u(3), u(4)], terms: 0, country: u(5), areas: u(6) }
        })
        .collect();
    let mut used = vec![0u32; parts.len()];
    for id in list.iter().flat_map(|a| a.parts).filter(|id| *id != 0) {
        used[id as usize - 1] += 1;
    }
    let mut order: Vec<u32> = (0..parts.len() as u32).collect();
    order.sort_unstable_by(|&a, &b| {
        let (a, b) = (a as usize, b as usize);
        used[b].cmp(&used[a]).then_with(|| parts[a].cmp(&parts[b]))
    });
    let mut new_id = vec![0u32; parts.len()];
    for (new, old) in order.iter().enumerate() {
        new_id[*old as usize] = new as u32;
    }
    for id in list.iter_mut().flat_map(|a| &mut a.parts).filter(|id| **id != 0) {
        *id = new_id[*id as usize - 1] + 1;
    }
    let mut parts = parts;
    let parts: Vec<Box<[u8]>> = order.iter().map(|i| std::mem::take(&mut parts[*i as usize])).collect();
    drop((order, new_id, used));
    let mut parts_table = Table::create(&opts.out, "parts")?;
    for p in &parts {
        parts_table.push(p)?;
    }

    // per part: its words for the text index, its names for the rescoring
    let chunk = 4096;
    let folded = par_map(opts.threads, parts.len().div_ceil(chunk), |i| {
        parts[i * chunk..parts.len().min((i + 1) * chunk)]
            .iter()
            .map(|json| {
                let names: Names = serde_json::from_slice(json)?;
                let phrases = names.values().map(|v| text::norm_phrase(v)).collect();
                Ok((Words::new(names.values()), phrases))
            })
            .collect::<io::Result<Vec<_>>>()
    })?;
    let (words, phrases): (Vec<Words>, Vec<Vec<String>>) = folded.into_iter().flatten().unzip();
    let of_country: Vec<Vec<String>> = codes
        .iter()
        .map(|c| {
            let names = countries.get(c).into_iter().flat_map(|n| n.values());
            names.map(|v| text::norm_phrase(v)).chain([c.clone()]).collect()
        })
        .collect();

    let areas: Vec<Vec<String>> =
        areas.into_list().iter().map(|json| Ok(serde_json::from_slice(json)?)).collect::<io::Result<_>>()?;
    let areas_of = |a: &Address| a.areas.checked_sub(1).map(|i| &areas[i as usize]);
    let mut order: Vec<u32> = (0..list.len() as u32).collect();
    order.sort_unstable_by_key(|i| {
        let a = &list[*i as usize];
        (&codes[a.country as usize], a.parts, areas_of(a))
    });
    let terms = par_map(opts.threads, order.len().div_ceil(chunk), |i| {
        order[i * chunk..order.len().min((i + 1) * chunk)]
            .iter()
            .map(|a| {
                let a = &list[*a as usize];
                let names_of = || {
                    let mut out: [Option<Names>; 5] = Default::default();
                    for (names, id) in out.iter_mut().zip(a.parts).filter(|(_, id)| *id != 0) {
                        *names = Some(serde_json::from_slice(&parts[id as usize - 1])?);
                    }
                    Ok(out)
                };
                let municipality = match areas_of(a) {
                    Some(names) => municipalities.among(&codes[a.country as usize], names, names_of)?,
                    None => Vec::new(),
                };
                let own = a.parts.iter().filter(|id| **id != 0).map(|id| &phrases[*id as usize - 1]);
                Ok(serde_json::to_string(&address_terms(
                    own.chain([&of_country[a.country as usize]]),
                    &municipality,
                ))?)
            })
            .collect::<io::Result<Vec<_>>>()
    })?;
    let mut terms_table = Table::create(&opts.out, "terms")?;
    let mut ids: HashMap<String, u32> = HashMap::new();
    for (i, t) in order.iter().zip(terms.into_iter().flatten()) {
        if t == "[]" {
            continue;
        }
        let next = ids.len() as u32 + 1;
        list[*i as usize].terms = match ids.get(&t) {
            Some(id) => *id,
            None => {
                terms_table.push(t.as_bytes())?;
                ids.insert(t, next);
                next
            }
        };
    }
    let countries = codes
        .into_iter()
        .map(|code| {
            let names = Words::new(countries.get(&code).into_iter().flat_map(|n| n.values()));
            let mut pre = vec![names.prefixes.into_string()];
            text::prefixes(&code, &mut pre);
            let words = Words {
                full: format!("{} {code}", names.full).trim().into(),
                prefixes: pre.join(" ").trim().into(),
            };
            Country { code, words }
        })
        .collect();
    Ok((Addresses { list, parts, words, countries }, parts_table.finish()?, terms_table.finish()?))
}

/// What the rescoring compares query words with, besides names and the postcode (added when
/// read: Info.t): address parts in all languages and the country, sorted, without duplicates, then the
/// municipality the address names besides them, so that a part's whole name counts before a municipality
/// that is its first word ("Morlanwelz-Mariemont" in Morlanwelz). A municipality with its county's name is
/// there twice: that tells the search that it isn't only the county (`towns_around`). (`parts`: the
/// folded names of each part, and of the country with its code.)
fn address_terms<'a>(parts: impl Iterator<Item = &'a Vec<String>>, municipality: &'a [String]) -> Vec<&'a str> {
    let mut out: Vec<&str> = parts.flatten().map(String::as_str).filter(|s| !s.is_empty()).collect();
    out.sort_unstable();
    out.dedup();
    out.extend(municipality.iter().map(String::as_str));
    out
}

/// What one group partition (a range of street keys) wrote.
struct Grouped {
    /// its temporary file of house numbers (`HnRec`, the ids of `strings` and `ld`), how many
    hn: PathBuf,
    houses: u32,
    /// (house number, `place_id` of the named place it belongs to), 12 bytes each
    links: PathBuf,
    /// first house number of each street
    streets: Vec<u32>,
    /// postcodes and long house numbers, by their id here
    strings: Vec<String>,
    /// own localities and districts of house numbers, by their id here
    ld: Vec<(u32, u32)>,
    samples: Samples,
    docs: u64,
    n_streets: u64,
    n_hidden: u64,
    register_dupes: u64,
    /// largest group: bytes, records, key
    largest: (usize, usize, String),
}

/// Ids in the order of the first use.
struct Numbered<T>(HashMap<T, u32>);

impl<T: std::hash::Hash + Eq> Numbered<T> {
    fn get<Q: std::hash::Hash + Eq + ToOwned<Owned = T> + ?Sized>(&mut self, v: &Q) -> u32
    where
        T: std::borrow::Borrow<Q>,
    {
        if let Some(i) = self.0.get(v) {
            return *i;
        }
        let i = self.0.len() as u32;
        self.0.insert(v.to_owned(), i);
        i
    }

    fn into_list(self) -> Vec<T> {
        let mut list: Vec<(T, u32)> = self.0.into_iter().collect();
        list.sort_unstable_by_key(|x| x.1);
        list.into_iter().map(|x| x.0).collect()
    }
}

/// Step 2 for one range of street keys.
fn group(
    records: &crate::extsort::Partition,
    partition: u32,
    addresses: &Addresses,
    docs: &Runs,
    buffer: usize,
    tmp: &Path,
) -> io::Result<Grouped> {
    let (hn, links) = (tmp.join(format!("hn-{partition}")), tmp.join(format!("links-{partition}")));
    let mut g = Group {
        partition,
        hn_out: BufWriter::with_capacity(1 << 20, File::create(&hn)?),
        links_out: BufWriter::with_capacity(1 << 18, File::create(&links)?),
        houses: 0,
        streets: Vec::new(),
        strings: Numbered(HashMap::new()),
        ld: Numbered(HashMap::new()),
        register_dupes: 0,
    };
    let mut b = docs.writer(buffer);
    let mut samples = Samples::default();
    let (mut n_docs, mut n_streets, mut n_hidden) = (0u64, 0u64, 0u64);
    let mut largest = (0, 0, String::new());
    let mut buf = Vec::new();
    let mut key: Vec<u8> = Vec::new();
    let mut recs = Records::default();
    let mut merged = records.read()?;
    loop {
        let next = merged.next()?;
        if next.is_none_or(|(k, _)| k != key) && recs.n > 0 {
            if recs.bytes > largest.0 {
                largest = (recs.bytes, recs.n, String::from_utf8_lossy(&key).replace('\x1f', "/"));
            }
            for (i, d) in g.finish(std::mem::take(&mut recs))?.into_iter().enumerate() {
                n_streets += u64::from(d.f & store::F_STREET != 0);
                n_hidden += u64::from(d.f & store::F_HIDDEN != 0);
                let at = doc_key(d.p.importance, true, partition, n_docs);
                n_docs += 1;
                d.write(&mut buf);
                let id = [&key[..], &(i as u32).to_be_bytes()].concat();
                samples.add(&id, &at, &buf);
                b.push(&at, &buf)?;
            }
        }
        let Some((k, record)) = next else { break };
        if k != key {
            key.clear();
            key.extend_from_slice(k);
        }
        recs.add(record, addresses)?;
    }
    b.finish()?;
    g.hn_out.flush()?;
    g.links_out.flush()?;
    Ok(Grouped {
        hn,
        houses: g.houses,
        links,
        streets: g.streets,
        strings: g.strings.into_list(),
        ld: g.ld.into_list(),
        samples,
        docs: n_docs,
        n_streets,
        n_hidden,
        register_dupes: g.register_dupes,
        largest,
    })
}

/// The records of one street key.
#[derive(Default)]
struct Records {
    n: usize,
    bytes: usize,
    /// the address first in the dump, and its place there
    template: Option<(AddrRank, Place, u32)>,
    houses: Vec<HnTmp>,
    /// (`place_id`, the way, its address)
    ways: Vec<(u64, Place, u32)>,
}

impl Records {
    fn add(&mut self, record: &[u8], addresses: &Addresses) -> io::Result<()> {
        self.n += 1;
        self.bytes += record.len();
        let mut r = Reader::new(&record[1..]);
        match record[0] {
            R_ADDRESS => {
                let rank = u64::from_be_bytes(r.bytes(8)?.try_into().unwrap());
                if self.template.as_ref().is_none_or(|t| rank < t.0) {
                    let (p, addr) = read_place(&mut r)?;
                    self.template = Some((rank, p, addr));
                }
            }
            R_HOUSE => self.houses.push(read_house(&mut r, addresses)?),
            _ => {
                let id = r.varint()?;
                let (p, addr) = read_place(&mut r)?;
                self.ways.push((id, p, addr));
            }
        }
        Ok(())
    }

    /// An order that doesn't depend on the threads (the runs are sorted by records with
    /// provisional ids in them).
    fn sort(&mut self) {
        self.ways.sort_by(|(i, a, _), (j, b, _)| {
            (&a.osm, &a.key, &a.value, i).cmp(&(&b.osm, &b.key, &b.value, j))
        });
        // (coordinates as written: the order the house numbers of an index always had)
        let written = |v: f64| serde_json::to_string(&v).unwrap_or_default();
        self.houses.sort_by(|a, b| {
            a.hn.cmp(&b.hn)
                .then_with(|| {
                    if a.lon == b.lon { a.lon.total_cmp(&b.lon) } else { written(a.lon).cmp(&written(b.lon)) }
                })
                .then_with(|| {
                    if a.lat == b.lat { a.lat.total_cmp(&b.lat) } else { written(a.lat).cmp(&written(b.lat)) }
                })
                .then_with(|| (&a.pc, a.osm, a.place, a.ld).cmp(&(&b.pc, b.osm, b.place, b.ld)))
        });
    }
}

/// Step 2's state within a range of street keys.
struct Group {
    partition: u32,
    hn_out: BufWriter<File>,
    links_out: BufWriter<File>,
    houses: u32,
    streets: Vec<u32>,
    strings: Numbered<String>,
    ld: Numbered<(u32, u32)>,
    register_dupes: u64,
}

impl Group {
    /// Turns the records of one street key into documents: streets merged, house numbers
    /// attached.
    fn finish(&mut self, mut recs: Records) -> io::Result<Vec<Doc>> {
        recs.sort();
        let Records { template, houses: hns, ways, .. } = recs;
        // street ways → clusters of ways whose boxes (grown by ~300 m) touch
        let grow = 0.003;
        let boxes: Vec<[f64; 4]> = ways
            .iter()
            .map(|(_, p, _)| match p.extent {
                Some([w, n, e, s]) => [w - grow, s - grow, e + grow, n + grow],
                None => [p.lon - grow, p.lat - grow, p.lon + grow, p.lat + grow],
            })
            .collect();
        let mut cluster: Vec<usize> = (0..ways.len()).collect();
        fn root(c: &mut [usize], mut i: usize) -> usize {
            while c[i] != i {
                c[i] = c[c[i]];
                i = c[i];
            }
            i
        }
        let n = ways.len();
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
        let mut docs: Vec<Doc> = Vec::new();
        let mut gbox: Vec<[f64; 4]> = Vec::new();
        for members in groups.values() {
            let best = *members
                .iter()
                .max_by(|a, b| ways[**a].1.importance.total_cmp(&ways[**b].1.importance))
                .unwrap();
            let mut p = ways[best].1.clone();
            let mut bb = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
            // the ways of a street don't all carry the same name:xx tags: keep every one
            for &m in members {
                for (k, v) in &ways[m].1.names {
                    p.names.entry(k.clone()).or_insert_with(|| v.clone());
                }
            }
            for &m in members {
                let q = &ways[m].1;
                let [w, nn, e, s] = q.extent.unwrap_or([q.lon, q.lat, q.lon, q.lat]);
                bb = [bb[0].min(w), bb[1].min(s), bb[2].max(e), bb[3].max(nn)];
            }
            if members.len() > 1 && bb[2] > bb[0] && bb[3] > bb[1] {
                p.extent = Some([bb[0], bb[3], bb[2], bb[1]]);
            }
            gbox.push(bb);
            let pts =
                members.iter().filter(|&&m| m != best).map(|&m| (ways[m].1.lon, ways[m].1.lat)).collect();
            docs.push(Doc { pts, ..Doc::new(p, ways[best].2) });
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
                cells
                    .entry(((h.lon / 0.04).floor() as i64, (h.lat / 0.027).floor() as i64))
                    .or_default()
                    .push(h);
            }
            for (_, list) in cells {
                let Some((_, mut p, addr)) = template.clone() else { continue };
                let Some(street) = p.parts[0].take() else { continue };
                p.names = street;
                p.key = "highway".into();
                p.value = "residential".into();
                p.kind = "street".into();
                p.importance = 0.0;
                p.postcode = list.iter().find_map(|h| h.pc.clone());
                let (sx, sy) = list.iter().fold((0.0, 0.0), |(x, y), h| (x + h.lon, y + h.lat));
                p.lon = sx / list.len() as f64;
                p.lat = sy / list.len() as f64;
                docs.push(Doc { f: store::F_STREET | store::F_HIDDEN, ..Doc::new(p, addr) });
                assigned.push(list);
            }
        }
        let mut buf = Vec::with_capacity(store::HN_SIZE);
        for (doc, list) in docs.iter_mut().zip(assigned) {
            if list.is_empty() {
                continue;
            }
            let first = self.houses;
            let mut list = dedupe_register(list, &mut self.register_dupes);
            list.sort_by_cached_key(|h| text::norm_housenumber(&h.hn));
            let centre = store::tile(doc.p.lon, doc.p.lat, store::OFFLINE_ZOOM);
            for h in &list {
                let mut hb = [0u8; 4];
                if h.hn.len() <= 4 {
                    hb[..h.hn.len()].copy_from_slice(h.hn.as_bytes());
                } else {
                    hb[0] = 0xFF;
                    hb[1..4].copy_from_slice(&string_id(self.strings.get(h.hn.as_str()))?.to_le_bytes()[..3]);
                }
                let postcode = match &h.pc {
                    Some(pc) => string_id(self.strings.get(pc.as_str()))?,
                    None => u32::MAX,
                };
                // the house number of a named place: it points to its document (step 4)
                if let Some(place) = h.place {
                    self.links_out.write_all(&self.houses.to_le_bytes())?;
                    self.links_out.write_all(&place.to_le_bytes())?;
                }
                let rec = HnRec {
                    lon: store::enc_coord(h.lon),
                    lat: store::enc_coord(h.lat),
                    osm: if h.place.is_some() { store::HN_DOC_UNLINKED } else { h.osm },
                    hn: hb,
                    postcode,
                    parts: if h.ld == (0, 0) { 0 } else { self.ld.get(&h.ld) + 1 },
                };
                buf.clear();
                rec.write(&mut buf)?;
                self.hn_out.write_all(&buf)?;
                self.houses = self.houses.checked_add(1).filter(|n| *n < store::REV_HN).ok_or_else(|| {
                    other("more than 2^31 house numbers: the reverse grid can't address them")
                })?;
                // Include named places too: their house belongs to this street even though
                // they have no separate house-number entry in the reverse grid.
                let (x, y) =
                    store::tile(store::dec_coord(rec.lon), store::dec_coord(rec.lat), store::REV_ZOOM);
                let shift = store::REV_ZOOM - store::OFFLINE_ZOOM;
                let cell = (x >> shift, y >> shift);
                if cell != centre {
                    doc.cells.push(cell);
                }
            }
            doc.cells.sort_unstable();
            doc.cells.dedup();
            doc.houses = Some(Houses {
                partition: self.partition,
                first,
                count: list.len() as u32,
                street: self.streets.len() as u32,
            });
            self.streets.push(first);
            doc.f |= store::F_HAS_HN;
        }
        Ok(docs)
    }
}

/// A house number from an address register (`geocoder conflate`): no OSM object of its own.
fn is_register(h: &HnTmp) -> bool {
    h.osm == 0 && h.place.is_none()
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
fn string_id(id: u32) -> io::Result<u32> {
    if id > store::HN_MAX_ID {
        return Err(other("more than 2^24 postcodes and long house numbers"));
    }
    Ok(id)
}

/// The house numbers of the group partitions as one list, in the order of hn.bin, with their
/// final ids.
struct HouseList<'a> {
    groups: &'a [Grouped],
    /// per partition: the final id of each of its strings, and of its localities and districts
    strings: &'a [Vec<u32>],
    ld: &'a [Vec<u32>],
    /// (`place_id`, document) of the named places with a house number, sorted
    places: &'a [(u64, u32)],
    partition: usize,
    file: BufReader<File>,
    links: BufReader<File>,
    link: Option<(u32, u64)>,
    /// the next house number of the partition
    at: u32,
}

impl<'a> HouseList<'a> {
    fn open(
        groups: &'a [Grouped],
        strings: &'a [Vec<u32>],
        ld: &'a [Vec<u32>],
        places: &'a [(u64, u32)],
        partition: usize,
    ) -> io::Result<HouseList<'a>> {
        let g = &groups[partition];
        let mut list = HouseList {
            groups,
            strings,
            ld,
            places,
            partition,
            file: BufReader::with_capacity(1 << 20, File::open(&g.hn)?),
            links: BufReader::with_capacity(1 << 18, File::open(&g.links)?),
            link: None,
            at: 0,
        };
        list.next_link()?;
        Ok(list)
    }

    fn next_link(&mut self) -> io::Result<()> {
        let mut b = [0u8; 12];
        self.link = match self.links.read_exact(&mut b) {
            Ok(()) => Some((
                u32::from_le_bytes(b[..4].try_into().unwrap()),
                u64::from_le_bytes(b[4..].try_into().unwrap()),
            )),
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => None,
            Err(e) => return Err(e),
        };
        Ok(())
    }

    fn next(&mut self) -> io::Result<HnRec> {
        while self.at >= self.groups[self.partition].houses {
            *self = HouseList::open(self.groups, self.strings, self.ld, self.places, self.partition + 1)?;
        }
        let mut b = [0u8; store::HN_SIZE];
        self.file.read_exact(&mut b)?;
        let mut r = HnRec::read(&b);
        let strings = &self.strings[self.partition];
        if r.hn[0] == 0xFF {
            let id = u32::from_le_bytes([r.hn[1], r.hn[2], r.hn[3], 0]);
            r.hn[1..].copy_from_slice(&strings[id as usize].to_le_bytes()[..3]);
        }
        if r.postcode != u32::MAX {
            r.postcode = strings[r.postcode as usize];
        }
        if r.parts != 0 {
            r.parts = self.ld[self.partition][r.parts as usize - 1] + 1;
        }
        if let Some((_, place)) = self.link.filter(|l| l.0 == self.at) {
            if let Ok(i) = self.places.binary_search_by_key(&place, |p| p.0) {
                r.osm = store::HN_DOC | self.places[i].1 as u64;
            }
            self.next_link()?;
        }
        self.at += 1;
        Ok(r)
    }
}

/// A reverse point in sorter C: sorted by cell, then position, then target (a document before a
/// house number, the more important document first).
fn put_point(w: &mut Writer, lon: i32, lat: i32, target: u32) -> io::Result<()> {
    let (x, y) = store::tile(store::dec_coord(lon), store::dec_coord(lat), store::REV_ZOOM);
    let mut k = [0u8; 16];
    k[..4].copy_from_slice(&store::rev_cell(x, y).to_be_bytes());
    // (the sign bit flipped: negative numbers sort first)
    k[4..8].copy_from_slice(&(lon ^ i32::MIN).to_be_bytes());
    k[8..12].copy_from_slice(&(lat ^ i32::MIN).to_be_bytes());
    k[12..].copy_from_slice(&target.to_be_bytes());
    w.push(&k, &[])
}

fn read_point(k: &[u8]) -> Rev {
    let u = |i: usize| u32::from_be_bytes(k[i..i + 4].try_into().unwrap());
    Rev { cell: u(0), lon: u(4) as i32 ^ i32::MIN, lat: u(8) as i32 ^ i32::MIN, r: u(12) }
}

/// Records sampled to train info.bin's dictionary, its size and the compression level (a larger
/// dictionary gains little; level 15 takes 60 % of 19's time for 0.2 % more bytes, measured on
/// Luxembourg, and 12 half of 15's for 5 % more).
const INFO_SAMPLES: usize = 40_000;
const INFO_DICT_SIZE: usize = 112_640;
const INFO_LEVEL: i32 = 15;

/// Ranges of documents that are indexed on their own, each by one thread. (Not a multiple of
/// the threads: the index doesn't depend on their number.)
const DOC_PARTITIONS: usize = 16;

/// What step 3 needs besides the documents.
struct Indexer<'a> {
    addresses: &'a Addresses,
    brands: &'a BrandClasses,
    no_nearby: &'a std::collections::HashSet<u64>,
    /// first house number and first street of each group partition
    hn_base: &'a [u64],
    street_base: &'a [usize],
    /// the document of each street with house numbers
    street_docs: &'a [AtomicU32],
    docs: &'a File,
    dict: Option<&'a zstd::zstd_safe::CDict<'a>>,
    points: &'a Runs,
    point_buffer: usize,
    /// memory for the postings of one partition; a segment is written when they fill it
    text_mem: usize,
    fields: Fields,
    tmp: &'a Path,
}

/// What one range of documents wrote.
struct Indexed {
    base: u64,
    docs: u64,
    /// "key=value" and countries by their id in this range's docs.bin records
    kv: Vec<String>,
    countries: Vec<u32>,
    /// documents and house numbers per country (index as `countries`)
    counts: Vec<(u64, u64)>,
    places: Vec<(u64, u32)>,
    info: PathBuf,
    info_len: u64,
    raw_len: u64,
    segments: Vec<Index>,
}

impl Indexer<'_> {
    fn info(&self, d: &Doc) -> Info {
        let (p, a) = (&d.p, &self.addresses.list[d.addr as usize]);
        Info {
            o: p.osm.clone(),
            k: p.key.clone(),
            v: p.value.clone(),
            n: p.names.clone(),
            hn: p.housenumber.clone(),
            s: if d.f & store::F_STREET != 0 { None } else { p.parts[0].clone() },
            a: a.parts,
            pc: p.postcode.clone(),
            cc: self.addresses.countries[a.country as usize].code.to_uppercase(),
            x: p.extra.clone(),
            e: p.extent,
            h: d.houses.map(|h| (self.hn_base[h.partition as usize] + h.first as u64, h.count)),
            r: Vec::new(),
            t: a.terms,
            pts: d.pts.iter().take(64).map(|&(lon, lat)| [lon as f32, lat as f32]).collect(),
        }
    }

    fn text_writer(&self, name: &str) -> io::Result<SingleSegmentIndexWriter> {
        let index = Index::builder().schema(Fields::schema());
        let tokenizers = tantivy::tokenizer::TokenizerManager::default();
        tokenizers.register(TOKENIZER, TextAnalyzer::from(WhitespaceTokenizer::default()));
        index
            .tokenizers(tokenizers)
            .single_segment_index_writer(Scratch::create(&self.tmp.join(name))?, self.text_mem)
            .map_err(other)
    }

    /// Step 3 for one range of documents.
    fn index(&self, records: &crate::extsort::Partition, partition: usize) -> io::Result<Indexed> {
        use zstd::zstd_safe::{CCtx, CParameter};
        let zerr = |c: usize| other(format!("zstd: {}", zstd::zstd_safe::get_error_name(c)));
        let mut zstd = CCtx::create();
        for p in [
            CParameter::ChecksumFlag(false),
            CParameter::DictIdFlag(false),
            CParameter::ContentSizeFlag(true),
            CParameter::CompressionLevel(INFO_LEVEL),
        ] {
            zstd.set_parameter(p).map_err(zerr)?;
        }
        if let Some(d) = self.dict {
            zstd.ref_cdict(d).map_err(zerr)?;
        }
        let base = records.records_before()?;
        let info = self.tmp.join(format!("info-{partition}"));
        let mut info_out = BufWriter::with_capacity(1 << 20, File::create(&info)?);
        let mut points = self.points.writer(self.point_buffer);
        let mut text: Option<SingleSegmentIndexWriter> = None;
        let mut out = Indexed {
            base,
            docs: 0,
            kv: Vec::new(),
            countries: Vec::new(),
            counts: Vec::new(),
            places: Vec::new(),
            info,
            info_len: 0,
            raw_len: 0,
            segments: Vec::new(),
        };
        let mut kv_ids = Numbered(HashMap::new());
        let mut country_ids = Numbered(HashMap::new());
        let (mut json, mut packed) = (Vec::new(), Vec::new());
        let mut recs = Vec::with_capacity(1 << 20);
        let mut recs_at = base;
        let mut merged = records.read()?;
        while let Some((key, record)) = merged.next()? {
            let id = u32::try_from(base + out.docs)
                .ok()
                .filter(|i| *i < store::REV_HN)
                .ok_or_else(|| other("more than 2^31 documents"))?;
            let mut d = Doc::read(record)?;
            // The OSM supplement arrives after the dump. At this point we know about
            // restrictions missing from Photon, and still have the original dump position.
            if key[8] != 0
                && facilities::id(&d.p.osm, &d.p.key, &d.p.value).is_some()
                && self.no_nearby.contains(&u64::from_be_bytes(key[13..].try_into().unwrap()))
            {
                d.f |= store::F_NO_NEARBY;
            }
            let p = &d.p;
            let country = country_ids.get(&self.addresses.list[d.addr as usize].country) as usize;
            if country == out.counts.len() {
                out.counts.push((0, 0));
            }
            out.counts[country].0 += 1;

            json.clear();
            serde_json::to_writer(&mut json, &self.info(&d))?;
            packed.clear();
            packed.reserve(zstd::zstd_safe::compress_bound(json.len()));
            zstd.compress2(&mut packed, &json).map_err(zerr)?;
            // the frames are stored without their magic number
            let frame = packed
                .strip_prefix(&crate::engine::ZSTD_MAGIC)
                .ok_or_else(|| other("no zstd magic number"))?;
            info_out.write_all(frame)?;
            // (kv, country and info_off: of this range, see `finish_docs`)
            let doc = store::Doc {
                lon: store::enc_coord(p.lon),
                lat: store::enc_coord(p.lat),
                importance: p.importance as f32,
                kv: kv_ids.get(format!("{}={}", p.key, p.value).as_str()),
                country: u16::try_from(country).map_err(other)?,
                kind: store::kind_index(&p.kind),
                flags: d.f,
            };
            DocRec { doc, info_off: out.info_len, info_len: frame.len() as u32 }.write(&mut recs);
            out.info_len += frame.len() as u64;
            out.raw_len += json.len() as u64;
            if recs.len() >= 1 << 20 {
                self.docs.write_all_at(&recs, recs_at * store::DOC_SIZE as u64)?;
                recs_at += (recs.len() / store::DOC_SIZE) as u64;
                recs.clear();
            }

            // reverse points: the document itself (not hidden streets); its house numbers
            // follow in step 4
            if d.f & (store::F_HIDDEN | store::F_CATEGORY_ONLY) == 0 {
                for (lon, lat) in std::iter::once((p.lon, p.lat)).chain(d.pts.iter().copied()) {
                    put_point(&mut points, store::enc_coord(lon), store::enc_coord(lat), id)?;
                }
            }
            if let Some(h) = d.houses {
                out.counts[country].1 += u64::from(h.count);
                let street = self.street_base[h.partition as usize] + h.street as usize;
                self.street_docs[street].store(id, Ordering::Relaxed);
            }
            if key[8] != 0 && p.housenumber.is_some() {
                out.places.push((u64::from_be_bytes(key[13..].try_into().unwrap()), id));
            }

            if out.docs % 256 == 0 && text.as_ref().is_some_and(|t| t.mem_usage() > self.text_mem) {
                out.segments.extend(text.take().map(|t| t.finalize()).transpose().map_err(other)?);
            }
            let writer = match &mut text {
                Some(t) => t,
                None => text.insert(self.text_writer(&format!("text-{partition}-{}", out.segments.len()))?),
            };
            writer.add_document(self.text(&d, id)).map_err(other)?;
            out.docs += 1;
        }
        self.docs.write_all_at(&recs, recs_at * store::DOC_SIZE as u64)?;
        info_out.flush()?;
        points.finish()?;
        out.segments.extend(text.map(|t| t.finalize()).transpose().map_err(other)?);
        out.kv = kv_ids.into_list();
        out.countries = country_ids.into_list();
        Ok(out)
    }

    /// What the text index gets for a document: words and prefixes with spaces between them
    /// (a repeated one doesn't matter: the postings only say which documents have it).
    fn text(&self, d: &Doc, id: u32) -> TantivyDocument {
        let (f, p, address) = (&self.fields, &d.p, &self.addresses.list[d.addr as usize]);
        let country = &self.addresses.countries[address.country as usize];
        let (mut nf, mut n) = (Vec::new(), Vec::new());
        for v in p.names.values() {
            add_words(v, &mut nf, &mut n);
        }
        let (mut cf, mut c) = (Vec::new(), Vec::new());
        // (a street's own name is no context)
        if d.f & store::F_STREET == 0 {
            for v in p.parts[0].iter().flat_map(|names| names.values()) {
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
        let (mut cf, mut c) = (cf.join(" "), c.join(" "));
        let parts = address.parts.iter().filter(|i| **i != 0).map(|i| &self.addresses.words[*i as usize - 1]);
        for w in parts.chain([&country.words]) {
            for (all, more) in [(&mut cf, &w.full), (&mut c, &w.prefixes)] {
                all.push(' ');
                all.push_str(more);
            }
        }
        let clean = |s: &str| s.replace(char::is_whitespace, "_");
        let (key, value) = (clean(&p.key), clean(&p.value));
        let mut tags = vec![
            format!("k:{key}"),
            format!("v:{value}"),
            format!("kv:{key}={value}"),
            format!("type:{}", p.kind),
        ];
        for (flag, tag) in [
            (store::F_STREET, "street"),
            (store::F_HIDDEN, "hidden"),
            (store::F_HAS_HN, "hn"),
            (store::F_POSTCODE, "postcode"),
        ] {
            if d.f & flag != 0 {
                tags.push(tag.into());
            }
        }
        if !country.code.is_empty() {
            tags.push(format!("cc:{}", country.code));
        }
        if d.f & store::F_CATEGORY_ONLY == 0 {
            tags.extend(brand::terms(p, self.brands));
        }
        let mut cells: Vec<String> = store::CELL_LEVELS
            .iter()
            .map(|&z| {
                let (x, y) = store::tile(p.lon, p.lat, z);
                store::cell_term(z, x, y)
            })
            .collect();
        cells.extend(d.cells.iter().map(|&(x, y)| store::house_cell_term(x, y)));
        let mut doc = TantivyDocument::default();
        doc.add_text(f.n, n.join(" "));
        doc.add_text(f.nf, nf.join(" "));
        if d.f & store::F_CATEGORY_ONLY == 0 {
            doc.add_text(f.c, c);
            doc.add_text(f.cf, cf);
        }
        doc.add_text(f.t, tags.join(" "));
        doc.add_text(f.g, cells.join(" "));
        doc.add_u64(f.id, id as u64);
        doc
    }
}

fn add_words(s: &str, full: &mut Vec<String>, pre: &mut Vec<String>) {
    for w in text::words(s) {
        text::prefixes(&w, pre);
        full.push(w);
    }
}

/// Puts the ranges' records together: docs.bin's ids of tags and countries (in the order of
/// their first document) and offsets, info.bin, and the counts in `meta`.
fn finish_docs(
    ranges: &[Indexed],
    addresses: &Addresses,
    docs: &File,
    opts: &Options,
    meta: &mut Meta,
) -> io::Result<()> {
    let (mut kv, mut countries) = (Numbered(HashMap::new()), Numbered(HashMap::new()));
    let mut maps = Vec::new();
    let mut info_base = 0u64;
    for r in ranges {
        let kv: Vec<u32> = r.kv.iter().map(|s| kv.get(s.as_str())).collect();
        let cc: Vec<u32> = r.countries.iter().map(|c| countries.get(c)).collect();
        meta.country_docs.resize(countries.0.len(), 0);
        meta.country_housenumbers.resize(countries.0.len(), 0);
        for (c, (docs, houses)) in cc.iter().zip(&r.counts) {
            meta.country_docs[*c as usize] += docs;
            meta.country_housenumbers[*c as usize] += houses;
        }
        maps.push((kv, cc, info_base));
        info_base += r.info_len;
    }
    meta.kv = kv.into_list();
    meta.country_codes =
        countries.into_list().into_iter().map(|c| addresses.countries[c as usize].code.clone()).collect();
    par_map(opts.threads, ranges.len(), |i| {
        let (r, (kv, cc, info_base)) = (&ranges[i], &maps[i]);
        let (mut at, end) = (r.base, r.base + r.docs);
        let (mut buf, mut out) = (Vec::new(), Vec::new());
        while at < end {
            let n = (end - at).min(1 << 15);
            buf.resize(n as usize * store::DOC_SIZE, 0);
            docs.read_exact_at(&mut buf, at * store::DOC_SIZE as u64)?;
            out.clear();
            for b in buf.chunks(store::DOC_SIZE) {
                let d = DocRec::read(b);
                let doc =
                    store::Doc { kv: kv[d.kv as usize], country: cc[d.country as usize] as u16, ..d.doc };
                DocRec { doc, info_off: d.info_off + info_base, ..d }.write(&mut out);
            }
            docs.write_all_at(&out, at * store::DOC_SIZE as u64)?;
            at += n;
        }
        Ok(())
    })?;
    let mut info = File::create(opts.out.join("info.bin"))?;
    for r in ranges {
        append(&mut info, &r.info)?;
    }
    Ok(())
}

/// Moves a temporary file to the end of another (the kernel copies it).
fn append(out: &mut File, part: &Path) -> io::Result<u64> {
    let n = io::copy(&mut File::open(part)?, out)?;
    fs::remove_file(part)?;
    Ok(n)
}

/// One text index of the segments of all document ranges, in the order of the documents.
fn merge_text(segments: &[Index], dir: &Path) -> io::Result<()> {
    let _ = fs::remove_dir_all(dir);
    fs::create_dir_all(dir)?;
    let mut all = Vec::new();
    for index in segments {
        all.extend(index.searchable_segments().map_err(other)?);
    }
    let filter = all.iter().map(|_| None).collect();
    let target = MmapDirectory::open(dir).map_err(other)?;
    if all.is_empty() {
        Index::create(target, Fields::schema(), IndexSettings::default()).map_err(other)?;
    } else {
        merge_filtered_segments(&all, IndexSettings::default(), filter, target).map_err(other)?;
    }
    Ok(())
}

/// Step 4 for one group partition: the blocks of hn.bin that begin in it (the last one takes
/// the first house numbers of the next partition), into files of its own; and the points of
/// these house numbers. Returns the files and the size of the packed blocks.
fn pack_houses(
    mut list: HouseList,
    base: u64,
    total: u64,
    points: &mut Writer,
    tmp: &Path,
) -> io::Result<(PathBuf, PathBuf, u64)> {
    let block_size = store::HN_BLOCK as u64;
    let partition = list.partition;
    let (hn, blocks) = (tmp.join(format!("hnpacked-{partition}")), tmp.join(format!("hnblocks-{partition}")));
    let mut hn_out = BufWriter::with_capacity(1 << 20, File::create(&hn)?);
    let mut blocks_out = BufWriter::with_capacity(1 << 20, File::create(&blocks)?);
    let end = base + list.groups[partition].houses as u64;
    let mut at = base.next_multiple_of(block_size);
    if at < end {
        for _ in base..at {
            list.next()?;
        }
    }
    let mut block: Vec<HnRec> = Vec::with_capacity(store::HN_BLOCK);
    let (mut buf, mut off) = (Vec::new(), 0u64);
    while at < end {
        block.clear();
        for i in at..total.min(at + block_size) {
            let r = list.next()?;
            // (a named place has its own point, and a house only that of its first address)
            if r.osm & store::HN_DOC == 0 {
                put_point(points, r.lon, r.lat, store::REV_HN | i as u32)?;
            }
            block.push(r);
        }
        buf.clear();
        store::pack_hn_block(&block, &mut buf)?;
        blocks_out.write_all(&off.to_le_bytes())?;
        hn_out.write_all(&buf)?;
        off += buf.len() as u64;
        at += block_size;
    }
    hn_out.flush()?;
    blocks_out.flush()?;
    Ok((hn, blocks, off))
}

/// Step 5: rev.bin and revcells.bin. Returns the number of points and cells.
fn write_points(points: &crate::extsort::Sorted, opts: &Options) -> io::Result<(u64, u64)> {
    // (a cell's points are in one range)
    let ranges = points.partitions(opts.threads * 4, 4);
    let parts = par_map(opts.threads, ranges.len(), |i| {
        let (rev, cells) = (opts.tmp.join(format!("rev-{i}")), opts.tmp.join(format!("revcells-{i}")));
        let mut rev_out = BufWriter::with_capacity(1 << 20, File::create(&rev)?);
        let mut cells_out = BufWriter::with_capacity(1 << 20, File::create(&cells)?);
        let mut first = ranges[i].records_before()?;
        let mut n_cells = 0u64;
        let mut cell: Vec<Rev> = Vec::new();
        let (mut buf, mut cells_buf) = (Vec::new(), Vec::new());
        let mut merged = ranges[i].read()?;
        loop {
            let next = merged.next()?.map(|(k, _)| read_point(k));
            if cell.first().is_some_and(|c| next.is_none_or(|n| n.cell != c.cell)) {
                buf.clear();
                cells_buf.clear();
                store::write_rev_cell(&cell, first, &mut buf, &mut cells_buf)?;
                rev_out.write_all(&buf)?;
                cells_out.write_all(&cells_buf)?;
                first += cell.len() as u64;
                n_cells += 1;
                cell.clear();
            }
            match next {
                Some(r) => cell.push(r),
                None => break,
            }
        }
        rev_out.flush()?;
        cells_out.flush()?;
        Ok((rev, cells, first, n_cells))
    })?;
    let mut rev_out = File::create(opts.out.join("rev.bin"))?;
    let mut cells_out = File::create(opts.out.join("revcells.bin"))?;
    let (mut n_points, mut n_cells) = (0, 0);
    for (rev, cells, end, n) in parts {
        append(&mut rev_out, &rev)?;
        append(&mut cells_out, &cells)?;
        (n_points, n_cells) = (end, n_cells + n);
    }
    let mut end = Vec::new();
    store::write_rev_end(n_points, &mut end)?;
    cells_out.write_all(&end)?;
    Ok((n_points, n_cells))
}

/// A table of variable-length records (`store::Table`), written in order.
struct Table {
    data: BufWriter<File>,
    idx: BufWriter<File>,
    off: u64,
    count: u64,
}

impl Table {
    fn create(dir: &Path, name: &str) -> io::Result<Table> {
        let mut idx = BufWriter::new(File::create(dir.join(format!("{name}.idx")))?);
        idx.write_all(&0u64.to_le_bytes())?;
        let data = BufWriter::new(File::create(dir.join(format!("{name}.bin")))?);
        Ok(Table { data, idx, off: 0, count: 0 })
    }

    fn push(&mut self, record: &[u8]) -> io::Result<()> {
        self.data.write_all(record)?;
        self.off += record.len() as u64;
        self.count += 1;
        self.idx.write_all(&self.off.to_le_bytes())
    }

    /// The number of records.
    fn finish(mut self) -> io::Result<u64> {
        self.data.flush()?;
        self.idx.flush()?;
        Ok(self.count)
    }
}

/// Writes a table of the partitions' own texts, each once, in order of their first use, and
/// returns per partition the final id of each of its ids.
fn merge_ids<'a, T: std::hash::Hash + Eq + ToOwned>(
    lists: impl Iterator<Item = &'a [T]>,
    table: &mut Table,
    record: impl Fn(&T) -> Vec<u8>,
) -> io::Result<Vec<Vec<u32>>>
where
    T: 'a,
{
    let mut ids: HashMap<&T, u32> = HashMap::new();
    lists
        .map(|list| {
            list.iter()
                .map(|v| {
                    let next = ids.len() as u32;
                    match ids.entry(v) {
                        std::collections::hash_map::Entry::Occupied(e) => Ok(*e.get()),
                        std::collections::hash_map::Entry::Vacant(e) => {
                            e.insert(next);
                            table.push(&record(v))?;
                            string_id(next)
                        }
                    }
                })
                .collect()
        })
        .collect()
}

/// The start of each part when they are put one after the other, and the end of the last.
fn starts(sizes: impl Iterator<Item = u64>) -> Vec<u64> {
    let mut at = 0;
    let mut out = vec![0];
    out.extend(sizes.map(|n| {
        at += n;
        at
    }));
    out
}

pub fn build(input: impl Read, opts: &Options) -> io::Result<()> {
    let start = Instant::now();
    sample_rss();
    if opts.out.join("meta.json").exists() {
        return Err(other(format!(
            "{} already holds an index: build into a new directory",
            opts.out.display()
        )));
    }
    fs::create_dir_all(&opts.out)?;
    fs::create_dir_all(&opts.tmp)?;
    let mem = opts.mem_mb << 20;
    let threads = opts.threads.clamp(1, 64);
    let cfg = Config {
        languages: opts.languages.clone(),
        place_languages: opts.place_languages.clone(),
        extra_tags: opts.extra_tags.iter().cloned().collect(),
    };
    let extra_names = match &opts.names {
        Some(path) => names::Names::parse(&fs::read_to_string(path)?)?,
        None => names::Names::default(),
    };

    // ---- 1. parse ----
    let (parts, codes) = (Ids::default(), Ids::default());
    let (areas, addresses) = (Ids::default(), Ids::default());
    let (sa, sb) = (Runs::new(&opts.tmp, "a"), Runs::new(&opts.tmp, "b"));
    let shared = Parse {
        cfg: &cfg,
        extra_names: &extra_names,
        parts: &parts,
        countries: &codes,
        areas: &areas,
        addresses: &addresses,
        ways_and_houses: &sa,
        docs: &sb,
        buffer: mem / 4 / threads,
        addr_cap: (mem / 16 / 128 / threads).max(10_000),
        chunk: (mem / 16 / threads).clamp(1 << 16, CHUNK),
    };
    let (n_lines, parsed) = parse(input, &shared, threads, &start)?;
    let sum = |f: fn(&Parsed) -> u64| parsed.iter().map(f).sum::<u64>();
    let (n_places, n_houses, n_dropped, n_bad) =
        (sum(|p| p.places), sum(|p| p.houses), sum(|p| p.dropped), sum(|p| p.bad));
    log(
        &start,
        &format!(
            "parsed {n_lines} lines: {n_places} named places, {n_houses} house numbers, {n_dropped} unnamed without street dropped, {n_bad} bad lines"
        ),
    );
    if n_lines == 0 || n_bad as f64 > opts.max_bad_ratio * n_lines as f64 {
        return Err(other(format!(
            "{n_bad} of {n_lines} input lines could not be parsed (limit {}): truncated or wrong dump?",
            opts.max_bad_ratio
        )));
    }
    let mut parsed = parsed;
    let mut facilities = facilities::Facilities::default();
    for (id, pos, public) in parsed.iter_mut().flat_map(|p| std::mem::take(&mut p.facilities)) {
        facilities.record(id, pos, public);
    }
    let mut added_facilities = 0;
    if let Some(path) = &opts.facilities {
        let mut parser = Parser::new(&shared);
        facilities.add_missing(BufReader::new(File::open(path)?), &cfg, |p| {
            added_facilities += 1;
            let pos = place_id(n_lines + added_facilities, 0);
            let addr = parser.address(&p)?;
            parser.document(p, addr, pos)?;
            Ok(pos)
        })?;
        parsed.push(parser.finish()?);
    }
    let no_nearby = facilities.into_excluded();
    log(
        &start,
        &format!(
            "{added_facilities} facilities added, {} restricted or duplicate records excluded from Nearby",
            no_nearby.len()
        ),
    );
    if extra_names.len() > 0 {
        let shared = Parse { extra_names: &names::Names::default(), ..shared };
        let mut parser = Parser::new(&shared);
        let (n_names, mut added) = (extra_names.len(), 0u64);
        for p in extra_names.missing() {
            added += 1;
            parser.place(p, place_id(n_lines + added_facilities + added, 0), None)?;
        }
        parsed.push(parser.finish()?);
        log(
            &start,
            &format!("{n_names} names from other sources, {added} of them for places not in the dump"),
        );
    }
    let mut data_timestamp = String::new();
    let (mut brands, mut municipalities) = (BrandStats::default(), Municipalities::default());
    let mut samples = Vec::new();
    let mut country_lines = Vec::new();
    for p in parsed {
        if data_timestamp.is_empty() || (!p.timestamp.is_empty() && p.timestamp < data_timestamp) {
            data_timestamp = p.timestamp;
        }
        brands.merge(p.brands);
        municipalities.merge(p.municipalities);
        samples.push(p.samples);
        country_lines.extend(p.countries);
    }
    // (in the order of the dump: a later line's names replace an earlier one's)
    country_lines.sort_by_key(|(line, ..)| *line);
    let mut countries: BTreeMap<String, Names> = BTreeMap::new();
    for (_, cc, names) in country_lines {
        countries.entry(cc).or_default().extend(names);
    }
    let brand_classes = brands.classes();
    log(&start, &format!("{} brands with classes of their own", brand_classes.len()));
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
    let (addresses, n_parts, n_terms) =
        number_addresses(parts, codes, areas, municipalities, addresses, &countries, opts)?;
    log(&start, &format!("{} addresses of {n_parts} names, {n_terms} address terms", addresses.list.len()));

    // ---- 2. group streets, write house numbers ----
    let sa = sa.finish();
    let ranges = sa.partitions(threads * 4, usize::MAX);
    // (merged range by range: a sample is ~15 MB)
    let samples = Mutex::new(Samples::merge(samples));
    let groups = par_map(threads, ranges.len(), |i| {
        let mut g = group(&ranges[i], i as u32, &addresses, &sb, mem / 4 / threads, &opts.tmp)?;
        let mut all = samples.lock().unwrap();
        *all = Samples::merge([std::mem::take(&mut *all), std::mem::take(&mut g.samples)]);
        Ok(g)
    })?;
    drop(ranges);
    drop(sa);
    let hn_base = starts(groups.iter().map(|g| g.houses as u64));
    let street_base: Vec<usize> =
        starts(groups.iter().map(|g| g.streets.len() as u64)).into_iter().map(|n| n as usize).collect();
    let (n_houses, n_hn_streets) = (hn_base[groups.len()], street_base[groups.len()]);
    if n_houses >= store::REV_HN as u64 {
        return Err(other("more than 2^31 house numbers: the reverse grid can't address them"));
    }
    let sum = |f: fn(&Grouped) -> u64| groups.iter().map(f).sum::<u64>();
    let largest = groups.iter().map(|g| &g.largest).max().cloned().unwrap_or_default();
    log(
        &start,
        &format!(
            "grouped: {} street documents ({} streets, {} hidden), {n_houses} house numbers ({} register duplicates dropped); largest group {} records, {} MB ({})",
            sum(|g| g.docs),
            sum(|g| g.n_streets),
            sum(|g| g.n_hidden),
            sum(|g| g.register_dupes),
            largest.1,
            largest.0 >> 20,
            largest.2
        ),
    );

    // ---- 3. documents in importance order ----
    let sb = sb.finish();
    let sc = Runs::new(&opts.tmp, "c");
    let street_docs: Vec<AtomicU32> = (0..n_hn_streets).map(|_| AtomicU32::new(u32::MAX)).collect();
    let docs = OpenOptions::new().read(true).write(true).create_new(true).open(opts.out.join("docs.bin"))?;
    let mut indexer = Indexer {
        addresses: &addresses,
        brands: &brand_classes,
        no_nearby: &no_nearby,
        hn_base: &hn_base,
        street_base: &street_base,
        street_docs: &street_docs,
        docs: &docs,
        dict: None,
        points: &sc,
        point_buffer: mem / 8 / threads,
        // (tantivy's writer addresses at most 4 GB)
        text_mem: (mem / 3 / threads).clamp(15 << 20, 3 << 30),
        fields: Fields::new(&Fields::schema()),
        tmp: &opts.tmp,
    };
    let samples = samples.into_inner().unwrap().0.into_sorted_vec();
    let infos = samples
        .iter()
        .map(|(_, _, doc)| Ok(serde_json::to_vec(&indexer.info(&Doc::read(doc)?))?))
        .collect::<io::Result<Vec<_>>>()?;
    // (none for a tiny index)
    let dict = if infos.len() >= 100 { zstd::dict::from_samples(&infos, INFO_DICT_SIZE).ok() } else { None };
    let dict = dict.unwrap_or_default();
    fs::write(opts.out.join("info.dict"), &dict)?;
    let cdict = (!dict.is_empty()).then(|| zstd::zstd_safe::CDict::create(&dict, INFO_LEVEL));
    indexer.dict = cdict.as_ref();
    drop(infos);
    let mut keys: Vec<Vec<u8>> = samples.iter().map(|(_, key, _)| key.to_vec()).collect();
    drop(samples);
    keys.sort_unstable();
    let keys =
        (1..DOC_PARTITIONS).filter_map(|i| keys.get(i * keys.len() / DOC_PARTITIONS).cloned()).collect();
    let ranges = sb.split_at(keys);
    let mut indexed = par_map(threads, ranges.len(), |i| {
        let r = indexer.index(&ranges[i], i)?;
        log(&start, &format!("indexed documents {} to {}", r.base, r.base + r.docs));
        Ok(r)
    })?;
    drop(ranges);
    drop(sb);
    let n_docs: u64 = indexed.iter().map(|r| r.docs).sum();
    finish_docs(&indexed, &addresses, &docs, opts, &mut meta)?;
    let bytes = |f: fn(&Indexed) -> u64| indexed.iter().map(f).sum::<u64>();
    log(
        &start,
        &format!(
            "indexed {n_docs} documents; info.bin: {} bytes compressed to {}",
            bytes(|r| r.raw_len),
            bytes(|r| r.info_len)
        ),
    );

    // ---- 4. text index merged, house numbers packed ----
    let mut strings_table = Table::create(&opts.out, "strings")?;
    let strings =
        merge_ids(groups.iter().map(|g| &g.strings[..]), &mut strings_table, |s| s.as_bytes().to_vec())?;
    let mut ld_table = Table::create(&opts.out, "hnparts")?;
    let ld = merge_ids(groups.iter().map(|g| &g.ld[..]), &mut ld_table, |(locality, district)| {
        let json = |id: u32| if id == 0 { &b"null"[..] } else { &addresses.parts[id as usize - 1] };
        [b"[", json(*locality), b",", json(*district), b"]"].concat()
    })?;
    ld_table.finish()?;
    let mut hs = BufWriter::new(File::create(opts.out.join("hnstreets.bin"))?);
    let firsts =
        groups.iter().zip(&hn_base).flat_map(|(g, base)| g.streets.iter().map(move |f| *base as u32 + f));
    for (first, doc) in firsts.zip(&street_docs) {
        hs.write_all(&first.to_le_bytes())?;
        hs.write_all(&doc.load(Ordering::Relaxed).to_le_bytes())?;
    }
    hs.flush()?;
    let mut places: Vec<(u64, u32)> =
        indexed.iter_mut().flat_map(|r| std::mem::take(&mut r.places)).collect();
    places.sort_unstable();
    let segments: Vec<Index> = indexed.into_iter().flat_map(|r| r.segments).collect();
    let n_segments = segments.len();
    let tdir = opts.out.join("tantivy");
    // (task 0: the text index, one thread; the others: the house numbers)
    let packed = par_map(threads, groups.len() + 1, |i| {
        let Some(i) = i.checked_sub(1) else {
            merge_text(&segments, &tdir)?;
            log(&start, &format!("text index: {n_segments} segments merged"));
            return Ok(None);
        };
        let list = HouseList::open(&groups, &strings, &ld, &places, i)?;
        let mut points = sc.writer(mem / 8 / threads);
        let packed = pack_houses(list, hn_base[i], n_houses, &mut points, &opts.tmp)?;
        points.finish()?;
        Ok(Some(packed))
    })?;
    drop(segments);
    let mut hn_out = File::create(opts.out.join("hn.bin"))?;
    let mut blocks_out = BufWriter::with_capacity(1 << 20, File::create(opts.out.join("hnblocks.bin"))?);
    let mut hn_bytes = 0u64;
    for (hn, blocks, size) in packed.into_iter().flatten() {
        append(&mut hn_out, &hn)?;
        for off in fs::read(&blocks)?.chunks(8) {
            let off = hn_bytes + u64::from_le_bytes(off.try_into().unwrap());
            blocks_out.write_all(&off.to_le_bytes())?;
        }
        fs::remove_file(&blocks)?;
        hn_bytes += size;
    }
    blocks_out.write_all(&hn_bytes.to_le_bytes())?;
    blocks_out.flush()?;
    for g in &groups {
        fs::remove_file(&g.hn)?;
        fs::remove_file(&g.links)?;
    }
    log(
        &start,
        &format!(
            "hn.bin: {n_houses} house numbers in {hn_bytes} bytes; {} named places have one",
            places.len()
        ),
    );

    // ---- 5. reverse grid ----
    let (n_rev, n_cells) = write_points(&sc.finish(), opts)?;

    meta.docs = n_docs;
    meta.housenumbers = n_houses;
    meta.rev_points = n_rev;
    meta.rev_cells = n_cells;
    meta.hn_streets = n_hn_streets as u64;
    meta.offline_zoom = store::OFFLINE_ZOOM;
    meta.parts = n_parts;
    meta.strings = strings_table.finish()?;
    meta.data_timestamp = data_timestamp;
    meta.built = format!(
        "{}",
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
    );
    fs::write(opts.out.join("meta.json"), serde_json::to_vec_pretty(&meta)?)?;
    log(
        &start,
        &format!(
            "done: {n_docs} documents, {n_houses} house numbers, {n_rev} reverse points, peak RSS {:.0} MB (own memory {} MB, mapped files {} MB)",
            peak_rss_mb(),
            PEAK_ANON_MB.load(Ordering::Relaxed),
            PEAK_FILE_MB.load(Ordering::Relaxed)
        ),
    );
    Ok(())
}
