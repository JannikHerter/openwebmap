//! The search's index as a static file: a pack (owm-store) that is read a few blocks at a time,
//! on the user's device. `tools/search-pack` writes it from the server's index.
//!
//! What it is built around: a round trip costs more than some kilobytes, so
//!
//! - a place stands whole wherever it is found, under each word of its names. A list of ids
//!   would need another round trip for the names, and sixty blocks for sixty places. The other
//!   words of the query are compared with the place itself, so one list of the rarest word is
//!   enough, however common the others are.
//! - blocks know where the blocks below them are (`Link`), so there is no directory to load.
//!
//! | section  | what | loaded |
//! |---|---|---|
<<<<<<< HEAD
//! | `search` | its `meta`: names of countries, key=value table, areas, first words of the pages | with the root |
//! | `pages`  | the entries of the tree (`tree.rs`) and the words of addresses (`words.rs`) | per word |
//! | `tree`   | places by word, the best known first | per letter |
//! | `areas`  | places by area and word (`area.rs`) | around the map, and in a town the query names |
=======
//! | `search` | its `meta`: names of countries, key=value table, areas, what the pages begin with | with the root |
//! | `pages`  | the entries of the tree (`tree.rs`) and the words of addresses (`words.rs`) | per word |
//! |          | the words for a kind of place ("kino", `kinds.rs`), which the ranking asks for | one page per search |
//! | `tree`   | places by word, the best known first | per letter |
//! | `areas`  | places by area and word (`area.rs`) | around the map, and in a town the query names |
//! |          | their websites, phone numbers and the like (`details.rs`) | for the places shown |
>>>>>>> t3/search-small-tables
//! | `houses` | house numbers by street (`houses.rs`) | for the streets found |
//!
//! It isn't the server's index in another form: of a word that very many places have it knows
//! the best known ones, those around the map, and those in the towns the query names.

pub mod area;
<<<<<<< HEAD
=======
pub mod details;
>>>>>>> t3/search-small-tables
pub mod houses;
pub mod place;
pub mod request;
mod shelf;
pub mod slips;
pub mod tree;
pub mod words;

use std::cell::{Cell, RefCell};
<<<<<<< HEAD
use std::collections::{BTreeMap, HashMap, HashSet};
=======
use std::collections::BTreeMap;
use std::ops::Range;
>>>>>>> t3/search-small-tables
use std::rc::Rc;
use std::sync::Arc;

use owm_store::{Codec, Link, PackId, Reader, Stop, Store, unpack};

<<<<<<< HEAD
=======
use crate::angle;
>>>>>>> t3/search-small-tables
use crate::api;
use crate::countries::{Rules, country_words, indexed_names, texts};
use crate::index::{Answer, Ask, Cells, Field, Filter, First, Index, Need, Part, Point, Typo, Typos};
use crate::json;
<<<<<<< HEAD
use crate::model::{self, Doc, House, Info, Meta, Names, REV_ZOOM, tile};
use crate::search::{TagFilter, TagKind, Target, dist_km, tags_pass};
use crate::sort::{sort, sort_by};
use crate::text;
use crate::weights::Weights;

use area::{Area, Bucket, Header, Starts};
=======
use crate::map::{HashMap, HashSet};
use crate::model::{self, Doc, House, Info, Meta, Names, REV_ZOOM, tile};
use crate::search::{MAX_QUERY_CHARS, MAX_RADIUS_KM, TagFilter, TagKind, Target, dist_km, tags_pass};
use crate::sort::{sort, sort_by};
use crate::text;
use crate::translit;
use crate::weights::Weights;

use area::{Area, Bucket, Header, PlacePoints, Starts};
>>>>>>> t3/search-small-tables
use houses::{IN_SHEET, Sheet};
use place::{Parts, Place, Rare, Shared};
use shelf::Shelf;
use slips::Meant;
use tree::{Branch, Entry, Kind, Page, Pages};
use words::Word;

<<<<<<< HEAD
pub const VERSION: u16 = 4;
=======
pub const VERSION: u16 = 8;
>>>>>>> t3/search-small-tables

/// How much is loaded for a query. The numbers are from measuring (docs/research, search pack).
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// places in the areas around the map, for one or two letters and for more, and how many areas
    /// at most
    pub short_places: u32,
    pub near_places: u32,
    pub near_areas: usize,
<<<<<<< HEAD
=======
    /// places in the areas around a village that the query names
    pub village_places: u32,
>>>>>>> t3/search-small-tables
    /// blocks per area for a word that has just begun
    pub buckets: usize,
    /// … and for one with a typo
    pub like: usize,
    /// bytes below a word's own node, if it is the only word, and if there are others
    pub alone: u64,
    pub together: u64,
    /// … and there is no map
    pub anywhere: u64,
    /// parts around the map of words that have more places than that
    pub parts: usize,
    /// areas of a town the query names, while its last word is being typed, and after
    pub typing_areas: usize,
    pub named_areas: usize,
<<<<<<< HEAD
=======
    /// so many words are tried as the town, one after the other
    pub towns: usize,
>>>>>>> t3/search-small-tables
    /// a town in at most so many areas is looked for as a name there too
    pub small_town: usize,
    /// … and when its words may have typos
    pub typo_areas: usize,
    /// `near_places` when the words may have typos. More, as the tree doesn't find those: what is
    /// written right is found there, however far it is.
    pub typo_places: u32,
    /// words that one with a slip may mean, and bytes loaded for them
    pub meant: usize,
    /// … also for one that is a word as typed, if fewer places have it than this
    pub rare: u32,
    pub meant_bytes: u64,
    /// … and areas of a town for those that have more places
    pub meant_areas: usize,
    /// streets of the typed name whose house numbers are loaded
    pub streets: usize,
    /// sheets of houses around the map, for the streets of "17, Rue"
    pub near_sheets: usize,
    /// places nearest to a point that are looked at whatever they are, and places in the areas
    /// they are taken from (about ten areas)
    pub nearest: usize,
    pub nearest_of: u32,
    /// places and points a search looks at before it leaves out what is optional. A count and
    /// no clock: the same question has the same answer on every device.
    pub work: u64,
<<<<<<< HEAD
=======
    /// stored bytes of the areas' headers and lists of places that a search for a kind of place takes, the
    /// nearest areas' first. (Up to twice as many are loaded: the headers come first.)
    pub tagged: usize,
    /// bytes of memory that a search may take, about. None on a sound pack comes near it: a damaged one
    /// may have any number of places in small blocks, and is refused then.
    pub memory: usize,
    /// … and what stays of searches for the next ones, counted the same way
    pub shelf: usize,
>>>>>>> t3/search-small-tables
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            short_places: 24_000,
            near_places: 36_000,
            near_areas: 9,
<<<<<<< HEAD
=======
            village_places: 12_000,
>>>>>>> t3/search-small-tables
            buckets: 3,
            like: 3,
            alone: 32 << 10,
            together: 24 << 10,
<<<<<<< HEAD
            anywhere: 96 << 10,
            parts: 2,
            typing_areas: 6,
            named_areas: 16,
=======
            anywhere: 256 << 10,
            parts: 2,
            typing_areas: 6,
            named_areas: 16,
            towns: 2,
>>>>>>> t3/search-small-tables
            small_town: 3,
            typo_areas: 2,
            typo_places: 48_000,
            meant: 12,
            rare: 8,
            meant_bytes: 240 << 10,
            meant_areas: 8,
<<<<<<< HEAD
            streets: 16,
=======
            streets: 32,
>>>>>>> t3/search-small-tables
            near_sheets: 12,
            nearest: 16_384,
            nearest_of: 96_000,
            work: 400_000,
<<<<<<< HEAD
=======
            tagged: 4 << 20,
            memory: 256 << 20,
            shelf: 32 << 20,
>>>>>>> t3/search-small-tables
        }
    }
}

/// An open index: what comes with the root. One for all searches.
pub struct Pack {
    id: PackId,
    meta: Meta,
    shared: Shared,
    rules: Rules,
    weights: Weights,
    areas: Vec<Area>,
    /// the tree's one-letter nodes with the most places
    top: Rc<Vec<Entry>>,
    pages: Pages,
    words: Pages,
<<<<<<< HEAD
=======
    /// the words for a kind of place with its tags (`kinds.rs`): "kino", a tab, "amenity=cinema"
    kinds: Pages,
>>>>>>> t3/search-small-tables
    pub limits: Limits,
}

/// What a pack says about its places (`Meta` as JSON, the fields a reader needs).
fn read_meta(meta: &[u8]) -> Option<Meta> {
    let v = json::read(str::from_utf8(meta).ok()?)?;
    let names = |v: &serde_json::Value| -> Option<Names> {
<<<<<<< HEAD
        v.as_object()?.iter().map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect()
    };
    Some(Meta {
        languages: texts(&v["languages"]),
        place_languages: texts(&v["place_languages"]),
        countries: v["countries"]
            .as_object()?
            .iter()
            .map(|(cc, n)| Some((cc.clone(), names(n)?)))
            .collect::<Option<_>>()?,
=======
        let mut out = Names::new();
        for (k, v) in v.as_object()? {
            out.insert(k.clone(), v.as_str()?.to_string());
        }
        Some(out)
    };
    let mut countries = BTreeMap::new();
    for (cc, n) in v["countries"].as_object()? {
        countries.insert(cc.clone(), names(n)?);
    }
    Some(Meta {
        languages: texts(&v["languages"]),
        place_languages: texts(&v["place_languages"]),
        countries,
>>>>>>> t3/search-small-tables
        country_codes: texts(&v["country_codes"]),
        kv: texts(&v["kv"]),
        docs: v["docs"].as_u64()?,
        ..Meta::default()
    })
}

/// Bytes of the root at most (7 countries: 76 kB).
pub const ROOT: usize = 4 << 20;

/// Bytes at most of a kind of place ("key=value") and of all names of a country: each place found
/// has copies of them.
pub const TEXT: usize = 1024;

impl Pack {
    /// Reads the root (`Stop::Miss` until it is there).
    pub fn open(store: &Store, id: PackId) -> Answer<Pack> {
        let root = store.root(id)?;
        let section = root.section("search").filter(|s| s.version == VERSION).ok_or(Stop::Damaged)?;
        Pack::parse(id, &section.meta).ok_or(Stop::Damaged)
    }

    fn parse(id: PackId, packed: &[u8]) -> Option<Pack> {
        let bytes = unpack(Codec::Deflate, packed).filter(|b| b.len() <= ROOT)?;
        let mut r = Reader(&bytes);
        let len = r.count()?;
        let meta = read_meta(r.take(len)?)?;
        let mut lists = [Vec::new(), Vec::new()];
        for l in &mut lists {
            for _ in 0..r.count()? {
                l.push(place::string(&mut r).filter(|key| key.len() <= place::KEY)?);
            }
        }
        let [name_keys, extra_keys] = lists;
<<<<<<< HEAD
=======
        let own_keys = r.count().filter(|n| *n <= extra_keys.len())?;
>>>>>>> t3/search-small-tables
        let countries = meta.country_codes.clone();
        // (each has a copy of its names)
        let mut codes = HashSet::new();
        if !countries.iter().all(|cc| codes.insert(cc)) {
            return None;
        }
        // the names by which a country's places are found, and its code
        let named = |cc: &String| {
            let names = meta.countries.get(cc).map(|n| indexed_names(&meta, cc, n)).unwrap_or_default();
            names.into_values().chain([cc.clone()]).collect::<Vec<String>>()
        };
        let long = |cc| named(cc).iter().map(String::len).sum::<usize>() > TEXT;
        if meta.kv.iter().any(|kv| kv.len() > TEXT) || countries.iter().any(long) {
            return None;
        }
        let shared = Shared {
            name_keys,
            extra_keys,
<<<<<<< HEAD
=======
            own_keys,
>>>>>>> t3/search-small-tables
            kv: meta.kv.clone(),
            rare: Rare::default(),
            country_terms: countries
                .iter()
                .map(|cc| named(cc).iter().map(|n| text::norm_phrase(n)).collect())
                .collect(),
            country_words: Arc::new(
                countries.iter().map(|cc| named(cc).iter().flat_map(|n| text::words(n)).collect()).collect(),
            ),
            countries,
        };
        let rules = Rules::of(&meta.country_codes).with_country_words(country_words(&meta));
        let areas = area::areas(&mut r)?;
        let before = r.varint()?;
        let top = Rc::new(tree::read_entries(&mut r, before)?);
        let pages = Pages::parse(&mut r)?;
<<<<<<< HEAD
        let mut words = Pages::parse(&mut r)?;
        // (they follow the tree's pages in the same section)
        let after = pages.0.last().map_or(0, |(_, l)| l.at + l.len as u64);
        for (_, l) in &mut words.0 {
            l.at = l.at.checked_add(after)?;
        }
        let (weights, limits) = (Weights::default(), Limits::default());
        Some(Pack { id, meta, shared, rules, weights, areas, top, pages, words, limits })
=======
        let (mut words, mut kinds) = (Pages::parse(&mut r)?, Pages::parse(&mut r)?);
        // (they follow the tree's pages in the same section)
        let mut end = pages.end();
        for list in [&mut words, &mut kinds] {
            for (_, l) in &mut list.0 {
                l.at = l.at.checked_add(end)?;
            }
            end = end.max(list.end());
        }
        let (weights, limits) = (Weights::default(), Limits::default());
        Some(Pack { id, meta, shared, rules, weights, areas, top, pages, words, kinds, limits })
>>>>>>> t3/search-small-tables
    }

    fn area_of(&self, id: u32) -> Option<usize> {
        let i = self.areas.partition_point(|a| a.first_id <= id).checked_sub(1)?;
        (id - self.areas[i].first_id < self.areas[i].places).then_some(i)
    }

    /// The areas around a point with about so many places, the nearest first.
    fn around(&self, lon: f64, lat: f64, most: u32) -> Vec<usize> {
        let all = self.areas.iter().enumerate().map(|(i, a)| (a.distance(lon, lat), i));
        let mut near: Vec<(f64, usize)> = all.filter(|(km, _)| *km <= MAX_KM).collect();
        sort_by(&mut near, |a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        let mut places = 0;
        let mut out = Vec::new();
        for (_, i) in near {
            if out.len() == self.limits.near_areas || places >= most {
                break;
            }
            places += self.areas[i].places;
            out.push(i);
        }
        out
    }
}

/// A word that only the streets of fewer places have stands in the list of the addresses' words only if
/// no name has it.
pub const FEW: u32 = 20;

/// Whether a word of addresses is one of those: it says that some place has it, and nothing else. It is
/// often a street written wrong, which must not count as written right.
fn only_known(w: &Word) -> bool {
    w.cut && w.places < FEW
}

<<<<<<< HEAD
=======
/// By their number, each once with the sum of its counts.
fn added_up(mut list: Vec<(u32, u32)>) -> Vec<(u32, u32)> {
    sort(&mut list);
    list.dedup_by(|next, last| {
        let same = next.0 == last.0;
        if same {
            last.1 = last.1.saturating_add(next.1);
        }
        same
    });
    list
}

>>>>>>> t3/search-small-tables
/// Areas further away are not "around the map".
const MAX_KM: f64 = 60.0;

/// Sheets of a street at most.
pub const SHEETS: u32 = 4096;

/// Letters from which on an area's blocks have the places of a word that has just begun.
const SHORT: usize = 3;

/// Areas looked in for towns whose name only begins with the word, if there is one of that name.
const LONGER: usize = 2;

fn is_short(word: &str, prefix: bool) -> bool {
    prefix && word.chars().count() < SHORT && !word.starts_with('\u{1}')
}

/// A way to write a word of the query: the word's number, how it is written, whether it may
/// go on.
type Form<'a> = (usize, &'a str, bool);

/// Whether a word that may have a typo is a word as typed: of an address (and maybe of names), only
/// of names, or of neither.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Typed {
    Address,
    Name,
    Unknown,
}

