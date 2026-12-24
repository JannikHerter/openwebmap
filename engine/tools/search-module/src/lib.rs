//! The smallest module that answers searches from a pack, to see what the crate adds to a
//! download. Its interface (byte by byte) is only for that; apps use `owm-ffi`.
//!
//!   cargo build --profile wasm --target wasm32-unknown-unknown

use std::cell::RefCell;

use owm_search::pack::Limits;
use owm_search::pack::request::{Request, SearchPack};
use owm_store::{Job, Step, Store};

struct Module {
    input: Vec<u8>,
    store: Store,
    pack: Option<SearchPack>,
    request: Option<Request>,
    out: String,
}

thread_local! {
    static MODULE: RefCell<Module> = RefCell::new(Module {
        input: Vec::new(),
        store: Store::new(64 << 20),
        pack: None,
        request: None,
        out: String::new(),
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn push(byte: u32) {
    MODULE.with_borrow_mut(|m| m.input.push(byte as u8));
}

#[unsafe(no_mangle)]
pub extern "C" fn open_pack(len: u64, root: u64) {
    MODULE.with_borrow_mut(|m| m.pack = Some(SearchPack::new(m.store.open(len, root), Limits::default())));
}

#[unsafe(no_mangle)]
pub extern "C" fn ask() {
    MODULE.with_borrow_mut(|m| {
        let url = String::from_utf8_lossy(&std::mem::take(&mut m.input)).into_owned();
        let (path, query) = url.split_once('?').unwrap_or((&url, ""));
        m.request = m.pack.as_ref().map(|p| p.request(path, query));
    });
}

/// Whether the answer is there.
#[unsafe(no_mangle)]
pub extern "C" fn step() -> u32 {
    MODULE.with_borrow_mut(|m| match m.request.as_mut().map(|r| r.step(&m.store)) {
        Some(Step::Done((_, body))) => {
            m.out = body;
            1
        }
        Some(Step::Load) => 0,
        _ => 2,
    })
}

/// The offset of a range to load.
#[unsafe(no_mangle)]
pub extern "C" fn want() -> u64 {
    MODULE.with_borrow_mut(|m| m.store.take_wants().first().map_or(0, |r| r.offset))
}

#[unsafe(no_mangle)]
pub extern "C" fn provide(offset: u64) {
    MODULE.with_borrow_mut(|m| {
        let bytes = std::mem::take(&mut m.input);
        if let Some(pack) = m.store.take_wants().first().map(|r| r.pack) {
            m.store.provide(pack, offset, &bytes);
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn output(at: u32) -> u32 {
    MODULE.with_borrow(|m| m.out.as_bytes().get(at as usize).map_or(0, |b| *b as u32))
}
