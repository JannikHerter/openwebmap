//! The smallest module that answers searches from a pack: how much the crate adds to a download,
//! and whether it answers in WASM what it answers elsewhere (`run.mjs`). Apps use `owm-ffi`.
//!
//!   cargo build --profile wasm --target wasm32-unknown-unknown

use std::cell::RefCell;

use owm_search::pack::Limits;
use owm_search::pack::request::{Request, SearchPack};
use owm_store::{Job, PackId, Range, Step, Store};

struct Module {
    input: Vec<u8>,
    store: Store,
    pack: Option<(PackId, SearchPack)>,
    request: Option<Request>,
<<<<<<< HEAD
=======
    /// the request's number for the store, which keeps what it uses until it is done
    job: u64,
>>>>>>> t3/search-small-tables
    wants: Vec<Range>,
    out: String,
}

thread_local! {
    static MODULE: RefCell<Module> = RefCell::new(Module {
        input: Vec::new(),
        store: Store::new(64 << 20),
        pack: None,
        request: None,
<<<<<<< HEAD
=======
        job: 0,
>>>>>>> t3/search-small-tables
        wants: Vec::new(),
        out: String::new(),
    });
}

/// Room for `len` bytes of a request or a range, to be written before the next call.
#[unsafe(no_mangle)]
pub extern "C" fn input(len: usize) -> *mut u8 {
    MODULE.with_borrow_mut(|m| {
        m.input = vec![0; len];
        m.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn open_pack(len: u64, root: u64) {
    MODULE.with_borrow_mut(|m| {
        let id = m.store.open(len, root);
        m.pack = Some((id, SearchPack::new(id, Limits::default())));
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn ask() {
    MODULE.with_borrow_mut(|m| {
        let url = String::from_utf8_lossy(&std::mem::take(&mut m.input)).into_owned();
        let (path, query) = url.split_once('?').unwrap_or((&url, ""));
        m.request = m.pack.as_ref().map(|p| p.1.request(path, query));
<<<<<<< HEAD
=======
        m.store.end(m.job);
        m.job = m.store.begin();
>>>>>>> t3/search-small-tables
    });
}

/// 0: load the wanted ranges, then again. 1: the answer is there. 2: it failed.
#[unsafe(no_mangle)]
pub extern "C" fn step() -> u32 {
    MODULE.with_borrow_mut(|m| match m.request.as_mut().map(|r| r.step(&m.store)) {
        Some(Step::Done((_, body))) => {
            m.out = body;
            m.request = None;
<<<<<<< HEAD
=======
            m.store.end(m.job);
>>>>>>> t3/search-small-tables
            1
        }
        Some(Step::Load) => {
            m.wants = m.store.take_wants();
            0
        }
        _ => 2,
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn wants() -> usize {
    MODULE.with_borrow(|m| m.wants.len())
}

#[unsafe(no_mangle)]
pub extern "C" fn want_offset(i: usize) -> u64 {
    MODULE.with_borrow(|m| m.wants.get(i).map_or(0, |r| r.offset))
}

#[unsafe(no_mangle)]
pub extern "C" fn want_len(i: usize) -> usize {
    MODULE.with_borrow(|m| m.wants.get(i).map_or(0, |r| r.len))
}

/// The input is the range at `offset`.
#[unsafe(no_mangle)]
pub extern "C" fn provide(offset: u64) {
    MODULE.with_borrow_mut(|m| {
        let bytes = std::mem::take(&mut m.input);
        if let Some((pack, _)) = &m.pack {
            m.store.provide(*pack, offset, &bytes);
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn output() -> *const u8 {
    MODULE.with_borrow(|m| m.out.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn output_len() -> usize {
    MODULE.with_borrow(|m| m.out.len())
}
