//! Traffic reports on the route: where they are, and which are still ahead.

use super::route::point;
use crate::geo::{Line, LngLat, angle_between, bearing_deg, between};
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
/// The route is looked at every so far.
const SHARED_STEP_M: f64 = 5.0;
/// More than `SAME_ROAD_M`, in degrees.
const PAD: f64 = 1e-4;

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
    /// Of both directions, though its line is drawn in one.
    pub both: bool,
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
        let (id, flags, points) = (r.text()?.to_string(), r.u8()?, r.list(point)?);
        let closed_roads = r.list(|r| r.list(point))?;
        let [blocking, closed, is_point, both] = [1, 2, 4, 8].map(|bit| flags & bit != 0);
        index += 1;
        let report = Report {
            index: index - 1,
            id,
            blocking,
            closed,
            is_point,
            both,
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
    fn placed(mut self, line: &Line) -> Option<Report> {
        let start = self.points.iter().find_map(|&p| line.near(p, ON_ROUTE_M))?;
        let end = if self.both {
            self.points.iter().rev().find_map(|&p| line.near(p, ON_ROUTE_M))
        } else {
            self.points
                .last()
                .and_then(|&p| line.near(p, ON_ROUTE_M))
                .filter(|end| end.along_m > start.along_m)
        };
        let end_m = end.map_or(start.along_m, |end| end.along_m);
        (self.start_m, self.end_m) = (start.along_m.min(end_m), start.along_m.max(end_m));
        self.sure = !(self.is_point && self.blocking) || start.distance_m <= POINT_SHOWN_M;
        Some(self)
    }

    /// Whether it lies on a line and points in the same direction. A closure the line only partly
    /// uses (it joins or leaves the closed road midway) counts too: at least two of its points on the
    /// line, in driving order. That alone can't tell the closed road from an open one beside it: where
    /// the traffic service names the road, the line has to drive along it.
    pub fn is_along(&self, line: &Line) -> bool {
        let back = || self.points.iter().rev().copied().collect::<Vec<_>>();
        (runs_along(&self.points, line) || self.both && runs_along(&back(), line))
            && (self.closed_roads.is_empty() || self.closed_roads.iter().any(|road| drives_along(line, road)))
    }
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
    let own = bearing_deg(points[i], points[i + 1]);
    let road = bearing_deg(line.shape[first.index], line.shape[first.index + 1]);
    last.along_m > first.along_m && angle_between(own, road) < 60.0
}

/// Whether the route drives along a closed road, in its direction. Follows the route, not the road: a
/// route can use the same road there and back.
fn drives_along(route: &Line, road: &[LngLat]) -> bool {
    if road.len() < 2 {
        return false;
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
                return true;
            }
        }
    }
    false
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
