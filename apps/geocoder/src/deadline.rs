//! The current request's deadline, per thread.

use std::cell::Cell;
use std::time::Instant;

thread_local! {
    static DEADLINE: Cell<Option<Instant>> = const { Cell::new(None) };
}

/// The server sets it before each request.
pub fn set(at: Option<Instant>) {
    DEADLINE.with(|d| d.set(at));
}

/// The current one, for threads that work for the request.
pub fn get() -> Option<Instant> {
    DEADLINE.with(|d| d.get())
}

/// Past the deadline: stop optional work (more candidates, the typo search, wider rings) and
/// answer with what there is.
pub fn past() -> bool {
    get().is_some_and(|t| Instant::now() >= t)
}
