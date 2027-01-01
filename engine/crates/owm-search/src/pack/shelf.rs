//! What one search has unpacked and the next one needs again. An app asks several questions for
//! each letter (near the map, far away, in the local language), and all of them, and those of the
//! next letter, read nearly the same blocks. To take a block apart and to make the words of its
//! names is most of a search's work.
//!
//! Only what a block says stands here, never what a search made of it, so no answer depends on it.

use std::any::{Any, TypeId};
use std::cell::{Cell, RefCell};
<<<<<<< HEAD
use std::collections::HashMap;
use std::rc::Rc;

use crate::sort::sort;

/// Bytes of blocks (unpacked, before they are taken apart) that are kept.
const KEPT: usize = 6 << 20;

=======
use std::rc::Rc;

use crate::map::HashMap;
use crate::sort::sort;

>>>>>>> t3/search-small-tables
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
<<<<<<< HEAD
        let mut kept = self.kept.borrow_mut();
        let k = kept.get_mut(&(section, at, TypeId::of::<T>()))?;
        k.used = self.clock.get();
        k.what.clone().downcast().ok()
=======
        self.with_size(section, at).map(|k| k.0)
    }

    /// … and the bytes of memory it takes.
    pub fn with_size<T: 'static>(&self, section: &'static str, at: u64) -> Option<(Rc<T>, usize)> {
        let mut kept = self.kept.borrow_mut();
        let k = kept.get_mut(&(section, at, TypeId::of::<T>()))?;
        k.used = self.clock.get();
        Some((k.what.clone().downcast().ok()?, k.bytes))
    }

    /// Whether it is there. (Asking doesn't count as use.)
    pub fn has<T: 'static>(&self, section: &'static str, at: u64) -> bool {
        self.kept.borrow().contains_key(&(section, at, TypeId::of::<T>()))
    }

    #[cfg(feature = "write")]
    pub fn memory(&self) -> usize {
        self.bytes.get()
    }

    #[cfg(feature = "write")]
    pub fn strays(&self) -> usize {
        use super::{Header, Places};
        let kept = self.kept.borrow();
        let headers: Vec<&Header> = kept.values().filter_map(|k| k.what.downcast_ref()).collect();
        let areas = kept.iter().filter(|(key, _)| key.0 == "areas");
        let lists = areas.filter_map(|(_, k)| k.what.downcast_ref::<Places>());
        let first = lists.filter_map(|places| places.first());
        first.filter(|p| !headers.iter().any(|h| p.is_with(&h.addresses))).count()
>>>>>>> t3/search-small-tables
    }

    pub fn put<T: 'static>(&self, section: &'static str, at: u64, what: Rc<T>, bytes: usize) {
        let new = Kept { what, bytes, used: self.clock.get() };
        let old = self.kept.borrow_mut().insert((section, at, TypeId::of::<T>()), new);
        self.bytes.set(self.bytes.get() + bytes - old.map_or(0, |o| o.bytes));
    }

<<<<<<< HEAD
    /// Another search begins: drops what wasn't used for longest, if there is too much. (A search
    /// that still runs has its own hold on what it uses.)
    pub fn tidy(&self) {
        self.clock.set(self.clock.get() + 1);
        if self.bytes.get() <= KEPT {
=======
    /// Another search begins: drops what wasn't used for longest, if all takes more memory than `most`.
    /// (A search that still runs has its own hold on what it uses.)
    pub fn tidy(&self, most: usize) {
        self.clock.set(self.clock.get() + 1);
        if self.bytes.get() <= most {
>>>>>>> t3/search-small-tables
            return;
        }
        let mut kept = self.kept.borrow_mut();
        let mut old: Vec<u64> = kept.values().map(|k| k.used).collect();
        sort(&mut old);
        old.dedup();
        for used in old {
<<<<<<< HEAD
            if self.bytes.get() <= KEPT {
=======
            if self.bytes.get() <= most {
>>>>>>> t3/search-small-tables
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

<<<<<<< HEAD
=======
    const KEPT: usize = 32 << 20;

>>>>>>> t3/search-small-tables
    #[test]
    fn drops_what_was_not_used() {
        let s = Shelf::default();
        for at in 0..8 {
<<<<<<< HEAD
            s.tidy();
=======
            s.tidy(KEPT);
>>>>>>> t3/search-small-tables
            s.put("tree", at, Rc::new(at), KEPT / 8);
            assert_eq!(s.get::<u64>("tree", 0).as_deref(), Some(&0));
        }
        assert_eq!(s.kept.borrow().len(), 8);
        s.put("tree", 8, Rc::new(8u64), 1);
<<<<<<< HEAD
        s.tidy();
=======
        assert!(s.has::<u64>("tree", 1) && !s.has::<u32>("tree", 1) && !s.has::<u64>("tree", 9));
        s.tidy(KEPT);
>>>>>>> t3/search-small-tables
        let there: Vec<u64> = (0..9).filter(|at| s.get::<u64>("tree", *at).is_some()).collect();
        assert_eq!(there, [0, 2, 3, 4, 5, 6, 7, 8]);
        assert_eq!(s.bytes.get(), KEPT / 8 * 7 + 1);
        // what else was made of the same block, and the same place in another section
        assert!(s.get::<u32>("tree", 0).is_none() && s.get::<u64>("areas", 0).is_none());
    }
}
