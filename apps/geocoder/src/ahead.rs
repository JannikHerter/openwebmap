//! A search whose part of the index isn't in memory: reads side by side.
//!
//! The index is much larger than the memory, and what a new address needs of it is mostly on the
//! disk: 250 places, each found through the one before. Reading them one after the other took the
//! server 0.1 to 0.8 s, though its disk could read many at once.
//!
//! The ranking can already ask for everything it needs before it goes on, because on a device each
//! read is a download (`Stop::Miss`). So once a search had to wait for the disk, [`Ahead`] says
//! that nothing is there, collects what the ranking asks for, reads all of it at once and lets it
//! start again with the answers. A search that finds everything in memory asks the engine directly
//! and never notices. The answers are the engine's either way.

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

use tantivy::Term;
use tantivy::query::{BooleanQuery, Query};

use owm_search::api;
use owm_search::index::{Answer, Ask, Field, First, Index, Point, Stop, Typos};
use owm_search::model::{Doc, House, Info, Names};
use owm_search::weights::Weights;

use crate::countries::Rules;
use crate::deadline;
use crate::engine::Engine;

const PAGE: usize = 4096;
/// Reads that wait for the disk at the same time.
const SIDE_BY_SIDE: usize = 16;
/// Times a search starts again with more answers. After that it asks the engine directly.
const ROUNDS: usize = 40;

thread_local! {
    static COLD: Cell<bool> = const { Cell::new(false) };
}

/// This thread's search waits for the disk: what is needed next is worth asking for ahead.
pub fn cold() -> bool {
    COLD.with(Cell::get)
}

/// Whole pages around some mapped bytes: address and length.
fn pages(bytes: &[u8]) -> (*mut libc::c_void, usize) {
    let from = bytes.as_ptr() as usize / PAGE * PAGE;
    (from as *mut _, bytes.as_ptr() as usize + bytes.len() - from)
}

/// Asks the disk for mapped bytes, without waiting for them.
pub fn want(bytes: &[u8]) {
    if !bytes.is_empty() {
        let (from, len) = pages(bytes);
        // SAFETY: the pages are mapped, and the advice changes nothing in them. (If it fails, they
        // are read when they are used, as without it.)
        unsafe { libc::madvise(from, len, libc::MADV_WILLNEED) };
    }
}

/// The first page of mapped bytes is in memory. (The kernel only tells the file's owner, who the server
/// runs as, or somebody who may write to it. Others hear that all is: then `waits` finds out.)
fn in_memory(bytes: &[u8]) -> bool {
    let mut resident = 1u8;
    if !bytes.is_empty() {
        // SAFETY: one mapped page, whose state is one byte
        unsafe { libc::mincore(pages(bytes).0, 1, &mut resident) };
    }
    resident & 1 == 1
}

/// `want` for pieces that are about to be read one after the other, unless they are in memory
/// anyway: a system call each, so a few of them are looked at first. If one of those isn't, the
/// search counts as `cold` from now on.
pub fn want_all<'a, T>(items: &[T], piece: impl Fn(&T) -> &'a [u8]) {
    let mut few = items.iter().step_by(items.len().div_ceil(8).max(1));
    if items.len() < 2 || !cold() && few.all(|item| in_memory(piece(item))) {
        return;
    }
    COLD.set(true);
    let mut pieces: Vec<&[u8]> = items.iter().map(piece).filter(|p| !p.is_empty()).collect();
    // (many share a page)
    pieces.sort_unstable_by_key(|p| p.as_ptr() as usize);
    let mut asked = 0;
    for piece in pieces {
        let (from, len) = pages(piece);
        let end = (from as usize + len).next_multiple_of(PAGE);
        if end > asked {
            want(piece);
            asked = end;
        }
    }
}

/// How often this thread has waited for a page from the disk.
fn waits() -> i64 {
    // SAFETY: the kernel fills in the struct, which is plain numbers
    unsafe {
        let mut usage: libc::rusage = std::mem::zeroed();
        libc::getrusage(libc::RUSAGE_THREAD, &mut usage);
        usage.ru_majflt
    }
}

