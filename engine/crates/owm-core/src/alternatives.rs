//! Our own extra route alternatives. Valhalla answers a request with `date_time` (live traffic) without
//! alternates below 500 km, and where it computes them, it only finds ways through the spots where
//! its two searches meet and drops one that shares more than 60–75 % of the best (thor/alternates.cc).
//! So a real choice that differs for a few kilometres in the middle of a trip (B 312 over the Honauer
//! Steige or L 387 over the Holzelfinger Steige, Geisingen → Reutlingen) never comes up. The apps ask
//! again with a spot of the best route excluded ([`spots`]), so the router has to leave it there, and
//! keep the answers that are a real choice ([`pick`]): not much slower, another road for long enough,
//! and no silly loop round the spot.
//!
//! Bikes and walking use the same rules on a finer scale: a walk of 3 km has no kilometre of its own to
//! give. The apps ask for their candidates also with the trip weighed another way (main roads or
//! quiet ones, footpaths or streets).

use crate::geo::{Line, LngLat, angle_between, bearing_deg, distance_m};
use crate::wire::{Reader, Writer};

#[cfg(test)]
mod tests;

/// The limits that scale with how far one travels in a mode.
struct Scale {
    /// Road of its own an alternative needs: this share of its length, within these bounds.
    own_share: f64,
    own_min_m: f64,
    own_max_m: f64,
    /// No spot closer than this to the start or destination (nor than a tenth of the route).
    end_m: f64,
    /// A spot keeps this far from where a maneuver begins (a junction: it would close the side roads).
    junction_m: f64,
}

// Valhalla asks for at least 25 %; the Holzelfinger Steige has 19 %. A long trip that differs for
// 10 km is still a choice.
const CAR: Scale =
    Scale { own_share: 0.15, own_min_m: 1_000.0, own_max_m: 10_000.0, end_m: 1_000.0, junction_m: 60.0 };
// 15 % again, but half a kilometre is another way through town on a bike
const BIKE: Scale = Scale { own_min_m: 500.0, end_m: 500.0, junction_m: 30.0, ..CAR };
// a fifth of the walk (one parallel street for a block is no choice), at least 300 m
const WALK: Scale =
    Scale { own_share: 0.2, own_min_m: 300.0, own_max_m: 2_000.0, end_m: 200.0, junction_m: 20.0 };

/// At most this many routes in the list, Valhalla's own and ours (Valhalla: 1 + 2 alternates).
const MAX_ROUTES: usize = 3;
/// Two route shapes this close run on the same road (both come from the same edges).
const SAME_ROAD_M: f64 = 20.0;
/// A stretch of its own shorter than this is no other road (a slip road, a lane drawn apart).
const MIN_RUN_M: f64 = 150.0;
/// A detour may take at most this many times the time of the stretch it replaces (Valhalla: 2).
const MAX_LOCAL_STRETCH: f64 = 2.0;
/// A stretch shorter than MIN_RUN_M may take this much longer still: where two shapes of one road
/// lie apart for a few metres (a junction drawn differently), both times are a few seconds and their
/// ratio is noise. A short exit-and-rejoin takes longer than that.
const SHORT_STRETCH_SLACK_S: f64 = 20.0;
/// Sample spacing (besides the shape's own points): below MIN_RUN_M.
const STEP_M: f64 = 100.0;
/// The points where two routes part and meet again are found to this precision.
const EDGE_M: f64 = 5.0;
/// Stretches apart with less than this of the other route between them are one.
const JOIN_M: f64 = 30.0;
/// A route that starts or ends this far from the router's best goes from or to somewhere else (`CUT_OFF_M`
/// in the apps: a stop missed by this much).
const ELSEWHERE_M: f64 = 500.0;
/// On the same road, two routes run the same way: a road across it, or the same road driven back (a
/// turn round and back), is not shared.
const SAME_WAY_DEG: f64 = 10.0;

struct Maneuver {
    /// Valhalla's number.
    kind: i32,
    begin: usize,
    end: usize,
    time_s: f64,
    highway: bool,
}

