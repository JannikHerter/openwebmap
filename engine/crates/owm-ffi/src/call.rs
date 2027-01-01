use super::{Bytes, bytes, owm_alloc};

/// What `owm_call` can be asked. None: a request nobody here writes.
pub fn call(kind: &str, request: &[u8]) -> Option<Vec<u8>> {
    match kind {
        #[cfg(feature = "core")]
        "hours" => owm_core::hours::answer(request),
        #[cfg(feature = "plan")]
        "spots" => owm_core::alternatives::answer_spots(request),
        #[cfg(feature = "plan")]
        "pick" => owm_core::alternatives::answer_pick(request),
        #[cfg(feature = "plan")]
        "fare" => owm_core::fares::answer(request),
        _ => None,
    }
}

/// Asks a pure function. 1 with the answer in `out`, which the host gives back with
/// `owm_dealloc`; 0 for a kind this module doesn't have or a broken request.
///
/// # Safety
/// See the module; `out` is writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn owm_call(
    kind: *const u8,
    kind_len: usize,
    request: *const u8,
    request_len: usize,
    out: *mut Bytes,
) -> i32 {
    let kind = str::from_utf8(unsafe { bytes(kind, kind_len) }).unwrap_or("");
    let Some(answer) = call(kind, unsafe { bytes(request, request_len) }) else { return 0 };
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