/// `f` of every item, on several threads that mostly wait for the disk; the results in order.
pub fn side_by_side<T: Sync, R: Send>(items: &[T], f: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let next = AtomicUsize::new(0);
    let time = deadline::get();
    let work = || {
        let was = COLD.replace(true);
        deadline::set(time);
        let mut done = Vec::new();
        loop {
            let i = next.fetch_add(1, Ordering::Relaxed);
            let Some(item) = items.get(i) else { break };
            done.push((i, f(item)));
        }
        COLD.set(was);
        done
    };
    let mut done = thread::scope(|s| {
        let others: Vec<_> = (1..items.len().min(SIDE_BY_SIDE))
            .filter_map(|_| thread::Builder::new().stack_size(1 << 20).spawn_scoped(s, work).ok())
            .collect();
        let mut done = work();
        for other in others {
            done.extend(other.join().unwrap_or_else(|panic| std::panic::resume_unwind(panic)));
        }
        done
    });
    done.sort_unstable_by_key(|d| d.0);
    done.into_iter().map(|d| d.1).collect()
}

/// `/api`, with what has to come from the disk read side by side.
pub fn search(e: &Engine, query: &str) -> Result<String, api::Error> {
    search_as(e, query, false, |_| ())
}

/// `search`, from the start as if nothing were in memory or not. `loaded` is told after each round.
fn search_as(e: &Engine, query: &str, cold: bool, loaded: impl Fn(usize)) -> Result<String, api::Error> {
    COLD.set(cold);
    let ahead = Ahead::new(e);
    let answer = (0..ROUNDS).find_map(|round| match api::search(&ahead, query) {
        Err(api::Error::Stop(Stop::Miss)) => {
            ahead.load();
            loaded(round);
            None
        }
        answer => Some(answer),
    });
    let answer = answer.unwrap_or_else(|| {
        // (if the time is over now, it would have nothing yet)
        deadline::set(None);
        api::search(e, query)
    });
    COLD.set(false);
    answer
}

/// What the ranking asked for and didn't get yet.
#[derive(Default)]
struct Asked {
    queries: HashMap<String, (BooleanQuery, usize)>,
    country: Option<(f64, f64)>,
    docs: Vec<u32>,
    infos: HashSet<u32>,
    houses: Vec<u64>,
}

struct Ahead<'a> {
    e: &'a Engine,
    waits_before: i64,
    /// this isn't the first round
    again: Cell<bool>,
    /// the time is over, but the ranking goes on with what was read (`out_of_time`)
    late: Cell<bool>,
    asked: RefCell<Asked>,
    /// the documents of each query, by its question
    found: RefCell<HashMap<String, Vec<u32>>>,
    country: RefCell<Option<Option<String>>>,
    docs: RefCell<HashSet<u32>>,
    infos: RefCell<HashMap<u32, Option<Info>>>,
    /// house numbers asked for: first and end
    houses: RefCell<Vec<(u64, u64)>>,
}

/// Work for `side_by_side`.
enum Job<'a> {
    Postings(&'a Term),
    Country(f64, f64),
}

