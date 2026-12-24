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
//! | `search` | its `meta`: names of countries, key=value table, areas, first words of the pages | with the root |
//! | `pages`  | the entries of the tree (`tree.rs`) and the words of addresses (`words.rs`) | per word |
//! | `tree`   | places by word, the best known first | per letter |
//! | `areas`  | places by area and word (`area.rs`) | around the map, and in a town the query names |
//! | `houses` | house numbers by street (`houses.rs`) | for the streets found |
//!
//! It isn't the server's index in another form: of a word that very many places have it knows
//! the best known ones, those around the map, and those in the towns the query names.

pub mod area;
pub mod houses;
pub mod place;
pub mod request;
pub mod tree;
pub mod words;

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;
use std::sync::Arc;

use owm_store::{Codec, Link, PackId, Reader, Stop, Store, unpack};

use crate::api;
use crate::countries::{Rules, country_words, indexed_names};
use crate::index::{Answer, Ask, Cells, Field, Filter, First, Index, Need, Part, Point, Typos};
use crate::model::{self, Doc, House, Info, Meta, Names, REV_ZOOM, tile};
use crate::search::{TagFilter, TagKind, Target, dist_km, tags_pass};
use crate::sort::{sort, sort_by};
use crate::text;
use crate::weights::Weights;

use area::{Area, Bucket, Header};
use houses::{IN_SHEET, Sheet};
use place::{Parts, Place, Shared};
use tree::{Branch, Kind, Page, Pages};
use words::Word;

pub const VERSION: u16 = 1;

/// How much is loaded for a query. The numbers are from measuring (docs/research, search pack).
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// places in the areas around the map, and how many areas at most
    pub near_places: u32,
    pub near_areas: usize,
    /// blocks per area for a word that has just begun
    pub buckets: usize,
    /// … and for one with a typo
    pub like: usize,
    /// bytes below a word's own node, if it is the only word, and if there are others
    pub alone: u64,
    pub together: u64,
    /// areas of a town the query names, while its last word is being typed, and after
    pub typing_areas: usize,
    pub named_areas: usize,
    /// streets of the typed name whose house numbers are loaded
    pub streets: usize,
    /// places and points a search looks at before it leaves out what is optional. A count and
    /// no clock: the same question has the same answer on every device.
    pub work: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            near_places: 24_000,
            near_areas: 9,
            buckets: 3,
            like: 3,
            alone: 6 << 10,
            together: 24 << 10,
            typing_areas: 6,
            named_areas: 16,
            streets: 16,
            work: 400_000,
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
    pages: Pages,
    words: Pages,
    pub limits: Limits,
}

impl Pack {
    /// Reads the root (`Stop::Miss` until it is there).
    pub fn open(store: &Store, id: PackId) -> Answer<Pack> {
        let root = store.root(id)?;
        let section = root.section("search").filter(|s| s.version == VERSION).ok_or(Stop::Damaged)?;
        Pack::parse(id, &section.meta).ok_or(Stop::Damaged)
    }

    fn parse(id: PackId, packed: &[u8]) -> Option<Pack> {
        let bytes = unpack(Codec::Deflate, packed)?;
        let mut r = Reader(&bytes);
        let len = r.count()?;
        let meta: Meta = serde_json::from_slice(r.take(len)?).ok()?;
        let mut lists = [Vec::new(), Vec::new()];
        for l in &mut lists {
            for _ in 0..r.count()? {
                l.push(place::string(&mut r)?);
            }
        }
        let [name_keys, extra_keys] = lists;
        let countries = meta.country_codes.clone();
        // the names by which a country's places are found, and its code
        let named = |cc: &String| {
            let names = meta.countries.get(cc).map(|n| indexed_names(&meta, cc, n)).unwrap_or_default();
            names.into_values().chain([cc.clone()]).collect::<Vec<String>>()
        };
        let shared = Shared {
            name_keys,
            extra_keys,
            kv: meta.kv.clone(),
            country_terms: countries
                .iter()
                .map(|cc| named(cc).iter().map(|n| text::norm_phrase(n)).collect())
                .collect(),
            country_words: Arc::new(
                countries
                    .iter()
                .map(|cc| named(cc).iter().flat_map(|n| text::words(n)).collect())
                .collect(),
            ),
            countries,
        };
        let rules = Rules::of(&meta.country_codes).with_country_words(country_words(&meta));
        let areas = area::areas(&mut r)?;
        let pages = Pages::parse(&mut r)?;
        let mut words = Pages::parse(&mut r)?;
        // (they follow the tree's pages in the same section)
        let after = pages.0.last().map_or(0, |(_, l)| l.at + l.len as u64);
        for (_, l) in &mut words.0 {
            l.at = l.at.checked_add(after)?;
        }
        let (weights, limits) = (Weights::default(), Limits::default());
        Some(Pack { id, meta, shared, rules, weights, areas, pages, words, limits })
    }

