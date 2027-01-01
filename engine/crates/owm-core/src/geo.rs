//! Geometry on WGS84 coordinates, as `apps/web/src/lib/geo.ts` and `core/geo/Geo.kt` have it:
//! great-circle metres along a line, and a flat projection around a point for what is near it.

use std::f64::consts::{FRAC_2_PI, FRAC_PI_2, PI};

const RAD: f64 = PI / 180.0;
/// Mean Earth radius (IUGG).
const RADIUS_M: f64 = 6_371_008.8;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LngLat {
    pub lon: f64,
    pub lat: f64,
}

/// Sine and cosine of an angle of a few turns at most, in radians, right to the last digit or the one
/// before. WASM has neither, and Rust's library brings 9 kB with it to be exact for any angle.
/// (The polynomials are those of fdlibm, for an eighth of a turn to both sides.)
fn sin_cos(angle: f64) -> (f64, f64) {
    let quarters = (angle * FRAC_2_PI + 0.5).floor();
    let x = angle - quarters * FRAC_PI_2 - quarters * 6.123_233_995_736_766e-17;
    let z = x * x;
    let sin = x + x
        * z
        * (-1.666_666_666_666_663_2e-1
            + z * (8.333_333_333_322_49e-3
                + z * (-1.984_126_982_985_795e-4
                    + z * (2.755_731_370_707_006_8e-6
                        + z * (-2.505_076_025_340_686_3e-8 + z * 1.589_690_995_211_55e-10)))));
    let cos = 1.0 - z / 2.0
        + z * z
            * (4.166_666_666_666_66e-2
                + z * (-1.388_888_888_887_411e-3
                    + z * (2.480_158_728_947_673e-5
                        + z * (-2.755_731_435_139_066_3e-7
                            + z * (2.087_572_321_298_175e-9 + z * -1.135_964_755_778_819_5e-11)))));
    match quarters as i32 & 3 {
        0 => (sin, cos),
        1 => (cos, -sin),
        2 => (-sin, -cos),
        _ => (-cos, sin),
    }
}

fn cos(angle: f64) -> f64 {
    sin_cos(angle).1
}

pub fn distance_m(a: LngLat, b: LngLat) -> f64 {
    between_latitudes(a, b, cos(a.lat * RAD) * cos(b.lat * RAD))
}

/// `distance_m`, with the product of the cosines of both latitudes.
fn between_latitudes(a: LngLat, b: LngLat, cosines: f64) -> f64 {
    let up = sin_cos((b.lat - a.lat) * RAD / 2.0).0;
    let along = sin_cos((b.lon - a.lon) * RAD / 2.0).0;
    let h = up * up + cosines * along * along;
    let s = h.sqrt();
    // (up to 12 km the first terms of the arcsine's series are all of it)
    let angle =
        if h < 1e-6 { s * (1.0 + h * (1.0 / 6.0 + h * 0.075)) } else { s.atan2((1.0 - h).max(0.0).sqrt()) };
    2.0 * RADIUS_M * angle
}

pub fn bearing_deg(a: LngLat, b: LngLat) -> f64 {
    let d_lon = (b.lon - a.lon) * RAD;
    let ((a_sin, a_cos), (b_sin, b_cos), (sin, cos)) =
        (sin_cos(a.lat * RAD), sin_cos(b.lat * RAD), sin_cos(d_lon));
    let bearing = (sin * b_cos).atan2(a_cos * b_sin - a_sin * b_cos * cos) / RAD;
    if bearing < 0.0 { bearing + 360.0 } else { bearing }
}

/// The angle between two bearings at most two turns apart, 0 to 180.
pub fn angle_between(a: f64, b: f64) -> f64 {
    let d = (a - b).abs();
    let d = if d >= 360.0 { d - 360.0 } else { d };
    (d - 360.0).abs().min(d)
}

/// Metres east and north of a point, on a flat map around it.
#[derive(Clone, Copy)]
pub struct Flat {
    at: LngLat,
    kx: f64,
    ky: f64,
}

impl Flat {
    pub fn around(at: LngLat) -> Flat {
        let ky = RADIUS_M * RAD;
        Flat { at, kx: cos(at.lat * RAD) * ky, ky }
    }

    pub fn of(&self, p: LngLat) -> (f64, f64) {
        ((p.lon - self.at.lon) * self.kx, (p.lat - self.at.lat) * self.ky)
    }

    pub fn back(&self, (x, y): (f64, f64)) -> LngLat {
        LngLat { lon: self.at.lon + x / self.kx, lat: self.at.lat + y / self.ky }
    }
}

/// The nearest place on a line.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Snap {
    /// The stretch it is on: from this vertex to the next.
    pub index: usize,
    pub point: LngLat,
    pub distance_m: f64,
    /// From the start of the line.
    pub along_m: f64,
}