impl<'a> Ahead<'a> {
    fn new(e: &'a Engine) -> Ahead<'a> {
        Ahead {
            e,
            waits_before: waits(),
            again: Default::default(),
            late: Default::default(),
            asked: Default::default(),
            found: Default::default(),
            country: Default::default(),
            docs: Default::default(),
            infos: Default::default(),
            houses: Default::default(),
        }
    }

    /// The search had to wait for the disk (more than for one stray page).
    fn cold(&self) -> bool {
        if !cold() && waits() > self.waits_before + 1 {
            COLD.set(true);
        }
        cold()
    }

    /// The documents of a question: known from this search, or asked of the engine directly, or to be
    /// read before the next round. None if it is too late for that.
    fn documents(
        &self,
        question: String,
        direct: impl FnOnce() -> Answer<Vec<u32>>,
        query: impl FnOnce() -> BooleanQuery,
        k: usize,
    ) -> Answer<Option<Vec<u32>>> {
        if let Some(ids) = self.found.borrow().get(&question) {
            return Ok(Some(ids.clone()));
        }
        if !self.cold() {
            let ids = direct()?;
            self.found.borrow_mut().insert(question, ids.clone());
            return Ok(Some(ids));
        }
        if self.late.get() {
            return Ok(None);
        }
        self.asked.borrow_mut().queries.entry(question).or_insert_with(|| (query(), k));
        Err(Stop::Miss)
    }

    /// Reads what was asked for.
    fn load(&self) {
        let e = self.e;
        self.again.set(true);
        let asked = self.asked.take();
        // where the documents of each word start, then the documents
        let queries: Vec<(String, (BooleanQuery, usize))> = asked.queries.into_iter().collect();
        let mut terms: HashSet<&Term> = HashSet::new();
        for (_, (query, _)) in &queries {
            query.query_terms(&mut |term, _| {
                terms.insert(term);
            });
        }
        let country = asked.country.map(|(lon, lat)| Job::Country(lon, lat));
        let jobs: Vec<Job> = country.into_iter().chain(terms.into_iter().map(Job::Postings)).collect();
        let countries = side_by_side(&jobs, |job| match job {
            Job::Postings(term) => {
                e.want_postings(term);
                None
            }
            Job::Country(lon, lat) => Some(e.country_at(*lon, *lat).ok().flatten()),
        });
        if let Some(country) = countries.into_iter().flatten().next() {
            *self.country.borrow_mut() = Some(country);
        }
        let searcher = e.searcher();
        let ids = side_by_side(&queries, |(_, (query, k))| e.first_k_batched(&searcher, query, *k));
        self.found.borrow_mut().extend(queries.into_iter().map(|q| q.0).zip(ids));

        asked.docs.iter().for_each(|id| e.want_doc(*id));
        self.docs.borrow_mut().extend(asked.docs);

        let infos = e.infos(&asked.infos.into_iter().collect::<Vec<_>>());
        let mut known = self.infos.borrow_mut();
        known.extend(infos);

        // all house numbers of the streets: looking for one jumps back and forth between them
        let streets: Vec<(u64, u64)> = asked
            .houses
            .iter()
            .map(|&i| {
                let street = known.values().flatten().filter_map(|info| info.h);
                street
                    .map(|(first, n)| (first, first + n as u64))
                    .find(|s| (s.0..s.1).contains(&i))
                    .unwrap_or((i, i + 1))
            })
            .collect();
        e.want_houses(&streets);
        self.houses.borrow_mut().extend(streets);
    }

    /// A house number's record may be read.
    fn house_at_hand(&self, i: u64) -> Answer<()> {
        if !self.cold() || self.houses.borrow().iter().any(|s| (s.0..s.1).contains(&i)) {
            return Ok(());
        }
        self.asked.borrow_mut().houses.push(i);
        Err(Stop::Miss)
    }
}

impl Index for Ahead<'_> {
    fn docs(&self) -> u32 {
        self.e.docs()
    }

    fn rules(&self) -> &Rules {
        self.e.rules()
    }

    fn country_names(&self, code: &str) -> Option<&Names> {
        self.e.country_names(code)
    }

    fn has_language(&self, lang: &str) -> bool {
        self.e.has_language(lang)
    }

    fn country(&self, d: &Doc) -> &str {
        self.e.country(d)
    }

    fn kv(&self, d: &Doc) -> (&str, &str) {
        self.e.kv(d)
    }

    fn importance(&self, d: &Doc) -> f64 {
        self.e.importance(d)
    }

    fn doc(&self, id: u32) -> Answer<Option<Doc>> {
        // (hundreds of them: whether the search waits is a system call)
        if !(if id % 8 == 0 { self.cold() } else { cold() }) || self.docs.borrow().contains(&id) {
            return Index::doc(self.e, id);
        }
        self.asked.borrow_mut().docs.push(id);
        Err(Stop::Miss)
    }

    fn info(&self, id: u32) -> Answer<Option<Info>> {
        if !self.cold() {
            return Index::info(self.e, id);
        }
        if let Some(info) = self.infos.borrow().get(&id) {
            return Ok(info.clone());
        }
        self.asked.borrow_mut().infos.insert(id);
        Err(Stop::Miss)
    }

    fn part(&self, id: u32) -> Answer<Option<Names>> {
        Index::part(self.e, id)
    }

    fn house(&self, i: u64) -> Answer<Option<House>> {
        self.house_at_hand(i)?;
        self.e.house(i)
    }

    fn house_parts(&self, i: u64) -> Answer<(Option<Names>, Option<Names>)> {
        self.house_at_hand(i)?;
        self.e.house_parts(i)
    }

    fn house_number(&self, i: u64) -> Answer<Option<String>> {
        self.house_at_hand(i)?;
        self.e.house_number(i)
    }

