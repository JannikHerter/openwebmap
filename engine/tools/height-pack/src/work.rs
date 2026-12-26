//! Work in a few threads.

use openwebmap_tiles::convert::Result;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

/// `f` of each item, in their order. Every thread has a state of its own.
pub fn each_with<T: Sync, S, R: Send>(
    items: &[T],
    threads: usize,
    state: impl Fn() -> S + Sync,
    f: impl Fn(&mut S, &T) -> Result<R> + Sync,
) -> Result<Vec<R>> {
    let (next, out) = (AtomicUsize::new(0), Mutex::new(Vec::with_capacity(items.len())));
    std::thread::scope(|s| {
        for _ in 0..threads.clamp(1, items.len().max(1)) {
            s.spawn(|| {
                let mut state = state();
                loop {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    let Some(item) = items.get(i) else { return };
                    let r = f(&mut state, item);
                    if r.is_err() {
                        // (the others stop after what they are at)
                        next.store(items.len(), Ordering::Relaxed);
                    }
                    out.lock().unwrap().push((i, r));
                }
            });
        }
    });
    let mut out = out.into_inner().unwrap();
    out.sort_by_key(|o| o.0);
    out.into_iter().map(|o| o.1).collect()
}

pub fn each<T: Sync, R: Send>(
    items: &[T],
    threads: usize,
    f: impl Fn(&T) -> Result<R> + Sync,
) -> Result<Vec<R>> {
    each_with(items, threads, || (), |(), item| f(item))
}

/// The same for more than fits into memory: `then` gets the results one by one, in order.
pub fn in_order<T: Sync, R: Send>(
    items: &[T],
    threads: usize,
    f: impl Fn(&T) -> Result<R> + Sync,
    mut then: impl FnMut(&T, R) -> Result<()>,
) -> Result<()> {
    for some in items.chunks(threads.max(1) * 64) {
        for (item, r) in some.iter().zip(each(some, threads, &f)?) {
            then(item, r)?;
        }
    }
    Ok(())
}

/// About `count` of them, evenly spread.
pub fn spread<T>(items: &[T], count: usize) -> impl Iterator<Item = &T> {
    let count = count.min(items.len());
    (0..count).map(move |i| &items[(2 * i + 1) * items.len() / (2 * count)])
}
