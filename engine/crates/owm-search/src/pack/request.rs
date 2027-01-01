//! Requests to a pack as jobs: what the engine's interface runs on a device.

use std::cell::{OnceCell, RefCell};
use std::rc::Rc;

use owm_store::{Job, PackId, Step, Stop, Store};

use super::{Limits, Pack, Searcher, Session, Shelf};

/// A search pack, opened by the first request that needs it.
#[derive(Clone)]
pub struct SearchPack {
    id: PackId,
    limits: Limits,
    pack: Rc<OnceCell<Pack>>,
    shelf: Rc<Shelf>,
}

impl SearchPack {
    pub fn new(id: PackId, limits: Limits) -> SearchPack {
        SearchPack { id, limits, pack: Rc::default(), shelf: Rc::default() }
    }

    /// A request as the server gets it: `/api`, `/reverse`, and what stands after the "?".
    pub fn request(&self, path: &str, query: &str) -> Request {
<<<<<<< HEAD
        self.shelf.tidy();
        let (path, query) = (path.to_string(), query.to_string());
        Request { pack: self.clone(), path, query, session: Session::default(), work: 0 }
    }
=======
        self.shelf.tidy(self.limits.shelf);
        let (path, query) = (path.to_string(), query.to_string());
        Request { pack: self.clone(), path, query, session: Session::default(), work: 0 }
    }

    /// For tests: bytes of memory that stay for the next search.
    #[cfg(feature = "write")]
    pub fn kept(&self) -> usize {
        self.shelf.memory()
    }

    /// For tests: lists of places that stay although the header they share their addresses with doesn't,
    /// so that nobody counts those.
    #[cfg(feature = "write")]
    pub fn strays(&self) -> usize {
        self.shelf.strays()
    }
>>>>>>> t3/search-small-tables
}

/// One request. It keeps what it has unpacked until it has its answer.
pub struct Request {
    pack: SearchPack,
    path: String,
    query: String,
    session: Session,
    work: u64,
}

impl Request {
    /// Places and points the last step looked at (`Limits::work`).
    pub fn work(&self) -> u64 {
        self.work
    }

<<<<<<< HEAD
=======
    /// Bytes of memory that its blocks take, about (`Limits::memory`).
    pub fn memory(&self) -> usize {
        self.session.memory
    }

>>>>>>> t3/search-small-tables
    fn answer(&mut self, store: &Store) -> Result<(u16, String), Stop> {
        let pack = match self.pack.pack.get() {
            Some(p) => p,
            None => {
                let mut p = Pack::open(store, self.pack.id)?;
                p.limits = self.pack.limits;
                self.pack.pack.get_or_init(|| p)
            }
        };
        let session = RefCell::new(std::mem::take(&mut self.session));
        let searcher = Searcher { session, shelf: self.pack.shelf.clone(), ..Searcher::new(pack, store) };
        let answer = searcher.route(&self.path, &self.query);
        self.work = searcher.work.get();
        self.session = searcher.session.into_inner();
        Ok(answer?.unwrap_or_else(|| (404, "{}".into())))
    }
}

impl Job for Request {
    /// the HTTP status and the body, as the server would answer
    type Out = (u16, String);

    fn step(&mut self, store: &Store) -> Step<Self::Out> {
<<<<<<< HEAD
        match self.answer(store) {
            Ok(a) => Step::Done(a),
            Err(Stop::Miss) => Step::Load,
=======
        let missed = store.missed();
        match self.answer(store) {
            Ok(a) => Step::Done(a),
            // (what takes too much memory ends at once, also while something is missing)
            Err(_) if self.memory() > self.pack.limits.memory => Step::Failed,
            Err(Stop::Miss) => Step::Load,
            // (once the rest is there, the answer may not need what is damaged: it doesn't depend on what
            // arrives first)
            Err(Stop::Damaged) if store.missed() > missed => Step::Load,
>>>>>>> t3/search-small-tables
            Err(Stop::Damaged) => Step::Failed,
        }
    }
}
