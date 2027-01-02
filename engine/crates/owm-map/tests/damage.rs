//! Bytes that aren't what the encoder wrote give an error or another tile: no panic (in a debug build an overflow is one
//! too), and no memory without end. That real tiles come back is in `tools/map-pack/tests`, compared by another parser.

use owm_map::{Decoder, Tables, checksum, decode, encode, plain};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

const TILES: [&[u8]; 2] =
    [include_bytes!("../testdata/15-16179-12053.mvt"), include_bytes!("../testdata/15-17237-10390.mvt")];

/// Counts what this thread has, and the most it had.
struct Counting;
thread_local!(static MEMORY: Cell<(usize, usize)> = const { Cell::new((0, 0)) });
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let _ = MEMORY.try_with(|m| {
            let now = m.get().0.wrapping_add(l.size());
            m.set((now, m.get().1.max(now)));
        });
        unsafe { System.alloc(l) }
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        let _ = MEMORY.try_with(|m| m.set((m.get().0.wrapping_sub(l.size()), m.get().1)));
        unsafe { System.dealloc(p, l) }
    }
}
#[global_allocator]
static ALLOCATOR: Counting = Counting;

fn most_memory(work: impl FnOnce()) -> usize {
    let before = MEMORY.get().0;
    MEMORY.set((before, before));
    work();
    MEMORY.get().1 - before
}

fn put(out: &mut Vec<u8>, field: u8, bytes: &[u8]) {
    out.push(field << 3 | 2);
    let mut n = bytes.len();
    while n > 127 {
        out.push(n as u8 | 128);
        n >>= 7;
    }
    out.push(n as u8);
    out.extend_from_slice(bytes);
}

/// Places at (0, 0) with a name and a kind, always the same.
fn boring(count: usize) -> Vec<u8> {
    let mut layer = vec![15 << 3, 2];
    put(&mut layer, 1, b"places");
    let mut feature = vec![];
    put(&mut feature, 2, &[0, 0, 1, 1]);
    feature.extend([3 << 3, 1]);
    put(&mut feature, 4, &[9, 0, 0]);
    for _ in 0..count {
        put(&mut layer, 2, &feature);
    }
    for (key, value) in [("kind", &b"\x0a\x04town"[..]), ("name", b"\x0a\x03Ulm")] {
        put(&mut layer, 3, key.as_bytes());
        put(&mut layer, 4, value);
    }
    let mut tile = vec![];
    put(&mut tile, 3, &layer);
    tile
}

/// Not random, but as good for this.
fn noise(seed: u64) -> impl Iterator<Item = u8> {
    let mut x = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    std::iter::repeat_with(move || {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        (x >> 32) as u8
    })
}

#[test]
fn every_flipped_bit_and_every_cut() {
    let (tables, _) = Tables::train(TILES.into_iter());
    let mut d = Decoder::new(&tables);
    for tile in TILES {
        let bytes = encode(&tables, tile).unwrap();
        let good = d.decode(&bytes).unwrap();
        // without the checksum's help: whatever comes out, no panic
        let mut resealed = |bytes: &[u8]| _ = d.decode(&[bytes, &checksum(bytes)].concat());
        let body = &bytes[..bytes.len() - 2];
        (0..body.len()).for_each(|n| resealed(&body[..n]));
        for bit in 0..body.len() * 8 {
            let mut bad = body.to_vec();
            bad[bit / 8] ^= 1 << (bit % 8);
            resealed(&bad);
        }
        for n in 0..bytes.len() {
            assert!(d.decode(&bytes[..n]).is_err());
        }
        let mut longer = bytes.clone();
        longer.push(0);
        assert!(d.decode(&longer).is_err());
        for bit in 0..bytes.len() * 8 {
            let mut bad = bytes.clone();
            bad[bit / 8] ^= 1 << (bit % 8);
            assert!(d.decode(&bad).is_err());
        }
        // damage doesn't stay in the decoder
        assert_eq!(d.decode(&bytes).unwrap(), good);
    }
    for seed in 0..3000 {
        let bytes: Vec<u8> = noise(seed).take(1 + seed as usize % 300).collect();
        let _ = d.decode(&[&bytes[..], &checksum(&bytes)].concat());
    }
}