/// A line with its metres, and a box around every few stretches to skip those far away.
pub struct Line {
    pub shape: Vec<LngLat>,
    /// Metres from the start to each vertex.
    pub metres: Vec<f64>,
    /// west, south, east, north of `BLOCK` stretches each
    boxes: Vec<[f64; 4]>,
    /// The same of `BLOCK` boxes each: a trip across Europe has 2,000 of them.
    areas: Vec<[f64; 4]>,
}

const BLOCK: usize = 32;

/// Two places are equally near when less than this many metres apart in distance: the way out and
/// the way back on one road, or two stretches at the vertex between them. The first one counts;
/// without this, the last digit of the rounding would choose.
pub const SAME_M: f64 = 1e-6;

impl Line {
    pub fn new(shape: Vec<LngLat>) -> Line {
        let mut metres = Vec::with_capacity(shape.len());
        let mut sum = 0.0;
        // (each latitude's cosine serves the stretch before and the one after)
        let mut before: Option<(LngLat, f64)> = None;
        for &p in &shape {
            let cosine = cos(p.lat * RAD);
            if let Some((last, last_cosine)) = before {
                sum += between_latitudes(last, p, last_cosine * cosine);
            }
            before = Some((p, cosine));
            metres.push(sum);
        }
        let nothing = [180.0, 90.0, -180.0, -90.0];
        let both =
            |a: [f64; 4], b: &[f64; 4]| [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])];
        let boxes: Vec<[f64; 4]> = (0..shape.len().saturating_sub(1))
            .step_by(BLOCK)
            .map(|first| {
                let part = &shape[first..shape.len().min(first + BLOCK + 1)];
                part.iter().fold(nothing, |b, p| both(b, &[p.lon, p.lat, p.lon, p.lat]))
            })
            .collect();
        let areas = boxes.chunks(BLOCK).map(|part| part.iter().fold(nothing, both)).collect();
        Line { shape, metres, boxes, areas }
    }

    pub fn length_m(&self) -> f64 {
        self.metres.last().copied().unwrap_or(0.0)
    }

    /// The first stretch that ends at `metres` or later; the last vertex past the end.
    pub fn stretch_at(&self, metres: f64) -> usize {
        self.metres.get(1..).unwrap_or(&[]).partition_point(|&m| m < metres)
    }

    pub fn point_at(&self, metres: f64) -> LngLat {
        let i = self.stretch_at(metres);
        let (Some(&a), Some(&b)) = (self.shape.get(i), self.shape.get(i + 1)) else {
            return self.shape.last().copied().unwrap_or_default();
        };
        let length = self.metres[i + 1] - self.metres[i];
        let f = if length == 0.0 { 0.0 } else { ((metres - self.metres[i]) / length).max(0.0) };
        between(a, b, f)
    }

    /// The nearest place at most `max_m` away. The first of several at the same distance.
    pub fn near(&self, p: LngLat, max_m: f64) -> Option<Snap> {
        self.nearest(p, 0.0, max_m)
    }

    /// The nearest place on the line from `from_m` on.
    pub fn nearest(&self, p: LngLat, from_m: f64, max_m: f64) -> Option<Snap> {
        self.nearest_until(p, from_m, usize::MAX, max_m)
    }

    /// … up to the end of the stretch `last`.
    pub fn nearest_until(&self, p: LngLat, from_m: f64, last: usize, max_m: f64) -> Option<Snap> {
        let end = self.shape.len().saturating_sub(1).min(last.saturating_add(1));
        let flat = Flat::around(p);
        let first = if from_m > 0.0 { self.stretch_at(from_m) } else { 0 };
        let mut best: Option<(usize, f64, f64, (f64, f64))> = None;
        let far = |b: &[f64; 4], radius: f64| {
            let (west, south) = flat.of(LngLat { lon: b[0], lat: b[1] });
            let (east, north) = flat.of(LngLat { lon: b[2], lat: b[3] });
            west > radius || south > radius || east < -radius || north < -radius
        };
        let mut next = first / BLOCK;
        while let Some(b) = self.boxes.get(next) {
            let block = next;
            // (a little room for rounding at the edge of a box)
            let radius = best.map_or(max_m, |(_, d, ..)| d) + SAME_M;
            if block.is_multiple_of(BLOCK) && far(&self.areas[block / BLOCK], radius) {
                next += BLOCK;
                continue;
            }
            next += 1;
            if far(b, radius) {
                continue;
            }
            for i in first.max(block * BLOCK)..((block + 1) * BLOCK).min(end) {
                let (ax, ay) = flat.of(self.shape[i]);
                let (bx, by) = flat.of(self.shape[i + 1]);
                let length = self.metres[i + 1] - self.metres[i];
                let lowest = if length > 0.0 { ((from_m - self.metres[i]) / length).max(0.0) } else { 0.0 };
                let (t, at, d) = closest((ax, ay), (bx, by), lowest, 1.0);
                if d <= max_m && best.is_none_or(|(_, least, ..)| d < least - SAME_M) {
                    best = Some((i, d, t, at));
                }
            }
        }
        best.map(|(index, distance_m, t, at)| Snap {
            index,
            point: flat.back(at),
            distance_m,
            along_m: self.metres[index] + (self.metres[index + 1] - self.metres[index]) * t,
        })
    }
}

