//! Work that may have to wait for blocks.

use std::collections::HashSet;

use crate::store::{PackId, Range, Stop, Store, merge};

pub enum Step<T> {
    Done(T),
    /// load the store's wants, then call again
    Load,
    Failed,
}

/// Something the engine is asked: a search, a route. It keeps what it has worked out between
/// two calls, or works it out again ([`retry`]).
pub trait Job {
    type Out;
    fn step(&mut self, store: &Store) -> Step<Self::Out>;
}

/// A job that starts over after each load. Right for work that takes milliseconds: such code can
/// be written as if every block were there, with `?` on a miss. To need few round trips it
/// should ask for everything it knows it needs before the first `?`.
pub fn retry<T, F: FnMut(&Store) -> Result<T, Stop>>(run: F) -> Retry<F> {
    Retry(run)
}

pub struct Retry<F>(F);

impl<T, F: FnMut(&Store) -> Result<T, Stop>> Job for Retry<F> {
    type Out = T;
    fn step(&mut self, store: &Store) -> Step<T> {
        match (self.0)(store) {
            Ok(t) => Step::Done(t),
            Err(Stop::Miss) => Step::Load,
            Err(Stop::Damaged) => Step::Failed,
        }
    }
}

/// What a job loaded.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Traffic {
    pub round_trips: usize,
    pub requests: usize,
    pub bytes: usize,
}

/// Runs a job to its end with a function that reads a range: files, or a test that counts.
/// `None` if the data is damaged, a read fails, or a round brings nothing new.
pub fn drive<J: Job>(
    store: &Store,
    job: &mut J,
    gap: u64,
    mut read: impl FnMut(Range) -> Option<Vec<u8>>,
) -> Option<(J::Out, Traffic)> {
    let id = store.begin();
    let result = run(store, job, gap, &mut read);
    store.end(id);
    result
}

fn run<J: Job>(
    store: &Store,
    job: &mut J,
    gap: u64,
    read: &mut impl FnMut(Range) -> Option<Vec<u8>>,
) -> Option<(J::Out, Traffic)> {
    let mut t = Traffic::default();
    let mut loaded: HashSet<(PackId, u64)> = HashSet::new();
    loop {
        match job.step(store) {
            Step::Done(out) => return Some((out, t)),
            Step::Failed => return None,
            Step::Load => {}
        }
        let wants = store.take_wants();
        // each range is loaded once in a job, so a job that can't go on ends here
        let before = loaded.len();
        loaded.extend(wants.iter().map(|r| (r.pack, r.offset)));
        if loaded.len() == before {
            return None;
        }
        t.round_trips += 1;
        for r in merge(&wants, gap, 4 << 20) {
            let bytes = read(r)?;
            t.requests += 1;
            t.bytes += bytes.len();
            store.provide(r.pack, r.offset, &bytes);
        }
    }
}