    fn area_of(&self, id: u32) -> Option<usize> {
        let i = self.areas.partition_point(|a| a.first_id <= id).checked_sub(1)?;
        (id - self.areas[i].first_id < self.areas[i].places).then_some(i)
    }

    /// The areas around a point, the nearest first: enough for a town, not more than needed.
    fn around(&self, lon: f64, lat: f64) -> Vec<usize> {
        let mut near: Vec<(f64, usize)> =
            self.areas.iter().enumerate().map(|(i, a)| (a.distance(lon, lat), i)).collect();
        sort_by(&mut near, |a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        let mut places = 0;
        let mut out = Vec::new();
        for (km, i) in near {
            if km > MAX_KM || out.len() == self.limits.near_areas || places >= self.limits.near_places {
                break;
            }
            places += self.areas[i].places;
            out.push(i);
        }
        out
    }
}

/// Areas further away are not "around the map".
const MAX_KM: f64 = 60.0;

/// Letters from which on an area's blocks have the places of a word that has just begun.
const SHORT: usize = 3;

/// A way to write a word of the query: the word's number, how it is written, whether it may
/// go on.
type Form<'a> = (usize, &'a str, bool);

/// Places of one word of the query, or of all of them.
type Places = Vec<Rc<Place>>;

/// What one search has unpacked so far.
#[derive(Default)]
struct Session {
    parts: Parts,
    headers: HashMap<usize, Rc<Header>>,
    /// by where the block is
    blocks: HashMap<u64, Rc<Places>>,
    buckets: HashMap<u64, Rc<Places>>,
    pages: HashMap<u64, Rc<Page>>,
    words: HashMap<u64, Rc<Vec<Word>>>,
    vocabularies: HashMap<u64, Rc<Vec<String>>>,
    sheets: HashMap<u32, Rc<Sheet>>,
    by_id: HashMap<u32, Rc<Place>>,
    /// first house and number of houses of the streets seen
    streets: BTreeMap<u64, u32>,
    /// the places that have the words of a question
    asked: HashMap<AskKey, Rc<Found>>,
}

/// The places that have the words of a question.
struct Found {
    places: Places,
    /// no others have them
    all: bool,
    /// how many were looked at
    work: u64,
}

/// The words of a question, how they are meant, the ways to write them.
type AskKey = (Vec<(String, u8, Vec<String>)>, bool, bool, Option<String>, Option<usize>);

/// The index for one request (`request.rs`).
pub struct Searcher<'a> {
    pack: &'a Pack,
    store: &'a Store,
    session: RefCell<Session>,
    /// the point the search is around: its areas are looked in first
    center: Cell<Option<(f64, f64)>>,
    /// the country the map shows, as long as it isn't known for sure
    guess: Cell<Option<u16>>,
    /// places and points looked at since `route` began, also those a pass before this one did
    work: Cell<u64>,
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

