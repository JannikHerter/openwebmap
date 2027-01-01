//! The engine: search, routing and public transport from data files that are loaded in parts.
//!
//! The host's loop (`apps/web/src/engine/host.ts`):
//!
//! ```text
//! job = owm_start(engine, "search", request)
//! until owm_step(engine, job) is DONE or FAILED:
//!     for each range of owm_wants(engine), all at once: load it, owm_provide(…)
//! answer = owm_output(engine, job); owm_close(engine, job)
//! ```
//!
//! The bytes of `owm_wants` and `owm_output` stay the engine's: they are valid until its next call.

use std::collections::BTreeMap;

use super::{Bytes, bytes};
use owm_store::{Dataset, Job, PackId, Step, Store, merge, retry};

/// Ranges this close are loaded with one request.
const GAP: u64 = 2 << 10;
/// … up to this size, so that several come in parallel.
const MAX_REQUEST: usize = 1 << 20;

pub const LOAD: i32 = 0;
pub const DONE: i32 = 1;
pub const FAILED: i32 = 2;

type AnyJob = Box<dyn Job<Out = Vec<u8>>>;

struct Running {
    /// the host's name for it
    name: u32,
    job: AnyJob,
    /// from `Store::begin`
    id: u64,
    out: Vec<u8>,
}

pub struct Engine {
    store: Store,
    data: BTreeMap<String, Dataset>,
    /// (a list: a handful at a time, and 6 kB less code than a map)
    jobs: Vec<Running>,
    last: u32,
    /// what `owm_wants` returned last
    wants: Vec<u8>,
    #[cfg(feature = "route")]
    route: BTreeMap<&'static str, std::rc::Rc<owm_route::data::Data>>,
    /// Closed roads and measured speeds, as they came last.
    #[cfg(feature = "route")]
    live: Option<std::rc::Rc<owm_route::live::Frame>>,
    #[cfg(feature = "search")]
    search: Option<owm_search::pack::request::SearchPack>,
}

/// A search as the geocoder gets it ("/api?q=…", "/reverse?…"). The answer is its HTTP status as
/// a u16, then the body.
#[cfg(feature = "search")]
struct Search(owm_search::pack::request::Request);

#[cfg(feature = "search")]
impl Job for Search {
    type Out = Vec<u8>;

    fn step(&mut self, store: &Store) -> Step<Vec<u8>> {
        match self.0.step(store) {
            Step::Load => Step::Load,
            Step::Failed => Step::Failed,
            Step::Done((status, body)) => Step::Done([&status.to_le_bytes(), body.as_bytes()].concat()),
        }
    }
}

impl Engine {
    pub fn new(budget: usize) -> Engine {
        Engine {
            store: Store::new(budget),
            data: BTreeMap::new(),
            jobs: Vec::new(),
            last: 0,
            wants: Vec::new(),
            #[cfg(feature = "route")]
            route: BTreeMap::new(),
            #[cfg(feature = "route")]
            live: None,
            #[cfg(feature = "search")]
            search: None,
        }
    }

    pub fn open(&mut self, len: u64, root: u64) -> PackId {
        self.store.open(len, root)
    }

    /// The packs of a dataset, the newest first.
    pub fn dataset(&mut self, name: &str, packs: Vec<PackId>) {
        #[cfg(feature = "search")]
        if name == "search" {
            // (its places have no patches yet: one pack)
            self.search =
                packs.first().map(|p| owm_search::pack::request::SearchPack::new(*p, Default::default()));
        }
        self.data.insert(name.into(), Dataset(packs));
        #[cfg(feature = "route")]
        {
            // what was unpacked may be of the release before
            use owm_route::{data::Data, vehicle::Vehicle};
            let files = |name| {
                let (graph, tree) = (self.data.get("graph")?, self.data.get(&format!("hierarchy.{name}"))?);
                let mode = Vehicle::named(name)?.mode();
                Some((name, std::rc::Rc::new(Data::new(graph.clone(), tree.clone(), mode))))
            };
            self.route = Vehicle::NAMES.into_iter().filter_map(files).collect();
        }
    }