/// Places of one word of the query, or of all of them.
type Places = Vec<Rc<Place>>;

<<<<<<< HEAD
/// Ids of places with their coordinates (1e-7°).
type PlacePoints = Vec<(u32, i32, i32)>;
=======
/// `Session::held` has these besides the sections' names: blocks of places of which each stands in
/// `Session::by_id`, too.
const KNOWN_BUCKETS: &str = "buckets";
const KNOWN_BLOCKS: &str = "blocks";
const KNOWN_SHEETS: &str = "sheets";
>>>>>>> t3/search-small-tables

/// What one search has unpacked so far.
#[derive(Default)]
struct Session {
    parts: Parts,
<<<<<<< HEAD
    headers: HashMap<usize, Rc<Header>>,
    /// by where the block is
    blocks: HashMap<u64, Rc<Places>>,
    buckets: HashMap<u64, Rc<Places>>,
    pages: HashMap<u64, Rc<Page>>,
    /// what stands below a node, by where its block is
    below: HashMap<u64, Rc<Vec<Entry>>>,
    words: HashMap<u64, Rc<Vec<Rc<Word>>>>,
    vocabularies: HashMap<u64, Rc<Vec<String>>>,
    starts: HashMap<u64, Rc<Starts>>,
    /// whether no place has a word (or one that starts like it)
    nowhere: HashMap<(String, bool), bool>,
    /// whether an address of an area has it
    in_address: HashMap<(usize, String, bool), bool>,
    /// what a word with a slip may mean
    meant: HashMap<String, Rc<Vec<(usize, Meant)>>>,
    sheets: HashMap<u32, Rc<Sheet>>,
=======
    /// the blocks taken apart that it uses: the shelf may drop them when another search begins
    held: Shelf,
    /// … and the bytes they take in memory, about (`Limits::memory`)
    memory: usize,
    /// the tags of the kind of place that a phrase is the word for
    kind: Option<(String, Option<String>)>,
    /// whether an address of an area has a word (or one that starts like it); for `usize::MAX`: whether
    /// no place at all has it
    in_address: HashMap<(usize, String, bool), bool>,
    /// what a word with a slip may mean
    meant: HashMap<String, Rc<Vec<(usize, Meant)>>>,
>>>>>>> t3/search-small-tables
    by_id: HashMap<u32, Rc<Place>>,
    /// first house and number of houses of the streets seen
    streets: BTreeMap<u64, u32>,
    /// streets around the map that came with their houses, for a question of this pass
    at_hand: HashSet<u32>,
<<<<<<< HEAD
    /// where an area's places are
    points: HashMap<usize, Rc<PlacePoints>>,
=======
>>>>>>> t3/search-small-tables
    /// the areas' points and the sheets (false, true) that this pass has counted
    counted: HashSet<(bool, u32)>,
    /// the places that have the words of a question
    asked: HashMap<AskKey, Rc<Found>>,
    /// … and those that have them with typos
    asked_about: HashMap<TyposKey, Rc<About>>,
    /// how often `route` began
    pass: u32,
}

/// The places that have the words of a question.
#[derive(Default)]
struct Found {
    places: Places,
    /// no others have them
    all: bool,
    /// how many were looked at
    work: usize,
    /// for `Session::at_hand`
    at_hand: Vec<u32>,
    /// the last pass that counted them
    counted: Cell<u32>,
}

/// The words of a question, how they are meant, the ways to write them.
<<<<<<< HEAD
type AskKey = (Vec<(String, u8, Vec<String>)>, bool, Option<u8>, bool, Option<String>, Option<usize>);
=======
type AskKey =
    (Vec<(String, u8, Vec<String>)>, bool, Option<u8>, Option<(i32, i32)>, Option<String>, Option<usize>);
>>>>>>> t3/search-small-tables

/// The places that have the words of a question with typos.
struct About {
    places: Places,
    /// it is clear which words have a slip: those that no place has
    clear: bool,
    work: u64,
}

/// The exact words of a question, those with typos, how many are needed, whether it is for streets,
/// and whether all words may have a slip.
type TyposKey = (Vec<(String, u8, Vec<String>)>, Vec<(String, u8, bool)>, usize, bool, bool);

/// The index for one request (`request.rs`).
pub struct Searcher<'a> {
    pack: &'a Pack,
    store: &'a Store,
    /// blocks that searches before this one took apart
    shelf: Rc<Shelf>,
    session: RefCell<Session>,
    /// the point the search is around: its areas are looked in first
    center: Cell<Option<(f64, f64)>>,
    /// the country the map shows, as long as it isn't known for sure
    guess: Cell<Option<u16>>,
    /// places and points looked at since `route` began, also those a pass before this one did
    work: Cell<u64>,
<<<<<<< HEAD
=======
    /// `details=0`: the answer may lack what isn't with the places
    without_details: Cell<bool>,
    /// the query's words as names have them: "saint", "aubin" and "saintaubin"
    typed: RefCell<Vec<String>>,
    /// those after its last comma, or the last one: often the town
    ending: RefCell<Vec<String>>,
}

/// A town that a query may name.
struct Town {
    /// the caller's number of its word
    word: usize,
    /// it is in more areas than the pack lists
    big: bool,
    /// the likeliest first
    areas: Vec<usize>,
}

/// Neighbours in a question that names have in one word too.
struct Joined {
    words: Range<usize>,
    word: String,
    /// it may go on
    prefix: bool,
>>>>>>> t3/search-small-tables
}

/// Goes on after a miss, so that everything is asked for at once.
#[derive(Default)]
struct Pending(Cell<bool>);

impl Pending {
    fn now<T>(&self, a: Answer<T>) -> Answer<Option<T>> {
        match a {
            Ok(t) => Ok(Some(t)),
            Err(Stop::Miss) => {
                self.0.set(true);
                Ok(None)
            }
            Err(stop) => Err(stop),
        }
    }

    fn check(&self) -> Answer<()> {
        if self.0.get() { Err(Stop::Miss) } else { Ok(()) }
    }
}

impl<'a> Searcher<'a> {
    pub fn new(pack: &'a Pack, store: &'a Store) -> Searcher<'a> {
        Searcher {
            pack,
            store,
            shelf: Rc::default(),
            session: RefCell::default(),
            center: Cell::new(None),
            guess: Cell::new(None),
            work: Cell::new(0),
<<<<<<< HEAD
=======
            without_details: Cell::new(false),
            typed: RefCell::default(),
            ending: RefCell::default(),
>>>>>>> t3/search-small-tables
        }
    }

    /// Answers a request as `api::route` does. Each pass begins anew, so the answer doesn't
    /// depend on how often something was missing.
<<<<<<< HEAD
=======
    ///
    /// With `details=0` the answer lacks the tags that don't stand with the places (websites, phone
    /// numbers, …): two round trips less, three for places of areas whose headers aren't loaded. The
    /// same question without it has them. A place without an OSM id has a `pack_id` then.
>>>>>>> t3/search-small-tables
    pub fn route(&self, path: &str, query: &str) -> Answer<Option<(u16, String)>> {
        self.work.set(0);
        {
            let mut session = self.session.borrow_mut();
            session.pass += 1;
            session.at_hand.clear();
            session.counted.clear();
        }
        self.guess.set(None);
        self.center.set(api::center(query));
<<<<<<< HEAD
        api::route(self, path, query)
    }

=======
        let params = api::Params::new(query);
        self.without_details.set(params.get("details") == Some("0"));
        let q: String = params.get("q").unwrap_or_default().chars().take(MAX_QUERY_CHARS).collect();
        let q = q.trim_end_matches([',', ' ']);
        // (Cyrillic is looked for in Latin letters too)
        let latin = translit::latin(q, "");
        let both = || [Some(q), latin.as_deref()].into_iter().flatten();
        let end = |q: &str| q.rfind(',').or_else(|| q.rfind(' ')).unwrap_or(0);
        self.typed.replace(both().flat_map(text::words).collect());
        self.ending.replace(both().flat_map(|q| text::words(&q[end(q)..])).collect());
        api::route(self, path, query)
    }

    /// The neighbours in a question that names have in one word too.
    fn joined(&self, ask: &Ask) -> Vec<Joined> {
        let mut out = Vec::new();
        let typed = self.typed.borrow();
        for (end, word) in typed.iter().enumerate() {
            // (it follows its parts. "17-3" is a house number)
            for n in 2..=end.min(if word.bytes().all(|b| b.is_ascii_digit()) { 0 } else { 6 }) {
                let parts = &typed[end - n..end];
                let is_there = |w: &[Need]| w.iter().map(|n| n.word).eq(parts);
                if parts.concat() == *word
                    && out.iter().all(|j: &Joined| j.word != *word)
                    && let Some(at) = ask.words.windows(n).position(is_there)
                {
                    let prefix = ask.words[at + n - 1].part != Part::NameWord;
                    out.push(Joined { words: at..at + n, word: word.clone(), prefix });
                }
            }
        }
        out
    }

>>>>>>> t3/search-small-tables
    fn worked(&self, n: usize) {
        self.work.set(self.work.get() + n as u64);
    }

    /// Counts what a pass looks at again and again once.
    fn worked_once(&self, what: (bool, u32), n: usize) {
        if self.session.borrow_mut().counted.insert(what) {
            self.worked(n);
        }
    }

<<<<<<< HEAD
    /// A block taken apart, by this search or one before it.
=======
    /// What this search or one before it made of a block.
    fn kept<T: 'static>(&self, section: &'static str, at: u64) -> Answer<Option<Rc<T>>> {
        let own = self.session.borrow().held.get(section, at);
        if own.is_some() {
            return Ok(own);
        }
        let Some((t, memory)) = self.shelf.with_size(section, at) else { return Ok(None) };
        self.hold(section, at, t, memory).map(Some)
    }

    /// For the rest of the search.
    fn hold<T: 'static>(&self, section: &'static str, at: u64, what: Rc<T>, memory: usize) -> Answer<Rc<T>> {
        self.takes(memory)?;
        self.session.borrow().held.put(section, at, what.clone(), 0);
        Ok(what)
    }

    /// Counts memory that the search takes until its end.
    fn takes(&self, memory: usize) -> Answer<()> {
        let mut session = self.session.borrow_mut();
        session.memory = session.memory.saturating_add(memory);
        if session.memory > self.pack.limits.memory { Err(Stop::Damaged) } else { Ok(()) }
    }

    /// What is asked for because it may be needed next: it may be missing now. If it is damaged, that is for
    /// what needs it to say, but too much memory ends the search here too.
    fn ahead<T>(&self, _: Answer<T>) -> Answer<()> {
        self.takes(0)
    }

    /// … and for the next search. (What is too much for this one doesn't stay either.)
    fn keep<T: 'static>(&self, section: &'static str, at: u64, what: Rc<T>, memory: usize) -> Answer<Rc<T>> {
        let what = self.hold(section, at, what, memory)?;
        self.shelf.put(section, at, what.clone(), memory);
        Ok(what)
    }

    /// Whether this search or one before it has made something of a block: its bytes aren't needed.
    fn is_apart<T: 'static>(&self, section: &'static str, at: u64) -> bool {
        self.session.borrow().held.has::<T>(section, at) || self.shelf.has::<T>(section, at)
    }

    /// A block taken apart, by this search or one before it. `memory`: the bytes that this takes, all of
    /// them (a damaged block may take many times its own length).
>>>>>>> t3/search-small-tables
    fn unpacked<T: 'static>(
        &self,
        section: &'static str,
        link: Link,
        parse: impl FnOnce(&[u8]) -> Option<T>,
