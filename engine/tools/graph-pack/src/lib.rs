//! The parts of `graph-pack`, for other builders: reading a Valhalla graph ([`valhalla`]), cutting it into cells
//! ([`order`]), making blocks of them ([`convert`]), writing and reading the pack ([`pack`]), and
//! all of it one area at a time ([`area`]).

pub mod area;
pub mod compare;
pub mod convert;
pub mod order;
pub mod pack;
pub mod valhalla;

/// CPU time of this thread: the clock on the wall says little on a busy machine.
pub fn cpu() -> std::time::Duration {
    let mut t = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut t) };
    std::time::Duration::new(t.tv_sec as u64, t.tv_nsec as u32)
}