/// What the comparison needs of a route.
pub struct Route {
    line: Line,
    /// From the start to each vertex: each maneuver's time spread over its length.
    seconds: Vec<f64>,
    length_m: f64,
    time_s: f64,
    maneuvers: Vec<Maneuver>,
}

impl Route {
    fn new(shape: Vec<LngLat>, length_m: f64, time_s: f64, maneuvers: Vec<Maneuver>) -> Route {
        let line = Line::new(shape);
        let metres = &line.metres;
        let last = metres.len().saturating_sub(1);
        // (vertices no maneuver covers, which shouldn't happen, carry the time on)
        let mut seconds = vec![f64::NAN; metres.len()];
        if let Some(first) = seconds.first_mut() {
            *first = 0.0;
            for m in &maneuvers {
                let begin = m.begin.min(last);
                let end = m.end.min(last);
                let from = if seconds[begin].is_nan() { 0.0 } else { seconds[begin] };
                for i in begin + 1..=end {
                    let length = metres[end] - metres[begin];
                    let f = if length > 0.0 {
                        (metres[i] - metres[begin]) / length
                    } else {
                        (i - begin) as f64 / (end - begin) as f64
                    };
                    seconds[i] = from + m.time_s * f;
                }
            }
            for i in 1..seconds.len() {
                if seconds[i].is_nan() {
                    seconds[i] = seconds[i - 1];
                }
            }
        }
        Route { line, seconds, length_m, time_s, maneuvers }
    }

    /// Seconds from the start to `at` metres along it.
    fn seconds_at(&self, at: f64) -> f64 {
        let metres = &self.line.metres;
        let i = self.line.stretch_at(at);
        let (Some(&from), Some(&to)) = (self.seconds.get(i), self.seconds.get(i + 1)) else {
            return self.seconds.last().copied().unwrap_or(0.0);
        };
        let length = metres[i + 1] - metres[i];
        let f = if length > 0.0 { ((at - metres[i]) / length).max(0.0) } else { 1.0 };
        from + (to - from) * f
    }

    /// The direction `at` metres along it, over 20 m: from where, to where.
    fn way_at(&self, at: f64) -> (LngLat, LngLat) {
        (self.line.point_at(at - 10.0), self.line.point_at(at + 10.0))
    }

    /// Where another route, there on its way, is on this one, in metres along it: close to it and
    /// going the same way (not across it at a bridge or a shallow angle, not back along it).
    fn shared_with(&self, p: LngLat, way: impl FnOnce() -> (LngLat, LngLat)) -> Option<f64> {
        let at = self.line.near(p, SAME_ROAD_M)?.along_m;
        let (a, b) = (way(), self.way_at(at));
        // (on the same road the shapes often have the very same edges)
        (a == b || angle_between(bearing_deg(a.0, a.1), bearing_deg(b.0, b.1)) <= SAME_WAY_DEG).then_some(at)
    }
}

/// Where a route parts from another or is back on it: metres along the one and along the other.
#[derive(Clone, Copy)]
struct Edge {
    at: f64,
    other: f64,
}

/// A stretch where a route leaves another and comes back to it.
struct Detour {
    from: Edge,
    to: Edge,
    /// Seconds the route takes from there to there.
    time_s: f64,
    /// Seconds the other route takes between the same two points.
    replaced_s: f64,
}

impl Detour {
    /// Metres of road the route has of its own here.
    fn own_m(&self) -> f64 {
        self.to.at - self.from.at
    }

    /// More than twice the time of the stretch it replaces. Parting and meeting at the same spot
    /// (nothing replaced) is a loop.
    fn is_silly(&self) -> bool {
        let slack = if self.own_m() < MIN_RUN_M { SHORT_STRETCH_SLACK_S } else { 0.0 };
        self.time_s > MAX_LOCAL_STRETCH * self.replaced_s.max(0.0) + slack
    }
}

