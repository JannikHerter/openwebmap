//! Whether a route that the router picks now, with the traffic of now, is worth switching to.

use super::reports::Report;
use crate::geo::{Line, LngLat, between, distance_m};

/// Two routes this close run on the same road: their shapes there come from the same edges and lie
/// on each other. A lane behind a barrier 8 m beside the motorway is another road.
const SAME_ROAD_M: f64 = 3.0;
/// "Onwards along the driven route" allows this much the other way (where a shape begins).
const ONWARDS_SLACK_M: f64 = 10.0;
/// A long straight piece of a route is checked every so far, not only at its ends.
const SAME_ROAD_STEP_M: f64 = 20.0;
/// A fresh route passing this close to where the current route meets an open bridge uses it.
const SAME_SPOT_M: f64 = 5.0;

/// Whether a car at `at`, on the route being driven, can still follow a fresh route: it is on it, and
/// for `lead_m` more the fresh route runs along the driven one, onwards from the car. Not enough:
/// being near it. A ramp runs 30 m beside the motorway long after its exit, a way that starts by
/// going back the way the car came lies on the driven route too, and a way whose turn-off is closer
/// than its instruction is told is one the driver has missed already.
pub fn can_still_follow(fresh: &Line, driven: &Line, at: LngLat, lead_m: f64) -> bool {
    let (Some(here), Some(on_driven)) = (fresh.near(at, SAME_ROAD_M), driven.near(at, f64::INFINITY)) else {
        return false;
    };
    // how far along the driven route the shared stretch has got: it may only go on
    let mut reached = on_driven.along_m;
    let until = here.along_m + lead_m;
    for i in here.index..fresh.shape.len() - 1 {
        let (a, b, start) = (fresh.shape[i], fresh.shape[i + 1], fresh.metres[i]);
        let length = fresh.metres[i + 1] - start;
        // Along the piece, not only at its end: two routes that part at a fork and meet again
        // 800 m on may both be one straight piece with nothing in between.
        let steps = (length / SAME_ROAD_STEP_M).ceil().max(1.0) as usize;
        for k in 1..=steps {
            let t = k as f64 / steps as f64;
            let along = start + length * t;
            if along <= here.along_m {
                continue;
            }
            match driven.near(between(a, b, t), SAME_ROAD_M) {
                Some(on) if on.along_m >= reached - ONWARDS_SLACK_M => reached = reached.max(on.along_m),
                _ => return false,
            }
            if along >= until {
                return true;
            }
        }
    }
    // the fresh route ends before that (the destination is near): nothing to miss
    true
}

/// Whether a fresh route gets round the closures ahead on the route being driven. Its timing can't
/// tell (it goes round a closed road), and a short closure on a long trip leaves the way round nearly
/// the same roads. A line closure: it doesn't lie on the fresh route (in its direction). A point
/// closure (an open bridge): the fresh route doesn't pass the spot where the current route comes
/// closest to it. No distance alone tells a bridge's own carriageway (15 m from the report at
/// Leimuiden) from a road beside it (15 m at the Euvelgunnerbrug); the router, which knows which
/// edges are closed, does: beside the bridge it keeps the road.
///
/// `unsure_ok`: whether an uncertain report (an open bridge 12-40 m away, maybe another road's) may
/// make the switch: not when the driver is on an alternative they chose, which a fresh route leaves
/// anyway, as if it went round the bridge.
pub fn avoids(closures: &[Report], fresh: &Line, left: &Line, unsure_ok: bool) -> bool {
    let passes = |c: &&Report| {
        if !c.is_point {
            return c.is_along(fresh);
        }
        let spot = c.points.first().and_then(|&p| left.near(p, f64::INFINITY));
        spot.is_some_and(|spot| fresh.near(spot.point, SAME_SPOT_M).is_some())
    };
    // the closures surely on our road must all be gone round; an uncertain one beside it must not
    // stop that
    let mut sure = closures.iter().filter(|c| c.sure).peekable();
    if sure.peek().is_some() {
        return !sure.any(|c| passes(&c));
    }
    // only uncertain ones: going round one of them is the router saying it was on our road
    unsure_ok && !closures.iter().all(|c| passes(&c))
}

/// Seconds a fresh route saves over the one being driven, if it is another way and saves enough to be
/// worth the surprise. `chosen_gap_s`: how much slower the driver's own choice was than the fastest
/// route when they started (an alternative they picked on purpose isn't replaced by the fastest one at
/// the first check).
pub fn saving_s(left_s: f64, left: &Line, fresh_s: f64, fresh: &Line, chosen_gap_s: f64) -> Option<f64> {
    let saving = left_s - fresh_s;
    let enough = saving >= (left_s * 0.1).max(180.0) + chosen_gap_s;
    // the same roads, only with other times: nothing to switch to
    (enough && share_along(fresh, left) < 0.9).then_some(saving)
}

/// Share (0 to 1) of the fresh route that runs along the other one, looked at every 200 m.
fn share_along(fresh: &Line, other: &Line) -> f64 {
    let (mut near, mut all) = (0.0, 0.0);
    let mut metres = 0.0;
    loop {
        let at = fresh.point_at(metres);
        all += 1.0;
        if other.near(at, 30.0).is_some() {
            near += 1.0;
        }
        if metres >= fresh.length_m() {
            return near / all;
        }
        metres = (metres + 200.0).min(fresh.length_m());
    }
}

/// What is left of a line from a place on it.
pub fn rest(line: &Line, index: usize, from: LngLat) -> Line {
    let mut shape = vec![from];
    shape.extend_from_slice(&line.shape[index + 1..]);
    if distance_m(shape[0], shape[1]) == 0.0 && shape.len() > 2 {
        shape.remove(0);
    }
    Line::new(shape)
}
