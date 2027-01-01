//! Traffic reports on the route: where they are, and which are still ahead.

use super::route::point;
use crate::geo::{Line, LngLat, Snap, angle_between, bearing_deg, between};
use crate::wire::Reader;

/// This close to the route a report is on it.
const ON_ROUTE_M: f64 = 40.0;
/// Reports further ahead than this aren't shown yet.
const AHEAD_MAX_M: f64 = 30_000.0;
/// An open bridge is on our road within a few metres; one 15-40 m away may be another road's (the
/// N7 by the Euvelgunnerbrug): it isn't shown or announced as ahead. If it is our road's other
/// carriageway (Leimuiden, 15 m), the check for a way round finds that and says so when it
/// switches; with no way round it goes unannounced (open bridges close for minutes).
const POINT_SHOWN_M: f64 = 12.0;
/// A route on a closed road has the same shape there, from the same road network. Other roads run as
/// near as 4 m to it (a slip road behind its barrier).
const SAME_ROAD_M: f64 = 3.0;
/// On the closed road for this long, or for half of a shorter one: not where two roads fork.
const SHARED_M: f64 = 50.0;
/// How far past the turn into a closed road its direction is looked at again.
const PAST_TURN_M: f64 = 100.0;
/// The route is looked at every so far.
const SHARED_STEP_M: f64 = 5.0;
/// More than `SAME_ROAD_M`, in degrees.
const PAD: f64 = 1e-4;
/// A report this close ahead is announced, once …
const ANNOUNCE_M: f64 = 2_000.0;
/// … not when it is upon us already.
const ANNOUNCE_MIN_M: f64 = 100.0;
/// Two reports that start this close to each other are records of the same closure.
const SAME_CLOSURE_M: f64 = 100.0;

#[derive(Clone)]
pub struct Report {
    /// Its place in the host's list.
    pub index: usize,
    pub id: String,
    /// No car gets through.
    pub blocking: bool,
    /// A closure for the router on the phone too, which goes round the long ones where it can.
    pub closed: bool,
    /// An open bridge and the like: one spot, not a stretch.
    pub is_point: bool,
    is_closure: bool,
    /// Not the whole road, now and for everyone: a closed slip road, a ferry that isn't running, advice.
    in_part: bool,
    /// When it is over, where that is known (ms).
    ends_ms: Option<f64>,
    pub points: Vec<LngLat>,
    /// The road it closes, each directed stretch in the road network's own shape, where the traffic
    /// service says so. `points` is the publisher's line, often as near to an open road beside it.
    pub closed_roads: Vec<Vec<LngLat>>,
    start_m: f64,
    end_m: f64,
    /// Surely on our road.
    pub sure: bool,
}

pub struct Ahead {
    /// In the list of reports.
    pub report: usize,
    pub ahead_m: f64,
}

/// The reports that lie on the route, with where.
pub fn read(request: &mut Reader, line: &Line) -> Option<Vec<Report>> {
    let mut index = 0;
    let all = request.list(|r| {
        let (id, flags, ends_ms) = (r.text()?.to_string(), r.u8()?, r.maybe()?);
        let points = r.list(point)?;
        let closed_roads = r.list(|r| r.list(point))?;
        let [blocking, closed, is_point, is_closure, in_part] = [1, 2, 4, 8, 16].map(|bit| flags & bit != 0);
        index += 1;
        let report = Report {
            index: index - 1,
            id,
            blocking,
            closed,
            is_point,
            is_closure,
            in_part,
            ends_ms,
            points,
            closed_roads,
            start_m: 0.0,
            end_m: 0.0,
            sure: true,
        };
        Some(report.placed(line))
    })?;
    Some(all.into_iter().flatten().collect())
}

impl Report {
    /// On the route: once, or once for each time the route comes over the closed road, where that is
    /// known. The publisher's line may be farther off, or run against the drive.
    fn placed(mut self, line: &Line) -> Vec<Report> {
        if !self.closed_roads.is_empty() {
            self.sure = self.surely_on(line);
            let stretches = closed_stretches(line, &self.closed_roads).into_iter();
            return stretches.map(|(start_m, end_m)| Report { start_m, end_m, ..self.clone() }).collect();
        }
        let Some(start) = self.points.iter().find_map(|&p| line.near(p, ON_ROUTE_M)) else {
            return Vec::new();
        };
        let end = self.points.last().and_then(|&p| line.near(p, ON_ROUTE_M));
        let end_m = end.map_or(start.along_m, |end| end.along_m);
        (self.start_m, self.end_m) = (start.along_m, start.along_m.max(end_m));
        self.sure = self.surely_on(line);
        vec![self]
    }