impl Searcher<'_> {
    /// Answers a request as `api::route` does. Each pass begins anew, so the answer doesn't
    /// depend on how often something was missing.
    pub fn route(&self, path: &str, query: &str) -> Answer<Option<(u16, String)>> {
        self.work.set(0);
        self.guess.set(None);
        self.center.set(api::center(query));
        api::route(self, path, query)
    }

    fn worked(&self, n: usize) {
        self.work.set(self.work.get() + n as u64);
    }

    fn header(&self, area: usize) -> Answer<Rc<Header>> {
        if let Some(h) = self.session.borrow().headers.get(&area) {
            return Ok(h.clone());
        }
        let a = &self.pack.areas[area];
        let bytes = self.store.linked(self.pack.id, "areas", a.header)?;
        let mut session = self.session.borrow_mut();
        let h = Header::parse(&bytes, a, &self.pack.shared).ok_or(Stop::Damaged)?;
        let h = Rc::new(h);
        session.headers.insert(area, h.clone());
        Ok(h)
    }

    /// All words of an area.
    fn vocabulary(&self, h: &Header) -> Answer<Rc<Vec<String>>> {
        if let Some(w) = self.session.borrow().vocabularies.get(&h.words.at) {
            return Ok(w.clone());
        }
        let bytes = self.store.linked(self.pack.id, "areas", h.words)?;
        let words = Rc::new(area::vocabulary(&bytes).ok_or(Stop::Damaged)?);
        self.session.borrow_mut().vocabularies.insert(h.words.at, words.clone());
        Ok(words)
    }

    /// The places of a block of an area.
    fn bucket(&self, h: &Header, link: Link) -> Answer<Rc<Places>> {
        if let Some(p) = self.session.borrow().buckets.get(&link.at) {
            return Ok(p.clone());
        }
        let bytes = self.store.linked(self.pack.id, "areas", link)?;
        let places = h.places(&bytes, &self.pack.shared).ok_or(Stop::Damaged)?;
        let places = self.known(places);
        self.session.borrow_mut().buckets.insert(link.at, places.clone());
        Ok(places)
    }

    /// The places of a block of the tree.
    fn block(&self, link: Link) -> Answer<Rc<Places>> {
        if let Some(p) = self.session.borrow().blocks.get(&link.at) {
            return Ok(p.clone());
        }
        let bytes = self.store.linked(self.pack.id, "tree", link)?;
        let mut r = Reader(&bytes);
        let shared = &self.pack.shared;
        let table = place::addresses(&mut r, shared);
        let places = table.and_then(|t| place::places(&mut r, shared, 0, &t)).ok_or(Stop::Damaged)?;
        let places = self.known(places);
        self.session.borrow_mut().blocks.insert(link.at, places.clone());
        Ok(places)
    }

    /// Notes places by their id; one that is known already stays the same.
    fn known(&self, places: Vec<Place>) -> Rc<Places> {
        let mut session = self.session.borrow_mut();
        let mut out = Vec::with_capacity(places.len());
        for p in places {
            if let Some((first, n)) = p.houses {
                session.streets.insert(first, n);
            }
            out.push(session.by_id.entry(p.id).or_insert_with(|| Rc::new(p)).clone());
        }
        Rc::new(out)
    }

    fn place(&self, id: u32) -> Answer<Option<Rc<Place>>> {
        if let Some(p) = self.session.borrow().by_id.get(&id) {
            return Ok(Some(p.clone()));
        }
        let Some(area) = self.pack.area_of(id) else { return Ok(None) };
        let h = self.header(area)?;
        let Some(b) = h.with_id(id) else { return Ok(None) };
        self.bucket(&h, b.link)?;
        Ok(self.session.borrow().by_id.get(&id).cloned())
    }

    fn page(&self, i: usize) -> Answer<Rc<Page>> {
        let link = self.pack.pages.0[i].1;
        if let Some(p) = self.session.borrow().pages.get(&link.at) {
            return Ok(p.clone());
        }
        let bytes = self.store.linked(self.pack.id, "pages", link)?;
        let page = Rc::new(Page::parse(&bytes).ok_or(Stop::Damaged)?);
        self.session.borrow_mut().pages.insert(link.at, page.clone());
        Ok(page)
    }

    /// Where the tree has a word's places. With `below`: up to so many bytes of what is below
    /// its node, on the next pages too.
    fn branch(&self, word: &str, prefix: bool, below: u64) -> Answer<Branch> {
        let pages = &self.pack.pages;
        let Some(mut i) = pages.page_of(word) else { return Ok(Branch { complete: true, ..Branch::default() }) };
        let last = |i: usize| i + 1 == pages.0.len();
        let mut b = self.page(i)?.branch(word, prefix, last(i));
        while b.open && b.bytes <= below {
            i += 1;
            let more = self.page(i)?.branch(word, prefix, last(i));
            b.complete &= more.complete;
            b.pairs = b.pairs.or(more.pairs);
            if more.below.is_empty() {
                b.open = false;
                break;
            }
            b.open = more.open;
            b.below.extend(more.below);
        }
        Ok(b)
    }

    /// The words of addresses that are this word, or start with it.
    fn address_words(&self, word: &str, prefix: bool) -> Answer<Vec<Word>> {
        let pages = &self.pack.words;
        let Some(first) = pages.page_of(word) else { return Ok(Vec::new()) };
        let pending = Pending::default();
        let mut out = Vec::new();
        // (a short prefix has too many words to say where it is)
        for i in first..pages.0.len().min(first + 2) {
            let (key, link) = &pages.0[i];
            if i > first && !(prefix && key.starts_with(word)) {
                break;
            }
            let known = self.session.borrow().words.get(&link.at).cloned();
            let list = match known {
                Some(l) => l,
                None => {
                    let Some(bytes) = pending.now(self.store.linked(self.pack.id, "pages", *link))? else {
                        continue;
                    };
                    let l = Rc::new(words::parse(&bytes).ok_or(Stop::Damaged)?);
                    self.session.borrow_mut().words.insert(link.at, l.clone());
                    l
                }
            };
            let fits = |w: &&Word| w.word == word || prefix && w.word.starts_with(word);
            out.extend(list.iter().filter(fits).cloned());
        }
        pending.check()?;
        Ok(out)
    }

    fn near(&self) -> Vec<usize> {
        self.center.get().map(|(lon, lat)| self.pack.around(lon, lat)).unwrap_or_default()
    }

    /// An area's places with a word in their names, or some more of them.
    fn in_area(&self, area: usize, word: &str, prefix: bool, out: &mut Vec<Rc<Places>>) -> Answer<()> {
        let h = self.header(area)?;
        if prefix && word.chars().count() < SHORT && !word.starts_with('\u{1}') {
            out.push(self.bucket(&h, h.top)?);
            return Ok(());
        }
        let pending = Pending::default();
        let buckets: &[Bucket] = h.with_word(word, prefix);
        for b in &buckets[..buckets.len().min(self.pack.limits.buckets)] {
            out.extend(pending.now(self.bucket(&h, b.link))?);
        }
        pending.check()
    }

    /// The places that may have all the words, and whether those are all there are.
    fn candidates(&self, ask: &Ask) -> Answer<Rc<Found>> {
        let kind = tree_kind(ask.filter);
        let key = (
            ask.words.iter().map(|n| (n.word.to_string(), n.part as u8, n.same.to_vec())).collect::<Vec<_>>(),
            ask.one_in_name,
            ask.cells.is_some(),
            ask.country.map(str::to_string),
            kind,
        );
        if let Some(c) = self.session.borrow().asked.get(&key) {
            self.work.set(self.work.get() + c.work);
            return Ok(c.clone());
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
                let own = (i, text::prefix_term(n.word), n.part != Part::NameWord);
                std::iter::once(own).chain(n.same.iter().map(move |s| (i, s.as_str(), false)))
            })
            .collect();
        // what the ranking will ask for next, with the first load
        for (_, word, _) in &forms {
            let _ = self.address_words(word, true);
            if let (Some(c), None) = (self.guess.get(), kind) {
                let _ = self.branch(&tree::country_word(c, word), true, 0);
            }
        }
        // (a question without cells is for the whole index)
        if ask.cells.is_some() {
            pending.now(self.around_here(ask, &forms, &mut lists))?;
        }
        // the words whose places are all known; of the others only the best known places are
        let mut whole = vec![true; ask.words.len()];
        let below = if ask.words.len() > 1 { limits.together } else { limits.alone };
        let mut spent = 0;
        let in_tree = |word: &str| kind.map_or(word.to_string(), |k| tree::kind_word(k, word));
        let mut branches = Vec::new();
        for (i, word, prefix) in &forms {
            match pending.now(self.branch(&in_tree(word), *prefix, below))? {
                Some(b) => branches.push((*i, b)),
                None => whole[*i] = false,
            }
        }
        // all words in one name: the places of one of them are enough, if they are all known
        if ask.words.len() > 1 && ask.words.iter().all(|n| n.part != Part::Anywhere) && whole.iter().all(|w| *w) {
            let bytes = |i: usize| -> Option<u64> {
                branches.iter().filter(|b| b.0 == i).try_fold(0, |sum, (_, b)| {
                    let all = !b.open && b.complete && b.bytes <= below;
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
            for e in &b.chain {
                lists.extend(pending.now(self.block(e.link))?);
            }
            if !b.open && b.bytes <= below && spent + b.bytes <= below * 2 {
                spent += b.bytes;
                whole[*i] &= b.complete;
                for e in &b.below {
                    lists.extend(pending.now(self.block(e.link))?);
                }
            } else {
                whole[*i] = false;
                // of a word on its own: at least the best known ones
                for e in b.below.iter().filter(|e| matches!(e.kind, Kind::Part { .. })).take(1) {
                    lists.extend(pending.now(self.block(e.link))?);
                }
            }
        }
        if let Some(cc) = ask.country {
            if let Some(c) = self.pack.meta.country_codes.iter().position(|x| x == cc) {
                for (_, word, prefix) in &forms {
                    let word = tree::country_word(c as u16, word);
                    let Some(b) = pending.now(self.branch(&word, *prefix, 0))? else { continue };
                    for e in &b.chain {
                        lists.extend(pending.now(self.block(e.link))?);
                    }
                }
            }
        }
        // a town in the query: its areas have the places of the words that are too common
        let anywhere = ask.words.iter().any(|n| n.part == Part::Anywhere);
        if ask.words.len() > 1 && anywhere && whole.iter().any(|w| !w) && kind.is_none() {
            pending.now(self.in_named_town(ask, &whole, &mut lists))?;
        }
        pending.check()?;
        let mut out: Places = Vec::new();
        for p in lists.iter().flat_map(|l| l.iter()) {
            if has_words(p, ask) {
                out.push(p.clone());
            }
        }
        sort_by(&mut out, |a, b| by_importance(a, b));
        out.dedup_by_key(|p| p.id);
        let all = match ask.one_in_name {
            true => whole.iter().all(|w| *w),
            false => whole.iter().any(|w| *w),
        };
        let work = lists.iter().map(|l| l.len() as u64).sum();
        self.work.set(self.work.get() + work);
        let out = Rc::new(Found { places: out, all, work });
        self.session.borrow_mut().asked.insert(key, out.clone());
        Ok(out)
    }

    /// The places around the map that may have all the words.
    ///
    /// A place has them all, so one list is enough: that of a word which can only be in its
    /// name, because no address in the area has it. If every word is in some address ("Rue de
    /// Luxembourg, Esch"), any of them may be the name.
    fn around_here(&self, ask: &Ask, forms: &[Form], lists: &mut Vec<Rc<Places>>) -> Answer<()> {
        let pending = Pending::default();
        let mut count = vec![0; ask.words.len()];
        for (i, word, prefix) in forms {
            if let Some(b) = pending.now(self.branch(word, *prefix, 0))? {
                count[*i] += b.pairs.map_or(b.below.len() as u64, |n| n as u64);
            }
        }
        let known = !pending.0.get();
        let most = self.pack.limits.buckets;
        for area in self.near() {
            let Some(h) = pending.now(self.header(area))? else { continue };
            if !known {
                continue;
            }
            let of = |i: usize| forms.iter().filter(move |f| f.0 == i);
            let in_address =
                |i: usize| ask.words[i].part == Part::Anywhere && of(i).any(|f| h.addresses.has_word(f.1, f.2));
            let listed =
                |i: usize| of(i).all(|f| f.1.chars().count() >= SHORT && !h.is_common(f.1, f.2, most));
            let all = 0..ask.words.len();
            let named = all.clone().filter(|i| listed(*i) && !in_address(*i)).min_by_key(|i| (count[*i], *i));
            let mut load: Vec<usize> = match named {
                Some(i) => vec![i],
                None => all.clone().filter(|i| listed(*i)).collect(),
            };
            if load.is_empty() {
                load = all.collect();
            }
            for (_, word, prefix) in load.into_iter().flat_map(of) {
                pending.now(self.in_area(area, word, *prefix, lists))?;
            }
        }
        pending.check()
    }

    /// The word of the query that is in the addresses of the fewest areas leads there.
    fn in_named_town(&self, ask: &Ask, whole: &[bool], lists: &mut Vec<Rc<Places>>) -> Answer<()> {
        let pending = Pending::default();
        let mut best: Option<(usize, Vec<(u32, u32)>)> = None;
        for (i, n) in ask.words.iter().enumerate() {
            let others = whole.iter().enumerate().any(|(j, w)| j != i && !w);
            if n.part != Part::Anywhere || n.word.chars().count() < 3 || !others {
                continue;
            }
            let Some(found) = pending.now(self.address_words(n.word, true))? else { continue };
            // the word itself, if it is one: "neustadt" is no "neustadt-glewe" yet
            let exact: Vec<&Word> = found.iter().filter(|w| w.word == n.word).collect();
            let found = if exact.is_empty() { found.iter().collect() } else { exact };
            if found.is_empty() || found.iter().any(|w| w.cut) {
                continue;
            }
            let mut areas: BTreeMap<u32, u32> = BTreeMap::new();
            for (a, n) in found.iter().flat_map(|w| &w.areas) {
                *areas.entry(*a).or_default() += 1 << n;
            }
            if best.as_ref().is_none_or(|b| areas.len() < b.1.len()) {
                best = Some((i, areas.into_iter().collect()));
            }
        }
        pending.check()?;
        let Some((town, mut areas)) = best else { return Ok(()) };
        let limits = &self.pack.limits;
        let typing = town + 1 == ask.words.len();
        let most = if typing { limits.typing_areas } else { limits.named_areas };
        // where most places have the word, and the nearer ones first
        let km = |a: u32| match (self.center.get(), self.pack.areas.get(a as usize)) {
            (Some((lon, lat)), Some(a)) => a.distance(lon, lat),
            _ => 0.0,
        };
        let weight = |a: &(u32, u32)| (a.1 as f64).ln_1p() - 0.7 * (1.0 + km(a.0) / 50.0).ln();
        sort_by(&mut areas, |a, b| weight(b).total_cmp(&weight(a)).then(a.0.cmp(&b.0)));
        areas.truncate(most);
        for (area, _) in areas.into_iter().filter(|a| (a.0 as usize) < self.pack.areas.len()) {
            for (j, n) in ask.words.iter().enumerate().filter(|(j, _)| *j != town && !whole[*j]) {
                let _ = j;
                if n.word.chars().count() < 3 {
                    continue;
                }
                pending.now(self.in_area(area as usize, text::prefix_term(n.word), true, lists))?;
                for s in n.same {
                    pending.now(self.in_area(area as usize, s, false, lists))?;
                }
            }
        }
        pending.check()
    }

    /// The places with a tag in some cells.
    fn tagged(&self, tags: &[TagFilter], cells: Cells) -> Answer<Places> {
        let n = (1u64 << cells.z) as f64;
        let lon = |x: u32| x as f64 / n * 360.0 - 180.0;
        let lat = |y: u32| (std::f64::consts::PI * (1.0 - 2.0 * y as f64 / n)).sinh().atan().to_degrees();
        let (w, e, north, s) = (lon(cells.x.0), lon(cells.x.1 + 1), lat(cells.y.0), lat(cells.y.1 + 1));
        let pending = Pending::default();
        let mut lists = Vec::new();
        for (i, a) in self.pack.areas.iter().enumerate() {
            let b = a.bounds.map(model::dec_coord);
            if b[0] >= e || b[2] <= w || b[1] >= north || b[3] <= s {
                continue;
            }
            for t in tags {
                let (word, prefix) = match (&t.key, &t.value, t.kind) {
                    (Some(k), Some(v), TagKind::Include) => (area::tag_word(&format!("{k}={v}")), false),
                    (Some(k), _, _) => (area::tag_word(&format!("{k}=")), true),
                    (None, ..) => (area::tag_word(""), true),
                };
                let Some(h) = pending.now(self.header(i))? else { continue };
                for b in h.with_word(&word, prefix) {
                    lists.extend(pending.now(self.bucket(&h, b.link))?);
                }
            }
        }
        pending.check()?;
        let mut out: Places = lists.iter().flat_map(|l| l.iter().cloned()).collect();
        self.worked(out.len());
        sort_by(&mut out, |a, b| by_importance(a, b));
        out.dedup_by_key(|p| p.id);
        Ok(out)
    }

    fn fits(&self, p: &Place, ask: &Ask) -> bool {
        let (d, f) = (&p.doc, ask.filter);
        let hidden = d.flags & model::F_HIDDEN != 0;
        if ask.streets && d.flags & model::F_HAS_HN == 0 || !ask.streets && hidden {
            return false;
        }
        let country = self.country(d);
        if ask.country.is_some_and(|cc| cc != country)
            || f.country.as_ref().is_some_and(|cc| cc != country)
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
        if let Some(s) = self.session.borrow().sheets.get(&number) {
            return Ok(s.clone());
        }
        let bytes = self.store.sheet(self.pack.id, "houses", number)?.ok_or(Stop::Damaged)?;
        let s = Rc::new(Sheet::parse(&bytes, &self.pack.shared).ok_or(Stop::Damaged)?);
        self.session.borrow_mut().sheets.insert(number, s.clone());
        Ok(s)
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

fn has_words(p: &Place, ask: &Ask) -> bool {
    let has = |n: &Need, part: Part| -> bool {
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
    };
    ask.words.iter().all(|n| has(n, n.part))
        && (!ask.one_in_name || ask.words.iter().any(|n| has(n, Part::NamePrefix)))
}

impl Index for Searcher<'_> {
    fn docs(&self) -> u32 {
        self.pack.meta.docs as u32
    }

    fn rules(&self) -> &Rules {
        &self.pack.rules
    }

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
        self.pack.meta.kv.get(d.kv as usize).and_then(|kv| kv.split_once('=')).unwrap_or(("", ""))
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

    fn part(&self, id: u32) -> Answer<Option<Names>> {
        Ok(self.session.borrow().parts.get(id).cloned())
    }

    fn house(&self, i: u64) -> Answer<Option<House>> {
        Ok(self.house_at(i)?.map(|(s, at)| s.houses[at].clone()))
    }

    fn house_parts(&self, i: u64) -> Answer<(Option<Names>, Option<Names>)> {
        Ok(self.house_at(i)?.map(|(s, at)| s.parts(at)).unwrap_or_default())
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
        let ask = |words| Ask { words, one_in_name: false, streets: false, filter: &filter, country, cells: None };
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

    /// Around the map every word there is is compared, elsewhere only the best known places on
    /// the way down the tree: one with a typo in its first letters is found near the map only.
    fn typos(&self, ask: &Typos) -> Answer<Vec<u32>> {
        let pending = Pending::default();
        let mut lists: Vec<Rc<Places>> = Vec::new();
        for t in &ask.words {
            for area in self.near() {
                let Some(h) = pending.now(self.header(area))? else { continue };
                let Some(words) = pending.now(self.vocabulary(&h))? else { continue };
                // the closest ones, whatever places they lead to
                let mut like: Vec<(usize, &String)> =
                    words.iter().filter_map(|w| Some((place::about(t.word, w, t.max, t.typing)?, w))).collect();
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
            let Some(b) = pending.now(self.branch(text::prefix_term(t.word), true, 0))? else { continue };
            // (the word's leaf has the names that start like it, wherever they are)
            let below = if b.bytes <= self.pack.limits.together { &b.below[..] } else { &[] };
            for e in b.chain.iter().chain(below) {
                lists.extend(pending.now(self.block(e.link))?);
            }
        }
        pending.check()?;
        self.worked(lists.iter().map(|l| l.len()).sum());
        let fits = |p: &Place| {
            let exact = ask.exact.iter().all(|n| p.named(n.word, true) || p.addressed(n.word, true));
            exact
                && ask.words.iter().filter(|t| p.named_about(t.word, t.max, t.typing)).count() >= ask.required
        };
        let mut found: Places = lists.iter().flat_map(|l| l.iter()).filter(|p| fits(p)).cloned().collect();
        sort_by(&mut found, |a, b| by_importance(a, b));
        found.dedup_by_key(|p| p.id);
        let mut out = Vec::new();
        for pool in &ask.pools {
            let (country, cells) = (pool.country, pool.cells);
            let q = Ask { words: Vec::new(), one_in_name: false, streets: false, filter: ask.filter, country, cells };
            out.extend(found.iter().filter(|p| self.fits(p, &q)).map(|p| p.id).take(pool.k));
        }
        Ok(out)
    }

    fn frequency(&self, field: Field, word: &str) -> Answer<f64> {
        let prefix = matches!(field, Field::NamePrefix | Field::AddressPrefix);
        let word = if prefix { text::prefix_term(word) } else { word };
        if matches!(field, Field::AddressWord | Field::AddressPrefix) {
            return Ok(self.address_words(word, prefix)?.iter().map(|w| w.places as f64).sum());
        }
        let limit = self.pack.limits.alone;
        let b = self.branch(word, prefix, limit)?;
        if let Some(n) = b.pairs {
            return Ok(n as f64);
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
        let lat = |y: u32| (std::f64::consts::PI * (1.0 - 2.0 * y as f64 / n)).sinh().atan().to_degrees();
        let (w, s, e, north) = (lon(x), lat(y1 + 1), lon(x + 1), lat(y0));
        let pending = Pending::default();
        let inside = |lon: i32, lat: i32| {
            let (px, py) = tile(model::dec_coord(lon), model::dec_coord(lat), REV_ZOOM);
            px == x && (y0..=y1).contains(&py)
        };
        for (i, a) in self.pack.areas.iter().enumerate() {
            let [aw, as_, ae, an] = a.bounds.map(model::dec_coord);
            if aw >= e || ae <= w || as_ >= north || an <= s {
                continue;
            }
            let Some(h) = pending.now(self.header(i))? else { continue };
            if let Some(bytes) = pending.now(self.store.linked(self.pack.id, "areas", h.points))? {
                let points = area::points(&bytes, a).ok_or(Stop::Damaged)?;
                self.worked(points.len());
                let here = points.into_iter().filter(|p| inside(p.1, p.2));
                out.extend(here.map(|(id, lon, lat)| Point { lon, lat, target: Target::Doc(id) }));
            }
            for (number, b) in &h.sheets {
                let b = b.map(model::dec_coord);
                if b[0] > e || b[2] < w || b[1] > north || b[3] < s {
                    continue;
                }
                let Some(sheet) = pending.now(self.sheet(*number))? else { continue };
                self.worked(sheet.houses.len());
                for (k, house) in sheet.houses.iter().enumerate().filter(|(_, h)| inside(h.lon, h.lat)) {
                    let target = Target::Hn((*number as u64) << IN_SHEET | k as u64);
                    out.push(Point { lon: house.lon, lat: house.lat, target });
                }
            }
        }
        pending.check()
    }

    fn country_at(&self, lon: f64, lat: f64) -> Answer<Option<String>> {
        let Some(&area) = self.pack.around(lon, lat).first() else { return Ok(None) };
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

    fn street_quota(&self) -> usize {
        self.pack.limits.streets
    }

    fn out_of_time(&self) -> bool {
        self.work.get() > self.pack.limits.work
    }
}
