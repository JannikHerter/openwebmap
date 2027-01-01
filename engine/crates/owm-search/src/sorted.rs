//! Tables in the order of their keys, which are texts and mostly few: names by language, a country's words.
//! In WASM (and with the feature `small`, for tests) a sorted list: the standard library's tree is compiled
//! once for every type of values, 50 kB in the search module. Elsewhere it is that tree.
//!
//! `insert` moves all that comes after the key. What a pack may have many of has to be collected.

#[cfg(not(any(feature = "small", target_arch = "wasm32")))]
pub type Sorted<V> = std::collections::BTreeMap<String, V>;

#[cfg(any(feature = "small", target_arch = "wasm32"))]
pub use small::Sorted;

#[cfg(any(test, feature = "small", target_arch = "wasm32"))]
#[cfg_attr(not(any(feature = "small", target_arch = "wasm32")), allow(dead_code))]
mod small {
    use std::fmt;
    use std::marker::PhantomData;
    use std::ops::Index;
    use std::{slice, vec};

    use serde::de::{MapAccess, Visitor};
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    use crate::sort::sort_by;

    /// What is used of `BTreeMap<String, V>`.
    #[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
    pub struct Sorted<V>(Vec<(String, V)>);

    impl<V> Default for Sorted<V> {
        fn default() -> Self {
            Sorted(Vec::new())
        }
    }

    impl<V> Sorted<V> {
        pub fn new() -> Self {
            Self::default()
        }

        pub fn len(&self) -> usize {
            self.0.len()
        }

        pub fn is_empty(&self) -> bool {
            self.0.is_empty()
        }

        #[cfg(test)]
        pub fn capacity(&self) -> usize {
            self.0.capacity()
        }

        /// Where a key stands, or where it belongs.
        #[inline(never)]
        fn find(&self, key: &str) -> Result<usize, usize> {
            self.0.binary_search_by(|e| e.0.as_str().cmp(key))
        }

        pub fn get(&self, key: &str) -> Option<&V> {
            self.find(key).ok().map(|i| &self.0[i].1)
        }

        pub fn contains_key(&self, key: &str) -> bool {
            self.find(key).is_ok()
        }

        #[inline(never)]
        pub fn insert(&mut self, key: String, value: V) -> Option<V> {
            match self.find(&key) {
                Ok(i) => Some(std::mem::replace(&mut self.0[i].1, value)),
                Err(i) => {
                    self.0.insert(i, (key, value));
                    None
                }
            }
        }

        pub fn remove(&mut self, key: &str) -> Option<V> {
            self.find(key).ok().map(|i| self.0.remove(i).1)
        }

        pub fn retain(&mut self, mut keep: impl FnMut(&String, &mut V) -> bool) {
            self.0.retain_mut(|(k, v)| keep(k, v));
        }

        pub fn iter(&self) -> Iter<'_, V> {
            Iter(self.0.iter())
        }

        pub fn keys(&self) -> impl Iterator<Item = &String> + Clone {
            self.0.iter().map(|(k, _)| k)
        }

        pub fn values(&self) -> impl Iterator<Item = &V> + Clone {
            self.0.iter().map(|(_, v)| v)
        }