/// Where a route runs on roads of its own.
struct Comparison {
    /// Metres of the route that don't run along the other one.
    own_m: f64,
    detours: Vec<Detour>,
    /// The pieces the detours are joined from, with only a few metres of the other route between them.
    parts: Vec<Detour>,
}

/// A point every `STEP_M` along a line, and every vertex and the middle of each stretch (a short
/// stretch apart between two of the regular points has its corners there, and its ramps' direction in
/// their middle), in order.
fn samples(line: &Line) -> Vec<(LngLat, f64)> {
    let mut out = Vec::new();
    let mut step = 0.0;
    for (i, pair) in line.shape.windows(2).enumerate() {
        let (from, to) = (line.metres[i], line.metres[i + 1]);
        let middle = (from + to) / 2.0;
        let mut regular = |until: f64, out: &mut Vec<(LngLat, f64)>| {
            while step < until {
                out.push((line.point_at(step), step));
                step += STEP_M;
            }
        };
        if to > from {
            regular(middle, &mut out);
            out.push((crate::geo::between(pair[0], pair[1], 0.5), middle));
            regular(to, &mut out);
        }
        out.push((pair[1], to));
    }
    out
}

/// Where `route` runs on roads of its own, apart from `other`: each stretch with the time it takes and
/// the time `other` takes between the points where the two part and meet again (found between the
/// samples to a few metres, so neither length nor time takes in shared road).
fn compare(route: &Route, other: &Route) -> Comparison {
    let on_other = |p: LngLat, at: f64| other.shared_with(p, || route.way_at(at));
    let points: Vec<(f64, bool)> =
        samples(&route.line).into_iter().map(|(p, at)| (at, on_other(p, at).is_some())).collect();
    // the last point on the other route between one that is on it and one that is off
    let edge = |mut on: f64, mut off: f64| {
        let mut spot = on_other(route.line.point_at(on), on);
        while (off - on).abs() > EDGE_M {
            let mid = (on + off) / 2.0;
            match on_other(route.line.point_at(mid), mid) {
                Some(hit) => (on, spot) = (mid, Some(hit)),
                None => off = mid,
            }
        }
        Edge { at: on, other: spot.unwrap_or(0.0) }
    };
    let detour = |from: Edge, to: Edge| Detour {
        from,
        to,
        time_s: route.seconds_at(to.at) - route.seconds_at(from.at),
        replaced_s: other.seconds_at(to.other) - other.seconds_at(from.other),
    };
    // both routes start and end at the same place: off at an end is parting from the end
    let start = Edge { at: 0.0, other: 0.0 };
    let end = Edge { at: route.line.length_m(), other: other.line.length_m() };

    let mut stretches: Vec<(Edge, Edge)> = Vec::new();
    let mut parts: Vec<Detour> = Vec::new();
    let mut i = 0;
    while i < points.len() {
        if points[i].1 {
            i += 1;
            continue;
        }
        let back = points[i..].iter().position(|p| p.1).map(|n| i + n);
        let from = if i > 0 { edge(points[i - 1].0, points[i].0) } else { start };
        let to = back.map_or(end, |j| edge(points[j].0, points[j - 1].0));
        match stretches.last_mut() {
            // back on the other one for a few metres only (the tip of a shallow loop, where the
            // direction over 20 m evens out): one stretch. But each piece is checked too: a real rejoin
            // there must not hide a short loop after a good stretch apart in the good one's time
            Some((_, until)) if from.at - until.at < JOIN_M => *until = to,
            _ => stretches.push((from, to)),
        }
        parts.push(detour(from, to));
        i = back.unwrap_or(points.len());
    }
    // every stretch apart counts for the detour check, only longer ones as road of its own
    let mut detours: Vec<Detour> = stretches.into_iter().map(|(from, to)| detour(from, to)).collect();
    let own_m = detours.iter().map(Detour::own_m).filter(|&m| m >= MIN_RUN_M).sum();
    detours.retain(|d| d.own_m() > 0.0);
    parts.retain(|d| d.own_m() > 0.0);
    Comparison { own_m, detours, parts }
}

