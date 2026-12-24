//! The route being driven, and what a position means on it.

use super::STOP_REACHED_M;
use crate::geo::{Flat, Line, LngLat, SAME_M, Snap, angle_between};
use crate::wire::Reader;

/// The next position may lie this far behind the last one (GPS jitter) …
const SNAP_BACK_M: f64 = 100.0;
/// … or this far ahead (a gap between fixes at motorway speed).
const SNAP_AHEAD_M: f64 = 2000.0;
/// Metres of distance from the line one metre along the route is worth: prefer the spot the
/// driver is most likely at when two parts of the route are both close.
const ALONG_WEIGHT: f64 = 0.02;
/// … and one metre back along it (GPS jitter only): after turning round at a stop on the same
/// road, the way back ahead is the car's, not the way out behind it at the same distance.
const BACK_WEIGHT: f64 = 0.1;
/// … and a stretch running against the direction the car moves: where the way out and the way
/// back of a stop share one road, the one the car drives along is the car's (also with no fix at
/// the turn itself).
const AGAINST_M: f64 = 30.0;
/// Against: about the opposite way (the way out of a shared road is 180° from the way back; a
/// road just turned into is far less from the direction the car came in, also at a sharp turn).
const AGAINST_DEG: f64 = 150.0;

pub struct Maneuver {
    /// The vertex it is at.
    pub begin: usize,
    /// From here to the next one.
    pub length_m: f64,
    pub time_s: f64,
    /// Arrival at a stop on the way (1: the first).
    pub stop: Option<usize>,
}

pub struct Route {
    pub line: Line,
    pub maneuvers: Vec<Maneuver>,
    pub time_s: f64,
}

/// How far before a stop it counts as reached: never from before the middle between it and the
/// stop before it (stops a few metres apart are reached one after the other).
pub fn reach_m(stop: f64, before: f64, most_m: f64) -> f64 {
    // (not `clamp`: its panic message brings 10 kB of code that writes numbers)
    ((stop - before) / 2.0).max(0.0).min(most_m)
}

pub fn point(request: &mut Reader) -> Option<LngLat> {
    Some(LngLat { lon: request.f64()?, lat: request.f64()? })
}

impl Route {
    /// None for a route without a stretch, or one that points outside itself.
    pub fn read(request: &mut Reader) -> Option<Route> {
        let time_s = request.f64()?;
        let shape: Vec<LngLat> = request.list(point)?;
        let maneuvers = request.list(|r| {
            Some(Maneuver {
                begin: r.count()?,
                stop: Some(r.count()?).filter(|&n| n > 0),
                length_m: r.f64()?,
                time_s: r.f64()?,
            })
        })?;
        (shape.len() >= 2).then(|| Route { line: Line::new(shape), maneuvers, time_s })
    }