    /// 0 for a kind this module doesn't have, or a dataset that isn't open.
    pub fn start(&mut self, kind: &str, request: &[u8]) -> u32 {
        let Some(job) = self.job(kind, request) else { return 0 };
        self.last += 1;
        self.jobs.push(Running { name: self.last, job, id: self.store.begin(), out: Vec::new() });
        self.last
    }

    /// What this module can do. Each area adds its kinds behind its feature.
    fn job(&mut self, kind: &str, request: &[u8]) -> Option<AnyJob> {
        match kind {
            // a block as it is ("search/docs/17"), to try a host and its data
            "block" => {
                let mut parts = str::from_utf8(request).ok()?.splitn(3, '/');
                let data = self.data.get(parts.next()?)?.clone();
                let section = parts.next()?.to_string();
                let key = parts.next()?.parse().ok()?;
                Some(Box::new(retry(move |s: &Store| {
                    Ok(s.block(&data, &section, key)?.map(|b| b.to_vec()).unwrap_or_default())
                })))
            }
            // owm_route::ask
            #[cfg(feature = "route")]
            "route" if !self.route.is_empty() => {
                let data = |name: &str| self.route.get(name).cloned();
                Some(Box::new(owm_route::ask::Asked::new(data, self.live.clone(), request)))
            }
            // the file `live.car` as a whole, for all routes from now on; an empty one for none. Answers when it
            // was made, nothing if it can't be read: then there is none either
            #[cfg(feature = "route")]
            "route.live" => {
                self.live = owm_route::live::Frame::new(request).map(std::rc::Rc::new);
                let at = self.live.as_ref().map(|f| f.at.to_string()).unwrap_or_default();
                Some(Box::new(retry(move |_: &Store| Ok(at.clone().into_bytes()))))
            }
            #[cfg(feature = "search")]
            "search" => {
                let request = str::from_utf8(request).ok()?;
                let (path, query) = request.split_once('?').unwrap_or((request, ""));
                Some(Box::new(Search(self.search.as_ref()?.request(path, query))))
            }
            _ => None,
        }
    }

    pub fn step(&mut self, job: u32) -> i32 {
        let Some(r) = self.jobs.iter_mut().find(|r| r.name == job) else { return FAILED };
        match r.job.step(&self.store) {
            Step::Load => LOAD,
            Step::Failed => FAILED,
            Step::Done(out) => {
                r.out = out;
                DONE
            }
        }
    }

    pub fn output(&self, job: u32) -> &[u8] {
        self.jobs.iter().find(|r| r.name == job).map(|r| &r.out[..]).unwrap_or_default()
    }

    /// The ranges to load, 16 bytes each: u32 pack, u32 length, u64 offset.
    pub fn wants(&mut self) -> &[u8] {
        self.wants.clear();
        for r in merge(&self.store.take_wants(), GAP, MAX_REQUEST) {
            self.wants.extend_from_slice(&r.pack.0.to_le_bytes());
            self.wants.extend_from_slice(&(r.len as u32).to_le_bytes());
            self.wants.extend_from_slice(&r.offset.to_le_bytes());
        }
        &self.wants
    }

    pub fn provide(&mut self, pack: PackId, offset: u64, bytes: &[u8]) {
        self.store.provide(pack, offset, bytes);
    }

    pub fn close(&mut self, job: u32) {
        if let Some(i) = self.jobs.iter().position(|r| r.name == job) {
            let r = self.jobs.swap_remove(i);
            self.store.end(r.id);
        }
    }
}

/// A new engine that keeps up to `budget` bytes of unpacked blocks.
#[unsafe(no_mangle)]
pub extern "C" fn owm_engine(budget: usize) -> *mut Engine {
    Box::into_raw(Box::new(Engine::new(budget)))
}

/// # Safety
/// `engine` is from `owm_engine` and isn't used afterwards.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn owm_engine_free(engine: *mut Engine) {
    drop(unsafe { Box::from_raw(engine) });
}

/// Adds a pack of `len` bytes whose root starts at `root` (both from the manifest).
///
/// # Safety
/// See the module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn owm_open(engine: *mut Engine, len: u64, root: u64) -> u32 {
    unsafe { &mut *engine }.open(len, root).0
}