/// The spot of a stretch nearest to the middle of the flat map, from `low` to `high` of its
/// length: how far along the stretch, where, and how many metres away.
pub fn closest(a: (f64, f64), b: (f64, f64), low: f64, high: f64) -> (f64, (f64, f64), f64) {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let len2 = dx * dx + dy * dy;
    let t = if len2 == 0.0 { low } else { (-(a.0 * dx + a.1 * dy) / len2).min(high).max(low) };
    let at = (a.0 + dx * t, a.1 + dy * t);
    (t, at, (at.0 * at.0 + at.1 * at.1).sqrt())
}

/// `f` of the way from `a` to `b`.
pub fn between(a: LngLat, b: LngLat, f: f64) -> LngLat {
    LngLat { lon: a.lon + (b.lon - a.lon) * f, lat: a.lat + (b.lat - a.lat) * f }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sine_and_cosine_are_those_of_the_library() {
        for i in -40_000..=40_000 {
            let angle = f64::from(i) * 1.234_567e-4 * PI;
            let (sin, cos) = sin_cos(angle);
            assert!((sin - angle.sin()).abs() < 3e-16 && (cos - angle.cos()).abs() < 3e-16, "{angle}");
        }
    }

    #[test]
    fn distances_and_bearings() {
        let at = |lon, lat| LngLat { lon, lat };
        let (berlin, paris) = (at(13.4, 52.52), at(2.35, 48.86));
        assert!((distance_m(berlin, paris) - 877_464.0).abs() < 1_000.0);
        assert_eq!(distance_m(paris, paris), 0.0);
        // from a metre to 250 km, on both sides of where the short way of working it out ends
        for i in 0..500 {
            let (b, h_sin) = (at(9.0, 48.0 + 1e-5 * 1.025_f64.powi(i)), 1e-5 * 1.025_f64.powi(i) * RAD / 2.0);
            let exact = 2.0 * RADIUS_M * h_sin.sin().asin();
            assert!((distance_m(at(9.0, 48.0), b) - exact).abs() < 1e-8, "{exact}");
        }
        // a few centimetres, and half round the earth
        assert!((distance_m(at(9.0, 48.0), at(9.0, 48.000_000_5)) - 0.055_597_5).abs() < 1e-6);
        assert!((distance_m(at(0.0, 0.0), at(180.0, 0.0)) - PI * RADIUS_M).abs() < 1e-3);
        let here = at(9.0, 0.0);
        let round = [at(9.0, 1.0), at(10.0, 0.0), at(9.0, -1.0), at(8.0, 0.0)];
        for (to, bearing) in round.into_iter().zip([0.0, 90.0, 180.0, 270.0]) {
            assert!((bearing_deg(here, to) - bearing).abs() < 1e-9);
        }
    }

    #[test]
    fn a_line_is_as_long_as_its_stretches() {
        let shape: Vec<_> =
            (0..5).map(f64::from).map(|i| LngLat { lon: 9.0 + i, lat: 40.0 + 5.0 * i }).collect();
        for n in 0..=shape.len() {
            let line = Line::new(shape[..n].to_vec());
            let mut sum = 0.0;
            for i in 0..n {
                if i > 0 {
                    sum += distance_m(shape[i - 1], shape[i]);
                }
                assert_eq!(line.metres[i], sum);
            }
        }
    }

    #[test]
    fn angles_between_bearings() {
        let pairs = [(10.0, 350.0, 20.0), (0.0, 360.0, 0.0), (90.0, 270.0, 180.0), (-90.0, 359.0, 89.0)];
        for (a, b, angle) in pairs {
            assert!((angle_between(a, b) - angle).abs() < 1e-9 && (angle_between(b, a) - angle).abs() < 1e-9);
        }
        assert!(angle_between(f64::NAN, 5.0).is_nan());
    }

    #[test]
    fn a_line_is_near_up_to_the_limit() {
        let here = LngLat { lon: 9.0, lat: 48.0 };
        let (north, east) = (1.0 / (RADIUS_M * RAD), 1.0 / (RADIUS_M * RAD * (48.0 * RAD).cos()));
        // along the parallel and the point north of it, along the meridian and the point east of it
        for (along, across) in [((east, 0.0), (0.0, north)), ((0.0, north), (east, 0.0))] {
            let by = |a: f64, b: f64| LngLat {
                lon: here.lon + along.0 * a + across.0 * b,
                lat: here.lat + along.1 * a + across.1 * b,
            };
            // (with a corner: its box holds both points, so that the limit has to decide)
            let line = Line::new(vec![by(-500.0, 0.0), by(500.0, 0.0), by(500.0, 500.0)]);
            let near = |away: f64| line.nearest_until(by(0.0, away), 0.0, usize::MAX, 20.0);
            assert!(near(19.99).is_some_and(|snap| (snap.distance_m - 19.99).abs() < 0.005));
            assert!(near(20.01).is_none());
        }
    }
}
