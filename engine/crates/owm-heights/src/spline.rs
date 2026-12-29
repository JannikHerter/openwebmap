//! Pixels from samples: a cubic B-spline, as `gdalwarp -r cubicspline` draws Mapterhorn's tiles, in whole numbers.

use crate::place::{FRACTION, Part, Places, SIDE, Shape};

/// Weights are multiples of 1 / 8192.
const BITS: u32 = 13;
/// Between the two directions heights have three bits more.
const MORE: u32 = 3;
/// What `draw` returns: multiples of 1 / 128 m.
pub const METRE: i32 = crate::METRE << MORE;

/// The weights of three of the four samples around a place: the first, the third and the last. The second,
/// right before the place, has the rest up to 1.
fn weights(place: i64) -> [i32; 3] {
    let one = 1u64 << FRACTION;
    let t = place as u64 & (one - 1);
    let u = one - t;
    let cube = |v: u64| v * v * v;
    // of 6 / 2^48
    let far = |v: u64| ((cube(v) / 6 + (1 << (47 - BITS))) >> (48 - BITS)) as i32;
    let near = (4 * cube(one) + 3 * cube(u) - 6 * u * u * one) / 6;
    [far(u), ((near + (1 << (47 - BITS))) >> (48 - BITS)) as i32, far(t)]
}

/// The four heights around a place, weighed: the second and what to add to it, in 1 / 2^`BITS`. (Heights that
/// differ by more than 2 km from one sample to the next, 30 m further, are damaged data: they wrap around.)
#[inline(always)]
fn mix([a, b, c, d]: [i32; 4], [first, third, last]: [i32; 3]) -> i32 {
    (a.wrapping_sub(b).wrapping_mul(first))
        .wrapping_add(c.wrapping_sub(b).wrapping_mul(third))
        .wrapping_add(d.wrapping_sub(b).wrapping_mul(last))
}

/// Draws the pixels of a part into a cell's pixels (`SIDE` a row). `samples` has the part's width and height.
pub fn draw(samples: &[i32], part: &Part, shape: Shape, places: &Places, pixels: &mut [i32]) {
    let width = part.width;
    // the sample before the first pixel's is the part's first
    let from = |place: i64, first: i32| ((place >> FRACTION) as i32 - first - 1).max(0) as usize;
    let columns: Vec<(usize, [i32; 3])> = (shape.x..shape.x + shape.width)
        .map(|x| places.column(x, part.per_degree))
        .map(|place| (from(place, part.first_column), weights(place)))
        .collect();
    let mut line = vec![0i32; width];
    for y in part.pixels.clone() {
        let place = places.row(y);
        let first = from(place, part.first_row);
        let Some(rows) = samples.get(first * width..(first + 4) * width) else { return };
        let (w, (north, rest)) = (weights(place), rows.split_at(width));
        let (middle, rest) = rest.split_at(width);
        let (south, last) = rest.split_at(width);
        for (((o, &a), &b), (&c, &d)) in line.iter_mut().zip(north).zip(middle).zip(south.iter().zip(last)) {
            *o = b.wrapping_shl(MORE).wrapping_add(mix([a, b, c, d], w) >> (BITS - MORE));
        }
        let Some(out) = pixels.get_mut(y * SIDE + shape.x..y * SIDE + shape.x + shape.width) else { return };
        for (o, &(k, w)) in out.iter_mut().zip(&columns) {
            let Some(&four) = line.get(k..).and_then(|l| l.first_chunk()) else { return };
            *o = four[1].wrapping_add(mix(four, w) >> BITS);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weights_are_those_of_a_b_spline() {
        for t in [0u32, 1, 777, 20_000, 32_768, 50_001, 65_535] {
            let f = f64::from(t) / 65536.0;
            let u = 1.0 - f;
            let want = [u * u * u / 6.0, (4.0 - 6.0 * u * u + 3.0 * u * u * u) / 6.0, f * f * f / 6.0];
            for (got, want) in weights(i64::from(t) + (5 << FRACTION)).into_iter().zip(want) {
                assert!((f64::from(got) - want * 8192.0).abs() <= 0.51, "{t}: {got} {want}");
            }
        }
    }

    #[test]
    fn a_plane_stays_a_plane() {
        // a B-spline goes through straight slopes, also over the border at 60 degrees, on both ends of the map
        // and next to its edge in the north
        for (x, y) in [(230, 500), (230, 594), (230, 595), (230, 596), (0, 594), (2047, 1100), (7, 0)] {
            let places = Places::new(x, y);
            let mut pixels = vec![0; SIDE * SIDE];
            let (row, degrees) = (places.row(500) >> 16, places.column(500, 3600) >> 16);
            let (row, degrees) = (row as f64, degrees as f64 / 3600.0);
            let height = |r: f64, d: f64| 40_000.0 + (r - row) * 3.0 - (d - degrees) * 9000.0;
            for part in places.parts(Shape::ALL) {
                let sample = |r: usize, c: usize| {
                    let degrees = (part.first_column + c as i32) as f64 / f64::from(part.per_degree);
                    height((part.first_row + r as i32) as f64, degrees).round() as i32
                };
                let samples: Vec<i32> = (0..part.height)
                    .flat_map(|r| (0..part.width).map(move |c| (r, c)))
                    .map(|(r, c)| sample(r, c))
                    .collect();
                draw(&samples, &part, Shape::ALL, &places, &mut pixels);
            }
            for (i, &p) in pixels.iter().enumerate().step_by(1013) {
                let r = places.row(i / SIDE) as f64 / 65536.0;
                let d = places.column(i % SIDE, 3600) as f64 / 65536.0 / 3600.0;
                let off = f64::from(p) / 8.0 - height(r, d);
                assert!(off.abs() < 1.5, "pixel {i} of {x} {y}: {off} sixteenths");
            }
        }
    }
}
