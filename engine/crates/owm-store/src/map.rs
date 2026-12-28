//! Hash tables that are small in WASM: the standard library's are compiled once for every pair of
//! types, 70 times in the search module. There (and with the feature `small`, for tests), one table
//! of places in a list is used for all types, and only the lists of keys and of values are compiled
//! for each. Elsewhere they are the standard library's. As there, no order is promised.

#[cfg(not(any(feature = "small", target_arch = "wasm32")))]
pub use std::collections::{HashMap, HashSet, hash_map::Entry};

#[cfg(any(feature = "small", target_arch = "wasm32"))]
pub use small::{Entry, HashMap, HashSet};

#[cfg(any(test, feature = "small", target_arch = "wasm32"))]
#[cfg_attr(not(any(feature = "small", target_arch = "wasm32")), allow(dead_code))]
mod small {
    use std::borrow::Borrow;
    use std::fmt;
    use std::hash::{Hash, Hasher};
    use std::iter::Zip;
    use std::ops::Index;
    use std::{slice, vec};

    /// Which element of a list has a hash.
    #[derive(Clone, Default)]
    struct Table {
        /// 0: free, else the element's number + 1. A power of two of them, a quarter free at least.
        slots: Vec<u32>,
        /// of each element
        hashes: Vec<u32>,
    }

    impl Table {
        /// The slot after one, and round to the first.
        fn next(&self, slot: usize) -> usize {
            (slot + 1) & (self.slots.len() - 1)
        }

        fn home(&self, hash: u32) -> usize {
            hash as usize & (self.slots.len() - 1)
        }

        #[inline(never)]
        fn find(&self, hash: u32, is: &mut dyn FnMut(usize) -> bool) -> Option<usize> {
            if self.slots.is_empty() {
                return None;
            }
            let mut slot = self.home(hash);
            while let Some(i) = (self.slots[slot] as usize).checked_sub(1) {
                if self.hashes[i] == hash && is(i) {
                    return Some(i);
                }
                slot = self.next(slot);
            }
            None
        }

        fn take_slot(&mut self, i: usize) {
            let mut slot = self.home(self.hashes[i]);
            while self.slots[slot] != 0 {
                slot = self.next(slot);
            }
            self.slots[slot] = i as u32 + 1;
        }

        /// One more element, the last one of the list.
        #[inline(never)]
        fn push(&mut self, hash: u32) {
            self.hashes.push(hash);
            let n = self.hashes.len();
            assert!(n < u32::MAX as usize);
            if n * 4 > self.slots.len() * 3 {
                self.slots = vec![0; (n * 2).next_power_of_two().max(8)];
                (0..n).for_each(|i| self.take_slot(i));
            } else {
                self.take_slot(n - 1);
            }
        }

        fn slot_of(&self, i: usize) -> usize {
            let mut slot = self.home(self.hashes[i]);
            while self.slots[slot] as usize != i + 1 {
                slot = self.next(slot);
            }
            slot
        }

        /// An element is gone, and the last one has its place in the list (`swap_remove`).
        #[inline(never)]
        fn swap_remove(&mut self, i: usize) {
            let mut free = self.slot_of(i);
            let last = self.hashes.len() - 1;
            if i != last {
                let slot = self.slot_of(last);
                self.slots[slot] = i as u32 + 1;
            }
            self.hashes.swap_remove(i);
            // those after it that would have stood there move up: a search ends at a free slot
            let mut slot = self.next(free);
            while let Some(k) = (self.slots[slot] as usize).checked_sub(1) {
                let home = self.home(self.hashes[k]);
                let round = self.slots.len() - 1;
                if slot.wrapping_sub(home) & round >= slot.wrapping_sub(free) & round {
                    self.slots[free] = self.slots[slot];
                    free = slot;
                }
                slot = self.next(slot);
            }
            self.slots[free] = 0;
        }
    }

    /// Fast, and the same in each run. (One search's tables are small: nobody gains from words made to
    /// have the same hash.)
    struct Quick(u64);

    impl Hasher for Quick {
        #[inline(never)]
        fn write(&mut self, bytes: &[u8]) {
            for part in bytes.chunks(8) {
                let word = part.iter().rfold(0, |w, b| w << 8 | *b as u64);
                self.0 = (self.0.rotate_left(5) ^ word).wrapping_mul(0x9E37_79B9_7F4A_7C15);
            }
        }

        fn finish(&self) -> u64 {
            (self.0 ^ self.0 >> 32).wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 32
        }
    }

    fn hash<Q: Hash + ?Sized>(key: &Q) -> u32 {
        let mut h = Quick(0);
        key.hash(&mut h);
        h.finish() as u32
    }

