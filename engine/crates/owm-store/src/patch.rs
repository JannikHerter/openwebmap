//! A block told as what differs from the one it replaces: pieces copied from the old block and new bytes.
//!
//! ```text
//! stored            u8 0, then the whole block, deflated
//!                   or u8 1, u32 CRC of the old block's stored bytes, then the patch, deflated
//! patch             varint length of the new block
//!                   varint length of the steps
//!                   per step: varint new bytes, varint copied bytes, signed varint how much further on in the old
//!                   block the copy starts than right after the last copy and as many bytes as were new
//!                   all new bytes; those that no step takes are the block's end
//! ```
//!
//! Deflate alone could use the old block as its dictionary, but sees only 32 KB of it.

use crate::bytes::Reader;
#[cfg(feature = "write")]
use crate::bytes::{put_varint, zigzag};
use crate::pack::MAX_BLOCK;

pub(crate) const WHOLE: u8 = 0;
pub(crate) const PATCHED: u8 = 1;

/// The new block; `None` if the patch isn't one of this old block.
pub(crate) fn apply(old: &[u8], patch: &[u8]) -> Option<Vec<u8>> {
    let mut r = Reader(patch);
    let len = r.count().filter(|l| *l <= MAX_BLOCK)?;
    let steps = r.count()?;
    let mut steps = Reader(r.take(steps)?);
    // grows with what is really there: the length is only a claim
    let mut out = Vec::new();
    let mut at = 0usize;
    while !steps.0.is_empty() {
        let (new, copied, on) = (steps.count()?, steps.count()?, steps.signed()?);
        // before either is added: together at most what is said
        let room = len - out.len();
        if new > room || copied > room - new {
            return None;
        }
        out.extend_from_slice(r.take(new)?);
        at = i64::try_from(at.checked_add(new)?).ok()?.checked_add(on)?.try_into().ok()?;
        out.extend_from_slice(old.get(at..at.checked_add(copied)?)?);
        at += copied;
    }
    if r.0.len() != len - out.len() {
        return None;
    }
    out.extend_from_slice(r.0);
    Some(out)
}

/// Shortest piece that is looked for in all of the old block.
#[cfg(feature = "write")]
const PIECE: usize = 16;
/// Places with the same first bytes that are tried.
#[cfg(feature = "write")]
const TRIES: usize = 16;

#[cfg(feature = "write")]
pub(crate) fn make(old: &[u8], new: &[u8]) -> Vec<u8> {
    const NONE: u32 = u32::MAX;
    let bits = old.len().max(2).ilog2() + 1;
    let name = |b: &[u8]| {
        let v = u128::from_le_bytes(b[..PIECE].try_into().expect("a piece"));
        ((v as u64 ^ (v >> 64) as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) >> (64 - bits)) as usize
    };
    // per name the last place in the old block, per place the one before with the same name
    let mut last = vec![NONE; 1 << bits];
    let mut before = vec![NONE; old.len()];
    for i in 0..(old.len() + 1).saturating_sub(PIECE) {
        let n = name(&old[i..]);
        before[i] = std::mem::replace(&mut last[n], i as u32);
    }
    let same = |i: usize, at: usize| new[i..].iter().zip(&old[at..]).take_while(|(a, b)| a == b).count();
    let (mut steps, mut fresh) = (Vec::new(), Vec::new());
    // `next`: where the old block goes on if nothing was put in or left out
    let (mut i, mut next, mut since) = (0, 0usize, 0);
    while i < new.len() {
        let mut best = (if next < old.len() { same(i, next) } else { 0 }, next);
        if best.0 < 2 * PIECE && new.len() - i >= PIECE {
            let mut at = last[name(&new[i..])];
            for _ in 0..TRIES {
                if at == NONE {
                    break;
                }
                let n = same(i, at as usize);
                // another place costs a few bytes to name
                if n >= PIECE && n > best.0 + 4 {
                    best = (n, at as usize);
                }
                at = before[at as usize];
            }
        }
        let (n, at) = best;
        if n < if at == next { 3 } else { PIECE } {
            fresh.push(new[i]);
            (i, next, since) = (i + 1, next + 1, since + 1);
            continue;
        }
        put_varint(&mut steps, since);
        put_varint(&mut steps, n as u64);
        put_varint(&mut steps, zigzag(at as i64 - next as i64));
        (i, next, since) = (i + n, at + n, 0);
    }
    let mut out = Vec::new();
    put_varint(&mut out, new.len() as u64);
    put_varint(&mut out, steps.len() as u64);
    out.extend(steps);
    out.extend(fresh);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn numbers(n: u32) -> Vec<u8> {
        (0..n).flat_map(|i| i.wrapping_mul(2_654_435_761).to_le_bytes()).collect()
    }

    #[test]
    fn a_patch_gives_the_new_block() {
        // more than deflate's 32 KB, with a piece gone, one put in, two swapped and single bytes changed
        let old = numbers(20_000);
        let mut new =
            [&old[..9_000], &old[9_500..30_000], b"something new", &old[50_000..], &old[30_000..50_000]]
                .concat();
        (0..new.len()).step_by(7_001).for_each(|i| new[i] ^= 1);
        let patch = make(&old, &new);
        assert!(patch.len() < 200, "{} bytes", patch.len());
        assert_eq!(apply(&old, &patch), Some(new));
        let zeros = vec![0; 5_000];
        for (a, b) in [(&old[..], &[][..]), (&[], &old), (b"short", b"shorter"), (&zeros, &zeros[..4_321])] {
            assert_eq!(apply(a, &make(a, b)).as_deref(), Some(b));
        }
    }

    #[test]
    fn what_doesnt_fit_is_no_patch() {
        let old = numbers(300);
        let new = [&old[400..800], b"between", &old[..300]].concat();
        let patch = make(&old, &new);
        assert_eq!(apply(&old, &patch), Some(new.clone()));
        for i in 0..patch.len() {
            assert_ne!(apply(&old, &patch[..i]), Some(new.clone()));
            for bit in 0..8 {
                let mut bad = patch.clone();
                bad[i] ^= 1 << bit;
                // changed new bytes may give another block, never a panic or a longer one than it says
                let said = Reader(&bad).count();
                assert!(apply(&old, &bad).is_none_or(|b| Some(b.len()) == said));
            }
        }
        // copies outside the old block, and more of them than the length allows
        let steps = |len: u64, steps: &[(u64, u64, i64)]| {
            let mut s = Vec::new();
            for (new, copied, on) in steps {
                put_varint(&mut s, *new);
                put_varint(&mut s, *copied);
                put_varint(&mut s, zigzag(*on));
            }
            let mut out = Vec::new();
            put_varint(&mut out, len);
            put_varint(&mut out, s.len() as u64);
            [out, s].concat()
        };
        assert_eq!(apply(b"abc", &steps(3, &[(0, 2, 1), (0, 1, -3)])), Some(b"bca".to_vec()));
        for (len, bad) in [
            (3, [(0, 3, 1)]),
            (3, [(0, 3, -1)]),
            (3, [(0, u64::MAX, 0)]),
            (3, [(u64::MAX, 3, 0)]),
            (3, [(0, 3, i64::MIN)]),
            (3, [(0, 3, i64::MAX)]),
            (2, [(0, 3, 0)]),
            (4, [(0, 3, 0)]),
            (u64::MAX, [(0, 3, 0)]),
        ] {
            assert_eq!(apply(b"abc", &steps(len, &bad)), None, "{len} {bad:?}");
        }
        assert_eq!(apply(b"abc", &steps(6, &[(0, 3, 0), (0, 3, -3), (0, 3, -3)])), None);
    }
}
