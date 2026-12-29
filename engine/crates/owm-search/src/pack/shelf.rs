//! What one search has unpacked and the next one needs again. An app asks several questions for
//! each letter (near the map, far away, in the local language), and all of them, and those of the
//! next letter, read nearly the same blocks. To take a block apart and to make the words of its
//! names is most of a search's work.
//!
//! Only what a block says stands here, never what a search made of it, so no answer depends on it.

use std::any::{Any, TypeId};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

use crate::sort::sort;

/// Bytes of memory that are kept, about: of all that the blocks were made into, not of the blocks.
const KEPT: usize = 32 << 20;

/// A section, where in it, and what was made of it.
type Key = (&'static str, u64, TypeId);

struct Kept {
    what: Rc<dyn Any>,
    bytes: usize,
    /// `Shelf::clock` when it was used last
    used: u64,
}

#[derive(Default)]
pub struct Shelf {
    kept: RefCell<HashMap<Key, Kept>>,
    bytes: Cell<usize>,
    clock: Cell<u64>,
}

impl Shelf {
    pub fn get<T: 'static>(&self, section: &'static str, at: u64) -> Option<Rc<T>> {
        self.with_size(section, at).map(|k| k.0)
    }

    /// … and the bytes of memory it takes.
    pub fn with_size<T: 'static>(&self, section: &'static str, at: u64) -> Option<(Rc<T>, usize)> {
        let mut kept = self.kept.borrow_mut();
        let k = kept.get_mut(&(section, at, TypeId::of::<T>()))?;
        k.used = self.clock.get();
        Some((k.what.clone().downcast().ok()?, k.bytes))
    }

    pub fn put<T: 'static>(&self, section: &'static str, at: u64, what: Rc<T>, bytes: usize) {
        let new = Kept { what, bytes, used: self.clock.get() };
        let old = self.kept.borrow_mut().insert((section, at, TypeId::of::<T>()), new);
        self.bytes.set(self.bytes.get() + bytes - old.map_or(0, |o| o.bytes));
    }

    /// Another search begins: drops what wasn't used for longest, if there is too much. (A search
    /// that still runs has its own hold on what it uses.)
    pub fn tidy(&self) {
        self.clock.set(self.clock.get() + 1);
        if self.bytes.get() <= KEPT {
            return;
        }
        let mut kept = self.kept.borrow_mut();
        let mut old: Vec<u64> = kept.values().map(|k| k.used).collect();
        sort(&mut old);
        old.dedup();
        for used in old {
            if self.bytes.get() <= KEPT {
                break;
            }
            kept.retain(|_, k| {
                if k.used == used {
                    self.bytes.set(self.bytes.get() - k.bytes);
                }
                k.used != used
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drops_what_was_not_used() {
        let s = Shelf::default();
        for at in 0..8 {
            s.tidy();
            s.put("tree", at, Rc::new(at), KEPT / 8);
            assert_eq!(s.get::<u64>("tree", 0).as_deref(), Some(&0));
        }
        assert_eq!(s.kept.borrow().len(), 8);
        s.put("tree", 8, Rc::new(8u64), 1);
        s.tidy();
        let there: Vec<u64> = (0..9).filter(|at| s.get::<u64>("tree", *at).is_some()).collect();
        assert_eq!(there, [0, 2, 3, 4, 5, 6, 7, 8]);
        assert_eq!(s.bytes.get(), KEPT / 8 * 7 + 1);
        // what else was made of the same block, and the same place in another section
        assert!(s.get::<u32>("tree", 0).is_none() && s.get::<u64>("areas", 0).is_none());
    }
}