/// Names a stack of packs (u32 each, the newest first).
///
/// # Safety
/// See the module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn owm_dataset(
    engine: *mut Engine,
    name: *const u8,
    name_len: usize,
    packs: *const u8,
    packs_len: usize,
) {
    let packs = unsafe { bytes(packs, packs_len) }.as_chunks::<4>().0;
    let packs = packs.iter().map(|b| PackId(u32::from_le_bytes(*b))).collect();
    let name = String::from_utf8_lossy(unsafe { bytes(name, name_len) });
    unsafe { &mut *engine }.dataset(&name, packs);
}

/// Starts a job; 0 if this module can't do it.
///
/// # Safety
/// See the module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn owm_start(
    engine: *mut Engine,
    kind: *const u8,
    kind_len: usize,
    request: *const u8,
    request_len: usize,
) -> u32 {
    let kind = str::from_utf8(unsafe { bytes(kind, kind_len) }).unwrap_or("");
    unsafe { &mut *engine }.start(kind, unsafe { bytes(request, request_len) })
}

/// Goes on with a job: `LOAD`, `DONE` or `FAILED`.
///
/// # Safety
/// See the module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn owm_step(engine: *mut Engine, job: u32) -> i32 {
    unsafe { &mut *engine }.step(job)
}

/// The ranges missed since the last call (`Engine::wants`).
///
/// # Safety
/// See the module; `out` is writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn owm_wants(engine: *mut Engine, out: *mut Bytes) {
    let b = unsafe { &mut *engine }.wants();
    unsafe { out.write(Bytes { at: b.as_ptr(), len: b.len() }) };
}

/// Gives the engine bytes of a pack.
///
/// # Safety
/// See the module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn owm_provide(engine: *mut Engine, pack: u32, offset: u64, at: *const u8, len: usize) {
    unsafe { &mut *engine }.provide(PackId(pack), offset, unsafe { bytes(at, len) });
}

/// The answer of a job that is done.
///
/// # Safety
/// See the module; `out` is writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn owm_output(engine: *mut Engine, job: u32, out: *mut Bytes) {
    let b = unsafe { &*engine }.output(job);
    unsafe { out.write(Bytes { at: b.as_ptr(), len: b.len() }) };
}

/// Ends a job, done or not.
///
/// # Safety
/// See the module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn owm_close(engine: *mut Engine, job: u32) {
    unsafe { &mut *engine }.close(job);
}

#[cfg(test)]
mod tests {
    use super::*;
    use owm_store::{Codec, Kind, PackWriter};

    #[test]
    fn a_host_loop() {
        let mut file = Vec::new();
        let mut w = PackWriter::new(&mut file);
        w.section("names", 1, Kind::Dense, Codec::Deflate);
        for i in 0..2000u32 {
            w.block(i as u64, format!("name {i}").as_bytes()).unwrap();
        }
        let built = w.finish().unwrap();
        unsafe {
            let engine = owm_engine(1 << 20);
            let pack = owm_open(engine, built.len, built.root);
            let ids = pack.to_le_bytes();
            owm_dataset(engine, "places".as_ptr(), 6, ids.as_ptr(), ids.len());
            assert_eq!(owm_start(engine, "fly".as_ptr(), 3, "".as_ptr(), 0), 0);
            let (kind, request) = ("block", "places/names/1234");
            let job = owm_start(engine, kind.as_ptr(), kind.len(), request.as_ptr(), request.len());
            let mut out = Bytes { at: std::ptr::null(), len: 0 };
            let mut rounds = 0;
            while owm_step(engine, job) == LOAD {
                rounds += 1;
                owm_wants(engine, &mut out);
                let wants = bytes(out.at, out.len).to_vec();
                for w in wants.as_chunks::<16>().0 {
                    let len = u32::from_le_bytes(w[4..8].try_into().unwrap()) as usize;
                    let offset = u64::from_le_bytes(w[8..].try_into().unwrap());
                    let b = &file[offset as usize..offset as usize + len];
                    owm_provide(engine, pack, offset, b.as_ptr(), b.len());
                }
            }
            owm_output(engine, job, &mut out);
            assert_eq!(bytes(out.at, out.len), b"name 1234");
            // the root with the directory in it, the block
            assert_eq!(rounds, 2);
            owm_close(engine, job);
            assert_eq!(owm_step(engine, job), FAILED);
            owm_engine_free(engine);
        }
    }
}
