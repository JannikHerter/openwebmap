//! Geometry on WGS84 coordinates, as `apps/web/src/lib/geo.ts` and `core/geo/Geo.kt` have it:
//! great-circle metres along a line, and a flat projection around a point for what is near it.

use std::f64::consts::PI;

const RAD: f64 = PI / 180.0;
/// Mean Earth radius (IUGG).
const RADIUS_M: f64 = 6_371_008.8;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LngLat {
    pub lon: f64,
    pub lat: f64,
}

pub fn distance_m(a: LngLat, b: LngLat) -> f64 {
    let (d_lat, d_lon) = ((b.lat - a.lat) * RAD, (b.lon - a.lon) * RAD);
    let h =
        (d_lat / 2.0).sin().powi(2) + (a.lat * RAD).cos() * (b.lat * RAD).cos() * (d_lon / 2.0).sin().powi(2);
    2.0 * RADIUS_M * h.sqrt().min(1.0).asin()
}

pub fn bearing_deg(a: LngLat, b: LngLat) -> f64 {
    let d_lon = (b.lon - a.lon) * RAD;
    let (a_lat, b_lat) = (a.lat * RAD, b.lat * RAD);
    let y = d_lon.sin() * b_lat.cos();
    let x = a_lat.cos() * b_lat.sin() - a_lat.sin() * b_lat.cos() * d_lon.cos();
    (y.atan2(x) / RAD + 360.0) % 360.0
}

/// The angle between two bearings, 0 to 180.
pub fn angle_between(a: f64, b: f64) -> f64 {
    let d = (a - b).abs() % 360.0;
    d.min(360.0 - d)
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
        Flat { at, kx: (at.lat * RAD).cos() * ky, ky }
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
        for (i, &p) in shape.iter().enumerate() {
            if i > 0 {
                sum += distance_m(shape[i - 1], p);
            }
            metres.push(sum);
        }
        let boxes = (0..shape.len().saturating_sub(1))
            .step_by(BLOCK)
            .map(|first| {
                let part = &shape[first..shape.len().min(first + BLOCK + 1)];
                part.iter().fold([180.0, 90.0, -180.0, -90.0], |b: [f64; 4], p| {
                    [b[0].min(p.lon), b[1].min(p.lat), b[2].max(p.lon), b[3].max(p.lat)]
                })
            })
            .collect();
        Line { shape, metres, boxes }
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
        let end = (self.shape.len() - 1).min(last.saturating_add(1));
        let flat = Flat::around(p);
        let first = if from_m > 0.0 { self.stretch_at(from_m) } else { 0 };
        let mut best: Option<(usize, f64, f64, (f64, f64))> = None;
        for (block, b) in self.boxes.iter().enumerate().skip(first / BLOCK) {
            // (a little room for rounding at the edge of a box)
            let radius = best.map_or(max_m, |(_, d, ..)| d) + SAME_M;
            let (west, south) = flat.of(LngLat { lon: b[0], lat: b[1] });
            let (east, north) = flat.of(LngLat { lon: b[2], lat: b[3] });
            if west > radius || south > radius || east < -radius || north < -radius {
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