/// Why a candidate isn't offered.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Rejection {
    Elsewhere,
    Slow,
    Detour,
    Similar,
}

/// Slowest alternative still offered: Valhalla's stretch limit (25 % longer), with a little more on
/// short trips, where 25 % is a minute or two.
fn max_time_s(fastest_s: f64) -> f64 {
    (fastest_s * 1.25).max(fastest_s + 120.0)
}

/// How much road of its own an alternative needs next to each route already listed.
fn min_own_m(length_m: f64, scale: &Scale) -> f64 {
    (length_m * scale.own_share).min(scale.own_max_m).max(scale.own_min_m)
}

/// Why a candidate is no alternative to offer next to the routes already listed (the router's best
/// first): from or to another place (with a spot excluded the router may move an end to another road),
/// much slower than the quickest, a stretch apart from the best that takes more than twice the
/// time of the stretch it replaces (a loop round the excluded spot, leaving the motorway at one exit to
/// rejoin it at the same one), or too little road of its own next to a listed route.
fn rejection(candidate: &Route, listed: &[&Route], scale: &Scale) -> Option<Rejection> {
    let (best, others) = listed.split_first()?;
    let (shape, best_shape) = (&candidate.line.shape, &best.line.shape);
    let ends = [(shape.first(), best_shape.first()), (shape.last(), best_shape.last())];
    if ends.iter().any(|&(a, b)| a.zip(b).is_some_and(|(&a, &b)| distance_m(a, b) >= ELSEWHERE_M)) {
        return Some(Rejection::Elsewhere);
    }
    // the router ranks by cost: another listed route can be quicker than its first
    let quickest_s = listed.iter().fold(f64::INFINITY, |least, r| least.min(r.time_s));
    if candidate.time_s > max_time_s(quickest_s) {
        return Some(Rejection::Slow);
    }
    let compared = compare(candidate, best);
    if compared.detours.iter().chain(&compared.parts).any(Detour::is_silly) {
        return Some(Rejection::Detour);
    }
    let need = min_own_m(candidate.length_m, scale);
    let similar = compared.own_m < need || others.iter().any(|other| compare(candidate, other).own_m < need);
    similar.then_some(Rejection::Similar)
}

/// The candidates to add (their places), in the order of their time, until the list is full.
/// `listed`: the routes the router gave, its best first.
fn pick(listed: &[Route], candidates: &[Route], scale: &Scale) -> Vec<usize> {
    let mut kept: Vec<&Route> = listed.iter().collect();
    let mut left: Vec<usize> = (0..candidates.len()).collect();
    let mut picked = Vec::new();
    while kept.len() < MAX_ROUTES && !left.is_empty() {
        // the quickest that is left, the first of several (a handful: no sorting needed)
        let next = (1..left.len()).fold(0, |least, k| {
            if candidates[left[k]].time_s < candidates[left[least]].time_s { k } else { least }
        });
        let place = left.remove(next);
        if rejection(&candidates[place], &kept, scale).is_none() {
            kept.push(&candidates[place]);
            picked.push(place);
        }
    }
    picked
}

/// Ramps and exits: on motorway-like roads, where a spot would make a silly detour.
fn is_ramp(kind: i32) -> bool {
    matches!(kind, 17..=25 | 37 | 38)
}

/// Entering a roundabout, a ferry: no spot there (it would close the whole roundabout, or the ferry).
/// The maneuver out of one goes on along the road after it: a spot may lie there.
fn has_no_spot(kind: i32) -> bool {
    matches!(kind, 26 | 28)
}

/// Where the spots are looked for (as shares of the route's length).
const TARGETS: [f64; 3] = [0.5, 0.3, 0.7];

/// A place on the route to exclude, and the driving direction there: only our carriageway (on a dual
/// carriageway the other one may be nearer the point).
#[derive(Clone, Copy, Debug, PartialEq)]
struct Spot {
    at: LngLat,
    heading: f64,
}

