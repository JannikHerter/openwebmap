//! Map cells: squares of the web mercator plane, each cut into four. A cell's key is the Morton code of its
//! corner, cut off at its level, with a 1 bit after it. So keys sort by place whatever the size of the cells,
//! and the cells inside another one are a range of keys around its own.

/// 0 is no cell.
pub type Key = u64;

/// Smallest cells: 2 cm.
pub const LEVELS: u32 = 31;

/// The latitude at which the plane ends, as high as it is wide.
const EDGE: i32 = 850_511_287;

/// Web mercator as two 32-bit numbers, x to the east and y to the south, from 1e-7 degrees. What is nearer to a
/// pole than the plane reaches (85.05 degrees) is at its edge.
///
/// Only with the operations that every processor rounds alike, and not `sin` and `ln`: a phone, a browser and a
/// server have to find a point in the same cell.
pub fn mercator(lon: i32, lat: i32) -> (u32, u32) {
    let x = (f64::from(lon) + 1.8e9) / 3.6e9;
    let y = 0.5 - stretched(f64::from(lat.clamp(-EDGE, EDGE)) * 1e-7) / std::f64::consts::TAU;
    let f = |v: f64| (v * 4_294_967_296.0).clamp(0.0, 4_294_967_295.0) as u32;
    (f(x), f(y))
}

/// atanh(sin(latitude)), which is 2 atanh(tan(latitude / 2)).
fn stretched(degrees: f64) -> f64 {
    let half = degrees * (std::f64::consts::PI / 360.0);
    // |half| < 0.75
    let (mut sin, mut cos, mut term) = (0.0, 0.0, 1.0);
    for n in 0..20 {
        let signed = if n % 4 < 2 { term } else { -term };
        *(if n % 2 == 0 { &mut cos } else { &mut sin }) += signed;
        term *= half / f64::from(n + 1);
    }
    // atanh(t) is 2 atanh(t / (1 + sqrt(1 - t²))): from 0.92 down to 0.2, where the series is short
    let mut t: f64 = sin / cos;
    for _ in 0..3 {
        t /= 1.0 + (1.0 - t * t).sqrt();
    }
    let (mut sum, mut power) = (0.0, t);
    for n in 0..13 {
        sum += power / f64::from(2 * n + 1);
        power *= t * t;
    }
    16.0 * sum
}

pub fn morton(x: u32, y: u32) -> u64 {
    let spread = |v: u32| {
        let mut v = u64::from(v);
        v = (v | v << 16) & 0x0000_ffff_0000_ffff;
        v = (v | v << 8) & 0x00ff_00ff_00ff_00ff;
        v = (v | v << 4) & 0x0f0f_0f0f_0f0f_0f0f;
        v = (v | v << 2) & 0x3333_3333_3333_3333;
        (v | v << 1) & 0x5555_5555_5555_5555
    };
    spread(x) | spread(y) << 1
}

fn squeeze(v: u64) -> u32 {
    let mut v = v & 0x5555_5555_5555_5555;
    v = (v | v >> 1) & 0x3333_3333_3333_3333;
    v = (v | v >> 2) & 0x0f0f_0f0f_0f0f_0f0f;
    v = (v | v >> 4) & 0x00ff_00ff_00ff_00ff;
    v = (v | v >> 8) & 0x0000_ffff_0000_ffff;
    (v | v >> 16) as u32
}

/// The cell of a level around a point, given by its Morton code.
pub fn around(code: u64, level: u32) -> Key {
    let end = 1 << (63 - 2 * level);
    code & !(end - 1) & !end | end
}

/// For a key other than 0.
pub fn level(key: Key) -> u32 {
    (63 - key.trailing_zeros().min(63)) / 2
}

/// Column, row and level.
pub fn place(key: Key) -> (u32, u32, u32) {
    let level = level(key);
    let at = |v: u64| if level == 0 { 0 } else { squeeze(v) >> (32 - level) };
    (at(key & !(key & key.wrapping_neg())), at((key & !(key & key.wrapping_neg())) >> 1), level)
}

pub fn from_place(x: u32, y: u32, level: u32) -> Option<Key> {
    let inside = level <= LEVELS && u64::from(x.max(y)) < 1 << level;
    let up = |v: u32| if level == 0 { 0 } else { v << (32 - level) };
    inside.then(|| around(morton(up(x), up(y)), level))
}

/// The keys of all cells inside a cell, itself included.
pub fn inside(key: Key) -> std::ops::RangeInclusive<Key> {
    let below = (key & key.wrapping_neg()) - 1;
    key - below..=key + below
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_plane_is_web_mercator() {
        for k in -170..=170 {
            let lat = k * 5_000_000 + k * 1_237;
            let s = (f64::from(lat) * 1e-7).to_radians().sin();
            let y = 0.5 - ((1.0 + s) / (1.0 - s)).ln() / (4.0 * std::f64::consts::PI);
            let off = (y * 4_294_967_296.0).clamp(0.0, 4_294_967_295.0) - f64::from(mercator(0, lat).1);
            assert!((-0.01..1.01).contains(&off), "{lat}: {off}");
        }
        assert_eq!(mercator(-1_800_000_000, 900_000_000).0, 0);
        assert!(mercator(0, 900_000_000).1 < 16 && mercator(0, -900_000_000).1 > u32::MAX - 16);
        // these bits are in every pack: a change here moves junctions into other cells
        assert_eq!(mercator(61_296_000, 496_116_000), (2_220_612_624, 1_463_795_708));
    }

    #[test]
    fn keys_and_places() {
        for level in [0, 1, 7, 16, 31] {
            let most = ((1u64 << level) - 1) as u32;
            for (x, y) in [(0, 0), (most, 0), (0, most), (most / 3, most / 2), (most, most)] {
                let key = from_place(x, y, level).unwrap();
                assert_eq!(place(key), (x, y, level));
            }
            assert_eq!(from_place(most.wrapping_add(1).max(1), 0, level), None);
        }
        assert_eq!(from_place(0, 0, 32), None);
    }

    #[test]
    fn smaller_cells_are_inside() {
        let code = morton(3_000_000_000, 1_234_567_890);
        for level in 1..=LEVELS {
            let (small, large) = (around(code, level), around(code, level - 1));
            assert!(inside(large).contains(&small));
            let (x, y, _) = place(small);
            let next = from_place(x ^ 1, y, level).unwrap();
            assert!(inside(large).contains(&next) && !inside(small).contains(&next));
        }
    }
}
