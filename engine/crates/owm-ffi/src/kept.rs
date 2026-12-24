//! Things that stay in the module between questions: a trip being driven. The host opens one,
//! asks it as often as it likes, and closes it.

use std::sync::Mutex;

use super::{Bytes, bytes, give};
use owm_core::nav::drive::Drive;

/// The open ones; a handle is its place in the list, counted from 1.
static OPEN: Mutex<Vec<Option<Drive>>> = Mutex::new(Vec::new());

/// 0: a kind this module doesn't have, or a broken request.
pub fn keep(kind: &str, request: &[u8]) -> u32 {
    let drive = match kind {
        "drive" => Drive::open(request),
        _ => None,
    };
    let (Some(drive), Ok(mut open)) = (drive, OPEN.lock()) else { return 0 };
    let place = open.iter().position(Option::is_none).unwrap_or_else(|| {
        open.push(None);
        open.len() - 1
    });
    open[place] = Some(drive);
    place as u32 + 1
}

pub fn ask(handle: u32, request: &[u8]) -> Option<Vec<u8>> {
    OPEN.lock().ok()?.get_mut((handle as usize).checked_sub(1)?)?.as_mut()?.ask(request)
}

pub fn forget(handle: u32) {
    if let Ok(mut open) = OPEN.lock()
        && let Some(place) = (handle as usize).checked_sub(1).and_then(|i| open.get_mut(i))
    {
        *place = None;
    }
}

/// # Safety
/// See the module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn owm_keep(
    kind: *const u8,
    kind_len: usize,
    request: *const u8,
    request_len: usize,
) -> u32 {
    let kind = str::from_utf8(unsafe { bytes(kind, kind_len) }).unwrap_or("");
    keep(kind, unsafe { bytes(request, request_len) })
}

/// As `owm_call`, of something open.
///
/// # Safety
/// See the module; `out` is writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn owm_ask(
    handle: u32,
    request: *const u8,
    request_len: usize,
    out: *mut Bytes,
) -> i32 {
    unsafe { give(ask(handle, bytes(request, request_len)), out) }
}

#[unsafe(no_mangle)]
pub extern "C" fn owm_drop(handle: u32) {
    forget(handle);
}
