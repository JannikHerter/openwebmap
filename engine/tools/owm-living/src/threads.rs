//! Work for several of the machine's cores.

use std::io;
use std::panic::resume_unwind;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::thread;

/// What draws has a `Reader` with caches of its own on each core, up to about 0.9 GB: a machine with many cores
/// doesn't always have the memory for all of them.
const MOST: usize = 8;

pub fn count() -> usize {
    thread::available_parallelism().map_or(1, |n| n.get()).min(MOST)
}

/// Leaves nothing for the others when it goes.
struct Stop<'a> {
    taken: &'a AtomicUsize,
    shares: usize,
}

impl Drop for Stop<'_> {
    fn drop(&mut self) {
        self.taken.store(self.shares, Relaxed);
    }
}

/// Runs `work` on `count()` cores. Each asks for the next of `shares` until there is none. What they give back is in no
/// particular order. After a mistake or a panic nobody gets another share.
pub fn share<T: Send>(
    shares: usize,
    work: impl Fn(&dyn Fn() -> Option<usize>) -> io::Result<T> + Sync,
) -> io::Result<Vec<T>> {
    let taken = AtomicUsize::new(0);
    let next = || Some(taken.fetch_add(1, Relaxed)).filter(|n| *n < shares);
    let work = || {
        let stop = Stop { taken: &taken, shares };
        let done = work(&next)?;
        std::mem::forget(stop);
        Ok(done)
    };
    thread::scope(|scope| {
        let others: Vec<_> = (1..count().min(shares)).map(|_| scope.spawn(work)).collect();
        let mut done = vec![work()];
        // a panic goes on here
        done.extend(others.into_iter().map(|w| w.join().unwrap_or_else(|e| resume_unwind(e))));
        done.into_iter().collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// So many that nobody gets to the end of them.
    const ENDLESS: usize = usize::MAX / 2;

    #[test]
    fn every_share_is_done_once() {
        let done = share(1000, |next| Ok(std::iter::from_fn(next).collect::<Vec<_>>())).unwrap();
        let mut done: Vec<_> = done.into_iter().flatten().collect();
        done.sort_unstable();
        assert_eq!(done, (0..1000).collect::<Vec<_>>());
        assert_eq!(share(0, |next| Ok(next())).unwrap(), [None]);
    }

    #[test]
    fn a_mistake_ends_it_for_all() {
        let work = |next: &dyn Fn() -> Option<usize>| -> io::Result<()> {
            while let Some(n) = next() {
                if n == 10 {
                    return Err(io::Error::other("ten"));
                }
            }
            Ok(())
        };
        assert_eq!(share(ENDLESS, work).unwrap_err().to_string(), "ten");
    }

    #[test]
    #[should_panic(expected = "ten")]
    fn a_panic_ends_it_for_all() {
        let _ = share(ENDLESS, |next| {
            while let Some(n) = next() {
                assert_ne!(n, 10, "ten");
            }
            Ok(())
        });
    }
}