    fn surely_on(&self, line: &Line) -> bool {
        let near = || self.points.iter().any(|&p| line.near(p, POINT_SHOWN_M).is_some());
        !(self.is_point && self.blocking) || near()
    }

    /// Whether the voice may say that the road is closed: the whole carriageway, now, for everyone, and
    /// the service named the road, so that `placed` has checked that the route drives along it. An open
    /// bridge and the like keep their title.
    pub fn closes_road(&self) -> bool {
        self.blocking && !self.closed_roads.is_empty() && !self.in_part
    }

    /// Whether it lies on a line and holds for its direction. Where the traffic service names the closed
    /// roads, they alone decide: each has a direction, while the publisher's line is drawn from whichever
    /// end and as near to an open road beside it. Without them the line decides: at least two of its
    /// points on the route, in driving order, so a route that joins or leaves the road midway counts too.
    pub fn is_along(&self, line: &Line) -> bool {
        if !self.closed_roads.is_empty() {
            return self.closed_roads.iter().any(|road| !driven_along(line, road).is_empty());
        }
        runs_along(&self.points, line)
    }
}

/// The stretches of the route on the closed roads, each in the road's direction, in order. Closer
/// together than `SHARED_M` they are one.
fn closed_stretches(route: &Line, roads: &[Vec<LngLat>]) -> Vec<(f64, f64)> {
    // (sorted while inserting: the library's sort alone is 3 kB in the browser)
    let mut all: Vec<(f64, f64)> = Vec::new();
    for stretch in roads.iter().flat_map(|road| driven_along(route, road)) {
        all.insert(all.partition_point(|a| a.0 <= stretch.0), stretch);
    }
    let mut out: Vec<(f64, f64)> = Vec::new();
    for (start_m, end_m) in all {
        match out.last_mut() {
            Some(last) if start_m <= last.1 + SHARED_M => last.1 = last.1.max(end_m),
            _ => out.push((start_m, end_m)),
        }
    }
    out
}

fn runs_along(points: &[LngLat], line: &Line) -> bool {
    let near = |p: &LngLat| line.near(*p, ON_ROUTE_M);
    let Some((i, first)) = points.iter().enumerate().find_map(|(i, p)| Some((i, near(p)?))) else {
        return false;
    };
    if points.len() == 1 {
        return true;
    }
    // only the first and last points on the line determine the direction
    let Some(last) = points[i + 1..].iter().rev().find_map(near) else { return false };
    let same_way = |own: f64, at: Snap| {
        angle_between(own, bearing_deg(line.shape[at.index], line.shape[at.index + 1])) < 60.0
    };
    // a closure can begin where the route turns into its road: the direction a little further on counts too
    let past_turn = || {
        let rest = Line::new(points[i..].to_vec());
        let p = (rest.length_m() >= PAST_TURN_M).then(|| rest.point_at(PAST_TURN_M))?;
        let k = rest.stretch_at(PAST_TURN_M);
        Some(same_way(bearing_deg(rest.shape[k], rest.shape[k + 1]), near(&p)?))
    };
    last.along_m > first.along_m
        && (same_way(bearing_deg(points[i], points[i + 1]), first) || past_turn() == Some(true))
}

