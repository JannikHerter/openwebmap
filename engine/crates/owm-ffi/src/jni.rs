//! `owm_call`, `owm_keep` … for the Android app: `core/engine/Native.kt`. Java's arrays are read and written
//! through the JVM's function table, of which four entries are needed.

use std::ffi::c_void;
use std::mem::transmute;
use std::panic::{UnwindSafe, catch_unwind};
use std::ptr::null_mut;

/// `JNIEnv *`: points to the function table.
type Env = *const *const *const c_void;
/// `jbyteArray`
type ByteArray = *mut c_void;

/// Places in the table, from "JNI Functions" in the JNI specification. They never change.
const GET_ARRAY_LENGTH: usize = 171;
const NEW_BYTE_ARRAY: usize = 176;
const GET_BYTE_ARRAY_REGION: usize = 200;
const SET_BYTE_ARRAY_REGION: usize = 208;

/// # Safety
/// `env` is the one Java handed in, `array` a `byte[]`.
unsafe fn read(env: Env, array: ByteArray) -> Vec<u8> {
    unsafe {
        let length: extern "system" fn(Env, ByteArray) -> i32 = transmute(*(*env).add(GET_ARRAY_LENGTH));
        let region: extern "system" fn(Env, ByteArray, i32, i32, *mut u8) =
            transmute(*(*env).add(GET_BYTE_ARRAY_REGION));
        let size = length(env, array);
        let mut bytes = vec![0; size as usize];
        region(env, array, 0, size, bytes.as_mut_ptr());
        bytes
    }
}

/// Null, with Java's OutOfMemoryError on its way, when there is no room.
///
/// # Safety
/// `env` is the one Java handed in.
unsafe fn write(env: Env, bytes: &[u8]) -> ByteArray {
    unsafe {
        let new: extern "system" fn(Env, i32) -> ByteArray = transmute(*(*env).add(NEW_BYTE_ARRAY));
        let region: extern "system" fn(Env, ByteArray, i32, i32, *const u8) =
            transmute(*(*env).add(SET_BYTE_ARRAY_REGION));
        let array = new(env, bytes.len() as i32);
        if !array.is_null() {
            region(env, array, 0, bytes.len() as i32, bytes.as_ptr());
        }
        array
    }
}

/// Null for a kind this library doesn't have, a broken request, or a mistake of ours (a panic).
///
/// # Safety
/// Only Java calls it, with two `byte[]` that aren't null.
#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_org_openwebmap_app_core_engine_Native_call(
    env: Env,
    _class: *mut c_void,
    kind: ByteArray,
    request: ByteArray,
) -> ByteArray {
    let (kind, request) = unsafe { (read(env, kind), read(env, request)) };
    unsafe { answer(env, || crate::call(str::from_utf8(&kind).ok()?, &request)) }
}

/// # Safety
/// `env` is the one Java handed in.
unsafe fn answer(env: Env, ask: impl FnOnce() -> Option<Vec<u8>> + UnwindSafe) -> ByteArray {
    match catch_unwind(ask) {
        Ok(Some(answer)) => unsafe { write(env, &answer) },
        _ => null_mut(),
    }
}

/// 0 as `owm_keep`.
///
/// # Safety
/// As `Native_call`.
#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_org_openwebmap_app_core_engine_Native_keep(
    env: Env,
    _class: *mut c_void,
    kind: ByteArray,
    request: ByteArray,
) -> i32 {
    let (kind, request) = unsafe { (read(env, kind), read(env, request)) };
    catch_unwind(|| str::from_utf8(&kind).map_or(0, |kind| crate::keep(kind, &request) as i32)).unwrap_or(0)
}

/// Null as `Native_call`. After a panic the handle is no longer one.
///
/// # Safety
/// As `Native_call`.
#[unsafe(no_mangle)]
pub unsafe extern "system" fn Java_org_openwebmap_app_core_engine_Native_ask(
    env: Env,
    _class: *mut c_void,
    handle: i32,
    request: ByteArray,
) -> ByteArray {
    let request = unsafe { read(env, request) };
    unsafe { answer(env, || crate::ask(handle as u32, &request)) }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_org_openwebmap_app_core_engine_Native_drop(
    _env: Env,
    _class: *mut c_void,
    handle: i32,
) {
    crate::forget(handle as u32);
}
