//! The memory of a module that only has pure functions: a call leaves nothing behind, so its
//! memory is handed out in one direction and is all free again after it. 0.3 kB instead of
//! the 8 kB of Rust's own allocator.

use std::alloc::{GlobalAlloc, Layout};
use std::arch::wasm32::{memory_grow, memory_size};
use std::cell::Cell;

struct Arena {
    /// where the next piece goes; 0 before the first
    next: Cell<usize>,
    /// pieces in use
    used: Cell<usize>,
}

// a WASM module without shared memory has one thread
unsafe impl Sync for Arena {}

#[global_allocator]
static ARENA: Arena = Arena { next: Cell::new(0), used: Cell::new(0) };

const PAGE: usize = 1 << 16;

unsafe extern "C" {
    static __heap_base: u8;
}

unsafe impl GlobalAlloc for Arena {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if self.used.get() == 0 {
            self.next.set(&raw const __heap_base as usize);
        }
        let at = self.next.get().next_multiple_of(layout.align());
        let end = at + layout.size();
        let have = memory_size(0) * PAGE;
        if end > have && memory_grow(0, (end - have).div_ceil(PAGE)) == usize::MAX {
            return std::ptr::null_mut();
        }
        self.next.set(end);
        self.used.set(self.used.get() + 1);
        at as *mut u8
    }

    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        self.used.set(self.used.get() - 1);
        // the last piece: a list that grows takes its old place again
        if at as usize + layout.size() == self.next.get() {
            self.next.set(at as usize);
        }
    }

    unsafe fn realloc(&self, at: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        if at as usize + layout.size() == self.next.get() {
            // grows where it is
            self.next.set(at as usize);
            let new = unsafe { self.alloc(Layout::from_size_align_unchecked(size, layout.align())) };
            self.used.set(self.used.get() - 1);
            return new;
        }
        let new = unsafe { self.alloc(Layout::from_size_align_unchecked(size, layout.align())) };
        if !new.is_null() {
            unsafe { std::ptr::copy_nonoverlapping(at, new, layout.size().min(size)) };
            unsafe { self.dealloc(at, layout) };
        }
        new
    }
}
