//! Sine and cosine of angles on the map: a few turns at most, in radians. The standard library's are
//! also right for 1e300, and in the module for the browser that alone was 8 kB of code. And here the
//! server, a browser and a phone compute exactly the same.

use std::f64::consts::{FRAC_2_PI, FRAC_PI_2, PI};

/// What the number `FRAC_PI_2` lacks of a quarter turn.
const REST: f64 = 6.123233995736766e-17;

/// One term of the series after the other: 1 - z·a·(1 - z·b·(1 - …)).
const SINE: [f64; 8] = terms(2);
const COSINE: [f64; 8] = terms(1);

const fn terms(first: u32) -> [f64; 8] {
    let mut out = [0.0; 8];
    let mut i = 0;
    while i < out.len() {
        let k = first + 2 * i as u32;
        out[i] = 1.0 / (k * (k + 1)) as f64;
        i += 1;
    }
    out
}

/// The sine of `x` and so many quarter turns.
fn wave(x: f64, quarters: i64) -> f64 {
    let n = (x * FRAC_2_PI).round_ties_even();
    // (at most an eighth of a turn is left)
    let r = (x - n * FRAC_PI_2) - n * REST;
    let k = (n as i64).wrapping_add(quarters);
    let series = |terms: &[f64; 8]| terms.iter().rev().fold(1.0, |s, t| 1.0 - r * r * t * s);
    let v = if k & 1 == 0 { r * series(&SINE) } else { series(&COSINE) };
    if k & 2 == 0 { v } else { -v }
}

pub fn sin(x: f64) -> f64 {
    wave(x, 0)
}

pub fn cos(x: f64) -> f64 {
    wave(x, 1)
}

/// How far north a latitude (in radians, not a pole) is on a Mercator map, and back.
pub fn mercator(lat: f64) -> f64 {
    let s = sin(lat);
    ((1.0 + s) / (1.0 - s)).ln() / 2.0
}

pub fn latitude(north: f64) -> f64 {
    north.exp().atan() * 2.0 - PI / 2.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn as_the_standard_library() {
        for i in -72_000..=72_000 {
            let x = (i as f64 / 200.0).to_radians();
            assert!((sin(x) - x.sin()).abs() < 5e-16, "{x}: {} {}", sin(x), x.sin());
            assert!((cos(x) - x.cos()).abs() < 5e-16, "{x}: {} {}", cos(x), x.cos());
            assert_eq!((sin(-x), cos(-x)), (-sin(x), cos(x)));
        }
        for i in -8_505..=8_505 {
            let x = (i as f64 / 100.0).to_radians();
            assert!((mercator(x) - x.tan().asinh()).abs() < 1e-13, "{x}");
            let y = i as f64 / 8_505.0 * PI;
            assert!((latitude(y) - y.sinh().atan()).abs() < 1e-15, "{y}");
        }
        assert_eq!((sin(0.0), cos(0.0), mercator(0.0)), (0.0, 1.0, 0.0));
        // nobody asks, but nothing may stop
        for x in [f64::NAN, f64::INFINITY, 1e300, -1e18] {
            let _ = (sin(x), cos(x));
        }
    }
}