    fn first_k(&self, ask: &Ask, k: usize) -> Answer<First> {
        let direct = || Index::first_k(self.e, ask, k).map(|first| first.ids);
        let ids = self.documents(format!("{k} {ask:?}"), direct, || self.e.ask(ask), k)?;
        Ok(ids.map_or_else(First::default, |ids| First { all: ids.len() < k, ids }))
    }

    fn postcodes(&self, words: &[String], country: Option<&str>, k: usize) -> Answer<Vec<u32>> {
        let direct = || self.e.postcodes(words, country, k);
        let question = format!("postcode {k} {country:?} {words:?}");
        Ok(self.documents(question, direct, || self.e.postcode(words, country), k)?.unwrap_or_default())
    }

    fn typos(&self, ask: &Typos) -> Answer<Vec<u32>> {
        let question = format!("typos {ask:?}");
        if let Some(ids) = self.found.borrow().get(&question) {
            return Ok(ids.clone());
        }
        if self.late.get() {
            return Ok(Vec::new());
        }
        // (reads side by side itself)
        let ids = self.e.typos(ask)?;
        self.found.borrow_mut().insert(question, ids.clone());
        Ok(ids)
    }

    fn kind_of(&self, norm: &str) -> Answer<Option<String>> {
        self.e.kind_of(norm)
    }

    fn frequency(&self, field: Field, word: &str) -> Answer<f64> {
        self.e.frequency(field, word)
    }

    fn points(&self, x: u32, y0: u32, y1: u32, out: &mut Vec<Point>) -> Answer<()> {
        self.e.points(x, y0, y1, out)
    }

    fn country_at(&self, lon: f64, lat: f64) -> Answer<Option<String>> {
        // the first question of a search: new to us, the rest will be too
        if !cold() && !in_memory(self.e.cells_near(lon, lat)) {
            COLD.set(true);
        }
        if let Some(country) = &*self.country.borrow() {
            return Ok(country.clone());
        }
        if !cold() {
            let country = self.e.country_at(lon, lat)?;
            *self.country.borrow_mut() = Some(country.clone());
            return Ok(country);
        }
        self.asked.borrow_mut().country = Some((lon, lat));
        Err(Stop::Miss)
    }

    fn weights(&self) -> &Weights {
        self.e.weights()
    }

    /// The ranking starts again after each round. If it stopped at once because the time is over, all
    /// that was read would be for nothing. So it goes on to its end, but no documents are looked for any more.
    fn out_of_time(&self) -> bool {
        let over = self.e.out_of_time();
        self.late.set(over && self.again.get());
        over && !self.again.get()
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// The answer of a search that reads everything side by side.
    pub fn search_cold(e: &Engine, query: &str) -> Result<String, api::Error> {
        search_as(e, query, true, |_| ())
    }

    /// `search_cold` whose time is over after a round.
    pub fn search_cold_until(e: &Engine, query: &str, last: usize) -> Result<String, api::Error> {
        let time_is_over = |round| {
            if round == last {
                deadline::set(Some(std::time::Instant::now()));
            }
        };
        let answer = search_as(e, query, true, time_is_over);
        deadline::set(None);
        answer
    }

    /// What was found before the search began to wait for the disk is still known when it is late.
    pub fn keeps_what_it_found_directly(e: &Engine, ask: &Ask, (lon, lat): (f64, f64)) {
        COLD.set(false);
        let ahead = Ahead::new(e);
        let found = |a: &Ahead| (a.country_at(lon, lat).ok(), Index::first_k(a, ask, 10).ok().map(|f| f.ids));
        let direct = found(&ahead);
        assert!(direct.0.as_ref().is_some_and(|c| c.is_some()) && direct.1.as_ref().is_some_and(|i| !i.is_empty()));
        COLD.set(true);
        ahead.load();
        deadline::set(Some(std::time::Instant::now()));
        assert!(!ahead.out_of_time());
        assert_eq!(found(&ahead), direct);
        assert!(Index::first_k(&ahead, ask, 11).is_ok_and(|f| f.ids.is_empty() && !f.all), "not read any more");
        deadline::set(None);
        COLD.set(false);
    }

    #[test]
    fn side_by_side_in_order() {
        let items: Vec<usize> = (0..1000).collect();
        let done = side_by_side(&items, |i| (i * 2, cold()));
        assert!(!cold());
        assert!(done.iter().enumerate().all(|(i, d)| *d == (i * 2, true)));
        assert!(side_by_side(&items[..0], |i| *i).is_empty());
    }
}
