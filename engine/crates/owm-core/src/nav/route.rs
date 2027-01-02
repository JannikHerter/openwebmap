//! The route being driven, and what a position means on it.

use super::STOP_REACHED_M;
use crate::geo::{Flat, Line, LngLat, SAME_M, Snap, angle_between, bearing_deg, closest, distance_m};
use crate::wire::Reader;

/// The next position may lie this far behind the last one (GPS jitter) …
pub const SNAP_BACK_M: f64 = 100.0;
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
/// The first position may be this far off, also when it promises to be better.
const FIRST_ERROR_M: f64 = 10.0;
/// Within this of a stretch's direction the car drives along it (not across it, out of a car park).
const WITH_DEG: f64 = 45.0;

pub struct Maneuver {
    /// The vertex it is at.
    pub begin: usize,
    /// From here to the next one.
    pub length_m: f64,
    pub time_s: f64,
    /// Arrival at a stop on the way (1: the first).
    pub stop: Option<usize>,
    /// There is something to say well before it.
    pub early: bool,
}

/// A position, and what is known of the car.
pub struct Car {
    pub at: LngLat,
    pub accuracy_m: f64,
    /// The way it moves.
    pub heading: Option<f64>,
    /// Its last known spot along the route.
    pub last_m: f64,
    /// Further from the route it is off it.
    pub max_m: f64,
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
                early: r.u8()? != 0,
            })
        })?;
        (shape.len() >= 2).then(|| Route { line: Line::new(shape), maneuvers, time_s })
    }

    /// Where on the route the car is when nothing is known yet (a drive starts, a new route), and
    /// whether that is sure: if not, ask again with the next position. On a road the route takes
    /// out and back, GPS noise decides which of the two is nearer, and `snap` stays on the one
    /// chosen here. So of the parts of the route that fit about equally well (within the position's
    /// error) it is the first one: a route asked from where the car is begins at the car. Beyond the
    /// route's start (a trip opened again on the way back) it is the first one the car drives along,
    /// and unsure as long as there is none (standing, or still turning into the road).
    ///
    /// After a gap in the positions (`snap`) the same goes for the parts from `from_m` on, before
    /// those behind it.
    pub fn first(
        &self,
        p: LngLat,
        max_m: f64,
        accuracy_m: f64,
        heading: Option<f64>,
        from_m: f64,
    ) -> Option<(Snap, bool)> {
        let nearest = self.line.nearest(p, 0.0, f64::INFINITY)?;
        // off the route (also kilometres, from a cell tower): nothing to choose from
        if nearest.distance_m > max_m {
            return Some((nearest, true));
        }
        let within = (nearest.distance_m + accuracy_m.max(FIRST_ERROR_M)).min(max_m);
        let Line { shape, metres, .. } = &self.line;
        let flat = Flat::around(p);
        // the nearest spot of each part that is so close, up to where the route leaves again
        // (the first of those from `from_m` on, and of those behind it)
        let mut first: [Option<Snap>; 2] = [None; 2];
        let mut driven: [Option<Snap>; 2] = [None; 2];
        let mut parts = 0;
        let mut part: Option<Snap> = None;
        for i in 0..shape.len() - 1 {
            let b = flat.of(shape[i + 1]);
            let (t, at, distance_m) = closest(flat.of(shape[i]), b, 0.0, 1.0);
            if distance_m <= within && part.is_none_or(|s| distance_m < s.distance_m - SAME_M) {
                let along_m = metres[i] + (metres[i + 1] - metres[i]) * t;
                part = Some(Snap { index: i, point: flat.back(at), distance_m, along_m });
            }
            let leaves = b.0 * b.0 + b.1 * b.1 > within * within || i + 2 == shape.len();
            if let Some(s) = part.filter(|_| leaves) {
                let way = bearing_deg(shape[s.index], shape[s.index + 1]);
                let along = heading.is_some_and(|h| angle_between(way, h) <= WITH_DEG);
                let behind = usize::from(s.along_m < from_m);
                driven[behind] = driven[behind].or(along.then_some(s));
                first[behind] = first[behind].or(part);
                parts += 1;
                part = None;
            }
        }
        let (first, driven) = (first[0].or(first[1]).unwrap_or(nearest), driven[0].or(driven[1]));
        if parts < 2 || first.along_m <= max_m {
            return Some((first, true));
        }
        Some((driven.unwrap_or(first), driven.is_some()))
    }

    /// Where a position is on the route, looking only near the last known spot along it, so that a
    /// route that passes near itself (out and back, a loop) doesn't make the position jump to the
    /// other part. Falls back to the whole route when nothing near fits (after a long gap): to the
    /// first part ahead, or the one the car drives along. Says whether it is sure, as `first`: if not,
    /// ask again from the same last spot with the next position.
    ///
    /// `stops`: where along the route the trip's stops are. The direction counts only within a
    /// stop's reach (where the route may turn back, and the stop counts as reached anyway) and as
    /// close to a U-turn of the route itself. Positions are matched only up to where the reach of
    /// the next stop begins that isn't among the `reached` first ones. A car that turns round long
    /// before its stop stays on the way out (and gets a new route to the stop), not on the way back
    /// beyond the stop.
    ///
    /// Nor does it jump from before a stop that isn't reached to the way back beyond it (`comes_back`).
    pub fn snap(&self, car: &Car, stops: &[Option<f64>], reached: usize) -> Option<(Snap, bool)> {
        let last_m = car.last_m;
        let known: Vec<f64> = stops.iter().flatten().copied().collect();
        let behind = stops.iter().take(reached).flatten().count();
        let reached_m = if behind > 0 { known[behind - 1] } else { 0.0 };
        // of two stops close together, the later one whose reach the car is in
        let at = (0..known.len()).rev().find(|&i| {
            let before = if i > 0 { known[i - 1] } else { 0.0 };
            last_m >= known[i] - reach_m(known[i], before, STOP_REACHED_M)
                && last_m <= known[i] + STOP_REACHED_M
        });
        if let Some(i) = at {
            // … and then only up to the next stop ahead: the way back beyond a later stop on the
            // same road is no turn at this one (that stop would be passed unvisited)
            let next = known[(i + 1).max(behind)..].iter().copied().find(|&stop| stop > last_m);
            let until_m = next.map(|next| next - reach_m(next, known[i], STOP_REACHED_M));
            return self.search(car, reached_m, true, until_m.unwrap_or(f64::INFINITY), next);
        }
        // the route itself turns round here: the direction decides too, but no stop is in question
        let turns = self.turns_round_near(last_m);
        let (best, sure) = self.search(car, reached_m, turns, f64::INFINITY, None)?;
        match stops.iter().skip(reached).flatten().find(|&&stop| stop > last_m) {
            Some(&stop) if self.comes_back(last_m, stop, &best, car.heading) => {
                self.search(car, reached_m, turns, last_m.max(stop - STOP_REACHED_M), None)
            }
            _ => Some((best, sure)),
        }
    }

    /// Whether the route makes a U-turn as close to there as a stop would have to be.
    fn turns_round_near(&self, along_m: f64) -> bool {
        let Line { shape, metres, .. } = &self.line;
        let first = self.line.stretch_at(along_m - STOP_REACHED_M) + 1;
        (first..shape.len() - 1).take_while(|&i| metres[i] <= along_m + STOP_REACHED_M).any(|i| {
            let at = shape[i];
            // (a point may be there twice)
            let from = shape[..i].iter().rfind(|&&p| p != at);
            let to = shape[i..].iter().find(|&&p| p != at);
            from.zip(to).is_some_and(|(&from, &to)| {
                angle_between(bearing_deg(from, at), bearing_deg(at, to)) > AGAINST_DEG
            })
        })
    }

    /// Whether the route comes back to the last spot or close to it after the stop. A car there got
    /// there from the last spot, not by way of the stop: it turned back before it, or drives away
    /// from it behind the start of a new route.
    fn comes_back(&self, last_m: f64, stop_m: f64, to: &Snap, heading: Option<f64>) -> bool {
        if to.along_m <= stop_m {
            return false;
        }
        let last = self.line.point_at(last_m);
        let halfway = distance_m(last, self.line.point_at(stop_m)) / 2.0;
        // A loop may come back on another street. A short move even in the right direction
        // can just be a corrected wrong start. Further out, require a heading along that street.
        let away_m = distance_m(last, to.point);
        if away_m < halfway {
            let shape = &self.line.shape;
            let way = bearing_deg(shape[to.index], shape[to.index + 1]);
            if away_m <= SNAP_BACK_M || heading.is_none_or(|h| angle_between(way, h) > WITH_DEG) {
                return true;
            }
        }
        // (also on the other carriageway; and less than to the stop, so that a road straight on past
        // the stop doesn't count)
        let near_m = STOP_REACHED_M.min(halfway);
        let back = self.line.nearest_until(last, stop_m, to.index, near_m);
        back.is_some_and(|back| to.along_m >= back.along_m - near_m)
    }

    /// The best spot around the last one and up to `until_m`, or else on the whole line. Not back
    /// before `reached_m`, a stop the car has reached. `next`: the stop that `until_m` is for.
    fn search(
        &self,
        car: &Car,
        reached_m: f64,
        may_turn: bool,
        until_m: f64,
        next: Option<f64>,
    ) -> Option<(Snap, bool)> {
        let &Car { at: p, last_m, max_m, .. } = car;
        let heading = car.heading.filter(|_| may_turn);
        // a step back costs more only where the route may turn back: elsewhere a car that turns
        // round 45 m short of a stop is behind on the way out, not beyond the stop on the way back
        let back_weight = if may_turn { BACK_WEIGHT } else { ALONG_WEIGHT };

        let flat = Flat::around(p);
        // (the stop may lie a little ahead: reached from 40 m before it)
        let from_m = (last_m - SNAP_BACK_M).max(reached_m.min(last_m));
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
            // along the route in the same metres as the stops and turns: the flat map around the
            // position is only for the nearest point and its distance (on a long route it would put
            // a stop kilometres off)
            let length = metres[i + 1] - along;
            let whole = if length == 0.0 { 1.0 } else { length };
            // only the part of the stretch inside the window along the route
            let low = ((from_m - along) / whole).max(0.0);
            let high = ((to_m - along) / whole).min(1.0);
            // (nor one that only ends where the window begins: the next one begins there, if there is one)
            let only_ends = low >= 1.0 - 1e-9 && length != 0.0 && i + 2 < shape.len();
            if low > high || only_ends {
                continue;
            }
            let (t, at, distance_m) = closest((ax, ay), (bx, by), low, high);
            let along_m = along + length * t;
            let (dx, dy) = (bx - ax, by - ay);
            let against = (dx, dy) != (0.0, 0.0)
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
            return best.map(|best| (best, true));
        }
        // nothing near in the window: the whole line, but near a stop not beyond the next one when
        // the route comes back from it (a car turned round early, after a gap, is off the route then,
        // not past a stop it never got to); nor before a stop it has reached: on a street the route
        // used on the way there, the car is off the route
        let (anywhere, sure) = self.first(p, max_m, car.accuracy_m, car.heading, from_m)?;
        let fits = anywhere.along_m >= reached_m
            && (anywhere.along_m <= until_m
                || next.is_some_and(|stop| !self.comes_back(last_m, stop, &anywhere, car.heading)));
        Some(best.filter(|_| !fits).map_or((anywhere, sure), |best| (best, true)))
    }

    /// Is a car here, with this heading, on the last stretch to the stop (`stop_m` along the route)?
    /// A vague position can have counted it as reached a little early.
    pub fn leads_to(&self, stop_m: f64, p: LngLat, heading: f64, max_m: f64) -> bool {
        let flat = Flat::around(p);
        let Line { shape, metres, .. } = &self.line;
        (self.line.stretch_at(stop_m - SNAP_BACK_M)..shape.len() - 1).take_while(|&i| metres[i] < stop_m).any(
            |i| {
                let (a, b) = (flat.of(shape[i]), flat.of(shape[i + 1]));
                let length = metres[i + 1] - metres[i];
                let high = if length > 0.0 { ((stop_m - metres[i]) / length).min(1.0) } else { 1.0 };
                let along = (b.0 - a.0).atan2(b.1 - a.1).to_degrees();
                a != b && closest(a, b, 0.0, high).2 <= max_m && angle_between(along, heading) < 90.0
            },
        )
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
