//! Things that stay in the module between questions: a trip being driven. The host opens one,
//! asks it as often as it likes, and closes it.

use std::sync::{Mutex, MutexGuard, PoisonError};

use super::{Bytes, bytes, give};
use owm_core::nav::drive::Drive;

/// The open ones; a handle is its place in the list, counted from 1.
static OPEN: Mutex<Vec<Option<Drive>>> = Mutex::new(Vec::new());

/// A panic in one question (Android catches it) is no reason to refuse the others.
fn open() -> MutexGuard<'static, Vec<Option<Drive>>> {
    OPEN.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 0: a kind this module doesn't have, or a broken request.
pub fn keep(kind: &str, request: &[u8]) -> u32 {
    let drive = match kind {
        "drive" => Drive::open(request),
        _ => None,
    };
    let Some(drive) = drive else { return 0 };
    let mut open = open();
    let place = open.iter().position(Option::is_none).unwrap_or_else(|| {
        open.push(None);
        open.len() - 1
    });
    open[place] = Some(drive);
    place as u32 + 1
}

pub fn ask(handle: u32, request: &[u8]) -> Option<Vec<u8>> {
    let mut open = open();
    let place = open.get_mut((handle as usize).checked_sub(1)?)?;
    // (out of its place meanwhile: one that a panic left half changed is gone, the host opens another)
    let mut drive = place.take()?;
    let answer = drive.ask(request);
    *place = Some(drive);
    answer
}

pub fn forget(handle: u32) {
    let mut open = open();
    if let Some(place) = (handle as usize).checked_sub(1).and_then(|i| open.get_mut(i)) {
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
