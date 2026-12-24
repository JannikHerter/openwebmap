//! Counts the instructions of this thread: on a busy machine time says nothing.

#![allow(unsafe_code)]

unsafe extern "C" {
    fn syscall(n: i64, ...) -> i64;
    fn read(fd: i32, buf: *mut std::ffi::c_void, n: usize) -> isize;
}

pub struct Instructions(i32);

impl Instructions {
    /// `None` where the kernel doesn't allow it.
    pub fn start() -> Option<Instructions> {
        // struct perf_event_attr: type 0 (hardware), size 64, config 1 (instructions), exclude kernel and hypervisor
        let mut attr = [0u64; 8];
        attr[0] = 64 << 32;
        attr[1] = 1;
        attr[5] = 1 << 5 | 1 << 6;
        let fd = unsafe { syscall(298, attr.as_ptr(), 0i32, -1i32, -1i32, 0u64) };
        (fd >= 0).then_some(Instructions(fd as i32))
    }

    pub fn now(&self) -> u64 {
        let mut b = [0u8; 8];
        unsafe { read(self.0, b.as_mut_ptr().cast(), 8) };
        u64::from_le_bytes(b)
    }
}