    /// The keys, in a list, and where each stands. All that needs them compared or hashed is here, so
    /// that it is compiled once for a type of keys, whatever values belong to them.
    #[derive(Clone)]
    struct Keys<K> {
        list: Vec<K>,
        table: Table,
    }

    impl<K> Keys<K> {
        #[inline(never)]
        fn add(&mut self, key: K, hash: u32) {
            self.table.push(hash);
            self.list.push(key);
        }

        #[inline(never)]
        fn swap_remove(&mut self, i: usize) -> K {
            self.table.swap_remove(i);
            self.list.swap_remove(i)
        }
    }

    impl<K: Hash + Eq> Keys<K> {
        #[inline(never)]
        fn find<Q: Hash + Eq + ?Sized>(&self, key: &Q) -> Result<usize, u32>
        where
            K: Borrow<Q>,
        {
            let hash = hash(key);
            let is = &mut |i: usize| {
                let own: &Q = self.list[i].borrow();
                own == key
            };
            self.table.find(hash, is).ok_or(hash)
        }
    }

    #[derive(Clone)]
    pub struct HashMap<K, V> {
        keys: Keys<K>,
        /// of each key
        values: Vec<V>,
    }

    impl<K, V> Default for HashMap<K, V> {
        fn default() -> Self {
            HashMap { keys: Keys { list: Vec::new(), table: Table::default() }, values: Vec::new() }
        }
    }

    impl<K, V> HashMap<K, V> {
        pub fn new() -> Self {
            Self::default()
        }

        #[cfg(test)]
        pub fn first_hash(&self) -> u32 {
            self.keys.table.hashes[0]
        }

        pub fn len(&self) -> usize {
            self.keys.list.len()
        }

        pub fn is_empty(&self) -> bool {
            self.keys.list.is_empty()
        }

        pub fn clear(&mut self) {
            *self = Self::default();
        }

        pub fn iter(&self) -> Iter<'_, K, V> {
            self.keys().zip(self.values())
        }

        pub fn iter_mut(&mut self) -> impl Iterator<Item = (&K, &mut V)> {
            self.keys.list.iter().zip(self.values.iter_mut())
        }

