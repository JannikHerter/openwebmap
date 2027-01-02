//! The one C interface to the Rust code of the apps: the browser calls it in the WASM module,
//! Android through JNI, iOS from Swift. Few calls with whole requests and answers in them.
//!
//! - `owm_call` for pure functions (opening hours …): a request in, an answer out.
//! - `owm_keep` for what stays between questions (a trip being driven).
//! - `engine` for what reads the data files and may have to load a part of them first.
//!
//! Every pointer an `owm_…` function gets must come from `owm_alloc` or `owm_engine` and be
//! used by one thread at a time.

use std::alloc::{Layout, alloc_zeroed, dealloc};
use std::{ptr::null_mut, slice};

#[cfg(all(target_arch = "wasm32", not(any(feature = "engine", feature = "nav"))))]
mod arena;
#[cfg(any(feature = "core", feature = "plan"))]
mod call;
#[cfg(feature = "engine")]
mod engine;
#[cfg(all(feature = "core", feature = "plan", feature = "nav", not(target_arch = "wasm32")))]
mod jni;
#[cfg(feature = "nav")]
mod kept;

#[cfg(any(feature = "core", feature = "plan"))]
pub use call::*;
#[cfg(feature = "engine")]
pub use engine::*;
#[cfg(feature = "nav")]
pub use kept::*;

/// Bytes for the host. Who owns them, the function that writes them says.
#[repr(C)]
pub struct Bytes {
    pub at: *const u8,
    pub len: usize,
}

/// # Safety
/// `at` points to `len` readable bytes (or `len` is 0).
unsafe fn bytes<'a>(at: *const u8, len: usize) -> &'a [u8] {
    if len == 0 { &[] } else { unsafe { slice::from_raw_parts(at, len) } }
}

/// Hands an answer to the host: 1, or 0 when there is none.
///
/// # Safety
/// `out` is writable.
#[cfg(any(feature = "core", feature = "plan", feature = "nav"))]
unsafe fn give(answer: Option<Vec<u8>>, out: *mut Bytes) -> i32 {
    let Some(answer) = answer else { return 0 };
    let at = owm_alloc(answer.len());
    if at.is_null() {
        return 0;
    }
    unsafe {
        at.copy_from_nonoverlapping(answer.as_ptr(), answer.len());
        out.write(Bytes { at, len: answer.len() });
    }
    1
}

/// Aligned for everything the interface reads or writes there, `Bytes` too. None: more than any
/// memory has.
fn layout(len: usize) -> Option<Layout> {
    Layout::from_size_align(len.max(1), 8).ok()
}

/// Memory for the host to write a request or loaded bytes to; null if there is none left.
#[unsafe(no_mangle)]
pub extern "C" fn owm_alloc(len: usize) -> *mut u8 {
    // zeroed: a host may hand it back before it has written all of it
    layout(len).map_or(null_mut(), |layout| unsafe { alloc_zeroed(layout) })
}

/// # Safety
/// `at` and `len` are those of one `owm_alloc`, or of an answer of `owm_call`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn owm_dealloc(at: *mut u8, len: usize) {
    if let (false, Some(layout)) = (at.is_null(), layout(len)) {
        unsafe { dealloc(at, layout) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_memory_is_null() {
        for len in [usize::MAX, isize::MAX as usize] {
            assert!(owm_alloc(len).is_null());
            unsafe { owm_dealloc(null_mut(), len) };
        }
        let some = owm_alloc(3);
        assert!(!some.is_null());
        unsafe { owm_dealloc(some, 3) };
    }
}
