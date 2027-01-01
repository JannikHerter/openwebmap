//! Hash tables that are small in WASM: the standard library's are compiled once for every pair of
//! types, 70 times in the search module. There (and with the feature `small`, for tests), one tree
//! of hashes says for all types where a key stands in a list, and only the lists of keys and of values
//! are compiled for each. Elsewhere they are the standard library's. As there, no order is promised.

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

    /// Two hashes of a key, made in different ways. Whoever knows how can write keys with the same first
    /// hash by hand, but for each that has both the same they have to try billions.
    type Hashes = [u64; 2];

    /// Step for step, two bits of the first hash, then of the second: which way leads on.
    fn way(hash: &Hashes, step: usize) -> usize {
        (hash[step / 32 % 2] >> (62 - step % 32 * 2)) as usize & 3
    }

    /// Which element of a list has a hash: a tree with a node for each element, in which two bits of the
    /// hashes after the other lead on. It never has more than 64 steps to elements of different hashes,
    /// however a pack chooses its keys, where a table with free slots could be filled so that each search is
    /// long. (To numbers it has 32 at most: no two have the same first hash.)
    #[derive(Clone, Default)]
    struct Tree {
        /// where each node leads (0: nowhere). Element i is node i + 1, node 0 leads to the first one.
        next: Vec<[u32; 4]>,
        /// of each element
        hashes: Vec<Hashes>,
    }

    impl Tree {
        #[inline(never)]
        fn find(&self, hash: &Hashes, is: &mut dyn FnMut(usize) -> bool) -> Option<usize> {
            let mut node = self.next.first()?[0] as usize;
            let mut step = 0;
            while let Some(i) = node.checked_sub(1) {
                if self.hashes[i] == *hash && is(i) {
                    return Some(i);
                }
                node = self.next[node][way(hash, step)] as usize;
                step += 1;
            }
            None
        }

        /// What leads to a node that has this hash (0: where a new one would be).
        fn link(&mut self, hash: &Hashes, to: usize) -> &mut u32 {
            let (mut node, mut on, mut step) = (0, 0, 0);
            while self.next[node][on] as usize != to {
                node = self.next[node][on] as usize;
                on = way(hash, step);
                step += 1;
            }
            &mut self.next[node][on]
        }

        /// One more element, the last one of the list.
        #[inline(never)]
        fn push(&mut self, hash: Hashes) {
            if self.next.is_empty() {
                self.next.push([0; 4]);
            }
            let node = self.next.len();
            *self.link(&hash, 0) = u32::try_from(node).expect("fewer elements");
            self.next.push([0; 4]);
            self.hashes.push(hash);
        }

        /// An element is gone, and the last one has its place in the list (`swap_remove`).
        #[inline(never)]
        fn swap_remove(&mut self, i: usize) {
            let node = i + 1;
            // a node without others below it takes its place in the tree: it has the same bits up to there
            let mut end = node;
            while let Some(below) = self.next[end].iter().find(|n| **n != 0) {
                end = *below as usize;
            }
            let hash = self.hashes[end - 1];
            *self.link(&hash, end) = 0;
            if end != node {
                let hash = self.hashes[i];
                *self.link(&hash, node) = end as u32;
                self.next[end] = self.next[node];
            }
            let last = self.hashes.len();
            if last != node {
                let hash = self.hashes[last - 1];
                *self.link(&hash, last) = node as u32;
            }
            self.next.swap_remove(node);
            self.hashes.swap_remove(i);
        }
    }

    /// Fast, and the same in each run.
    struct Quick(Hashes);

    impl Hasher for Quick {
        #[inline(never)]
        fn write(&mut self, bytes: &[u8]) {
            for part in bytes.chunks(8) {
                let word = part.iter().rfold(0, |w, b| w << 8 | *b as u64);
                let [a, b] = &mut self.0;
                *a = (a.rotate_left(32) ^ word).wrapping_mul(0x9E37_79B9_7F4A_7C15);
                *b = (b.rotate_left(29) ^ word).wrapping_mul(0xC2B2_AE3D_27D4_EB4F);
            }
        }

        fn finish(&self) -> u64 {
            // (the upper bits come first in the tree: all others have a part in them)
            self.0[0]
        }
    }

    fn hash<Q: Hash + ?Sized>(key: &Q) -> Hashes {
        let mut h = Quick([0; 2]);
        key.hash(&mut h);
        h.0
    }

    /// The keys, in a list, and where each stands. All that needs them compared or hashed is here, so
    /// that it is compiled once for a type of keys, whatever values belong to them.
    #[derive(Clone)]
    struct Keys<K> {
        list: Vec<K>,
        tree: Tree,
    }

    impl<K> Keys<K> {
        #[inline(never)]
        fn add(&mut self, key: K, hash: Hashes) {
            self.tree.push(hash);
            self.list.push(key);
        }

        #[inline(never)]
        fn swap_remove(&mut self, i: usize) -> K {
            self.tree.swap_remove(i);
            self.list.swap_remove(i)
        }
    }

    impl<K: Hash + Eq> Keys<K> {
        #[inline(never)]
        fn find<Q: Hash + Eq + ?Sized>(&self, key: &Q) -> Result<usize, Hashes>
        where
            K: Borrow<Q>,
        {
            let hash = hash(key);
            let is = &mut |i: usize| {
                let own: &Q = self.list[i].borrow();
                own == key
            };
            self.tree.find(&hash, is).ok_or(hash)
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
            HashMap { keys: Keys { list: Vec::new(), tree: Tree::default() }, values: Vec::new() }
        }
    }

    impl<K, V> HashMap<K, V> {
        pub fn new() -> Self {
            Self::default()
        }

        #[cfg(test)]
        pub fn first_hash(&self) -> u64 {
            self.keys.tree.hashes[0][0]
        }

        /// The most steps from the first node to one of the others.
        #[cfg(test)]
        pub fn longest(&self) -> usize {
            let tree = &self.keys.tree;
            let mut nodes = vec![(0, 0)];
            let mut most = 0;
            while let Some((node, steps)) = nodes.pop() {
                most = most.max(steps);
                nodes.extend(tree.next[node].iter().filter(|n| **n != 0).map(|n| (*n as usize, steps + 1)));
            }
            most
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
        hash: Hashes,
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
            HashSet(Keys { list: Vec::new(), tree: Tree::default() })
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
                slots.insert(m.first_hash() >> 54);
            }
            // (thrown at random they would hit 647 of the 1,024)
            assert!(slots.len() > 550, "{} with {shift}", slots.len());
        }
    }

    /// Keys whose hashes begin with the same bits (found by trying many): a table with free slots would look
    /// at half of them for each new one. And keys that all have the same hash.
    #[test]
    fn chosen_keys_dont_make_a_search_long() {
        let hash = |i: u32| {
            let mut m = HashMap::new();
            m.insert(i, ());
            m.first_hash()
        };
        let chosen: Vec<u32> = (0..1 << 20).filter(|i| hash(*i) >> 59 == 0).collect();
        assert!(chosen.len() > 30_000);
        let mut m = HashMap::new();
        chosen.iter().for_each(|i| assert_eq!(m.insert(*i, i + 1), None));
        assert!(m.longest() <= 34, "{}", m.longest());
        for (n, i) in chosen.iter().enumerate() {
            assert_eq!(m.get(i), Some(&(i + 1)));
            if n % 3 != 0 {
                assert_eq!(m.remove(i), Some(i + 1));
            }
        }
        assert!(m.longest() <= 34 && m.len() == chosen.len().div_ceil(3));
        assert!(chosen.iter().enumerate().all(|(n, i)| m.contains_key(i) == (n % 3 == 0)));

        // … and pairs of numbers that all have the same first hash: the second number undoes the first one
        let first = |i: u64| {
            let mut m = HashMap::new();
            m.insert(i, ());
            m.first_hash()
        };
        let same: Vec<[u64; 2]> = (0..20_000).map(|i| [i, first(i).rotate_left(32)]).collect();
        let mut m: HashMap<(u64, u64), u64> = same.iter().map(|k| ((k[0], k[1]), k[0])).collect();
        assert!(m.len() == same.len() && (33..=66).contains(&m.longest()), "{}", m.longest());
        for k in same.iter().step_by(2) {
            assert_eq!(m.remove(&(k[0], k[1])), Some(k[0]));
        }
        assert!(same.iter().all(|k| m.get(&(k[0], k[1])) == Some(&k[0]).filter(|i| *i % 2 == 1)));

        #[derive(Clone, PartialEq, Eq, Debug)]
        struct Same(u32);
        impl std::hash::Hash for Same {
            fn hash<H: std::hash::Hasher>(&self, h: &mut H) {
                h.write_u32(7);
            }
        }
        let mut s: HashSet<Same> = (0..300).map(Same).collect();
        assert!((0..300).all(|i| s.contains(&Same(i)) && !s.insert(Same(i))) && !s.contains(&Same(300)));
        let mut m: HashMap<Same, u32> = (0..300).map(|i| (Same(i), i)).collect();
        assert!((0..300).rev().step_by(2).all(|i| m.remove(&Same(i)) == Some(i)));
        assert!((0..300).all(|i| m.get(&Same(i)) == Some(&i).filter(|i| *i % 2 == 0)));
    }
}