        pub fn keys(&self) -> slice::Iter<'_, K> {
            self.keys.list.iter()
        }

        pub fn values(&self) -> slice::Iter<'_, V> {
            self.values.iter()
        }

        pub fn retain(&mut self, mut keep: impl FnMut(&K, &mut V) -> bool) {
            let mut i = 0;
            while let Some(v) = self.values.get_mut(i) {
                if keep(&self.keys.list[i], v) {
                    i += 1;
                } else {
                    self.keys.swap_remove(i);
                    self.values.swap_remove(i);
                }
            }
        }
    }

    impl<K: Hash + Eq, V> HashMap<K, V> {
        pub fn get<Q: Hash + Eq + ?Sized>(&self, key: &Q) -> Option<&V>
        where
            K: Borrow<Q>,
        {
            self.keys.find(key).ok().map(|i| &self.values[i])
        }

        pub fn get_mut<Q: Hash + Eq + ?Sized>(&mut self, key: &Q) -> Option<&mut V>
        where
            K: Borrow<Q>,
        {
            self.keys.find(key).ok().map(|i| &mut self.values[i])
        }

        pub fn contains_key<Q: Hash + Eq + ?Sized>(&self, key: &Q) -> bool
        where
            K: Borrow<Q>,
        {
            self.keys.find(key).is_ok()
        }

        pub fn remove<Q: Hash + Eq + ?Sized>(&mut self, key: &Q) -> Option<V>
        where
            K: Borrow<Q>,
        {
            let i = self.keys.find(key).ok()?;
            self.keys.swap_remove(i);
            Some(self.values.swap_remove(i))
        }

        pub fn entry(&mut self, key: K) -> Entry<'_, K, V> {
            match self.keys.find(&key) {
                Ok(at) => Entry::Occupied(Occupied { map: self, at }),
                Err(hash) => Entry::Vacant(Vacant { map: self, key, hash }),
            }
        }

        pub fn insert(&mut self, key: K, value: V) -> Option<V> {
            match self.entry(key) {
                Entry::Occupied(e) => Some(std::mem::replace(e.into_mut(), value)),
                Entry::Vacant(e) => {
                    e.insert(value);
                    None
                }
            }
        }
    }

    pub enum Entry<'a, K, V> {
        Occupied(Occupied<'a, K, V>),
        Vacant(Vacant<'a, K, V>),
    }

    pub struct Occupied<'a, K, V> {
        map: &'a mut HashMap<K, V>,
        at: usize,
    }

    pub struct Vacant<'a, K, V> {
        map: &'a mut HashMap<K, V>,
        key: K,
        hash: u32,
    }

    impl<'a, K, V> Occupied<'a, K, V> {
        pub fn into_mut(self) -> &'a mut V {
            &mut self.map.values[self.at]
        }
    }

    impl<'a, K, V> Vacant<'a, K, V> {
        pub fn insert(self, value: V) -> &'a mut V {
            let at = self.map.values.len();
            self.map.keys.add(self.key, self.hash);
            self.map.values.push(value);
            &mut self.map.values[at]
        }
    }

    impl<'a, K, V> Entry<'a, K, V> {
        pub fn or_insert_with(self, value: impl FnOnce() -> V) -> &'a mut V {
            match self {
                Entry::Occupied(e) => e.into_mut(),
                Entry::Vacant(e) => e.insert(value()),
            }
        }

        pub fn or_insert(self, value: V) -> &'a mut V {
            self.or_insert_with(|| value)
        }

        pub fn or_default(self) -> &'a mut V
        where
            V: Default,
        {
            self.or_insert_with(V::default)
        }
    }

    impl<K: Hash + Eq + Borrow<Q>, Q: Hash + Eq + ?Sized, V> Index<&Q> for HashMap<K, V> {
        type Output = V;

        fn index(&self, key: &Q) -> &V {
            self.get(key).expect("a key of the map")
        }
    }

    impl<K: fmt::Debug, V: fmt::Debug> fmt::Debug for HashMap<K, V> {
        fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.debug_map().entries(self.iter()).finish()
        }
    }

    impl<K: Hash + Eq, V: PartialEq> PartialEq for HashMap<K, V> {
        fn eq(&self, other: &Self) -> bool {
            self.len() == other.len() && self.iter().all(|(k, v)| other.get(k) == Some(v))
        }
    }

    impl<K: Hash + Eq, V: Eq> Eq for HashMap<K, V> {}

    impl<K: Hash + Eq, V> Extend<(K, V)> for HashMap<K, V> {
        fn extend<I: IntoIterator<Item = (K, V)>>(&mut self, list: I) {
            for (k, v) in list {
                self.insert(k, v);
            }
        }
    }

    impl<K: Hash + Eq, V> FromIterator<(K, V)> for HashMap<K, V> {
        fn from_iter<I: IntoIterator<Item = (K, V)>>(list: I) -> Self {
            let mut out = Self::new();
            out.extend(list);
            out
        }
    }

    pub type Iter<'a, K, V> = Zip<slice::Iter<'a, K>, slice::Iter<'a, V>>;

    impl<'a, K, V> IntoIterator for &'a HashMap<K, V> {
        type Item = (&'a K, &'a V);
        type IntoIter = Iter<'a, K, V>;

        fn into_iter(self) -> Self::IntoIter {
            self.iter()
        }
    }

    impl<K, V> IntoIterator for HashMap<K, V> {
        type Item = (K, V);
        type IntoIter = Zip<vec::IntoIter<K>, vec::IntoIter<V>>;

        fn into_iter(self) -> Self::IntoIter {
            self.keys.list.into_iter().zip(self.values)
        }
    }

    #[derive(Clone)]
    pub struct HashSet<T>(Keys<T>);

    impl<T> Default for HashSet<T> {
        fn default() -> Self {
            HashSet(Keys { list: Vec::new(), table: Table::default() })
        }
    }

    impl<T> HashSet<T> {
        pub fn new() -> Self {
            Self::default()
        }

        pub fn len(&self) -> usize {
            self.0.list.len()
        }

        pub fn is_empty(&self) -> bool {
            self.0.list.is_empty()
        }

        pub fn clear(&mut self) {
            *self = Self::default();
        }

        pub fn iter(&self) -> slice::Iter<'_, T> {
            self.0.list.iter()
        }
    }

    impl<T: Hash + Eq> HashSet<T> {
        pub fn contains<Q: Hash + Eq + ?Sized>(&self, key: &Q) -> bool
        where
            T: Borrow<Q>,
        {
            self.0.find(key).is_ok()
        }

        /// Whether it is new.
        #[inline(never)]
        pub fn insert(&mut self, key: T) -> bool {
            let hash = self.0.find(&key).err();
            hash.map(|hash| self.0.add(key, hash)).is_some()
        }
    }

    impl<T: fmt::Debug> fmt::Debug for HashSet<T> {
        fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.debug_set().entries(self.iter()).finish()
        }
    }

    impl<T: Hash + Eq> PartialEq for HashSet<T> {
        fn eq(&self, other: &Self) -> bool {
            self.len() == other.len() && self.iter().all(|t| other.contains(t))
        }
    }

    impl<T: Hash + Eq> Eq for HashSet<T> {}

    impl<T: Hash + Eq> Extend<T> for HashSet<T> {
        fn extend<I: IntoIterator<Item = T>>(&mut self, list: I) {
            for t in list {
                self.insert(t);
            }
        }
    }

    impl<'a, T: Hash + Eq + Copy> Extend<&'a T> for HashSet<T> {
        fn extend<I: IntoIterator<Item = &'a T>>(&mut self, list: I) {
            for t in list {
                self.insert(*t);
            }
        }
    }

    impl<T: Hash + Eq> FromIterator<T> for HashSet<T> {
        fn from_iter<I: IntoIterator<Item = T>>(list: I) -> Self {
            let mut out = Self::new();
            out.extend(list);
            out
        }
    }

    impl<'a, T> IntoIterator for &'a HashSet<T> {
        type Item = &'a T;
        type IntoIter = slice::Iter<'a, T>;

        fn into_iter(self) -> Self::IntoIter {
            self.iter()
        }
    }

    impl<T> IntoIterator for HashSet<T> {
        type Item = T;
        type IntoIter = vec::IntoIter<T>;

        fn into_iter(self) -> Self::IntoIter {
            self.0.list.into_iter()
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::{HashMap as Std, HashSet as StdSet};

    use super::small::{Entry, HashMap, HashSet};

    /// The same steps with both: many keys, few keys (often there), and removing.
    #[test]
    fn small_does_as_the_standard_librarys() {
        let mut x = 1u32;
        let mut next = |n: u32| {
            x = x.wrapping_mul(1664525).wrapping_add(1013904223);
            (x >> 8) % n
        };
        for keys in [1, 7, 60, 3000] {
            let (mut a, mut b) = (HashMap::new(), Std::new());
            for step in 0..6000 {
                let key = format!("key {}", next(keys));
                match next(8) {
                    0..=2 => assert_eq!(a.insert(key.clone(), step), b.insert(key, step)),
                    3 | 4 => assert_eq!(a.remove(key.as_str()), b.remove(key.as_str())),
                    5 => {
                        let (new, old) = (a.entry(key.clone()).or_default(), b.entry(key).or_default());
                        (*new, *old) = (*new + 1, *old + 1);
                        assert_eq!(new, old);
                    }
                    6 => assert_eq!((a.get(&key), a.contains_key(&key)), (b.get(&key), b.contains_key(&key))),
                    _ if step % 100 == 0 => {
                        a.retain(|_, v| *v % 3 != 0);
                        b.retain(|_, v| *v % 3 != 0);
                    }
                    _ => assert_eq!((a.len(), a.is_empty()), (b.len(), b.is_empty())),
                }
                if step % 50 == 0 {
                    assert_eq!(a.iter().collect::<Std<_, _>>(), b.iter().collect::<Std<_, _>>());
                    assert!(b.iter().all(|(k, v)| a[k.as_str()] == *v));
                }
            }
        }
    }

    #[test]
    fn entries_and_sets() {
        let mut m: HashMap<&str, u32> = [("a", 1), ("b", 2), ("a", 3)].into_iter().collect();
        assert_eq!((m.len(), m["a"], m.get("c")), (2, 3, None));
        let Entry::Occupied(e) = m.entry("b") else { panic!("b is there") };
        *e.into_mut() = 5;
        let Entry::Vacant(e) = m.entry("c") else { panic!("c is new") };
        assert_eq!(*e.insert(7), 7);
        let mut all: Vec<_> = m.clone().into_iter().collect();
        all.sort();
        assert_eq!(all, [("a", 3), ("b", 5), ("c", 7)]);
        m.iter_mut().for_each(|(_, v)| *v = 0);
        assert_eq!((m.values().sum::<u32>(), m.keys().count()), (0, 3));

        let list = || (0..500u32).map(|i| i * i % 300);
        let (s, std): (HashSet<u32>, StdSet<u32>) = (list().collect(), list().collect());
        assert_eq!(s.len(), std.len());
        assert!((0..300).all(|i| s.contains(&i) == std.contains(&i)));
        assert_eq!(s.iter().copied().collect::<StdSet<_>>(), std);
        assert_eq!(s.into_iter().collect::<StdSet<_>>(), std);
    }

    /// Keys that are numbers in a row, or differ in the upper bits only, must not pile up.
    #[test]
    fn hashes_are_spread() {
        for shift in [0, 5, 16, 40] {
            let mut slots = StdSet::new();
            for i in 0..1024u64 {
                let mut m = HashMap::new();
                m.insert(i << shift, ());
                slots.insert(m.first_hash() & 1023);
            }
            // (thrown at random they would hit 647 of the 1,024)
            assert!(slots.len() > 550, "{} with {shift}", slots.len());
        }
    }
}
