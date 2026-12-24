//! Map cells: squares of the web mercator plane, each cut into four. A cell's key is the Morton code of its
//! corner, cut off at its level, with a 1 bit after it. So keys sort by place whatever the size of the cells,
//! and the cells inside another one are a range of keys around its own.

/// 0 is no cell.
pub type Key = u64;

/// Smallest cells: 2 cm.
pub const LEVELS: u32 = 31;

/// Web mercator as two 32-bit numbers, x to the east and y to the south, from 1e-7 degrees. What is nearer to a
/// pole than the plane reaches (85.05 degrees) is at its edge.
///
/// The last bit of `ln` and `sin` can differ between a phone, a browser and a server. So the cell something is
/// in is the one its writer has put it in; a reader who works out the cell of a point close to an edge has to
/// look into the next one too.
pub fn mercator(lon: i32, lat: i32) -> (u32, u32) {
    let x = (f64::from(lon) * 1e-7 + 180.0) / 360.0;
    let s = (f64::from(lat) * 1e-7).to_radians().sin();
    let y = 0.5 - ((1.0 + s) / (1.0 - s)).ln() / (4.0 * std::f64::consts::PI);
    let f = |v: f64| (v * 4294967296.0).clamp(0.0, 4294967295.0) as u32;
    (f(x), f(y))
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
