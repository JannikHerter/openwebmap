//! Sorting that is small in WASM: the standard library's sorts are compiled once for every type
//! that is sorted, an eighth of the module (94 kB). There, one merge sort orders the places of
//! the elements for all types, and only moving them is compiled for each. Elsewhere it is the
//! standard library's stable sort. Both are stable, so the order is the same.

use std::cmp::Ordering;
use std::collections::BTreeMap;

#[cfg(not(target_arch = "wasm32"))]
pub fn sort_by<T>(v: &mut [T], cmp: impl FnMut(&T, &T) -> Ordering) {
    v.sort_by(cmp);
}

#[cfg(target_arch = "wasm32")]
pub fn sort_by<T>(v: &mut [T], cmp: impl FnMut(&T, &T) -> Ordering) {
    small(v, cmp);
}

/// The first `n` elements, in any order.
pub fn keep_first<T>(v: &mut Vec<T>, n: usize, mut cmp: impl FnMut(&T, &T) -> Ordering) {
    if v.len() > n {
        #[cfg(not(target_arch = "wasm32"))]
        v.select_nth_unstable_by(n, &mut cmp);
        #[cfg(target_arch = "wasm32")]
        small(v, &mut cmp);
        v.truncate(n);
    }
}

pub fn sort<T: Ord>(v: &mut [T]) {
    sort_by(v, T::cmp);
}

/// `collect` for a map, which would sort the list first, with the standard library's sort.
pub fn map<K: Ord, V>(list: impl Iterator<Item = (K, V)>) -> BTreeMap<K, V> {
    let mut out = BTreeMap::new();
    for (k, v) in list {
        out.insert(k, v);
    }
    out
}

#[cfg(any(test, target_arch = "wasm32"))]
fn small<T>(v: &mut [T], mut cmp: impl FnMut(&T, &T) -> Ordering) {
    let mut from = order(v.len(), &mut |a, b| cmp(&v[a], &v[b]) == Ordering::Greater);
    // each circle of elements that take each other's places
    for start in 0..v.len() {
        let mut at = start;
        loop {
            let next = std::mem::replace(&mut from[at], at);
            if next == start {
                break;
            }
            v.swap(at, next);
            at = next;
        }
    }
}

/// Which element comes first, second, …: a merge sort of runs of 1, 2, 4, … elements.
#[cfg(any(test, target_arch = "wasm32"))]
#[inline(never)]
fn order(n: usize, after: &mut dyn FnMut(usize, usize) -> bool) -> Vec<usize> {
    let mut now: Vec<usize> = (0..n).collect();
    let mut next = Vec::with_capacity(n);
    let mut run = 1;
    while run < n {
        next.clear();
        for pair in now.chunks(2 * run) {
            let (mut a, mut b) = pair.split_at(run.min(pair.len()));
            while let ([x, a_rest @ ..], [y, b_rest @ ..]) = (a, b) {
                if after(*x, *y) {
                    next.push(*y);
                    b = b_rest;
                } else {
                    next.push(*x);
                    a = a_rest;
                }
            }
            next.extend_from_slice(a);
            next.extend_from_slice(b);
        }
        std::mem::swap(&mut now, &mut next);
        run *= 2;
    }
    now
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_is_the_standard_librarys_stable_sort() {
        let mut x = 1u32;
        for n in (0..70).chain([500, 1000]) {
            for keys in [1, 3, 1000] {
                let list: Vec<(u32, u32)> = (0..n)
                    .map(|i| {
                        x = x.wrapping_mul(1664525).wrapping_add(1013904223);
                        ((x >> 8) % keys, i)
                    })
                    .collect();
                let (mut a, mut b) = (list.clone(), list);
                small(&mut a, |a, b| a.0.cmp(&b.0));
                b.sort_by_key(|p| p.0);
                assert_eq!(a, b);
            }
        }
    }
}