        pub fn into_values(self) -> impl Iterator<Item = V> {
            self.0.into_iter().map(|(_, v)| v)
        }
    }

    pub struct Iter<'a, V>(slice::Iter<'a, (String, V)>);

    impl<V> Clone for Iter<'_, V> {
        fn clone(&self) -> Self {
            Iter(self.0.clone())
        }
    }

    impl<'a, V> Iterator for Iter<'a, V> {
        type Item = (&'a String, &'a V);

        fn next(&mut self) -> Option<Self::Item> {
            self.0.next().map(|(k, v)| (k, v))
        }

        fn size_hint(&self) -> (usize, Option<usize>) {
            self.0.size_hint()
        }
    }

    impl<'a, V> IntoIterator for &'a Sorted<V> {
        type Item = (&'a String, &'a V);
        type IntoIter = Iter<'a, V>;

        fn into_iter(self) -> Self::IntoIter {
            self.iter()
        }
    }

    impl<V> IntoIterator for Sorted<V> {
        type Item = (String, V);
        type IntoIter = vec::IntoIter<(String, V)>;

        fn into_iter(self) -> Self::IntoIter {
            self.0.into_iter()
        }
    }

    impl<V> Extend<(String, V)> for Sorted<V> {
        fn extend<I: IntoIterator<Item = (String, V)>>(&mut self, list: I) {
            self.0.extend(list);
            // (mostly they come in order)
            if !self.0.is_sorted_by(|a, b| a.0 < b.0) {
                sort_by(&mut self.0, |a, b| a.0.cmp(&b.0));
                // of several with one key the last one counts
                self.0.dedup_by(|next, kept| {
                    let same = next.0 == kept.0;
                    if same {
                        std::mem::swap(next, kept);
                    }
                    same
                });
                // (thousands of one key must not keep their memory)
                self.0.shrink_to_fit();
            }
        }
    }

    impl<V> FromIterator<(String, V)> for Sorted<V> {
        fn from_iter<I: IntoIterator<Item = (String, V)>>(list: I) -> Self {
            let mut out = Self::new();
            out.extend(list);
            out
        }
    }

    impl<V, const N: usize> From<[(String, V); N]> for Sorted<V> {
        fn from(list: [(String, V); N]) -> Self {
            list.into_iter().collect()
        }
    }

    impl<V> Index<&str> for Sorted<V> {
        type Output = V;

        fn index(&self, key: &str) -> &V {
            self.get(key).expect("a key of the table")
        }
    }

    impl<V: fmt::Debug> fmt::Debug for Sorted<V> {
        fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.debug_map().entries(self).finish()
        }
    }

    impl<V: Serialize> Serialize for Sorted<V> {
        fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
            s.collect_map(self)
        }
    }

    impl<'de, V: Deserialize<'de>> Deserialize<'de> for Sorted<V> {
        fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
            struct Read<V>(PhantomData<V>);

            impl<'de, V: Deserialize<'de>> Visitor<'de> for Read<V> {
                type Value = Sorted<V>;

                fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                    f.write_str("a map")
                }

                fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Sorted<V>, A::Error> {
                    let mut list = Vec::new();
                    while let Some(e) = map.next_entry()? {
                        list.push(e);
                    }
                    Ok(list.into_iter().collect())
                }
            }
            d.deserialize_map(Read(PhantomData))
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::small::Sorted;

    /// The same steps with both: many keys, few keys (often there), and removing.
    #[test]
    fn small_does_as_the_standard_librarys() {
        let mut x = 1u32;
        let mut next = |n: u32| {
            x = x.wrapping_mul(1664525).wrapping_add(1013904223);
            (x >> 8) % n
        };
        for keys in [1, 7, 60, 1000] {
            let (mut a, mut b) = (Sorted::new(), BTreeMap::new());
            for step in 0..3000 {
                let key = format!("key {}", next(keys));
                match next(7) {
                    0..=2 => assert_eq!(a.insert(key.clone(), step), b.insert(key, step)),
                    3 => assert_eq!(a.remove(&key), b.remove(&key)),
                    4 => assert_eq!((a.get(&key), a.contains_key(&key)), (b.get(&key), b.contains_key(&key))),
                    5 if step % 100 == 0 => {
                        a.retain(|_, v| *v % 3 != 0);
                        b.retain(|_, v| *v % 3 != 0);
                    }
                    _ => assert_eq!((a.len(), a.is_empty()), (b.len(), b.is_empty())),
                }
                if step % 50 == 0 {
                    assert!(a.iter().eq(b.iter()) && a.keys().eq(b.keys()) && a.values().eq(b.values()));
                    assert!(b.iter().all(|(k, v)| a[k.as_str()] == *v));
                }
            }
            let text = serde_json::to_string(&a).unwrap();
            assert_eq!((&text, format!("{a:?}")), (&serde_json::to_string(&b).unwrap(), format!("{b:?}")));
            assert!(serde_json::from_str::<Sorted<i32>>(&text).unwrap() == a);
            assert!(a.clone().into_values().eq(b.clone().into_values()) && a.into_iter().eq(b));
        }
    }

    /// Descending keys, each twice: inserted alone, each new one would move all before it.
    #[test]
    fn many_at_once() {
        let list = || (0..100_000).rev().map(|i| (format!("{:05}", i / 2), i));
        let (mut a, mut b): (Sorted<i32>, BTreeMap<String, i32>) = (list().collect(), list().collect());
        assert!(a.len() == 50_000 && a.iter().eq(b.iter()));
        a.extend(list().skip(7).map(|(k, v)| (k[1..].to_string(), v)));
        b.extend(list().skip(7).map(|(k, v)| (k[1..].to_string(), v)));
        assert!(a.into_iter().eq(b));
    }

    #[test]
    fn one_key_many_times_keeps_no_memory() {
        let a: Sorted<i32> = (0..100_000).map(|i| ("name".to_string(), i)).collect();
        assert!(a.len() == 1 && a["name"] == 99_999 && a.capacity() < 100, "{}", a.capacity());
    }

    #[test]
    fn lists_become_tables_and_compare_as_such() {
        let of = |list: [(&str, i32); 3]| list.map(|(k, v)| (k.to_string(), v));
        let lists = [[("b", 1), ("a", 2), ("b", 3)], [("a", 2), ("b", 3), ("b", 3)], [("a", 2), ("c", 0), ("d", 0)]];
        for x in lists {
            for y in lists {
                let (a, b) = (Sorted::from(of(x)), Sorted::from(of(y)));
                assert_eq!(a.cmp(&b), BTreeMap::from(of(x)).cmp(&BTreeMap::from(of(y))));
                assert_eq!(a == b, BTreeMap::from(of(x)) == BTreeMap::from(of(y)));
            }
        }
        let mut a = Sorted::from(of(lists[0]));
        a.extend(of(lists[2]));
        assert!((&a).into_iter().map(|(k, v)| (k.as_str(), *v)).eq([("a", 2), ("b", 3), ("c", 0), ("d", 0)]));
    }
}