    /// Where a position is on the route, looking only near the last known spot along it, so that a
    /// route that passes near itself (out and back, a loop) doesn't make the position jump to the
    /// other part. Falls back to the whole route when nothing near fits (after a long gap).
    ///
    /// `stops`: where along the route the trip's stops are. Only within a stop's reach (where the
    /// route may turn back, and the stop counts as reached anyway) does the direction decide, and
    /// positions are matched only up to where the reach of the next stop begins that isn't among
    /// the `reached` first ones. A car that turns round long before its stop stays on the way out
    /// (and gets a new route to the stop), not on the way back beyond the stop.
    pub fn snap(
        &self,
        p: LngLat,
        last_m: Option<f64>,
        max_m: f64,
        heading: Option<f64>,
        stops: &[Option<f64>],
        reached: usize,
    ) -> Option<Snap> {
        let anywhere = || self.line.nearest(p, 0.0, f64::INFINITY);
        let Some(last_m) = last_m else { return anywhere() };
        let known: Vec<f64> = stops.iter().flatten().copied().collect();
        let behind = stops.iter().take(reached).flatten().count();
        // of two stops close together, the later one whose reach the car is in
        let at = (0..known.len()).rev().find(|&i| {
            let before = if i > 0 { known[i - 1] } else { 0.0 };
            last_m >= known[i] - reach_m(known[i], before, STOP_REACHED_M)
                && last_m <= known[i] + STOP_REACHED_M
        });
        // … and then only up to the next stop ahead: the way back beyond a later stop on the same
        // road is no turn at this one (that stop would be passed unvisited)
        let until_m = at
            .and_then(|i| {
                let next = known[(i + 1).max(behind)..].iter().find(|&&stop| stop > last_m)?;
                Some(next - reach_m(*next, known[i], STOP_REACHED_M))
            })
            .unwrap_or(f64::INFINITY);
        let heading = heading.filter(|_| at.is_some());
        // a step back costs more only there too: elsewhere a car that turns round 45 m short of a
        // stop is behind on the way out, not beyond the stop on the way back
        let back_weight = if at.is_some() { BACK_WEIGHT } else { ALONG_WEIGHT };

        let flat = Flat::around(p);
        let from_m = last_m - SNAP_BACK_M;
        let to_m = (last_m + SNAP_AHEAD_M).min(until_m);
        let Line { shape, metres, .. } = &self.line;
        let mut best: Option<Snap> = None;
        let mut least = f64::INFINITY;
        // (a metre more: a stretch without length divides by 1 below)
        for i in self.line.stretch_at(from_m - 1.0)..shape.len() - 1 {
            let along = metres[i];
            if along > to_m {
                break;
            }
            let (ax, ay) = flat.of(shape[i]);
            let (bx, by) = flat.of(shape[i + 1]);
            // whatever else counts against it, a stretch this far away can't be the best
            let far = least + SAME_M;
            if ax.min(bx) > far || ax.max(bx) < -far || ay.min(by) > far || ay.max(by) < -far {
                continue;
            }
            let (dx, dy) = (bx - ax, by - ay);
            let len2 = dx * dx + dy * dy;
            // along the route in the same metres as the stops and turns: the flat map around the
            // position is only for the nearest point and its distance (on a long route it would put
            // a stop kilometres off)
            let length = metres[i + 1] - along;
            let whole = if length == 0.0 { 1.0 } else { length };
            // only the part of the stretch inside the window along the route
            let low = ((from_m - along) / whole).max(0.0);
            let high = ((to_m - along) / whole).min(1.0);
            if low > high {
                continue;
            }
            let t = if len2 == 0.0 { low } else { (-(ax * dx + ay * dy) / len2).min(high).max(low) };
            let at = (ax + dx * t, ay + dy * t);
            let distance_m = (at.0 * at.0 + at.1 * at.1).sqrt();
            let along_m = along + length * t;
            let against = len2 > 0.0
                && heading.is_some_and(|h| angle_between(dx.atan2(dy).to_degrees(), h) > AGAINST_DEG);
            let ahead = along_m - last_m;
            let score = distance_m
                + if ahead >= 0.0 { ahead * ALONG_WEIGHT } else { -ahead * back_weight }
                + if against { AGAINST_M } else { 0.0 };
            if score < least - SAME_M {
                least = score;
                best = Some(Snap { index: i, point: flat.back(at), distance_m, along_m });
            }
        }
        if best.is_some_and(|b| b.distance_m <= max_m) {
            return best;
        }
        // nothing near in the window: the whole line, but near a stop not beyond the next one's
        // reach (a car turned round early, after a gap, is off the route then, not past a stop it
        // never got to)
        let anywhere = anywhere()?;
        Some(if anywhere.along_m > until_m { best.unwrap_or(anywhere) } else { anywhere })
    }

    /// Where along the route each stop on the way is: the end of each leg but the last, if the
    /// route was asked with these stops, else where they lie on the line, each after the one before
    /// it (a stop visited twice is passed once at each visit).
    pub fn stops(&self, waypoints: &[Option<LngLat>]) -> Vec<Option<f64>> {
        let between = waypoints.get(1..waypoints.len().saturating_sub(1)).unwrap_or(&[]);
        let legs = self.maneuvers.iter().filter(|m| m.stop.is_some()).count();
        let ends: Vec<Option<f64>> = (1..=legs)
            .map(|n| self.maneuvers.iter().find(|m| m.stop == Some(n)))
            .map(|leg| self.line.metres.get(leg?.begin).copied())
            .collect();
        if legs == between.len() && ends.iter().all(|end| end.is_some()) {
            return ends;
        }
        let mut from_m = 0.0;
        between
            .iter()
            .map(|stop| {
                let at = self.line.nearest((*stop)?, from_m, f64::INFINITY);
                let along_m = at.or_else(|| self.line.nearest((*stop)?, 0.0, f64::INFINITY))?.along_m;
                // (a little after: not this visit again)
                from_m = along_m + STOP_REACHED_M;
                Some(along_m)
            })
            .collect()
    }

    /// Time left from Valhalla's time per maneuver (motorway and town stretches differ), not from
    /// the distance: what is left of the current one plus all later ones.
    pub fn time_left_s(&self, next: Option<usize>, to_next_m: f64, left_m: f64) -> f64 {
        let by_distance = self.time_s * (left_m / self.line.length_m().max(1.0));
        let Some(next) = next.filter(|&n| n > 0) else { return by_distance };
        let current = &self.maneuvers[next - 1];
        if current.length_m <= 0.0 {
            return by_distance;
        }
        let later: f64 = self.maneuvers[next..].iter().map(|m| m.time_s).sum();
        current.time_s * (to_next_m / current.length_m).min(1.0) + later
    }
}
