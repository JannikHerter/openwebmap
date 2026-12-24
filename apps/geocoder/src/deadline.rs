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

/// Past the deadline: stop optional work (more candidates, the typo search, wider rings) and
/// answer with what there is.
pub fn past() -> bool {
    DEADLINE.with(|d| d.get()).is_some_and(|t| Instant::now() >= t)
}
