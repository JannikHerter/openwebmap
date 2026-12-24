//! Traffic reports on the route: where they are, and which are still ahead.

use super::route::point;
use crate::geo::{Line, LngLat, angle_between, bearing_deg};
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
    /// line, in driving order.
    pub fn is_along(&self, line: &Line) -> bool {
        let back = || self.points.iter().rev().copied().collect::<Vec<_>>();
        runs_along(&self.points, line) || self.both && runs_along(&back(), line)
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