/// Spots of the best route to exclude, one per request: around the middle, a third and two thirds in. A
/// spot is moved to the nearest stretch that isn't motorway (closing a motorway makes the router leave it
/// at one exit and rejoin it at the next: no alternative) and isn't at a junction (a spot there closes
/// the crossing roads too); a route that is motorway all the way gets spots on it anyway. Spots closer to
/// each other than 15 % of the route are one.
fn spots(route: &Route, scale: &Scale) -> Vec<Spot> {
    let line = &route.line;
    let total = line.length_m();
    // not near the start or destination: there the router has few other ways
    let lowest = (total * 0.1).max(scale.end_m);
    let highest = (total * 0.9).min(total - scale.end_m);
    let metres = |i: usize| line.metres.get(i).copied().unwrap_or(0.0);
    let nearest = |target: f64, motorway: bool| {
        let mut best: Option<f64> = None;
        for m in &route.maneuvers {
            let from = lowest.max(metres(m.begin) + scale.junction_m);
            let to = highest.min(metres(m.end) - scale.junction_m);
            if to <= from || has_no_spot(m.kind) || (m.highway || is_ramp(m.kind)) != motorway {
                continue;
            }
            let at = target.max(from).min(to);
            if best.is_none_or(|b| (at - target).abs() < (b - target).abs()) {
                best = Some(at);
            }
        }
        best
    };
    let mut picked: Vec<f64> = Vec::new();
    for share in TARGETS {
        let target = total * share;
        // an ordinary road within a fifth of the route, else the motorway at the target
        let road = nearest(target, false);
        let at = match road {
            Some(at) if (at - target).abs() <= total * 0.2 => road,
            _ => nearest(target, true).or(road),
        };
        if let Some(at) = at.filter(|at| picked.iter().all(|p| (p - at).abs() >= total * 0.15)) {
            picked.push(at);
        }
    }
    // (six decimals: 10 cm)
    let rounded = |degrees: f64| (degrees * 1e6).round() / 1e6;
    let spot = |at: f64| {
        let i = line.stretch_at(at);
        let LngLat { lon, lat } = line.point_at(at);
        let heading = bearing_deg(line.shape[i], line.shape[i + 1]).round();
        Spot { at: LngLat { lon: rounded(lon), lat: rounded(lat) }, heading }
    };
    picked.into_iter().map(spot).collect()
}

fn read_scale(r: &mut Reader) -> Option<&'static Scale> {
    match r.u8()? {
        0 => Some(&CAR),
        1 => Some(&BIKE),
        2 => Some(&WALK),
        _ => None,
    }
}

fn read_route(r: &mut Reader) -> Option<Route> {
    let shape = r.list(|r| Some(LngLat { lon: r.f64()?, lat: r.f64()? }))?;
    let (length_m, time_s) = (r.f64()?, r.f64()?);
    let maneuvers = r.list(|r| {
        Some(Maneuver {
            kind: r.i32()?,
            begin: r.count()?,
            end: r.count()?,
            time_s: r.f64()?,
            highway: r.u8()? != 0,
        })
    })?;
    Some(Route::new(shape, length_m, time_s, maneuvers))
}

/// Mode, the best route. Gives each spot's place and direction.
pub fn answer_spots(request: &[u8]) -> Option<Vec<u8>> {
    let r = &mut Reader(request);
    let scale = read_scale(r)?;
    let spots = spots(&read_route(r)?, scale);
    let mut w = Writer::default();
    w.count(spots.len());
    for Spot { at, heading } in spots {
        w.f64(at.lon);
        w.f64(at.lat);
        w.f64(heading);
    }
    Some(w.0)
}

/// Mode, the routes listed, the candidates. Gives the places of the candidates to add.
pub fn answer_pick(request: &[u8]) -> Option<Vec<u8>> {
    let r = &mut Reader(request);
    let scale = read_scale(r)?;
    let listed = r.list(read_route)?;
    let candidates = r.list(read_route)?;
    let picked = pick(&listed, &candidates, scale);
    let mut w = Writer::default();
    w.count(picked.len());
    for place in picked {
        w.count(place);
    }
    Some(w.0)
}