<<<<<<< HEAD
    ) -> Answer<Rc<T>> {
        if let Some(t) = self.shelf.get(section, link.at) {
            return Ok(t);
        }
        let bytes = self.store.linked(self.pack.id, section, link)?;
        let t = Rc::new(parse(&bytes).ok_or(Stop::Damaged)?);
        self.shelf.put(section, link.at, t.clone(), bytes.len());
        Ok(t)
    }

    fn header(&self, area: usize) -> Answer<Rc<Header>> {
        if let Some(h) = self.session.borrow().headers.get(&area) {
            return Ok(h.clone());
        }
        let a = &self.pack.areas[area];
        let h = self.unpacked("areas", a.header, |b| Header::parse(b, a, &self.pack.shared))?;
        self.session.borrow_mut().headers.insert(area, h.clone());
        Ok(h)
=======
        memory: impl FnOnce(&T) -> usize,
    ) -> Answer<Rc<T>> {
        if let Some(t) = self.kept(section, link.at)? {
            return Ok(t);
        }
        let bytes = self.store.linked(self.pack.id, section, link)?;
        let t = parse(&bytes).ok_or(Stop::Damaged)?;
        let memory = memory(&t);
        self.keep(section, link.at, Rc::new(t), memory)
    }

    fn header(&self, area: usize) -> Answer<Rc<Header>> {
        let a = &self.pack.areas[area];
        self.unpacked("areas", a.header, |b| Header::parse(b, a, &self.pack.shared), Header::memory)
>>>>>>> t3/search-small-tables
    }

    /// All words of an area.
    fn vocabulary(&self, h: &Header) -> Answer<Rc<Vec<String>>> {
<<<<<<< HEAD
        if let Some(w) = self.session.borrow().vocabularies.get(&h.words.at) {
            return Ok(w.clone());
        }
        let words = self.unpacked("areas", h.words, area::vocabulary)?;
        self.session.borrow_mut().vocabularies.insert(h.words.at, words.clone());
        Ok(words)
=======
        self.unpacked("areas", h.words, area::vocabulary, |words| place::texts_memory(words))
>>>>>>> t3/search-small-tables
    }

    /// Where an area's places are.
    fn points_of(&self, area: usize, h: &Header) -> Answer<Rc<PlacePoints>> {
<<<<<<< HEAD
        let known = self.session.borrow().points.get(&area).cloned();
        let points = match known {
            Some(p) => p,
            None => {
                let p = self.unpacked("areas", h.points, |b| area::points(b, &self.pack.areas[area]))?;
                self.session.borrow_mut().points.insert(area, p.clone());
                p
            }
        };
        self.worked_once((false, area as u32), points.len());
=======
        let parse = |b: &[u8]| PlacePoints::parse(b, &self.pack.areas[area]);
        let points = self.unpacked("areas", h.points, parse, PlacePoints::memory)?;
        self.worked_once((false, area as u32), points.all.len());
>>>>>>> t3/search-small-tables
        Ok(points)
    }

    /// How the streets in an area's sheets begin.
    fn starts(&self, h: &Header) -> Answer<Rc<Starts>> {
<<<<<<< HEAD
        if let Some(s) = self.session.borrow().starts.get(&h.starts.at) {
            return Ok(s.clone());
        }
        let starts = self.unpacked("areas", h.starts, |b| Starts::parse(b, h.sheets.len()))?;
        self.session.borrow_mut().starts.insert(h.starts.at, starts.clone());
        Ok(starts)
    }

    /// The places of a block of an area.
    fn bucket(&self, h: &Header, link: Link) -> Answer<Rc<Places>> {
        if let Some(p) = self.session.borrow().buckets.get(&link.at) {
            return Ok(p.clone());
        }
        let places = self.unpacked("areas", link, |b| h.places(b, &self.pack.shared).map(place::counted))?;
        let places = self.known(&places);
        self.session.borrow_mut().buckets.insert(link.at, places.clone());
        Ok(places)
=======
        self.unpacked("areas", h.starts, |b| Starts::parse(b, h.sheets.len()), Starts::memory)
    }

    /// The places of a block of an area.
    fn bucket(&self, h: &Rc<Header>, link: Link) -> Answer<Rc<Places>> {
        if let Some(p) = self.session.borrow().held.get(KNOWN_BUCKETS, link.at) {
            return Ok(p);
        }
        // (their addresses are the header's and count with it: on the shelf they stand next to that one only.
        // It may have dropped it since this search began, and another search may have made a new one)
        let beside = match self.shelf.get::<Header>("areas", h.at) {
            Some(there) => Rc::ptr_eq(&there, h),
            None => {
                self.shelf.put("areas", h.at, h.clone(), h.memory());
                true
            }
        };
        let parse = |b: &[u8]| h.places(b, &self.pack.shared).map(place::counted);
        let places = if beside {
            self.unpacked("areas", link, parse, |p| place::places_memory(p))?
        } else {
            let bytes = self.store.linked(self.pack.id, "areas", link)?;
            let places = parse(&bytes).ok_or(Stop::Damaged)?;
            self.takes(place::places_memory(&places))?;
            Rc::new(places)
        };
        Ok(self.known(&places, KNOWN_BUCKETS, link.at))
>>>>>>> t3/search-small-tables
    }

    /// The places of a block of the tree.
    fn block(&self, link: Link) -> Answer<Rc<Places>> {
<<<<<<< HEAD
        if let Some(p) = self.session.borrow().blocks.get(&link.at) {
            return Ok(p.clone());
        }
        let places = self.unpacked("tree", link, |b| {
=======
        if let Some(p) = self.session.borrow().held.get(KNOWN_BLOCKS, link.at) {
            return Ok(p);
        }
        let parse = |b: &[u8]| {
>>>>>>> t3/search-small-tables
            let mut r = Reader(tree::split(b)?.1);
            let shared = &self.pack.shared;
            let table = place::addresses(&mut r, shared)?;
            place::places(&mut r, shared, 0, &table).map(place::counted)
<<<<<<< HEAD
        })?;
        let places = self.known(&places);
        self.session.borrow_mut().blocks.insert(link.at, places.clone());
        Ok(places)
    }

    /// Notes places by their id; one that is known already stays the same.
    fn known(&self, places: &[Rc<Place>]) -> Rc<Places> {
=======
        };
        let memory = |p: &Places| place::places_memory(p) + place::addresses_memory(p);
        let places = self.unpacked("tree", link, parse, memory)?;
        Ok(self.known(&places, KNOWN_BLOCKS, link.at))
    }

    /// Notes a block's places by their id, and holds the list as `kind`; a place that is known already
    /// stays the same.
    fn known(&self, places: &[Rc<Place>], kind: &'static str, at: u64) -> Rc<Places> {
>>>>>>> t3/search-small-tables
        let mut session = self.session.borrow_mut();
        let mut out = Vec::with_capacity(places.len());
        for p in places {
            if let Some((first, n)) = p.houses {
                session.streets.insert(first, n);
            }
            out.push(session.by_id.entry(p.id).or_insert_with(|| p.clone()).clone());
        }
<<<<<<< HEAD
        Rc::new(out)
=======
        let out = Rc::new(out);
        session.held.put(kind, at, out.clone(), 0);
        out
>>>>>>> t3/search-small-tables
    }

    fn place(&self, id: u32) -> Answer<Option<Rc<Place>>> {
        if let Some(p) = self.session.borrow().by_id.get(&id) {
            return Ok(Some(p.clone()));
        }
        let Some(area) = self.pack.area_of(id) else { return Ok(None) };
        let h = self.header(area)?;
<<<<<<< HEAD
        let Some(b) = h.with_id(id) else { return Ok(None) };
        self.bucket(&h, b.link)?;
        Ok(self.session.borrow().by_id.get(&id).cloned())
=======
        // (every place of an area is in the block that is looked up by its id)
        self.bucket(&h, h.with_id(id).ok_or(Stop::Damaged)?.link)?;
        self.session.borrow().by_id.get(&id).cloned().map(Some).ok_or(Stop::Damaged)
    }

    /// The tags of a place that don't stand with it.
    fn further_tags(&self, id: u32) -> Answer<Names> {
        let Some(place) = self.place(id)?.filter(|p| p.has_details) else { return Ok(Names::new()) };
        let area = self.pack.area_of(place.id).ok_or(Stop::Damaged)?;
        let number = place.id - self.pack.areas[area].first_id;
        let h = self.header(area)?;
        let list = self.store.linked(self.pack.id, "areas", h.details)?;
        let link = details::link(&list, h.details, number, self.pack.areas[area].end).ok_or(Stop::Damaged)?;
        let block = self.store.linked(self.pack.id, "areas", link)?;
        // (for a filter this may be read for thousands of places)
        self.worked((list.len() + block.len()) / 64);
        details::tags(&block, number, &self.pack.shared).ok_or(Stop::Damaged)
>>>>>>> t3/search-small-tables
    }

    fn page(&self, i: usize) -> Answer<Rc<Page>> {
        let link = self.pack.pages.0[i].1;
<<<<<<< HEAD
        if let Some(p) = self.session.borrow().pages.get(&link.at) {
            return Ok(p.clone());
        }
        let page = self.unpacked("pages", link, Page::parse)?;
        self.session.borrow_mut().pages.insert(link.at, page.clone());
        Ok(page)
=======
        self.unpacked("pages", link, Page::parse, Page::memory)
>>>>>>> t3/search-small-tables
    }

    /// Where the tree has a word's places. The nodes above say it if they are loaded, else the
    /// pages do: both say the same.
    fn branch(&self, word: &str, prefix: bool) -> Answer<Branch> {
        if let Some(b) = Branch::from_nodes(self.pack.top.clone(), word, prefix, |node| self.below(node))? {
            return Ok(b);
        }
        let Some((first, more)) = self.pack.pages.of_word(word) else {
            return Ok(Branch { complete: true, ..Branch::default() });
        };
        let pending = Pending::default();
        // (a short prefix goes on for hundreds of pages, but then its node isn't small)
        for i in (first + 1..=first + more).take(if prefix && more < 4 { more } else { 0 }) {
            pending.now(self.page(i))?;
        }
        let mut b = self.page(first)?.branch(word, prefix);
        pending.check()?;
        if prefix && !b.is_large(word) {
            for i in first + 1..=first + more {
                b.go_on(self.page(i)?.branch(word, prefix));
            }
        }
        Ok(b)
    }

    /// The blocks of a word's places in the tree, and whether they have all of them. If there
    /// are more than `most` bytes below its nodes: the best known ones, and those around the map.
    fn blocks_of(&self, b: &Branch, most: u64) -> (Vec<Link>, bool) {
        let mut out: Vec<Link> = b.chain.iter().map(|e| e.link).collect();
        if b.bytes <= most {
            out.extend(b.below.iter().map(|e| e.link));
            return (out, b.complete);
        }
        let known = |e: &&Entry| matches!(e.kind, Kind::Part { at: None, .. });
        let pairs = |e: &&Entry| if let Kind::Part { pairs, .. } = e.kind { pairs } else { 0 };
        out.extend(b.below.iter().rev().filter(known).max_by_key(pairs).map(|e| e.link));
        if let Some((lon, lat)) = self.center.get() {
            let mut near: Vec<(f64, usize)> = b
                .below
                .iter()
                .enumerate()
                .filter_map(|(i, e)| Some((e.distance(lon, lat).filter(|km| *km <= MAX_KM)?, i)))
                .collect();
            sort_by(&mut near, |a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
            out.extend(near.iter().take(self.pack.limits.parts).map(|(_, i)| b.below[*i].link));
        }
        (out, false)
    }

    /// What stands below a node, if its block is loaded.
    fn below(&self, node: &Entry) -> Answer<Option<Rc<Vec<Entry>>>> {
<<<<<<< HEAD
        if let Some(b) = self.session.borrow().below.get(&node.link.at) {
            return Ok(Some(b.clone()));
        }
        let list: Rc<Vec<Entry>> = match self.shelf.get("tree", node.link.at) {
            Some(list) => list,
            None => {
                let bytes = self.store.loaded(self.pack.id, "tree", node.link);
                let Some(bytes) = bytes else { return Ok(None) };
                let (b, _) = tree::split(&bytes).ok_or(Stop::Damaged)?;
                let list = Rc::new(tree::below(node, b).ok_or(Stop::Damaged)?);
                self.shelf.put("tree", node.link.at, list.clone(), b.len());
                list
            }
        };
        self.session.borrow_mut().below.insert(node.link.at, list.clone());
        Ok(Some(list))
=======
        let known = self.kept("tree", node.link.at)?;
        if known.is_some() {
            return Ok(known);
        }
        let Some(bytes) = self.store.loaded(self.pack.id, "tree", node.link) else { return Ok(None) };
        let (b, _) = tree::split(&bytes).ok_or(Stop::Damaged)?;
        let list = tree::below(node, b).ok_or(Stop::Damaged)?;
        let memory = tree::memory(&list);
        self.keep("tree", node.link.at, Rc::new(list), memory).map(Some)
>>>>>>> t3/search-small-tables
    }

    /// The words of addresses that are this word, or start with it.
    fn address_words(&self, word: &str, prefix: bool) -> Answer<Vec<Rc<Word>>> {
        let mut words = self.all_address_words(word, prefix)?;
        words.retain(|w| !only_known(w));
        Ok(words)
    }

<<<<<<< HEAD
=======
    /// A page of the addresses' words.
    fn words_at(&self, link: Link) -> Answer<Rc<Vec<Rc<Word>>>> {
        let parse = |b: &[u8]| Some(words::parse(b)?.into_iter().map(Rc::new).collect());
        self.unpacked("pages", link, parse, |list: &Vec<Rc<Word>>| list.iter().map(|w| w.memory()).sum())
    }

>>>>>>> t3/search-small-tables
    /// … also those of which it is only known that there are some.
    fn all_address_words(&self, word: &str, prefix: bool) -> Answer<Vec<Rc<Word>>> {
        let pages = &self.pack.words;
        let Some(first) = pages.page_of(word) else { return Ok(Vec::new()) };
        let pending = Pending::default();
        let mut out = Vec::new();
        // (a short prefix has too many words to say where it is)
        for (i, (key, link)) in pages.0.iter().enumerate().skip(first).take(2) {
            if i > first && !(prefix && key.starts_with(word)) {
                break;
            }
<<<<<<< HEAD
            let known = self.session.borrow().words.get(&link.at).cloned();
            let list = match known {
                Some(l) => l,
                None => {
                    let parse = |b: &[u8]| Some(words::parse(b)?.into_iter().map(Rc::new).collect());
                    let l: Option<Rc<Vec<_>>> = pending.now(self.unpacked("pages", *link, parse))?;
                    let Some(l) = l else { continue };
                    self.session.borrow_mut().words.insert(link.at, l.clone());
                    l
                }
            };
=======
            let Some(list) = pending.now(self.words_at(*link))? else { continue };
>>>>>>> t3/search-small-tables
            let from = list.partition_point(|w| w.word.as_str() < word);
            let fits = |w: &&Rc<Word>| w.word == word || prefix && w.word.starts_with(word);
            out.extend(list[from..].iter().take_while(fits).cloned());
        }
        pending.check()?;
        Ok(out)
    }

    /// The areas around the map with about so many places.
    fn near(&self, places: u32) -> Vec<usize> {
        self.center.get().map(|(lon, lat)| self.pack.around(lon, lat, places)).unwrap_or_default()
    }

    /// The blocks of an area with all places that have a word in their names, if they are few.
    /// `several`: there are other words too. (Two letters alone fit too many places. Next to
    /// another word they say enough: "De Pa", "La Ma".)
    fn listed<'h>(&self, h: &'h Header, word: &str, prefix: bool, several: bool) -> Option<&'h [Bucket]> {
        let most = match word.chars().count() {
            _ if !is_short(word, prefix) => self.pack.limits.buckets,
            2 if several => self.pack.limits.buckets * 2,
            _ => return None,
        };
        (!h.is_common(word, prefix, most)).then(|| h.with_word(word, prefix))
    }

    /// An area's places with a word in their names, or some more of them.
    fn in_area(
        &self,
        area: usize,
        (word, prefix): (&str, bool),
        several: bool,
        out: &mut Vec<Rc<Places>>,
    ) -> Answer<()> {
        let pending = Pending::default();
        let h = self.header(area)?;
        let buckets = match self.listed(&h, word, prefix, several) {
            Some(all) => all,
            None if is_short(word, prefix) => {
                out.extend(pending.now(self.bucket(&h, self.pack.areas[area].top))?);
                // the letters as a word of their own ("P+R L", "h j p")
                if several { h.with_word(word, false) } else { &[] }
            }
            None => {
                let all = h.with_word(word, prefix);
                &all[..all.len().min(self.pack.limits.buckets)]
            }
        };
        for b in buckets {
            out.extend(pending.now(self.bucket(&h, b.link))?);
        }
        pending.check()
    }

    /// No name and no address has the word.
    fn is_nowhere(&self, word: &str, prefix: bool) -> Answer<bool> {
        // (the list of addresses' words doesn't have those of the countries)
        let mut of_countries = self.pack.shared.country_words.iter().flatten();
        if of_countries.any(|w| w == word || prefix && w.starts_with(word)) {
            return Ok(false);
        }
<<<<<<< HEAD
        let key = (word.to_string(), prefix);
        if let Some(n) = self.session.borrow().nowhere.get(&key) {
=======
        let key = (usize::MAX, word.to_string(), prefix);
        if let Some(n) = self.session.borrow().in_address.get(&key) {
>>>>>>> t3/search-small-tables
            return Ok(*n);
        }
        let nowhere = (|| {
            if !self.all_address_words(word, prefix)?.is_empty() {
                return Ok(false);
            }
            let b = self.branch(word, prefix)?;
            if !b.complete || b.bytes > self.pack.limits.alone {
                return Ok(false);
            }
            // (the best known places are in the nodes above the word)
            for e in b.chain.iter().chain(&b.below) {
                let places = self.block(e.link)?;
                if places.iter().any(|p| p.named(word, prefix)) {
                    return Ok(false);
                }
            }
            Ok(true)
        })()?;
<<<<<<< HEAD
        self.session.borrow_mut().nowhere.insert(key, nowhere);
=======
        self.session.borrow_mut().in_address.insert(key, nowhere);
>>>>>>> t3/search-small-tables
        Ok(nowhere)
    }

    /// Notes that this pass has a question's places. (Asked again in the same pass they cost nothing.)
    fn used(&self, found: &Found) {
        let mut session = self.session.borrow_mut();
        if found.counted.replace(session.pass) != session.pass {
            self.worked(found.work);
            session.at_hand.extend(&found.at_hand);
        }
    }

    /// The places that may have all the words, and whether those are all there are.
    fn candidates(&self, ask: &Ask) -> Answer<Rc<Found>> {
        let kind = tree_kind(ask.filter);
<<<<<<< HEAD
=======
        let around = ask.cells.map(|c| self.middle(c));
>>>>>>> t3/search-small-tables
        let key = (
            ask.words.iter().map(|n| (n.word.to_string(), n.part as u8, n.same.to_vec())).collect::<Vec<_>>(),
            ask.one_in_name,
            ask.streets.then(|| area::height(ask.number)),
<<<<<<< HEAD
            ask.cells.is_some(),
=======
            around.map(|(lon, lat)| (model::enc_coord(lon), model::enc_coord(lat))),
>>>>>>> t3/search-small-tables
            ask.country.map(str::to_string),
            kind,
        );
        let known = self.session.borrow().asked.get(&key).cloned();
        if let Some(found) = known {
            self.used(&found);
            return Ok(found);
        }
        let limits = &self.pack.limits;
        let pending = Pending::default();
        let mut lists: Vec<Rc<Places>> = Vec::new();
        // each word, and the other ways to write it as whole words
        let forms: Vec<Form> = ask
            .words
            .iter()
            .enumerate()
            .flat_map(|(i, n)| {
<<<<<<< HEAD
                let own = (i, text::prefix_term(n.word), n.part != Part::NameWord);
=======
                let prefix = n.part != Part::NameWord;
                let own = (i, if prefix { text::prefix_term(n.word) } else { n.word }, prefix);
>>>>>>> t3/search-small-tables
                std::iter::once(own).chain(n.same.iter().map(move |s| (i, s.as_str(), false)))
            })
            .collect();
        // what the ranking will ask for next, with the first load
        for (_, word, _) in &forms {
<<<<<<< HEAD
            let _ = self.address_words(word, true);
            if let (Some(c), None) = (self.guess.get(), kind) {
                let _ = self.branch(&tree::country_word(c, word), true);
            }
        }
        // a word that no place has: nothing else has to be loaded to know that none fits
        let unsure = Pending::default();
        for i in 0..ask.words.len() {
            let mut own = forms.iter().filter(|f| f.0 == i);
            let nowhere = own.try_fold(true, |all, (_, word, prefix)| {
                Ok(all && unsure.now(self.is_nowhere(word, *prefix))?.unwrap_or(false))
            })?;
=======
            self.ahead(self.address_words(word, true))?;
            if let (Some(c), None) = (self.guess.get(), kind) {
                self.ahead(self.branch(&tree::country_word(c, word), true))?;
            }
        }
        // a word that no place has: nothing else has to be loaded to know that none fits
        // (one such word is enough, also if what tells it of another one is missing or damaged)
        let mut unsure = Ok(());
        for i in 0..ask.words.len() {
            let nowhere = forms.iter().filter(|f| f.0 == i).all(|(_, word, prefix)| {
                self.is_nowhere(word, *prefix).unwrap_or_else(|stop| {
                    unsure = Err(stop);
                    false
                })
            });
            self.takes(0)?;
>>>>>>> t3/search-small-tables
            if nowhere {
                let out = Rc::new(Found { all: true, ..Found::default() });
                self.session.borrow_mut().asked.insert(key, out.clone());
                return Ok(out);
            }
        }
        // (a question without cells is for the whole index)
        let mut at_hand = Vec::new();
<<<<<<< HEAD
        if ask.cells.is_some() {
            pending.now(self.around_here(ask, &forms, &mut lists, &mut at_hand))?;
=======
        let on_map = around.is_some() && around == self.center.get();
        if let Some(at) = around.filter(|_| on_map) {
            pending.now(self.around_here(ask, at, &forms, &mut lists, &mut at_hand))?;
>>>>>>> t3/search-small-tables
        }
        // the words whose places are all known; of the others only the best known places are
        let mut whole = vec![true; ask.words.len()];
        // (without a map nothing around it is loaded, and nothing else finds common words)
        let below = match (ask.words.len(), self.center.get()) {
            (2.., None) => limits.anywhere,
            (2.., Some(_)) => limits.together,
            _ => limits.alone,
        };
        let mut spent = 0;
        let in_tree = |word: &str| kind.map_or(word.to_string(), |k| tree::kind_word(k, word));
        let mut branches = Vec::new();
<<<<<<< HEAD
        for (i, word, prefix) in &forms {
            match pending.now(self.branch(&in_tree(word), *prefix))? {
                Some(b) => branches.push((*i, b)),
                None => whole[*i] = false,
=======
        let mut known = true;
        for (i, word, prefix) in &forms {
            match pending.now(self.branch(&in_tree(word), *prefix))? {
                Some(b) => branches.push((*i, b)),
                None => (whole[*i], known) = (false, false),
>>>>>>> t3/search-small-tables
            }
        }
        // all words in one name: the places of one of them are enough, if they are all known
        if ask.words.len() > 1
            && ask.words.iter().all(|n| n.part != Part::Anywhere)
            && whole.iter().all(|w| *w)
        {
            let bytes = |i: usize| -> Option<u64> {
                branches.iter().filter(|b| b.0 == i).try_fold(0, |sum, (_, b)| {
                    let all = b.complete && b.bytes <= below;
                    all.then(|| sum + b.bytes + b.chain.iter().map(|e| e.link.len as u64).sum::<u64>())
                })
            };
            let best = (0..ask.words.len()).filter_map(|i| Some((bytes(i)?, i))).min();
            if let Some((_, best)) = best {
                branches.retain(|b| b.0 == best);
                whole.iter_mut().enumerate().for_each(|(i, w)| *w = i == best);
            }
        }
        for (i, b) in &branches {
            let (links, all) = self.blocks_of(b, below.min((below * 2).saturating_sub(spent)));
            for link in links {
                lists.extend(pending.now(self.block(link))?);
            }
            whole[*i] &= all;
            spent += if all { b.bytes } else { 0 };
        }
<<<<<<< HEAD
=======
        // (all places of a word are known: with `one_in_name` it may be another word that the name has)
        let all = match ask.one_in_name {
            true => whole.iter().all(|w| *w),
            false => whole.contains(&true),
        };
        // (around a village only if the words are too common to know all their places: most streets'
        // names aren't)
        if let Some(at) = around.filter(|_| !on_map && !all && !pending.0.get()) {
            pending.now(self.around_here(ask, at, &forms, &mut lists, &mut at_hand))?;
        }
        // "Sa-220": few names have "sa220", but too many have "sa" or "220" to load them all
        let joined = self.joined(ask);
        for j in &joined {
            let word = in_tree(text::prefix_term(&j.word));
            let Some(b) = pending.now(self.branch(&word, j.prefix))? else { continue };
            if known && !all && b.complete && b.bytes <= below {
                for link in self.blocks_of(&b, below).0 {
                    lists.extend(pending.now(self.block(link))?);
                }
            }
        }
>>>>>>> t3/search-small-tables
        if let Some(cc) = ask.country
            && let Some(c) = self.pack.meta.country_codes.iter().position(|x| x == cc)
        {
            for (_, word, prefix) in &forms {
                let word = tree::country_word(c as u16, word);
                let Some(b) = pending.now(self.branch(&word, *prefix))? else { continue };
                for link in self.blocks_of(&b, limits.alone).0 {
                    lists.extend(pending.now(self.block(link))?);
                }
            }
        }
        // a town in the query: its areas have the places of the words that are too common
        let anywhere = ask.words.iter().any(|n| n.part == Part::Anywhere);
<<<<<<< HEAD
        if ask.words.len() > 1 && anywhere && whole.iter().any(|w| !w) && kind.is_none() {
            pending.now(self.in_named_town(ask, &whole, &mut lists))?;
        }
        pending.check()?;
        let mut out: Places = Vec::new();
        for p in lists.iter().flat_map(|l| l.iter()) {
            if has_words(p, ask) {
                out.push(p.clone());
=======
        let town = ask.words.len() > 1 && anywhere && !all && kind.is_none();
        let mut out: Places = Vec::new();
        let mut looked_at = 0;
        for round in 0.. {
            let more = town
                && pending.now(self.in_named_town(ask, &whole, &joined, round, &mut lists))? == Some(true);
            pending.check()?;
            let new = lists[looked_at..].iter().flat_map(|l| l.iter());
            out.extend(new.filter(|p| has_words(p, ask)).cloned());
            looked_at = lists.len();
            // ("London, Baker Street 221": the station of that name is none of the streets)
            if !more || out.iter().any(|p| self.is_asked_for(p, ask)) {
                break;
>>>>>>> t3/search-small-tables
            }
        }
        sort_by(&mut out, |a, b| by_importance(a, b));
        out.dedup_by_key(|p| p.id);
        if out.is_empty() {
            // (because of a word that no place has? The answer may not depend on what is loaded)
<<<<<<< HEAD
            unsure.check()?;
        }
        let all = match ask.one_in_name {
            true => whole.iter().all(|w| *w),
            false => whole.iter().any(|w| *w),
        };
=======
            unsure?;
        }
>>>>>>> t3/search-small-tables
        let work = lists.iter().map(|l| l.len()).sum();
        let out = Rc::new(Found { places: out, all, work, at_hand, counted: Cell::default() });
        self.used(&out);
        self.session.borrow_mut().asked.insert(key, out.clone());
        Ok(out)
    }

<<<<<<< HEAD
    /// The places around the map that may have all the words.
=======
    /// What a question's cells are around: the map (they reach as far as `search.rs` asks for), or a village
    /// that the query names.
    fn middle(&self, cells: Cells) -> (f64, f64) {
        if let Some((lon, lat)) = self.center.get()
            && [1, 2, 4].iter().any(|r| Cells::around(lon, lat, cells.z, *r) == cells)
        {
            return (lon, lat);
        }
        let n = (1u64 << cells.z) as f64;
        let middle = |(a, b): (u32, u32)| (a as f64 + b as f64 + 1.0) / 2.0 / n;
        let north = std::f64::consts::PI * (1.0 - 2.0 * middle(cells.y));
        (middle(cells.x) * 360.0 - 180.0, angle::latitude(north).to_degrees())
    }

    /// The places around the map, or around a village, that may have all the words.
>>>>>>> t3/search-small-tables
    ///
    /// A place has them all, so one list is enough: that of a word which can only be in its
    /// name, because no address in the area has it. If every word is in some address ("Rue de
    /// Luxembourg, Esch"), any of them may be the name.
    ///
    /// `at_hand`: the streets that came with their houses.
    fn around_here(
        &self,
        ask: &Ask,
<<<<<<< HEAD
=======
        at: (f64, f64),
>>>>>>> t3/search-small-tables
        forms: &[Form],
        lists: &mut Vec<Rc<Places>>,
        at_hand: &mut Vec<u32>,
    ) -> Answer<()> {
        let pending = Pending::default();
        let mut count = vec![0; ask.words.len()];
        for (i, word, prefix) in forms {
            if let Some(b) = pending.now(self.branch(word, *prefix))? {
                count[*i] = b.about().saturating_add(count[*i]);
            }
        }
        let known = !pending.0.get();
        let several = ask.words.len() > 1;
        // (of letters that no area has a list for: their block with the header)
        let short = forms.iter().all(|(_, word, prefix)| is_short(word, *prefix));
        // (such a block has the best places of its area: more areas say little more)
        let limits = &self.pack.limits;
        let mut crowded = Vec::new();
<<<<<<< HEAD
        for area in self.near(if short { limits.short_places } else { limits.near_places }) {
            if short {
                let top = self.pack.areas[area].top;
                if self.shelf.get::<Places>("areas", top.at).is_none() {
                    let _ = self.store.linked(self.pack.id, "areas", top);
=======
        let places = match short {
            _ if self.center.get() != Some(at) => limits.village_places,
            true => limits.short_places,
            false => limits.near_places,
        };
        for area in self.pack.around(at.0, at.1, places) {
            if short {
                let top = self.pack.areas[area].top;
                if !self.is_apart::<Places>("areas", top.at) {
                    self.ahead(self.store.linked(self.pack.id, "areas", top))?;
>>>>>>> t3/search-small-tables
                }
            }
            let Some(h) = pending.now(self.header(area))? else { continue };
            if !known {
                continue;
            }
            let of = |i: usize| forms.iter().filter(move |f| f.0 == i);
            let in_address = |i: usize| {
                ask.words[i].part == Part::Anywhere && of(i).any(|f| self.in_address(area, &h, f.1, f.2))
            };
            let listed = |i: usize| of(i).all(|f| self.listed(&h, f.1, f.2, several).is_some());
            let all = 0..ask.words.len();
            let named = all.clone().filter(|i| listed(*i) && !in_address(*i)).min_by_key(|i| (count[*i], *i));
            let mut load: Vec<usize> = match named {
                Some(i) => vec![i],
                None => all.clone().filter(|i| listed(*i)).collect(),
            };
            if load.is_empty() {
                load = all.collect();
                crowded.push((area, h.clone()));
            }
            for (_, word, prefix) in load.into_iter().flat_map(of) {
                pending.now(self.in_area(area, (word, *prefix), several, lists))?;
            }
        }
        if ask.streets {
<<<<<<< HEAD
            pending.now(self.nearest_streets(ask, forms, &crowded, lists, at_hand))?;
=======
            pending.now(self.nearest_streets(ask, at, forms, &crowded, lists, at_hand))?;
>>>>>>> t3/search-small-tables
        }
        pending.check()
    }

    /// The nearest streets that may have the words typed and the house number ("17, Rue"), of areas
    /// whose lists don't have them all.
    fn nearest_streets(
        &self,
        ask: &Ask,
<<<<<<< HEAD
=======
        (lon, lat): (f64, f64),
>>>>>>> t3/search-small-tables
        forms: &[Form],
        areas: &[(usize, Rc<Header>)],
        lists: &mut Vec<Rc<Places>>,
        at_hand: &mut Vec<u32>,
    ) -> Answer<()> {
<<<<<<< HEAD
        let Some((lon, lat)) = self.center.get() else { return Ok(()) };
=======
>>>>>>> t3/search-small-tables
        let km = |b: &[i32; 4]| {
            let [w, s, e, n] = b.map(model::dec_coord);
            dist_km(lon, lat, lon.max(w).min(e), lat.max(s).min(n))
        };
        let pending = Pending::default();
        let height = area::height(ask.number);
        // (no street with all the words in its name?, distance, sheet)
        let mut sheets: Vec<(bool, f64, u32)> = Vec::new();
        for (area, h) in areas {
            let Some(starts) = pending.now(self.starts(h))? else { continue };
            // the words that a street need not have, because they may be its address
            let other = |i: &usize| {
                ask.words[*i].part == Part::Anywhere
                    && forms.iter().any(|f| f.0 == *i && self.in_address(*area, h, f.1, f.2))
            };
            let other = (0..ask.words.len()).filter(other).fold(0, |all, i| all | 1 << (i % 32));
            let found = starts.sheets(forms, height, other);
            let with = h.sheets.iter().zip(found);
            sheets.extend(with.filter_map(|((number, b), all)| Some((!all?, km(b), *number))));
        }
        pending.check()?;
        sort_by(&mut sheets, |a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)).then(a.2.cmp(&b.2)));
        for (.., number) in sheets.into_iter().take(self.pack.limits.near_sheets) {
            let Some(sheet) = pending.now(self.sheet(number))? else { continue };
            let session = self.session.borrow();
            let streets = sheet.streets.iter().filter_map(|s| session.by_id.get(&s.0).cloned()).collect();
            lists.push(Rc::new(streets));
            at_hand.extend(sheet.streets.iter().filter(|s| s.1).map(|s| s.0));
        }
        pending.check()
    }

    /// Whether an address of an area has a word, or with `prefix` one that starts with it.
    fn in_address(&self, area: usize, h: &Header, word: &str, prefix: bool) -> bool {
        let mut session = self.session.borrow_mut();
        let known = session.in_address.entry((area, word.to_string(), prefix));
        *known.or_insert_with(|| h.addresses.has_word(word, prefix))
    }

    /// The words of addresses that a word with a typo may mean: those next to it in the list that
    /// are about the same, so its first letters have to be right.
    fn address_words_about(&self, word: &str, max: u8) -> Answer<Vec<Rc<Word>>> {
        self.address_words(word, false)?;
        let Some(page) = self.pack.words.page_of(word) else { return Ok(Vec::new()) };
<<<<<<< HEAD
        let list = self.session.borrow().words.get(&self.pack.words.0[page].1.at).cloned();
=======
        let list: Option<Rc<Vec<Rc<Word>>>> = self.kept("pages", self.pack.words.0[page].1.at)?;
>>>>>>> t3/search-small-tables
        let about = |w: &&Rc<Word>| !only_known(w) && place::about(word, &w.word, max, false).is_some();
        Ok(list.iter().flat_map(|l| l.iter()).filter(about).cloned().collect())
    }

    /// The words that one with a slip in it may mean, wherever the slip is: the closest ones first,
    /// then the more frequent ones, with the number of edits. The word itself isn't among them.
    fn meant(&self, t: &Typo) -> Answer<Rc<Vec<(usize, Meant)>>> {
        if let Some(m) = self.session.borrow().meant.get(t.word) {
            return Ok(m.clone());
        }
        let pending = Pending::default();
        let root = self.store.root(self.pack.id)?;
        let sheets = root.section("slips").map_or(0, |s| s.count as u32);
        let mut out: Vec<(usize, u8, Meant)> = Vec::new();
        for form in slips::typed(t.word) {
            let sheet = self.store.sheet(self.pack.id, "slips", slips::sheet(&form, sheets));
            let Some(sheet) = pending.now(sheet)?.flatten() else { continue };
            for m in slips::find(&sheet, &form).ok_or(Stop::Damaged)? {
                if let Some(d) = place::about(t.word, &m.word, t.max, false).filter(|d| *d > 0) {
                    out.push((d, u8::MAX - m.names, m));
                }
            }
        }
        pending.check()?;
        sort(&mut out);
        out.dedup();
        let out = Rc::new(out.into_iter().map(|m| (m.0, m.2)).collect::<Vec<_>>());
        self.session.borrow_mut().meant.insert(t.word.to_string(), out.clone());
        Ok(out)
    }

    /// The places with the words that the query may mean. A place needs `required` words, and may have
    /// that of its town in the address only. So its names have one of the rarest other words: those
    /// are looked for in the tree, and if they have too many places there, in the areas of the town.
    /// `towns`: the word that is one, and its areas. `areas`: those looked in without this.
    fn with_meant(
        &self,
        ask: &Typos,
        known: &[Typed],
        meant: &[Rc<Vec<(usize, Meant)>>],
<<<<<<< HEAD
        towns: &[(usize, Vec<usize>)],
=======
        towns: &[Town],
>>>>>>> t3/search-small-tables
        areas: &[usize],
        lists: &mut Vec<Rc<Places>>,
    ) -> Answer<()> {
        let pending = Pending::default();
        let limits = &self.pack.limits;
        let mut rarest: Vec<(bool, u32, usize)> = Vec::new();
        for (i, t) in ask.words.iter().enumerate() {
            let mut names = meant[i].iter().fold(0u32, |n, m| n.saturating_add(1 << (2 * m.1.names)));
            if known[i] != Typed::Unknown {
                let as_typed = pending.now(self.branch(t.word, t.typing))?;
                names = names.saturating_add(as_typed.map_or(0, |b| b.about()));
            }
            // (a word in no name is in an address only)
            if names > 0 {
                rarest.push((known[i] == Typed::Address, names, i));
            }
        }
        pending.check()?;
        sort(&mut rarest);
        let mut others = ask.words.len() - ask.required + 1;
        let mut left = limits.meant_bytes;
        // (one that doesn't fit into the bytes leaves the others their share)
        let mut words_left = rarest.len() as u64;
        for (_, _, i) in rarest {
            if others == 0 {
                break;
            }
<<<<<<< HEAD
            others -= usize::from(towns.iter().all(|t| t.0 != i));
=======
            others -= usize::from(towns.iter().all(|t| t.word != i));
>>>>>>> t3/search-small-tables
            let own = (known[i] != Typed::Unknown).then_some(ask.words[i].word);
            let others = meant[i].iter().map(|m| &m.1).filter(|m| m.names > 0).take(limits.meant);
            let words: Vec<&str> = own.into_iter().chain(others.map(|m| m.word.as_str())).collect();
            let mut whole = true;
            let mut branches = Vec::new();
            for word in &words {
                branches.extend(pending.now(self.branch(word, false))?);
            }
            let bytes: u64 = branches.iter().map(|b| b.bytes).sum();
            let share = if bytes <= left { left } else { left / words_left };
            words_left -= 1;
            let mut spent = 0;
            for b in &branches {
                let (links, all) = self.blocks_of(b, share.saturating_sub(spent));
                whole &= all;
                for link in links {
                    spent += link.len as u64;
                    lists.extend(pending.now(self.block(link))?);
                }
            }
            left = left.saturating_sub(spent);
<<<<<<< HEAD
            let there = towns.iter().filter(|t| t.0 != i && !whole);
            let new = |a: &&usize| !areas.contains(a);
            for area in there.flat_map(|t| t.1.iter().filter(new).take(limits.meant_areas)) {
=======
            let there = towns.iter().filter(|t| t.word != i && !whole);
            let new = |a: &&usize| !areas.contains(a);
            for area in there.flat_map(|t| t.areas.iter().filter(new).take(limits.meant_areas)) {
>>>>>>> t3/search-small-tables
                for word in words.iter().take(limits.like) {
                    pending.now(self.in_area(*area, (word, false), true, lists))?;
                }
            }
        }
        pending.check()
    }

    /// The places that have the words with typos. Words that are some word as typed are taken for
    /// right, or with `all` for typos too ("Luba" for Louba).
    /// (Found once for all passes: to compare the words is most of a search's work.)
    fn about(&self, ask: &Typos, all: bool) -> Answer<Rc<About>> {
        let key = (
            ask.exact.iter().map(|n| (n.word.to_string(), n.part as u8, n.same.to_vec())).collect(),
            ask.words.iter().map(|t| (t.word.to_string(), t.max, t.typing)).collect(),
            ask.required,
            ask.streets,
            all,
        );
        let known = self.session.borrow().asked_about.get(&key).cloned();
        let found = match known {
            Some(f) => f,
            None => Rc::new(self.find_about(ask, all)?),
        };
        self.work.set(self.work.get() + found.work);
        self.session.borrow_mut().asked_about.insert(key, found.clone());
        Ok(found)
    }

    fn find_about(&self, ask: &Typos, all: bool) -> Answer<About> {
        let pending = Pending::default();
        let mut lists: Vec<Rc<Places>> = Vec::new();
        // the names that start like each word, wherever they are
        let mut known = vec![Typed::Unknown; ask.words.len()];
        let mut count = vec![0; ask.words.len()];
        for ((t, known), count) in ask.words.iter().zip(&mut known).zip(&mut count) {
            let start = text::prefix_term(t.word);
            let Some(b) = pending.now(self.branch(start, true))? else { continue };
            for link in self.blocks_of(&b, self.pack.limits.together).0 {
                let Some(places) = pending.now(self.block(link))? else { continue };
                *count += places.iter().filter(|p| p.named(start, t.typing)).count() as u32;
                lists.push(places);
            }
            if *count > 0 {
                *known = Typed::Name;
            }
            let words = pending.now(self.address_words(start, t.typing))?.unwrap_or_default();
            if !words.is_empty() {
                *known = Typed::Address;
                *count = words.iter().fold(*count, |n, w| n.saturating_add(w.places));
            }
        }
        // the words that the others may mean, and those that few places have (a slip may be a word:
        // "Campone" for Campine)
        let mut meant: Vec<Rc<Vec<(usize, Meant)>>> = vec![Rc::default(); ask.words.len()];
        if !pending.0.get() {
            for (i, t) in
                ask.words.iter().enumerate().filter(|(i, _)| all || count[*i] < self.pack.limits.rare)
            {
                meant[i] = pending.now(self.meant(t))?.unwrap_or_default();
            }
        }
        // every word is one, or may mean some (else it has more than one slip)
        let some = meant.iter().any(|m| !m.is_empty());
        let clear = some && known.iter().zip(&meant).all(|(k, m)| *k != Typed::Unknown || !m.is_empty());
        // around the map and in the town, by a word that is one as typed or by those that others mean
        let mut areas = self.near(self.pack.limits.typo_places);
        if !pending.0.get() {
            let mut towns = Vec::new();
            let mut right_towns = 0;
            if ask.words.len() > 1 {
                let known = &known;
                let typed = |is: bool| {
                    ask.words.iter().enumerate().filter(move |(i, _)| (known[*i] != Typed::Unknown) == is)
                };
                let closest = meant.iter().flat_map(|m| m.iter()).filter(|m| m.1.address).map(|m| m.0).min();
                let mut others = meant.iter().enumerate().flat_map(|(i, m)| {
                    m.iter()
                        .filter(|m| m.1.address && Some(m.0) == closest)
                        .map(move |m| (i, m.1.word.as_str(), 0))
                });
                // (where the words are that are right: Lipmach may be Limpach, Lippach or Lipbach)
<<<<<<< HEAD
                let mut there: BTreeMap<u32, u32> = BTreeMap::new();
                for (_, t) in typed(true) {
                    let words = pending.now(self.address_words(t.word, false))?.unwrap_or_default();
                    for (area, _) in words.iter().filter(|w| !w.cut).flat_map(|w| &w.areas) {
                        *there.entry(*area).or_default() += 1;
                    }
                }
                let slipped = match closest {
                    Some(_) => self.named_towns(&mut others, usize::MAX, &there, self.pack.limits.like),
                    None => {
                        let mut words = typed(false).map(|(i, t)| (i, t.word, t.max));
                        self.named_towns(&mut words, usize::MAX, &there, 1)
                    }
                };
                let right = self.named_town(&mut typed(true).map(|(i, t)| (i, t.word, 0)), usize::MAX);
                towns.extend(pending.now(right)?.flatten());
                right_towns = towns.len();
                towns.extend(pending.now(slipped)?.unwrap_or_default());
=======
                let mut there = Vec::new();
                for (_, t) in typed(true) {
                    let words = pending.now(self.address_words(t.word, false))?.unwrap_or_default();
                    there.extend(words.iter().flat_map(|w| &w.areas).map(|a| (a.0, 1)));
                }
                let there = added_up(there);
                let slipped = match closest {
                    Some(_) => self.named_towns(&mut others, &there, self.pack.limits.like),
                    None => {
                        let mut words = typed(false).map(|(i, t)| (i, t.word, t.max));
                        self.named_towns(&mut words, &there, 1)
                    }
                };
                let mut right = typed(true).map(|(i, t)| (i, t.word, 0));
                towns = pending.now(self.named_towns(&mut right, &[], 1))?.unwrap_or_default();
                right_towns = towns.len();
                towns.extend(pending.now(slipped)?.unwrap_or_default());
                towns.iter_mut().for_each(|t| t.areas.truncate(self.pack.limits.named_areas));
>>>>>>> t3/search-small-tables
            }
            let limits = &self.pack.limits;
            let most = if ask.streets { limits.typing_areas } else { limits.typo_areas };
            // (where the town is right, what the others mean is best seen there)
<<<<<<< HEAD
            for (_, town) in &towns[..if clear { right_towns } else { towns.len() }] {
                let new: Vec<usize> =
                    town.iter().copied().filter(|a| !areas.contains(a)).take(most).collect();
=======
            for town in &towns[..if clear { right_towns } else { towns.len() }] {
                let new: Vec<usize> =
                    town.areas.iter().copied().filter(|a| !areas.contains(a)).take(most).collect();
>>>>>>> t3/search-small-tables
                areas.extend(new);
            }
            if some && !pending.0.get() {
                pending.now(self.with_meant(ask, &known, &meant, &towns, &areas, &mut lists))?;
            }
        }
        for t in &ask.words {
            for &area in &areas {
                let Some(h) = pending.now(self.header(area))? else { continue };
                let Some(words) = pending.now(self.vocabulary(&h))? else { continue };
                // the closest ones, whatever places they lead to
                let mut like: Vec<(usize, &String)> = words
                    .iter()
                    .filter_map(|w| Some((place::about(t.word, w, t.max, t.typing)?, w)))
                    .collect();
                sort(&mut like);
                let mut blocks: Vec<Link> = Vec::new();
                for b in like.iter().flat_map(|(_, w)| h.with_word(w, false)) {
                    if blocks.len() < self.pack.limits.like && !blocks.contains(&b.link) {
                        blocks.push(b.link);
                    }
                }
                for link in blocks {
                    lists.extend(pending.now(self.bucket(&h, link))?);
                }
            }
        }
        pending.check()?;
        let work = lists.iter().map(|l| l.len() as u64).sum();
        // (the rarest word first: nearly all places fail there)
        let mut rarest: Vec<(u32, usize)> = count.iter().copied().zip(0..).collect();
        sort(&mut rarest);
        let fits = |p: &Place| {
            let mut spare = ask.words.len() - ask.required;
            rarest.iter().map(|(_, i)| &ask.words[*i]).all(|t| {
                p.named_about(t.word, t.max, t.typing) || ask.streets && p.addressed_about(t.word, t.max) || {
                    let missing = spare > 0;
                    spare = spare.saturating_sub(1);
                    missing
                }
            }) && ask.exact.iter().all(|n| has_word(p, n, n.part))
        };
        let mut seen = HashSet::new();
        let all = lists.iter().flat_map(|l| l.iter()).filter(|p| seen.insert(p.id));
        let mut found: Places = all.filter(|p| fits(p)).cloned().collect();
        sort_by(&mut found, |a, b| by_importance(a, b));
        Ok(About { places: found, clear: clear && known.contains(&Typed::Unknown), work })
    }

<<<<<<< HEAD
    /// A town that the query names, and the areas where it is: the word that many addresses in few
    /// areas have. (Not the one in the fewest areas: "Partners" is in two addresses somewhere. Nor
    /// the one that the most addresses of an area have: "Duc" is in all of the Grand Duché.)
    /// `words`: those that may be it, by their place in the query of `count` words, and how many
    /// typos they may have. A word that some address has may have some too: "Münchn" is in 167.
    fn named_town(
        &self,
        words: &mut dyn Iterator<Item = (usize, &str, u8)>,
        count: usize,
    ) -> Answer<Option<(usize, Vec<usize>)>> {
        Ok(self.named_towns(words, count, &BTreeMap::new(), 1)?.pop())
    }

    /// The `most` towns that the query may name, the likeliest first: in an area of the first ones
    /// are the most of its other words (`there`: how many of them each area has).
    fn named_towns(
        &self,
        words: &mut dyn Iterator<Item = (usize, &str, u8)>,
        count: usize,
        there: &BTreeMap<u32, u32>,
        most: usize,
    ) -> Answer<Vec<(usize, Vec<usize>)>> {
        let pending = Pending::default();
        let others = |a: u32| there.get(&a).copied().unwrap_or(0);
        // (area, about how many places there)
        type Areas = Vec<(u32, u32)>;
        let mut best: Vec<(u32, f64, usize, Areas, Areas)> = Vec::new();
        let areas = |words: &[Rc<Word>]| -> Areas {
            let mut areas: BTreeMap<u32, u32> = BTreeMap::new();
            for (a, n) in words.iter().flat_map(|w| &w.areas) {
                let places = areas.entry(*a).or_default();
                *places = places.saturating_add(1 << n);
            }
            areas.into_iter().collect()
=======
    /// The `most` towns that the query may name, the likeliest first, and the areas where each is:
    /// the word that many addresses in few areas have. (Not the one in the fewest areas: "Partners"
    /// is in two addresses somewhere. Nor the one that the most addresses of an area have: "Duc" is
    /// in all of the Grand Duché.) Big ones follow the others: "Côte" is a part of many towns' names. In
    /// an area of the first ones are the most of the query's other words (`there`: how many of them
    /// each area has).
    /// `words`: those that may be it, by a number of the caller, and how many typos they may have. A
    /// word that some address has may have some too: "Münchn" is in 167.
    fn named_towns(
        &self,
        words: &mut dyn Iterator<Item = (usize, &str, u8)>,
        there: &[(u32, u32)],
        most: usize,
    ) -> Answer<Vec<Town>> {
        let pending = Pending::default();
        let others = |a: u32| there.binary_search_by_key(&a, |t| t.0).map_or(0, |i| there[i].1);
        // (area, about how many places there)
        type Areas = Vec<(u32, u32)>;
        let mut best: Vec<(u32, bool, f64, usize, Areas, Areas)> = Vec::new();
        let areas = |words: &[Rc<Word>]| -> Areas {
            added_up(words.iter().flat_map(|w| &w.areas).map(|(a, n)| (*a, 1 << n)).collect())
>>>>>>> t3/search-small-tables
        };
        for (i, word, max) in words {
            let Some(found) = pending.now(self.address_words(word, true))? else { continue };
            // the word itself, if it is one: "neustadt" is no "neustadt-glewe" yet
            let (mut own, mut longer): (Vec<_>, Vec<_>) = found.into_iter().partition(|w| w.word == word);
            if max > 0 {
                let mut about = pending.now(self.address_words_about(word, max))?.unwrap_or_default();
                if !about.is_empty() {
<<<<<<< HEAD
                    about.retain(|w| !w.cut);
                    (own, longer) = (about, Vec::new());
                }
            }
            if own.is_empty() {
                own = std::mem::take(&mut longer);
            }
            if own.is_empty() || own.iter().any(|w| w.cut) {
                continue;
            }
            longer.retain(|w| !w.cut);
            let (own, longer) = (areas(&own), areas(&longer));
            let places: f64 = own.iter().map(|a| a.1 as f64).sum();
            let dense = places / (own.len().max(1) as f64).powi(2);
            let with = own.iter().map(|a| others(a.0)).max().unwrap_or(0);
            best.push((with, dense, i, own, longer));
        }
        pending.check()?;
        // (of equal ones the first)
        sort_by(&mut best, |a, b| b.0.cmp(&a.0).then(b.1.total_cmp(&a.1)));
        best.truncate(most);
        Ok(best
            .into_iter()
            .map(|(_, _, i, own, longer)| (i, self.town(own, longer, i + 1 == count, others)))
            .collect())
=======
                    about.retain(|w| !w.areas.is_empty());
                    (own, longer) = (about, Vec::new());
                }
            }
            let begun = own.is_empty();
            if begun {
                own = std::mem::take(&mut longer);
            }
            if own.is_empty() || own.iter().any(|w| w.areas.is_empty() || w.cut && begun) {
                continue;
            }
            longer.retain(|w| !w.cut);
            // (of one in more areas than these: as if all were as full)
            let all: u64 = own.iter().filter(|w| w.cut).map(|w| w.places as u64).sum();
            let (own, longer) = (areas(&own), areas(&longer));
            let places: f64 = own.iter().map(|a| a.1 as f64).sum();
            let part = if all > 0 { (places / all as f64).min(1.0) } else { 1.0 };
            let dense = places / (own.len().max(1) as f64).powi(2) * part;
            let with = own.iter().map(|a| others(a.0)).max().unwrap_or(0);
            best.push((with, all > 0, dense, i, own, longer));
        }
        pending.check()?;
        // (of equal ones the first)
        sort_by(&mut best, |a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)).then(b.2.total_cmp(&a.2)));
        best.truncate(most);
        let town = |(_, big, _, word, own, longer)| Town { word, big, areas: self.town(own, longer, others) };
        Ok(best.into_iter().map(town).collect())
>>>>>>> t3/search-small-tables
    }

    /// The areas of a town, the likeliest first: those of its own name and of the longer ones.
    fn town(
        &self,
        mut areas: Vec<(u32, u32)>,
        mut longer: Vec<(u32, u32)>,
<<<<<<< HEAD
        typing: bool,
        others: impl Fn(u32) -> u32,
    ) -> Vec<usize> {
        let limits = &self.pack.limits;
        let most = if typing { limits.typing_areas } else { limits.named_areas };
=======
        others: impl Fn(u32) -> u32,
    ) -> Vec<usize> {
>>>>>>> t3/search-small-tables
        // where most places have the word, and the nearer ones first
        let km = |a: u32| match (self.center.get(), self.pack.areas.get(a as usize)) {
            (Some((lon, lat)), Some(a)) => a.distance(lon, lat),
            _ => 0.0,
        };
<<<<<<< HEAD
        let weight = |a: &(u32, u32)| (a.1 as f64).ln_1p() - 0.7 * (1.0 + km(a.0) / 50.0).ln();
=======
        let weight = |a: &(u32, u32)| (1.0 + a.1 as f64).ln() - 0.7 * (1.0 + km(a.0) / 50.0).ln();
>>>>>>> t3/search-small-tables
        for list in [&mut areas, &mut longer] {
            sort_by(list, |a, b| {
                others(b.0).cmp(&others(a.0)).then(weight(b).total_cmp(&weight(a))).then(a.0.cmp(&b.0))
            });
        }
        // … and a few of the longer words: Bilzen is a part of "Bilzen-Hoeselt" now
        longer.retain(|a| !areas.iter().any(|b| a.0 == b.0));
        areas.extend(longer.into_iter().take(LONGER));
<<<<<<< HEAD
        areas.truncate(most);
=======
>>>>>>> t3/search-small-tables
        areas.into_iter().map(|a| a.0 as usize).filter(|a| *a < self.pack.areas.len()).collect()
    }

    /// The query's words in the town that it names. Also the town's own if it is in a few areas
    /// only: there it may be a street's too ("Rue de l'Alzette, Esch-sur-Alzette").
<<<<<<< HEAD
    fn in_named_town(&self, ask: &Ask, whole: &[bool], lists: &mut Vec<Rc<Places>>) -> Answer<()> {
        let pending = Pending::default();
        let letters = |n: &Need| n.word.chars().count();
        let towns = ask.words.iter().enumerate().filter(|(i, n)| {
            // (what would be loaded there)
            let others =
                ask.words.iter().zip(whole).enumerate().any(|(j, (o, w))| j != *i && !w && letters(o) > 1);
            n.part == Part::Anywhere && letters(n) >= SHORT && others
        });
        let found = self.named_town(&mut towns.map(|(i, n)| (i, n.word, 0)), ask.words.len())?;
        let Some((town, areas)) = found else { return Ok(()) };
        for &area in &areas {
            for (j, n) in ask.words.iter().enumerate().filter(|(j, _)| !whole[*j]) {
                if letters(n) < 2 || j == town && areas.len() > self.pack.limits.small_town {
=======
    ///
    /// `round`: 0 for the likeliest town, 1 for the next one. Whether there are more.
    fn in_named_town(
        &self,
        ask: &Ask,
        whole: &[bool],
        joined: &[Joined],
        round: usize,
        lists: &mut Vec<Rc<Places>>,
    ) -> Answer<bool> {
        let pending = Pending::default();
        let limits = &self.pack.limits;
        let letters = |w: &str| w.chars().count();
        let single = ask.words.iter().enumerate().map(|(i, n)| (i..i + 1, n.word));
        let towns: Vec<(Range<usize>, &str)> = single
            .chain(joined.iter().map(|j| (j.words.clone(), j.word.as_str())))
            .filter(|(of, word)| {
                // (what would be loaded there)
                let mut others = ask.words.iter().zip(whole).enumerate();
                ask.words[of.start].part == Part::Anywhere
                    && letters(word) >= SHORT
                    && (others.any(|(j, (o, w))| !of.contains(&j) && !w && letters(o.word) > 1)
                        || joined.iter().any(|j| j.words.end <= of.start || of.end <= j.words.start))
            })
            .collect();
        let mut words = towns.iter().enumerate().map(|(i, t)| (i, t.1, 0));
        let found = self.named_towns(&mut words, &[], usize::MAX)?;
        // ("Tankstelle, Budoradz": the address of a Tankstelle somewhere has that word too. "London,
        // Baker Street": Baker is a small town)
        let ending = self.ending.borrow();
        let last = found.iter().find(|t| ending.iter().any(|w| w == towns[t.word].1));
        let mut tried: Vec<&Town> = Vec::new();
        for town in found.first().into_iter().chain(last).chain(found.iter().find(|t| t.big)) {
            // ("Rue de Luxembourg, Luxembourg")
            let is_new = tried.iter().all(|t| towns[t.word].1 != towns[town.word].1);
            if is_new && tried.len() < limits.towns {
                tried.push(town);
            }
        }
        let Some(Town { word, areas, .. }) = tried.get(round) else { return Ok(false) };
        let of = &towns[*word].0;
        let most = if of.end == ask.words.len() { limits.typing_areas } else { limits.named_areas };
        for &area in areas.iter().take(most) {
            for (j, n) in ask.words.iter().enumerate().filter(|(j, _)| !whole[*j]) {
                if letters(n.word) < 2 || of.contains(&j) && areas.len() > limits.small_town {
>>>>>>> t3/search-small-tables
                    continue;
                }
                pending.now(self.in_area(area, (text::prefix_term(n.word), true), true, lists))?;
                for s in n.same {
                    pending.now(self.in_area(area, (s, false), true, lists))?;
                }
            }
<<<<<<< HEAD
        }
        pending.check()
=======
            for j in joined.iter().filter(|j| j.words != *of) {
                pending.now(self.in_area(area, (text::prefix_term(&j.word), j.prefix), true, lists))?;
            }
        }
        pending.check()?;
        Ok(round + 1 < tried.len())
>>>>>>> t3/search-small-tables
    }

    /// The places of some areas that are nearest to the map's middle, as many as may be looked at:
    /// all there are up to some distance, so no other place is nearer than one of them.
    fn nearest(&self, areas: &[usize], cells: Cells) -> Answer<Places> {
        let Some((lon, lat)) = self.center.get() else { return Ok(Vec::new()) };
        let limits = &self.pack.limits;
        let mut areas: Vec<(f64, usize)> =
            areas.iter().map(|i| (self.pack.areas[*i].distance(lon, lat), *i)).collect();
        sort_by(&mut areas, |a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        let km = |x: i32, y: i32| dist_km(lon, lat, model::dec_coord(x), model::dec_coord(y));
        let pending = Pending::default();
        let (mut near, mut places, mut within) = (Vec::new(), 0u32, f64::INFINITY);
        for (far, i) in areas {
<<<<<<< HEAD
            if places >= limits.nearest_of {
=======
            // (a damaged pack may have many more points than places)
            if places >= limits.nearest_of || self.out_of_time() {
>>>>>>> t3/search-small-tables
                within = far;
                break;
            }
            places = places.saturating_add(self.pack.areas[i].places);
            let Some(h) = pending.now(self.header(i))? else { continue };
            let Some(points) = pending.now(self.points_of(i, &h))? else { continue };
<<<<<<< HEAD
            let here = points.iter().filter(|p| {
=======
            let here = points.all.iter().filter(|p| {
>>>>>>> t3/search-small-tables
                let (x, y) = tile(model::dec_coord(p.1), model::dec_coord(p.2), cells.z);
                (cells.x.0..=cells.x.1).contains(&x) && (cells.y.0..=cells.y.1).contains(&y)
            });
            near.extend(here.map(|p| (km(p.1, p.2), p.0)));
        }
        pending.check()?;
        sort_by(&mut near, |a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        if let Some(p) = near.get(limits.nearest) {
            within = within.min(p.0);
        }
        near.truncate(near.partition_point(|p| p.0 < within));
        let mut ids: Vec<u32> = near.iter().map(|p| p.1).collect();
        sort(&mut ids);
        ids.dedup();
        let mut out = Vec::new();
        for id in ids {
            out.extend(pending.now(self.place(id))?.flatten());
        }
        pending.check()?;
        // (a street may have only another of its points there)
        out.retain(|p| km(p.doc.lon, p.doc.lat) < within);
        Ok(out)
    }

    /// The places with a tag in some cells. Without a tag that they must have: the nearest ones.
    fn tagged(&self, tags: &[TagFilter], cells: Cells) -> Answer<Places> {
        let n = (1u64 << cells.z) as f64;
        let lon = |x: u32| x as f64 / n * 360.0 - 180.0;
<<<<<<< HEAD
        let lat = |y: u32| (std::f64::consts::PI * (1.0 - 2.0 * y as f64 / n)).sinh().atan().to_degrees();
        let (w, e, north, s) = (lon(cells.x.0), lon(cells.x.1 + 1), lat(cells.y.0), lat(cells.y.1 + 1));
        let there = |a: &Area| {
            let b = a.bounds.map(model::dec_coord);
            b[0] < e && b[2] > w && b[1] < north && b[3] > s
        };
        let areas: Vec<usize> = (0..self.pack.areas.len()).filter(|i| there(&self.pack.areas[*i])).collect();
        let pending = Pending::default();
        let mut lists = Vec::new();
=======
        let lat = |y: u32| angle::latitude(std::f64::consts::PI * (1.0 - 2.0 * y as f64 / n)).to_degrees();
        let (w, e, north, s) = (lon(cells.x.0), lon(cells.x.1 + 1), lat(cells.y.0), lat(cells.y.1 + 1));
        let there = |a: &Area| {
            let b = a.bounds.map(model::dec_coord);
            // (a place may be right on the line where a cell begins, and its area ends there)
            b[0] <= e && b[2] >= w && b[1] <= north && b[3] >= s
        };
        let areas = self.pack.areas.iter().enumerate().filter(|a| there(a.1));
        // (the cells reach much further than anybody asks. A bit more: the distance to a box is not exact)
        let km = |a: &Area| self.center.get().map_or(0.0, |(lon, lat)| a.distance(lon, lat));
        let mut areas: Vec<(f64, usize)> =
            areas.map(|(i, a)| (km(a), i)).filter(|a| a.0 < MAX_RADIUS_KM + 1.0).collect();
        sort_by(&mut areas, |a, b| a.0.total_cmp(&b.0));
        let areas: Vec<usize> = areas.into_iter().map(|a| a.1).collect();
        let pending = Pending::default();
        let mut lists = Vec::new();
        // the blocks taken, each once (many areas of a damaged pack may name the same), and their bytes
        let (mut taken, mut bytes) = (HashSet::new(), 0);
>>>>>>> t3/search-small-tables
        let wanted: Vec<&TagFilter> = tags.iter().filter(|t| t.kind != TagKind::Exclude).collect();
        if wanted.is_empty() {
            lists.push(Rc::new(self.nearest(&areas, cells)?));
        }
<<<<<<< HEAD
        for i in areas {
=======
        let mut nearer = true;
        // (whole areas only, so that nothing is left out that is nearer than the next one. The nearest counts
        // whatever it takes)
        for &i in &areas {
            let header = self.pack.areas[i].header;
            bytes += header.len as usize;
            let too_much = |bytes: usize| bytes > self.pack.limits.tagged && i != areas[0];
            if too_much(bytes) || wanted.is_empty() {
                break;
            }
            // (while a nearer one is missing, a farther one is only asked for: once the nearer ones are
            // there, it may be too much, and what this pass made of it would count all the same)
            let h = if nearer {
                pending.now(self.header(i))?
            } else {
                if !self.is_apart::<Header>("areas", header.at) {
                    self.ahead(self.store.linked(self.pack.id, "areas", header))?;
                }
                None
            };
            let Some(h) = h else {
                nearer = false;
                continue;
            };
            let mut links = Vec::new();
>>>>>>> t3/search-small-tables
            for t in &wanted {
                let (word, prefix) = match (&t.key, &t.value, t.kind) {
                    (Some(k), Some(v), TagKind::Include) => (area::tag_word(&format!("{k}={v}")), false),
                    (Some(k), _, _) => (area::tag_word(&format!("{k}=")), true),
                    (None, ..) => (area::tag_word(""), true),
                };
<<<<<<< HEAD
                let Some(h) = pending.now(self.header(i))? else { continue };
                for b in h.with_word(&word, prefix) {
                    lists.extend(pending.now(self.bucket(&h, b.link))?);
                }
            }
=======
                for b in h.with_word(&word, prefix) {
                    if taken.insert(b.link.at) {
                        bytes += b.link.len as usize;
                        links.push(b.link);
                    }
                }
            }
            if too_much(bytes) {
                break;
            }
            for link in links {
                lists.extend(pending.now(self.bucket(&h, link))?);
            }
>>>>>>> t3/search-small-tables
        }
        pending.check()?;
        let mut out: Places = lists.iter().flat_map(|l| l.iter().cloned()).collect();
        self.worked(out.len());
        sort_by(&mut out, |a, b| by_importance(a, b));
        out.dedup_by_key(|p| p.id);
        Ok(out)
    }

<<<<<<< HEAD
    fn fits(&self, p: &Place, ask: &Ask) -> bool {
        let (d, f) = (&p.doc, ask.filter);
        let hidden = d.flags & model::F_HIDDEN != 0;
        if ask.streets && d.flags & model::F_HAS_HN == 0 || !ask.streets && hidden {
            return false;
        }
        let country = self.country(d);
        if ask.country.is_some_and(|cc| cc != country)
            || f.country.as_ref().is_some_and(|cc| cc != country)
=======
    /// It is of the kind and in the country of the question. (What `asked` tells apart, no more.)
    fn is_asked_for(&self, p: &Place, ask: &Ask) -> bool {
        let flag = if ask.streets { model::F_HAS_HN } else { model::F_HIDDEN };
        (p.doc.flags & flag != 0) == ask.streets && ask.country.is_none_or(|cc| cc == self.country(&p.doc))
    }

    fn fits(&self, p: &Place, ask: &Ask) -> bool {
        if !self.is_asked_for(p, ask) {
            return false;
        }
        let (d, f) = (&p.doc, ask.filter);
        let country = self.country(d);
        if f.country.as_ref().is_some_and(|cc| cc != country)
>>>>>>> t3/search-small-tables
            || !f.countries.is_empty() && !f.countries.iter().any(|cc| cc == country)
            || !f.layers.is_empty() && !f.layers.iter().any(|l| l == model::kind_name(d.kind))
        {
            return false;
        }
        if f.tags.iter().any(|t| t.kind != TagKind::Exclude) {
            let (k, v) = self.kv(d);
            if !tags_pass(&f.tags, k, v) {
                return false;
            }
        }
        ask.cells.is_none_or(|c| {
            let (x, y) = tile(model::dec_coord(d.lon), model::dec_coord(d.lat), c.z);
            (c.x.0..=c.x.1).contains(&x) && (c.y.0..=c.y.1).contains(&y)
        })
    }

    fn sheet(&self, number: u32) -> Answer<Rc<Sheet>> {
<<<<<<< HEAD
        if let Some(s) = self.session.borrow().sheets.get(&number) {
            return Ok(s.clone());
        }
        // (the sheet, and the places that its streets are)
        type Both = (Rc<Sheet>, Places);
        let both: Rc<Both> = match self.shelf.get("houses", number as u64) {
            Some(b) => b,
=======
        if let Some(s) = self.session.borrow().held.get(KNOWN_SHEETS, number as u64) {
            return Ok(s);
        }
        // (the sheet, and the places that its streets are)
        type Both = (Rc<Sheet>, Places);
        let both: Rc<Both> = match self.shelf.with_size("houses", number as u64) {
            Some((both, memory)) => {
                self.takes(memory)?;
                both
            }
>>>>>>> t3/search-small-tables
            None => {
                let bytes = self.store.sheet(self.pack.id, "houses", number)?.ok_or(Stop::Damaged)?;
                let (sheet, streets) =
                    Sheet::parse(&bytes, number, &self.pack.shared).ok_or(Stop::Damaged)?;
<<<<<<< HEAD
                let b = Rc::new((Rc::new(sheet), place::counted(streets)));
                self.shelf.put("houses", number as u64, b.clone(), bytes.len());
                b
            }
        };
        self.known(&both.1);
        self.session.borrow_mut().sheets.insert(number, both.0.clone());
=======
                let streets = place::counted(streets);
                let places = place::places_memory(&streets) + place::addresses_memory(&streets);
                let memory = sheet.memory() + places;
                self.takes(memory)?;
                let b = Rc::new((Rc::new(sheet), streets));
                self.shelf.put("houses", number as u64, b.clone(), memory);
                b
            }
        };
        self.known(&both.1, KNOWN_SHEETS, number as u64);
        self.session.borrow().held.put(KNOWN_SHEETS, number as u64, both.0.clone(), 0);
>>>>>>> t3/search-small-tables
        Ok(both.0.clone())
    }

    /// A house's sheet and its place there.
    fn house_at(&self, i: u64) -> Answer<Option<(Rc<Sheet>, usize)>> {
        let first = u32::try_from(i >> IN_SHEET).map_err(|_| Stop::Damaged)?;
        let at = (i & ((1 << IN_SHEET) - 1)) as usize;
        let sheet = self.sheet(first)?;
        let n = sheet.houses.len();
        if at < n || n == 0 {
            return Ok((at < n).then_some((sheet, at)));
        }
        // a street with several sheets: the rest of them at once
        let start = (first as u64) << IN_SHEET;
        let count = self.session.borrow().streets.get(&start).copied().unwrap_or(0) as usize;
        let sheets = count.div_ceil(n) as u32;
        if sheets > SHEETS {
            return Err(Stop::Damaged);
        }
        let pending = Pending::default();
        for s in 1..sheets {
            pending.now(self.sheet(first + s))?;
        }
        pending.check()?;
        let sheet = self.sheet(first + (at / n) as u32)?;
        Ok((at % n < sheet.houses.len()).then_some((sheet, at % n)))
    }
}

/// The tree of a kind of place that has one, for a request that only wants those.
fn tree_kind(f: &Filter) -> Option<usize> {
    match &f.tags[..] {
        [TagFilter { kind: TagKind::Include, key: Some(k), value: Some(v) }] => {
            tree::KINDS.iter().position(|kv| kv.split_once('=') == Some((k, v)))
        }
        _ => None,
    }
}

fn by_importance(a: &Place, b: &Place) -> std::cmp::Ordering {
    b.doc.importance.total_cmp(&a.doc.importance).then(a.id.cmp(&b.id))
}

fn has_word(p: &Place, n: &Need, part: Part) -> bool {
    let word = text::prefix_term(n.word);
    match part {
        Part::NamePrefix => p.named(word, true) || n.same.iter().any(|s| p.named(s, false)),
        Part::NameWord => p.named(n.word, false) || n.same.iter().any(|s| p.named(s, false)),
        Part::Anywhere => {
            p.named(word, true)
                || p.addressed(word, true)
                || n.same.iter().any(|s| p.named(s, false) || p.addressed(s, false))
        }
    }
}

fn has_words(p: &Place, ask: &Ask) -> bool {
    ask.words.iter().all(|n| has_word(p, n, n.part))
        && (!ask.one_in_name || ask.words.iter().any(|n| has_word(p, n, Part::NamePrefix)))
}

impl Index for Searcher<'_> {
    fn docs(&self) -> u32 {
        self.pack.meta.docs as u32
    }

    fn rules(&self) -> &Rules {
        &self.pack.rules
    }

<<<<<<< HEAD
=======
    fn lists(&self, tag: &TagFilter) -> bool {
        let value = tag.value.as_deref().filter(|_| tag.kind == TagKind::Include);
        tag.key.as_deref().is_some_and(|k| area::listed(k, value))
    }

>>>>>>> t3/search-small-tables
    fn country_names(&self, code: &str) -> Option<&Names> {
        self.pack.meta.countries.get(code)
    }

    fn has_language(&self, lang: &str) -> bool {
        self.pack.meta.languages.iter().chain(&self.pack.meta.place_languages).any(|l| l == lang)
    }

    fn country(&self, d: &Doc) -> &str {
        self.pack.meta.country_codes.get(d.country as usize).map(String::as_str).unwrap_or("")
    }

    fn kv(&self, d: &Doc) -> (&str, &str) {
        self.pack.shared.kv(d.kv).unwrap_or(("", ""))
    }

    fn importance(&self, d: &Doc) -> f64 {
        d.importance as f64
    }

    fn doc(&self, id: u32) -> Answer<Option<Doc>> {
        Ok(self.place(id)?.map(|p| p.doc))
    }

    fn info(&self, id: u32) -> Answer<Option<Info>> {
        let Some(p) = self.place(id)? else { return Ok(None) };
        p.info(&self.pack.shared, &mut self.session.borrow_mut().parts).map(Some).ok_or(Stop::Damaged)
    }

<<<<<<< HEAD
=======
    fn is_apart(&self, key: &str) -> bool {
        let shared = &self.pack.shared;
        shared.extra_keys.iter().skip(shared.own_keys).any(|k| k == key)
    }

    fn details(&self, id: u32) -> Answer<Names> {
        self.further_tags(id)
    }

    fn shows_details(&self) -> bool {
        !self.without_details.get()
    }

>>>>>>> t3/search-small-tables
    fn part(&self, id: u32) -> Answer<Option<Names>> {
        Ok(self.session.borrow().parts.get(id).cloned())
    }

    fn house(&self, i: u64) -> Answer<Option<House>> {
        Ok(self.house_at(i)?.map(|(s, at)| s.houses[at].clone()))
    }

    fn house_parts(&self, i: u64) -> Answer<(Option<Names>, Option<Names>)> {
<<<<<<< HEAD
        Ok(self.house_at(i)?.map(|(s, at)| s.parts(at)).unwrap_or_default())
=======
        Ok(self.house_at(i)?.map(|(s, at)| s.parts(at, &self.pack.shared)).unwrap_or_default())
>>>>>>> t3/search-small-tables
    }

    fn house_number(&self, i: u64) -> Answer<Option<String>> {
        Ok(self.house_at(i)?.map(|(s, at)| s.numbers[at].clone()))
    }

    fn first_k(&self, ask: &Ask, k: usize) -> Answer<First> {
        if ask.words.is_empty() {
            let Some(cells) = ask.cells else { return Ok(First::default()) };
            let places = self.tagged(&ask.filter.tags, cells)?;
            let ids: Vec<u32> = places.iter().filter(|p| self.fits(p, ask)).map(|p| p.id).take(k).collect();
            return Ok(First { all: ids.len() < k, ids });
        }
        let found = self.candidates(ask)?;
        let ids: Vec<u32> = found.places.iter().filter(|p| self.fits(p, ask)).map(|p| p.id).take(k).collect();
        Ok(First { all: found.all && ids.len() < k, ids })
    }

    fn postcodes(&self, words: &[String], country: Option<&str>, k: usize) -> Answer<Vec<u32>> {
        let one = words.concat();
        let filter = Filter::default();
        let need = |w| Need { word: w, part: Part::NameWord, same: &[] };
        let ask = |words| Ask {
            words,
            one_in_name: false,
            streets: false,
            number: "",
            filter: &filter,
            country,
            cells: None,
        };
        let pending = Pending::default();
        let mut out = Vec::new();
        let mut asks = vec![ask(vec![need(&one)])];
        if words.len() > 1 {
            asks.push(ask(words.iter().map(|w| need(w)).collect()));
        }
        for a in &asks {
            let Some(found) = pending.now(self.candidates(a))? else { continue };
            let fits = |p: &&Rc<Place>| p.doc.flags & model::F_POSTCODE != 0 && self.fits(p, a);
            out.extend(found.places.iter().filter(fits).cloned());
        }
        pending.check()?;
        sort_by(&mut out, |a, b| by_importance(a, b));
        out.dedup_by_key(|p| p.id);
        Ok(out.iter().map(|p| p.id).take(k).collect())
    }

    /// Around the map and in the query's town every word there is is compared. Elsewhere one slip is
    /// found wherever it is in the word, two only if the first letters are right.
    fn typos(&self, ask: &Typos) -> Answer<Vec<u32>> {
        let mut found = self.about(ask, false)?;
        if found.places.is_empty() && !found.clear {
            found = self.about(ask, true)?;
        }
        let mut out = Vec::new();
        for pool in &ask.pools {
            let (country, cells) = (pool.country, pool.cells);
            let (words, streets) = (Vec::new(), ask.streets);
            let q =
                Ask { words, one_in_name: false, streets, number: "", filter: ask.filter, country, cells };
            out.extend(found.places.iter().filter(|p| self.fits(p, &q)).map(|p| p.id).take(pool.k));
        }
        Ok(out)
    }

<<<<<<< HEAD
=======
    fn kind_of(&self, norm: &str) -> Answer<Option<String>> {
        let kinds = &self.pack.kinds;
        let Some(page) = kinds.page_of(norm) else { return Ok(None) };
        if let Some((_, tags)) = self.session.borrow().kind.as_ref().filter(|k| k.0 == norm) {
            return Ok(tags.clone());
        }
        let link = kinds.0[page].1;
        let list = self.unpacked("pages", link, area::vocabulary, |lines| place::texts_memory(lines))?;
        let at = list.partition_point(|line| line.split('\t').next() < Some(norm));
        let line = list.get(at).and_then(|line| line.split_once('\t'));
        let tags = line.filter(|(word, _)| *word == norm).map(|(_, tags)| tags.to_string());
        self.session.borrow_mut().kind = Some((norm.to_string(), tags.clone()));
        Ok(tags)
    }

>>>>>>> t3/search-small-tables
    fn frequency(&self, field: Field, word: &str) -> Answer<f64> {
        let prefix = matches!(field, Field::NamePrefix | Field::AddressPrefix);
        let word = if prefix { text::prefix_term(word) } else { word };
        if matches!(field, Field::AddressWord | Field::AddressPrefix) {
            return Ok(self.address_words(word, prefix)?.iter().map(|w| w.places as f64).sum());
        }
        let b = self.branch(word, prefix)?;
        if b.pairs.is_some() || b.bytes > self.pack.limits.alone {
            return Ok(b.about() as f64);
        }
        // few: count them
        let pending = Pending::default();
        let mut ids: Vec<u32> = Vec::new();
        for e in b.chain.iter().chain(&b.below) {
            let Some(places) = pending.now(self.block(e.link))? else { continue };
            ids.extend(places.iter().filter(|p| p.named(word, prefix)).map(|p| p.id));
        }
        pending.check()?;
        sort(&mut ids);
        ids.dedup();
        Ok(ids.len() as f64)
    }

    fn points(&self, x: u32, y0: u32, y1: u32, out: &mut Vec<Point>) -> Answer<()> {
        let n = (1u64 << REV_ZOOM) as f64;
        let lon = |x: u32| x as f64 / n * 360.0 - 180.0;
<<<<<<< HEAD
        let lat = |y: u32| (std::f64::consts::PI * (1.0 - 2.0 * y as f64 / n)).sinh().atan().to_degrees();
=======
        let lat = |y: u32| angle::latitude(std::f64::consts::PI * (1.0 - 2.0 * y as f64 / n)).to_degrees();
>>>>>>> t3/search-small-tables
        let (w, s, e, north) = (lon(x), lat(y1 + 1), lon(x + 1), lat(y0));
        let pending = Pending::default();
        let inside = |lon: i32, lat: i32| {
            let (px, py) = tile(model::dec_coord(lon), model::dec_coord(lat), REV_ZOOM);
            px == x && (y0..=y1).contains(&py)
        };
<<<<<<< HEAD
=======
        // (many areas of a damaged pack may name the same sheet)
        let mut taken = HashSet::new();
>>>>>>> t3/search-small-tables
        for (i, a) in self.pack.areas.iter().enumerate() {
            // (a street is in the area of its middle, with all its houses)
            let [aw, as_, ae, an] = a.outer().map(model::dec_coord);
            if aw > e || ae < w || as_ > north || an < s {
                continue;
            }
<<<<<<< HEAD
            let Some(h) = pending.now(self.header(i))? else { continue };
            if let Some(points) = pending.now(self.points_of(i, &h))? {
                let here = points.iter().filter(|p| inside(p.1, p.2));
=======
            if self.out_of_time() {
                break;
            }
            let Some(h) = pending.now(self.header(i))? else { continue };
            if let Some(points) = pending.now(self.points_of(i, &h))? {
                let here = points.shown().iter().filter(|p| inside(p.1, p.2));
>>>>>>> t3/search-small-tables
                out.extend(here.map(|&(id, lon, lat)| Point { lon, lat, target: Target::Doc(id) }));
            }
            for (number, b) in &h.sheets {
                let b = b.map(model::dec_coord);
<<<<<<< HEAD
                if b[0] > e || b[2] < w || b[1] > north || b[3] < s {
=======
                if b[0] > e || b[2] < w || b[1] > north || b[3] < s || !taken.insert(*number) {
>>>>>>> t3/search-small-tables
                    continue;
                }
                let Some(sheet) = pending.now(self.sheet(*number))? else { continue };
                self.worked_once((true, *number), sheet.houses.len());
                // (a named place has its own point)
                let own = |h: &House| h.osm != model::HN_DOC_UNLINKED && model::hn_doc(h.osm).is_none();
                let here = sheet.houses.iter().enumerate().filter(|(_, h)| inside(h.lon, h.lat) && own(h));
                for (k, house) in here {
                    let target = Target::Hn((*number as u64) << IN_SHEET | k as u64);
                    out.push(Point { lon: house.lon, lat: house.lat, target });
                }
            }
        }
        pending.check()
    }

    fn country_at(&self, lon: f64, lat: f64) -> Answer<Option<String>> {
        let Some(&area) = self.pack.around(lon, lat, 1).first() else { return Ok(None) };
        let Area { mut country, border, .. } = self.pack.areas[area];
        if border {
            // the nearest of some well known places tells
            self.guess.set(Some(country));
            let h = self.header(area)?;
            let km = |p: &(u16, i32, i32)| dist_km(lon, lat, model::dec_coord(p.1), model::dec_coord(p.2));
            if let Some(p) = h.countries.iter().min_by(|a, b| km(a).total_cmp(&km(b))) {
                country = p.0;
            }
            self.guess.set(None);
        }
        Ok(self.pack.meta.country_codes.get(country as usize).cloned())
    }

    fn weights(&self) -> &Weights {
        &self.pack.weights
    }

    fn is_at_hand(&self, street: u32) -> bool {
        self.session.borrow().at_hand.contains(&street)
    }

    fn street_quota(&self) -> usize {
        // (without a map nothing tells which of the many with the same name are meant)
        self.pack.limits.streets * if self.center.get().is_some() { 1 } else { 2 }
    }

    fn out_of_time(&self) -> bool {
        self.work.get() > self.pack.limits.work
    }
}
