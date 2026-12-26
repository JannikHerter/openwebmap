//! Tiles as they are handed out: 512 x 512 heights, their steps, and the zooms made from a finer one.

use crate::place::Shape;
use crate::plane::SMALL as BLOCK;
use crate::{METRE, MOST};

/// Pixels on a side.
pub const SIZE: usize = 512;

/// Rounds the way today's terrain archive does (apps/tiles/src/terrain.rs, docs/data-sources/terrain.md), so
/// that a tile is small as an image and contour lines stay where they are.
///
/// `heights` are multiples of half a metre. In blocks where a quarter of the pixels rise by less than 4 %, the
/// heights next to a multiple of 5 m stay and those between get steps of a metre; elsewhere a metre and the
/// half metre below it get the height between them.
pub(crate) fn coarsen(heights: &[i32]) -> Vec<i32> {
    let mut out = vec![0; heights.len()];
    for (k, flat) in flat_blocks(heights).into_iter().enumerate() {
        for (y, x) in pixels(k) {
            let h = heights[y * SIZE + x];
            out[y * SIZE + x] = if flat { flat_step(h) } else { slope_step(h) };
        }
    }
    out
}

/// Row and column of each pixel of a block.
pub(crate) fn pixels(block: usize) -> impl Iterator<Item = (usize, usize)> {
    let (top, left) = (block / (SIZE / BLOCK) * BLOCK, block % (SIZE / BLOCK) * BLOCK);
    (top..top + BLOCK).flat_map(move |y| (left..left + BLOCK).map(move |x| (y, x)))
}

/// Which blocks of 16 x 16 pixels are flat.
pub(crate) fn flat_blocks(heights: &[i32]) -> Vec<bool> {
    let at = |y: usize, x: usize| i64::from(heights[y * SIZE + x]);
    let level = |(y, x): (usize, usize)| {
        let dx = at(y, (x + 1).min(SIZE - 1)) - at(y, x.saturating_sub(1));
        let dy = at((y + 1).min(SIZE - 1), x) - at(y.saturating_sub(1), x);
        dx * dx + dy * dy < i64::from(METRE * METRE)
    };
    (0..(SIZE / BLOCK).pow(2)).map(|k| pixels(k).filter(|&p| level(p)).count() * 4 >= BLOCK * BLOCK).collect()
}

/// 0, 0.5, 1.5, 2.5, 3.5 and 4.5 m above a multiple of 5 m.
pub(crate) fn flat_step(h: i32) -> i32 {
    const HALF: i32 = METRE / 2;
    const STEPS: [i32; 10] = [0, 1, 3, 3, 5, 5, 5, 7, 7, 9];
    let above = h.rem_euclid(5 * METRE);
    h - above + STEPS[(above / HALF) as usize] * HALF
}

/// A quarter metre below a whole metre: the nearest, and for a whole metre or the half below it the one between.
pub(crate) fn slope_step(h: i32) -> i32 {
    const QUARTER: i32 = METRE / 4;
    (h + QUARTER + METRE / 2).div_euclid(METRE) * METRE - QUARTER
}

/// The next zoom from four tiles: each pixel the mean of 2 x 2, in whole metres, halves to the even one, as
/// Mapterhorn makes all zooms from 11 up. `at` reads column and row of the four tiles as one of 1024 x 1024.
pub fn halve(at: impl Fn(usize, usize) -> i32) -> Vec<i32> {
    let mut out = Vec::with_capacity(SIZE * SIZE);
    for y in (0..2 * SIZE).step_by(2) {
        for x in (0..2 * SIZE).step_by(2) {
            out.push(even_metre(at(x, y) + at(x + 1, y) + at(x, y + 1) + at(x + 1, y + 1)));
        }
    }
    out
}

/// [`halve`] for four tiles of which only a part is there. The others are the sea.
pub fn halve_part(shape: Shape, heights: &[i32]) -> Vec<i32> {
    halve(|x, y| match (x.checked_sub(shape.x), y.checked_sub(shape.y)) {
        (Some(x), Some(y)) if x < shape.width && y < shape.height => heights[y * shape.width + x],
        _ => 0,
    })
}

/// A quarter of a sum of four heights, in whole metres.
fn even_metre(sum: i32) -> i32 {
    const FOUR: i32 = 4 * METRE;
    let (down, rest) = (sum.div_euclid(FOUR), sum.rem_euclid(FOUR));
    let up = rest > FOUR / 2 || rest == FOUR / 2 && down % 2 != 0;
    (down + i32::from(up)) * METRE
}

/// The colours of a tile in the Terrarium encoding: red, green and blue are 256 m, 1 m and 1 / 256 m from
/// -32768 m up.
pub fn terrarium(heights: &[i32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(heights.len() * 3);
    for h in heights {
        let v = (h.clamp(&-MOST, &MOST) + 32768 * METRE) * (256 / METRE);
        out.extend([(v >> 16) as u8, (v >> 8) as u8, v as u8]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    // (That these are the steps of apps/tiles is tested in tools/height-pack, against its code.)

    #[test]
    fn halves_go_to_the_even_metre() {
        assert_eq!([96, 32, 33, 0, -32, -96].map(even_metre), [32, 0, 16, 0, 0, -32]);
        let out = halve(|x, y| (x / 2 + y / 2) as i32 * METRE);
        assert_eq!((out[0], out[SIZE + 5]), (0, 6 * METRE));
        // only the south-east is there
        let corner = Shape { x: SIZE, y: SIZE, width: SIZE, height: SIZE };
        let out = halve_part(corner, &vec![3 * METRE; SIZE * SIZE]);
        assert_eq!((out[0], out[SIZE * SIZE - 1], out[SIZE / 2]), (0, 3 * METRE, 0));
    }

    #[test]
    fn colours() {
        assert_eq!(terrarium(&[0, 5 * 16 + 8, -16]), [128, 0, 0, 128, 5, 128, 127, 255, 0]);
        assert_eq!(terrarium(&[i32::MIN, i32::MAX]), [0, 1, 0, 255, 255, 0]);
    }
}