#[test]
fn a_few_bytes_cant_fill_the_memory() {
    // tables that expect such tiles and nothing else: what repeats costs hardly anything
    let tile = boring(20_000);
    let (tables, _) = Tables::train([&tile[..]].into_iter());
    let bytes = encode(&tables, &boring(1 << 18)).unwrap();
    assert!(bytes.len() < 3000, "{} bytes", bytes.len());
    let mut most = most_memory(|| assert!(decode(&tables, &bytes).is_ok()));
    // the same claims, and then something else
    for seed in 0..40 {
        let mut bad = bytes[..bytes.len() - 2].to_vec();
        bad.iter_mut().zip(noise(seed)).skip(8 + 9 * seed as usize).for_each(|(b, n)| *b ^= n);
        bad.extend(checksum(&bad));
        most = most.max(most_memory(|| _ = decode(&tables, &bad)));
    }
    assert!(most < 128 << 20, "{most} bytes");
}

#[test]
fn what_is_too_large_is_refused() {
    let small = boring(10);
    let (tables, _) = Tables::train([&small[..]].into_iter());
    // the encoder goes through the same limits as the decoder: 2 attributes each
    assert!(encode(&tables, &boring(1 << 18)).is_ok());
    assert_eq!(encode(&tables, &boring((1 << 18) + 1)), Err("too many attributes"));
    assert_eq!(encode(&tables, &boring(1 << 19)), Err("too many points"));
    // keys and values that the tables don't have count together
    let own = |count: u8, key: usize, value: usize| {
        let mut layer = vec![15 << 3, 2];
        put(&mut layer, 1, b"places");
        let mut feature = vec![];
        put(&mut feature, 2, &(0..count).flat_map(|i| [i, i]).collect::<Vec<_>>());
        feature.extend([3 << 3, 1]);
        put(&mut feature, 4, &[9, 0, 0]);
        put(&mut layer, 2, &feature);
        for i in 0..count {
            put(&mut layer, 3, &vec![i + 1; key]);
            put(&mut layer, 4, &vec![i + 1; value]);
        }
        let mut tile = vec![];
        put(&mut tile, 3, &layer);
        tile
    };
    let (key, value) = (30_000, 40_000);
    assert!(decode(&tables, &encode(&tables, &own(29, key, value)).unwrap()).is_ok());
    assert_eq!(encode(&tables, &own(30, key, value)), Err("too much text"));
}

#[test]
fn tables_come_back() {
    let (tables, refused) = Tables::train(TILES.into_iter().chain([&b"no tile"[..]]));
    assert_eq!(refused, 1);
    let bytes = tables.to_bytes();
    let again = Tables::from_bytes(&bytes).unwrap();
    assert!(again.to_bytes() == bytes);
    for tile in TILES {
        let packed = encode(&tables, tile).unwrap();
        assert!(encode(&again, tile).unwrap() == packed);
        assert_eq!(decode(&again, &packed), decode(&tables, &packed));
    }
    // damaged ones are refused, or are tables that read something else
    let packed = encode(&tables, TILES[1]).unwrap();
    let steps = (0..500).chain((500..bytes.len()).step_by(4999));
    for at in steps {
        assert!(Tables::from_bytes(&bytes[..at]).is_err());
        let mut bad = bytes.clone();
        bad[at] ^= 1 << (at % 8);
        if let Ok(bad) = Tables::from_bytes(&bad) {
            let _ = decode(&bad, &packed);
        }
    }
}

#[test]
fn a_plain_tile_is_told_apart() {
    let (tables, _) = Tables::train(TILES.into_iter());
    assert_eq!(decode(&tables, &plain(b"anything")).unwrap(), b"anything");
    assert_eq!(decode(&tables, &encode(&tables, b"").unwrap()).unwrap(), b"");
}