/// Where the route drives along a closed road, in its direction: from and to, in metres along the route.
/// Follows the route, not the road: a route can use the same road there and back.
fn driven_along(route: &Line, road: &[LngLat]) -> Vec<(f64, f64)> {
    let mut out: Vec<(f64, f64)> = Vec::new();
    if road.len() < 2 {
        return out;
    }
    let road = Line::new(road.to_vec());
    let needed = SHARED_M.min(road.length_m() / 2.0);
    let [mut west, mut south, mut east, mut north] =
        [f64::INFINITY, f64::INFINITY, -f64::INFINITY, -f64::INFINITY];
    for p in &road.shape {
        (west, east) = (west.min(p.lon - PAD), east.max(p.lon + PAD));
        (south, north) = (south.min(p.lat - PAD), north.max(p.lat + PAD));
    }
    // where the route came onto the road, and how far it has driven since
    let mut from: Option<f64> = None;
    let mut driven = 0.0;
    for (i, pair) in route.shape.windows(2).enumerate() {
        let (a, b) = (pair[0], pair[1]);
        if a.lon.max(b.lon) < west
            || a.lon.min(b.lon) > east
            || a.lat.max(b.lat) < south
            || a.lat.min(b.lat) > north
        {
            from = None;
            continue;
        }
        let length = route.metres[i + 1] - route.metres[i];
        let steps = (length / SHARED_STEP_M).ceil().max(1.0) as usize;
        for k in 0..=steps {
            let at = road.near(between(a, b, k as f64 / steps as f64), SAME_ROAD_M).map(|at| at.along_m);
            if k > 0 {
                driven += length / steps as f64;
            }
            // as far along the road as along the route, and onwards
            let along =
                at.zip(from).is_some_and(|(at, from)| (at - from - driven).abs() <= driven * 0.2 + 1.0);
            if !along {
                (from, driven) = (at, 0.0);
            } else if driven > 0.0 && driven >= needed {
                let end_m = route.metres[i] + length * k as f64 / steps as f64;
                let start_m = end_m - driven;
                match out.last_mut() {
                    Some(last) if last.0 >= start_m - 1.0 => last.1 = end_m,
                    _ => out.push((start_m, end_m)),
                }
            }
        }
    }
    out
}

/// The reports that start ahead of the position, nearest first. One that has begun behind it (we
/// are in the jam) counts as 0 m ahead until we have passed its end.
pub fn ahead(reports: &[Report], along_m: f64) -> Vec<Ahead> {
    let mut out: Vec<Ahead> = Vec::new();
    for (report, r) in reports.iter().enumerate() {
        let ahead_m = (r.start_m - along_m).max(0.0);
        if r.end_m >= along_m && ahead_m <= AHEAD_MAX_M {
            out.insert(out.partition_point(|a| a.ahead_m <= ahead_m), Ahead { report, ahead_m });
        }
    }
    out
}

/// Whether the driver knows of closure `a` from `told`. Nobody gets to what lies behind a closed road,
/// so another report there (a second record, the next section) is news only once the first is passed. A
/// lesser closure (a slip road) covers only its own second record.
fn covers((told, told_m): (&Report, f64), (a, ahead_m): (&Report, f64)) -> bool {
    let behind_m = ahead_m - told_m;
    told.is_closure
        && a.is_closure
        && behind_m >= -SAME_CLOSURE_M
        && (told.closes_road() || (!a.closes_road() && behind_m <= SAME_CLOSURE_M))
}

/// The report to announce next, and how far ahead it is: close enough, still in force, and news.
/// `announced`: the ids, to which go its own and those of its other records, which a later answer may
/// have without it.
pub fn announce<'a>(
    reports: &'a [Report],
    along_m: f64,
    now_ms: f64,
    announced: &mut Vec<String>,
) -> Option<(&'a Report, f64)> {
    let mut shown: Vec<(&Report, f64)> =
        ahead(reports, along_m).iter().map(|a| (&reports[a.report], a.ahead_m)).collect();
    shown.retain(|(report, _)| report.sure);
    // (reports are up to two minutes old, or more without a connection)
    let in_force = |r: &Report| r.ends_ms.is_none_or(|ends| ends > now_ms);
    let told = |r: &Report| announced.contains(&r.id);
    let known = |a| shown.iter().any(|&t| in_force(t.0) && told(t.0) && covers(t, a));
    let next = *shown.iter().find(|&&(report, ahead_m)| {
        (ANNOUNCE_MIN_M..=ANNOUNCE_M).contains(&ahead_m)
            && in_force(report)
            && !told(report)
            && !known((report, ahead_m))
    })?;
    announced.push(next.0.id.clone());
    let records = shown.iter().filter(|&&a| covers(next, a) && (a.1 - next.1).abs() <= SAME_CLOSURE_M);
    announced.extend(records.map(|(report, _)| report.id.clone()));
    Some(next)
}
