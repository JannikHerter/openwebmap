//! A trip being driven: keeps its route and what happened so far between two positions.

use super::doubt::{Signal, surely_reached, visitable};
use super::other::{avoids, can_still_follow, rest, saving_s};
use super::reports::{self, Report};
use super::route::{Car, Route, SNAP_BACK_M, point, reach_m};
use super::{OFF_ROUTE_M, STOP_REACHED_M};
use crate::geo::{Line, LngLat, Snap, angle_between, bearing_deg, distance_m};
use crate::wire::{Reader, Writer};

#[cfg(test)]
mod tests;

/// Moved this far, the direction from where the car was says where it is going (not GPS jitter).
const MOVED_M: f64 = 10.0;
/// … and up to this far: beyond it, from before a gap in the positions (a tunnel), it says little.
const JUMP_M: f64 = 100.0;
/// A direction of travel is one from this speed on (below it a phone's compass says little).
const HEADING_MIN_MPS: f64 = 3.0;
/// Where the device doesn't tell the speed.
const USUAL_MPS: f64 = 13.0;

/// Within this straight-line distance of the next stop it counts as reached: a car park's or a
/// driveway's entrance often lies short of where the router put the stop on the road …
const STOP_NEAR_M: f64 = 40.0;
/// … on the route only this far before it along the route: not from a road the route takes earlier
/// past it (the other carriageway, before the turning loop back to it).
const STOP_APPROACH_M: f64 = 150.0;

/// So many positions in a row off the route ask for a new one.
const OFF_ROUTE_FIXES: u32 = 3;
/// … or driving against the route's direction on it: the car has turned round.
const WRONG_WAY_FIXES: u32 = 5;
/// Against the route: this far from its direction.
const WRONG_WAY_DEG: f64 = 135.0;

/// So many in a row back on the route call off asking for a new one …
const REJOIN_FIXES: u32 = 5;
/// … this close to it (a parallel road 25 m away is not it), with a position at least this good …
const REJOIN_M: f64 = 20.0;
/// … within this of its direction (a road that only crosses it is not) …
const ALONG_ROUTE_DEG: f64 = 30.0;
/// … together on one side of its line: a road that crosses it at a shallow angle is near it for a
/// while, but wanders from one side to the other …
const REJOIN_DRIFT_M: f64 = 10.0;
/// … and this far onwards, unless one of them has a direction of travel (a car that stands where its
/// detour crosses the old route is not back on it).
const REJOIN_ADVANCE_M: f64 = 15.0;
/// Positions jitter: this much backwards is still "onwards".
const REJOIN_JITTER_M: f64 = 5.0;

/// This close to the end along the route …
const ARRIVAL_M: f64 = 25.0;
/// … and in a straight line is arrived …
const ARRIVAL_RADIUS_M: f64 = 50.0;
/// … with a position at least this good.
const ARRIVAL_MAX_ACCURACY_M: f64 = 100.0;

/// A report isn't announced with a turn this close, which is to be heard.
const TURN_FIRST_M: f64 = 400.0;

/// Close to the destination another way isn't worth looking for.
const OTHER_MIN_LEFT_M: f64 = 5_000.0;

/// How far ahead a turn is first told.
fn early_prompt_m(speed_mps: f64) -> f64 {
    (speed_mps * 25.0).max(400.0)
}

#[derive(Clone, Copy)]
pub struct Fix {
    pub at: LngLat,
    /// 0 if the device doesn't tell.
    pub accuracy_m: f64,
    pub speed_mps: Option<f64>,
    pub bearing: Option<f64>,
}

impl Fix {
    /// A position as vague as the route is wide says nothing of where on it the car is: it may lie on
    /// the way back, or beyond a stop the car is still short of.
    fn precise(&self) -> bool {
        self.accuracy_m < OFF_ROUTE_M
    }

    /// The device's direction of travel, where it knows one.
    fn heading(&self) -> Option<f64> {
        self.bearing.filter(|_| self.speed_mps.unwrap_or(0.0) >= HEADING_MIN_MPS)
    }
}

/// What the host can say now.
#[derive(Clone, Copy, PartialEq)]
pub enum Voice {
    /// None there yet: what is due stays due.
    Silent,
    Full,
    AlertsOnly,
    Muted,
}

#[derive(Clone, Copy)]
pub struct Speech {
    pub voice: Voice,
    /// Something is being said.
    pub speaking: bool,
    /// The time: a report that is over is not announced.
    pub now_ms: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Lost {
    OffRoute,
    /// Driving back along the route.
    WrongWay,
    /// Never been on the planned route, which begins elsewhere: a route to the trip, not a detour.
    ToTrip,
}

/// What to do now, in this order.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Event {
    /// A turn is coming up: its maneuver, metres.
    Early(usize, f64),
    /// … is here.
    Turn(usize, f64),
    /// A report to announce: its place in the host's list, metres.
    Report(usize, f64),
    /// … that may be called a closed road.
    RoadClosed(usize, f64),
    /// A stop on the way (1: the first).
    Stop(usize),
    Arrived,
    /// Ask for a new route from here.
    Lost(Lost),
    /// Prompt the user to return to the fixed path on the map.
    RejoinTrack,
    /// Back on the route while a new one is asked for: this one holds again.
    Back,
}

#[derive(Clone, Copy)]
pub struct Progress {
    pub snap: Snap,
    /// The maneuver coming up. None behind the last one.
    pub next: Option<usize>,
    pub to_next_m: f64,
    pub left_m: f64,
    pub left_s: f64,
    /// Of the route at the position.
    pub bearing: f64,
}

impl Progress {
    fn on_route(&self) -> bool {
        self.snap.distance_m <= OFF_ROUTE_M
    }
}

/// Positions back on the route while a new one is asked for.
struct Rejoin {
    fixes: u32,
    from_m: f64,
    along_m: f64,
    /// One of them had a direction of travel, along the route.
    heading: bool,
    /// How far left (negative) and right of the route's line they were.
    left: f64,
    right: f64,
}

/// Another way was asked for: what the answer is judged by.
struct Asked {
    closures: Vec<Report>,
    reached: usize,
    snap: Snap,
}

#[derive(Debug, PartialEq)]
pub enum Verdict {
    Keep,
    /// A closure waits ahead, but this answer doesn't help: ask again soon.
    AskSoon,
    RoundClosure,
    /// … one that may be called a closed road.
    RoundClosedRoad,
    Faster(f64),
}

/// The state of one route: a new one starts afresh.
struct OnRoute {
    route: Route,
    waypoints: Vec<Option<LngLat>>,
    stops: Vec<Option<f64>>,
    /// The last spot along the route.
    last_m: Option<f64>,
    /// Where the car was when it had last moved `MOVED_M`, and in which direction it moved then.
    moved: Option<(LngLat, Option<f64>)>,
    progress: Option<Progress>,
    /// How many of the stops are reached. Reached stays reached, also after turning round, and a stop
    /// told as reached is not driven back to.
    reached: usize,
    /// … and how many after them the route has behind it, without a sign that the car was there. The
    /// driver is asked, and until the answer a new route still goes to them.
    held: usize,
    /// How many after the reached ones are still ahead, but the car may have been there without a
    /// position: the driver is asked too.
    maybe: usize,
    /// How many it has surely driven on from, not only been counted early at.
    left: usize,
    arrived: bool,
    track: bool,
    off_route: u32,
    wrong_way: u32,
    rejoin: Option<Rejoin>,
    /// Per maneuver: 1 told early, 2 told.
    told: Vec<u8>,
    reports: Vec<Report>,
    asked: Option<Asked>,
}

pub struct Drive {
    on: OnRoute,
    fix: Option<Fix>,
    // of the trip, kept from one route to the next:
    /// Where the last new route was asked from, until the car is on a route again.
    asked_from: Option<LngLat>,
    /// The route is one asked from where the car was, not the planned trip's.
    from_here: bool,
    been_on_route: bool,
    /// The last precise position, and the gap before it.
    signal: Option<Signal>,
    /// The reports announced (the same jam once).
    announced: Vec<String>,
}

/// The stops behind `along_m`: each counts as reached from `tolerance_m` before it, but never from
/// before the middle between it and the stop before it (stops a few metres apart are reached one
/// after the other).
fn behind(stops: &[Option<f64>], along_m: f64, tolerance_m: f64) -> impl Iterator<Item = usize> {
    let mut before = 0.0;
    stops.iter().enumerate().filter_map(move |(i, stop)| {
        let stop = (*stop)?;
        let tolerance = reach_m(stop, before, tolerance_m);
        before = stop;
        (stop <= along_m + tolerance).then_some(i + 1)
    })
}

impl OnRoute {
    fn read(r: &mut Reader) -> Option<OnRoute> {
        let route = Route::read(r)?;
        let waypoints = r.list(|r| point(r).map(|p| (!p.lon.is_nan()).then_some(p)))?;
        Some(OnRoute::new(route, waypoints, r.u8()? != 0))
    }

    fn new(route: Route, waypoints: Vec<Option<LngLat>>, track: bool) -> OnRoute {
        OnRoute {
            stops: route.stops(&waypoints),
            told: vec![0; route.maneuvers.len()],
            route,
            waypoints,
            last_m: None,
            moved: None,
            progress: None,
            reached: 0,
            held: 0,
            maybe: 0,
            arrived: false,
            track,
            off_route: 0,
            wrong_way: 0,
            left: 0,
            rejoin: None,
            reports: Vec::new(),
            asked: None,
        }
    }

    fn progress(&mut self, fix: &Fix) -> Option<Progress> {
        // A vague position moves neither the last spot along the route nor where the car came from:
        // snapped onto the way back, it would have the next precise one matched there too
        let precise = fix.precise();
        let moved_m = self.moved.map(|(from, _)| distance_m(from, fix.at));
        // (nor a move within the position's error: drift while standing)
        if precise && moved_m.is_none_or(|m| m >= MOVED_M.max(2.0 * fix.accuracy_m)) {
            let step = self.moved.filter(|_| moved_m.is_some_and(|m| m <= JUMP_M));
            self.moved = Some((fix.at, step.map(|(from, _)| bearing_deg(from, fix.at))));
        }
        let heading = fix.heading().or(self.moved.and_then(|(_, heading)| heading));
        let (snap, sure) = match self.last_m {
            None => self.route.first(fix.at, OFF_ROUTE_M, fix.accuracy_m, heading, 0.0)?,
            Some(last_m) => {
                let (at, accuracy_m) = (fix.at, fix.accuracy_m);
                let car = Car { at, accuracy_m, heading, last_m, max_m: OFF_ROUTE_M };
                self.route.snap(&car, &self.stops, self.reached)?
            }
        };
        if snap.distance_m <= OFF_ROUTE_M && precise && sure {
            self.last_m = Some(snap.along_m);
        }
        let Route { line, maneuvers, .. } = &self.route;
        let next = maneuvers.iter().position(|m| m.begin > snap.index);
        let to_next_m = next.map(|n| &maneuvers[n]).or(maneuvers.last()).map_or(0.0, |m| {
            (line.metres.get(m.begin).copied().unwrap_or(line.length_m()) - snap.along_m).max(0.0)
        });
        let left_m = (line.length_m() - snap.along_m).max(0.0);
        let (here, there) = (line.shape[snap.index], line.shape[snap.index + 1]);
        // at a U-turn the shape can start with two identical points
        let there = if here == there { line.point_at(snap.along_m + 2.0) } else { there };
        self.progress = Some(Progress {
            next,
            to_next_m,
            left_m,
            left_s: self.route.time_left_s(next, to_next_m, left_m),
            bearing: bearing_deg(here, there),
            snap,
        });
        self.progress
    }

    /// Where the last stop it has reached is, along the route.
    fn last_stop_m(&self) -> Option<f64> {
        *self.stops.get(self.reached.checked_sub(1)?)?
    }

    /// The stops reached with this position, in order: those the car got to on the route (only while it
    /// follows it: a position beside it projected onto it says nothing), and the next one when the
    /// car came close to it in a straight line, off the route or shortly before it. Close is at most
    /// half the way from the stop before.
    fn stops_reached(&self, fix: &Fix, p: &Progress, follows: bool, from_here: bool) -> usize {
        let mut n = self.reached;
        if !fix.precise() {
            return n;
        }
        if follows {
            // in order: one that is missing on the line ends it
            let run = behind(&self.stops, p.snap.along_m, STOP_REACHED_M);
            n = n.max(run.zip(1..).take_while(|(stop, k)| stop == k).count());
        }
        while let (Some(Some(next)), true) = (self.waypoints.get(n + 1), n < self.stops.len()) {
            if p.on_route() && self.stops[n].is_some_and(|stop| stop - p.snap.along_m > STOP_APPROACH_M) {
                break;
            }
            let Some(before) = self.waypoints[n] else { break };
            // (from the trip's start too: a shop 35 m from it is not reached before the car moves; on
            // a route from here that start is only where the car was)
            let from_start = n == 0 && from_here;
            let half = if from_start { f64::INFINITY } else { distance_m(before, *next) / 2.0 };
            if distance_m(fix.at, *next) > half.min(STOP_NEAR_M) {
                break;
            }
            n += 1;
        }
        n
    }

    /// Counts the stops with this position. A stop that only the route says is behind (`found`) is held,
    /// unless the car must have come by it. `close`: those the car is really at. `last_m`: along the
    /// route, the last spot before this position.
    fn count_stops(&mut self, found: usize, close: usize, last_m: Option<f64>, to: &Snap) {
        let before = self.reached;
        let counted = before + self.held;
        let there = found.min(close);
        if found <= counted || there == found {
            self.reached = there;
            self.held = counted.saturating_sub(there);
        } else {
            let from = counted.max(there);
            let sure = surely_reached(&self.route.line, &self.stops, from, found, last_m, to);
            // (really at a later stop: the ones before it need no answer any more)
            self.reached = if sure > from { sure } else { there };
            self.held = found - self.reached;
        }
        if self.reached > before || self.held > 0 {
            self.maybe = 0;
        }
    }

    /// The stops still to come, as far as the rules know: after the trip's reached ones.
    fn to_come(&self) -> &[Option<LngLat>] {
        let end = self.waypoints.len().saturating_sub(1);
        self.waypoints.get(self.reached + 1..end).unwrap_or(&[])
    }

    /// Metres of a position to the right (positive) or left of the route's line.
    fn side_m(&self, fix: &Fix, snap: &Snap) -> f64 {
        let (a, b) = (self.route.line.shape[snap.index], self.route.line.shape[snap.index + 1]);
        let cross = (b.lon - a.lon) * (fix.at.lat - a.lat) - (b.lat - a.lat) * (fix.at.lon - a.lon);
        if cross > 0.0 { -snap.distance_m } else { snap.distance_m }
    }

    /// Whether the car is back on the route it left, after some positions that say so: on its line,
    /// driving in its direction and onwards along it, and with the same stops behind it.
    fn rejoined(&mut self, fix: &Fix, p: &Progress) -> bool {
        let along_m = p.snap.along_m;
        let side = self.side_m(fix, &p.snap);
        let heading = fix.heading();
        let before = self.rejoin.take();
        let count = before.map_or(
            Rejoin {
                fixes: 1,
                from_m: along_m,
                along_m,
                heading: heading.is_some(),
                left: side,
                right: side,
            },
            |b| Rejoin {
                fixes: b.fixes + 1,
                from_m: b.from_m,
                // (jitter backwards: checked below)
                along_m: if along_m < b.along_m - REJOIN_JITTER_M {
                    f64::NAN
                } else {
                    b.along_m.max(along_m)
                },
                heading: b.heading || heading.is_some(),
                left: b.left.min(side),
                right: b.right.max(side),
            },
        );
        let on_line = p.snap.distance_m <= REJOIN_M
            && fix.accuracy_m <= REJOIN_M
            && heading.is_none_or(|h| angle_between(h, p.bearing) <= ALONG_ROUTE_DEG)
            && !count.along_m.is_nan()
            && count.right - count.left <= REJOIN_DRIFT_M
            // no stop left out on the way back: none behind here that was not reached, and none ahead
            // that was reached on the detour (the route would lead back to it)
            && behind(&self.stops, along_m, 0.0).last().unwrap_or(0) == self.reached + self.held;
        if !on_line {
            return false;
        }
        let along = count.heading || count.along_m - count.from_m >= REJOIN_ADVANCE_M;
        let back = count.fixes >= REJOIN_FIXES && along;
        self.rejoin = (!back).then_some(count);
        back
    }

    fn arrives(&self, fix: &Fix, p: &Progress) -> bool {
        // Not only along the route: a position 300 m past the destination is "0 m to go" on it.
        let end = self.route.line.shape.last().map_or(f64::INFINITY, |&end| distance_m(fix.at, end));
        p.on_route()
            && p.left_m < ARRIVAL_M
            && fix.accuracy_m <= ARRIVAL_MAX_ACCURACY_M
            && end <= ARRIVAL_RADIUS_M.max(fix.accuracy_m)
    }
}

impl Drive {
    /// `request`: 1 if the trip was planned from where the car is, then the route.
    pub fn open(request: &[u8]) -> Option<Drive> {
        let mut r = Reader(request);
        let my_location = r.u8()? != 0;
        Some(Drive::new(OnRoute::read(&mut r)?, my_location))
    }

    fn new(on: OnRoute, my_location: bool) -> Drive {
        Drive {
            // beside the road the route begins on (a car park), asking again from the same spot would
            // only bring the same route
            asked_from: on.waypoints.first().copied().flatten().filter(|_| my_location),
            on,
            fix: None,
            from_here: false,
            // (planned from here: leaving it is always a detour)
            been_on_route: my_location,
            signal: None,
            announced: Vec::new(),
        }
    }

    pub fn ask(&mut self, request: &[u8]) -> Option<Vec<u8>> {
        let mut r = Reader(request);
        let mut w = Writer::default();
        match r.u8()? {
            // a position
            0 => {
                let speech = speech(&mut r)?;
                let asking = r.u8()? != 0;
                let fix = Fix {
                    at: point(&mut r)?,
                    accuracy_m: r.maybe()?.unwrap_or(0.0),
                    speed_mps: r.maybe()?,
                    bearing: r.maybe()?,
                };
                let events = self.moved_to(fix, asking, speech);
                self.answer(&events, &mut w);
            }
            // a voice is there now, or has another mode
            1 => {
                let speech = speech(&mut r)?;
                let events = self.due(speech);
                self.answer(&events, &mut w);
            }
            // the traffic reports
            2 => {
                let speech = speech(&mut r)?;
                self.on.reports = reports::read(&mut r, &self.on.route.line)?;
                let events = self.due(speech);
                self.answer(&events, &mut w);
            }
            // another route
            3 => {
                let speech = speech(&mut r)?;
                let from_here = r.u8()? != 0;
                self.take(OnRoute::read(&mut r)?, from_here);
                let events = self.due(speech);
                self.answer(&events, &mut w);
            }
            // is it time to ask for another way?
            4 => w.u8(self.ask_for_other(r.u8()? != 0)),
            // is this one worth it?
            5 => {
                let (time_s, left_s) = (r.maybe()?, r.maybe()?);
                let (chosen_gap_s, unsure_ok, usable) = (r.f64()?, r.u8()? != 0, r.u8()? != 0);
                let line = r.list(point).filter(|shape| shape.len() >= 2).map(Line::new)?;
                let times = time_s.zip(left_s);
                match self.judge(&line, times, chosen_gap_s, unsure_ok, usable) {
                    Verdict::Keep => w.u8(0),
                    Verdict::AskSoon => w.u8(1),
                    Verdict::RoundClosure => w.u8(2),
                    Verdict::RoundClosedRoad => w.u8(4),
                    Verdict::Faster(saving_s) => {
                        w.u8(3);
                        w.f64(saving_s);
                    }
                }
            }
            // where along the route its stops are; NaN: not known
            6 => {
                w.count(self.on.stops.len());
                for stop in &self.on.stops {
                    w.f64(stop.unwrap_or(f64::NAN));
                }
            }
            // was the car at the stop asked about? Answers first whether a new route is needed.
            7 => {
                let (visited, asking) = (r.u8()? != 0, r.u8()? != 0);
                w.u8(self.answered(visited, asking) as u8);
                self.answer(&[], &mut w);
            }
            _ => return None,
        }
        Some(w.0)
    }

    /// Goes on with another route.
    fn take(&mut self, on: OnRoute, from_here: bool) {
        let before = std::mem::replace(&mut self.on, on);
        // the stops asked about, as far as this route goes to them next
        let asked = before.to_come().iter().take(before.held + before.maybe);
        self.on.maybe = asked.zip(self.on.to_come()).take_while(|(asked, next)| asked == next).count();
        // (the time before this route says nothing of a stop added with it)
        self.signal = None;
        self.from_here = from_here;
        // Asked from where the car is, it begins there: not at the nearest spot, which may be
        // on the way back beyond a stop when the car drove on away from it meanwhile.
        self.on.last_m = from_here.then_some(0.0);
        if let Some(fix) = self.fix {
            self.on.progress(&fix);
        }
    }

    fn answer(&self, events: &[Event], w: &mut Writer) {
        let on = &self.on;
        w.count(on.reached);
        // (nothing to ask any more at the end)
        w.count(if on.arrived { 0 } else { on.held });
        w.count(if on.arrived { 0 } else { on.maybe });
        w.f64(on.last_m.unwrap_or(f64::NAN));
        w.u8(on.progress.is_some() as u8);
        if let Some(p) = &on.progress {
            w.count(p.snap.index);
            w.i32(p.next.map_or(-1, |n| n as i32));
            let at = p.snap.point;
            for value in [at.lon, at.lat, p.snap.distance_m, p.snap.along_m] {
                w.f64(value);
            }
            for value in [p.to_next_m, p.left_m, p.left_s, p.bearing] {
                w.f64(value);
            }
            let first = self.shown(p).next();
            w.i32(first.as_ref().map_or(-1, |&(report, _)| report as i32));
            w.f64(first.map_or(0.0, |(_, ahead_m)| ahead_m));
        }
        w.count(events.len());
        for event in events {
            let (kind, which, metres) = match *event {
                Event::Early(maneuver, metres) => (0, maneuver, metres),
                Event::Turn(maneuver, metres) => (1, maneuver, metres),
                Event::Report(report, metres) => (2, report, metres),
                Event::Stop(stop) => (3, stop, 0.0),
                Event::Arrived => (4, 0, 0.0),
                Event::Lost(why) => (5, why as usize, 0.0),
                Event::Back => (6, 0, 0.0),
                Event::RejoinTrack => (8, 0, 0.0),
                Event::RoadClosed(report, metres) => (7, report, metres),
            };
            w.u8(kind);
            w.count(which);
            w.f64(metres);
        }
    }

    /// The reports ahead to show and announce (place in the host's list, metres), nearest first.
    fn shown(&self, p: &Progress) -> impl Iterator<Item = (usize, f64)> {
        reports::ahead(&self.on.reports, p.snap.along_m)
            .into_iter()
            .map(|a| (&self.on.reports[a.report], a.ahead_m))
            .filter(|(report, _)| report.sure)
            .map(|(report, ahead_m)| (report.index, ahead_m))
    }

    /// `asking`: a new route is asked for (or the asking failed).
    pub fn moved_to(&mut self, fix: Fix, asking: bool, speech: Speech) -> Vec<Event> {
        self.fix = Some(fix);
        if fix.precise() {
            self.signal = Some(Signal::next(self.signal.take(), fix.at, speech.now_ms));
        }
        let last_m = self.on.last_m;
        let mut events = Vec::new();
        let Some(p) = self.on.progress(&fix) else { return events };
        if self.on.arrived {
            return events;
        }
        let reached_before = self.on.reached;
        let found = |follows| self.on.stops_reached(&fix, &p, follows, self.from_here);
        let (found, close) = (found(p.on_route() && !asking), found(false));
        self.on.count_stops(found, close, last_m, &p.snap);
        let on_from = |stop: f64| p.snap.along_m - stop > SNAP_BACK_M;
        if p.on_route() && fix.precise() && self.on.last_stop_m().is_some_and(on_from) {
            self.on.left = self.on.reached;
        }
        let stops = (reached_before + 1..=self.on.reached).map(Event::Stop);
        if !asking && self.on.arrives(&fix, &p) {
            // a stop reached with this same position first
            events.extend(stops);
            self.on.arrived = true;
            events.push(Event::Arrived);
            return events;
        }
        if !asking {
            events = self.due(speech);
        }
        events.extend(stops);
        // The two pins of a matched track cannot reproduce its path. Keep it even when
        // driving back along it. A vague position cannot end or confirm a detour.
        if self.on.track {
            if !fix.precise() {
                return events;
            }
            if p.on_route() {
                self.on.off_route = 0;
            } else if self.on.off_route < OFF_ROUTE_FIXES {
                self.on.off_route += 1;
                if self.on.off_route == OFF_ROUTE_FIXES {
                    self.on.told.fill(0); // Say the missed turn again on return.
                    events.push(Event::RejoinTrack);
                }
            }
        } else if asking {
            if self.on.rejoined(&fix, &p) {
                self.on.off_route = 0;
                // on the planned route now: leaving it again is a detour
                self.been_on_route = true;
                events.push(Event::Back);
            }
        } else if let Some(why) = self.lost(&fix, &p) {
            self.on.off_route = 0;
            self.on.wrong_way = 0;
            self.on.rejoin = None;
            self.asked_from = Some(fix.at);
            self.ask_after_gap();
            events.push(Event::Lost(why));
        }
        events
    }

    /// A new route is needed after a gap in the positions: was the car at the next stops meanwhile?
    fn ask_after_gap(&mut self) {
        let gap = self.signal.as_mut().and_then(|signal| signal.gap.take());
        if let Some(gap) = gap.filter(|_| self.on.held == 0) {
            let visited = visitable(&gap, self.on.to_come());
            if visited > 0 {
                self.on.maybe = visited;
            }
        }
    }

    /// The driver's answer about the next stop: whether the route has to be another one now. Not when
    /// it goes on past the stop already, or still goes there.
    fn answered(&mut self, visited: bool, asking: bool) -> bool {
        let on = &mut self.on;
        let passed = on.held > 0;
        if on.held + on.maybe == 0 {
            return false;
        }
        // (the gap is talked about: the next new route doesn't ask again)
        if let Some(signal) = &mut self.signal {
            signal.gap = None;
        }
        if visited {
            on.reached += 1;
            if passed { on.held -= 1 } else { on.maybe -= 1 }
        } else {
            on.held = 0;
            on.maybe = 0;
        }
        let another = visited != (passed && !asking);
        if another {
            on.off_route = 0;
            on.wrong_way = 0;
            on.rejoin = None;
            self.asked_from = self.fix.map(|fix| fix.at);
        }
        another
    }

    fn lost(&mut self, fix: &Fix, p: &Progress) -> Option<Lost> {
        let on = &mut self.on;
        // On the route's road, but driving back along it (turned round on a two-way road): every
        // position still lies on the route, and its next turn is now behind the car.
        // (Not on the last metres to a stop that a vague position counted as reached early: the car's
        // place is never before such a stop, so it may be on the way back from it already.)
        let stop_m = on.last_stop_m().filter(|_| on.left < on.reached);
        let against = p.on_route()
            && fix.heading().is_some_and(|h| {
                angle_between(h, p.bearing) > WRONG_WAY_DEG
                    && !stop_m.is_some_and(|stop| on.route.leads_to(stop, fix.at, h, OFF_ROUTE_M))
            });
        on.wrong_way = if against { on.wrong_way + 1 } else { 0 };
        if on.wrong_way >= WRONG_WAY_FIXES {
            return Some(Lost::WrongWay);
        }
        if p.on_route() {
            self.asked_from = None;
            self.been_on_route |= fix.precise();
        }
        // Asked from this spot already, and this route was the answer: it begins on the nearest road,
        // and the car stands beside that (a square, a field, a large car park). Asking again would
        // bring it again, every few seconds.
        let asked = self.asked_from.is_some_and(|from| distance_m(from, fix.at) < OFF_ROUTE_M);
        if p.on_route() || !fix.precise() || asked {
            on.off_route = 0;
            return None;
        }
        on.off_route += 1;
        let first = !self.from_here && !self.been_on_route;
        (on.off_route >= OFF_ROUTE_FIXES).then_some(if first { Lost::ToTrip } else { Lost::OffRoute })
    }

    /// The turn and the report to be said at the position. Guidance belongs to the road the car is on:
    /// beside the route the progress is only the nearest spot on it. Nor from a vague position: a turn
    /// said early is not said again when the car gets there.
    fn due(&mut self, speech: Speech) -> Vec<Event> {
        let mut events = Vec::new();
        let (Some(fix), Some(p)) = (self.fix, self.on.progress) else { return events };
        if speech.voice == Voice::Silent || self.on.arrived || !p.on_route() || !fix.precise() {
            return events;
        }
        if let Some(told) = p.next.map(|next| &mut self.on.told[next]) {
            let (next, metres) = (p.next.unwrap_or(0), p.to_next_m);
            let speed = fix.speed_mps.unwrap_or(USUAL_MPS);
            if metres < (speed * 7.0).max(60.0) {
                if *told < 2 {
                    events.push(Event::Turn(next, metres));
                }
                *told = 2;
            } else if metres < early_prompt_m(speed)
                && metres > 150.0
                && *told < 1
                // (else nothing would be said, and a report would wait for it)
                && self.on.route.maneuvers[next].early
            {
                events.push(Event::Early(next, metres));
                *told = 1;
            }
        }
        // Leave room for a spoken turn. With alerts only, waiting for the turn could mean passing the
        // hazard without hearing about it. A report still ahead when sound comes back hasn't been
        // announced yet.
        let turn_first = speech.voice == Voice::Full && (p.to_next_m < TURN_FIRST_M || !events.is_empty());
        if speech.voice == Voice::Muted || speech.speaking || turn_first {
            return events;
        }
        let announced = &mut self.announced;
        let new = reports::announce(&self.on.reports, p.snap.along_m, speech.now_ms, announced);
        events.extend(new.map(|(report, ahead_m)| match report.closes_road() {
            true => Event::RoadClosed(report.index, ahead_m),
            false => Event::Report(report.index, ahead_m),
        }));
        events
    }

    /// Now and then: 1 if a faster way is worth asking for, 2 if there is a closure ahead to go
    /// round (whatever the times say, also close to the end), 0 if neither. `on_phone`: the phone's own
    /// router would answer. It goes round the long closures where it can and knows no jams.
    fn ask_for_other(&mut self, on_phone: bool) -> u8 {
        self.on.asked = None;
        // a new route would go back to a stop this one has behind it: not before the answer
        if self.on.track || self.on.held > 0 {
            return 0;
        }
        let Some(p) = self.on.progress.filter(|p| p.on_route() && !self.on.arrived) else { return 0 };
        // Not a closure we are in already: there is no way round it from inside, and the route on from
        // here would read as "round it".
        let closures: Vec<Report> = reports::ahead(&self.on.reports, p.snap.along_m)
            .into_iter()
            .map(|a| (&self.on.reports[a.report], a.ahead_m))
            .filter(|(r, ahead_m)| *ahead_m > 0.0 && if on_phone { r.closed } else { r.blocking })
            .map(|(r, _)| r.clone())
            .collect();
        if closures.is_empty() && (on_phone || p.left_m < OTHER_MIN_LEFT_M) {
            return 0;
        }
        let answer = if closures.is_empty() { 1 } else { 2 };
        self.on.asked = Some(Asked { closures, reached: self.on.reached, snap: p.snap });
        answer
    }

    /// Whether to switch to the way that was found. `times`: its seconds and those left on the route
    /// being driven, both with the traffic of now; None without them. `usable`: not over a road closed
    /// at this hour or through a closure: such a way is never one to switch to unasked.
    fn judge(
        &mut self,
        fresh: &Line,
        times: Option<(f64, f64)>,
        chosen_gap_s: f64,
        unsure_ok: bool,
        usable: bool,
    ) -> Verdict {
        let on = &mut self.on;
        // (the route changed meanwhile: nothing was asked for on this one)
        let (Some(asked), Some(p), Some(fix)) = (on.asked.take(), on.progress, self.fix) else {
            return Verdict::Keep;
        };
        let soon = if asked.closures.is_empty() { Verdict::Keep } else { Verdict::AskSoon };
        // a stop reached meanwhile: the answer goes to it again
        if on.reached != asked.reached || on.held > 0 {
            return soon;
        }
        if on.arrived || !p.on_route() {
            return Verdict::Keep;
        }
        // The car must be on the stretch both ways share, with the turn-off as far ahead as a turn is
        // first told: time to hear of the change and to change lanes. In a town the way round a closure
        // often leaves at the next junction: too close this time, but from further on the answer may
        // leave the route far enough ahead.
        let lead_m = early_prompt_m(fix.speed_mps.unwrap_or(USUAL_MPS));
        if !can_still_follow(fresh, &on.route.line, p.snap.point, lead_m) {
            return soon;
        }
        if !usable {
            return Verdict::Keep;
        }
        let left = rest(&on.route.line, asked.snap.index, asked.snap.point);
        if !asked.closures.is_empty() && avoids(&asked.closures, fresh, &left, unsure_ok) {
            let road = asked.closures.iter().any(Report::closes_road);
            return if road { Verdict::RoundClosedRoad } else { Verdict::RoundClosure };
        }
        // no way round (or the bridge is beside our road): faster by the times, if at all
        times
            .and_then(|(fresh_s, left_s)| saving_s(left_s, &left, fresh_s, fresh, chosen_gap_s))
            .map_or(Verdict::Keep, Verdict::Faster)
    }
}

/// The voice (0 none yet, 1 full, 2 alerts only, 3 muted), and 4 more while something is being said.
/// Then the time.
fn speech(r: &mut Reader) -> Option<Speech> {
    let byte = r.u8()?;
    let voice = match byte & 3 {
        0 => Voice::Silent,
        1 => Voice::Full,
        2 => Voice::AlertsOnly,
        _ => Voice::Muted,
    };
    Some(Speech { voice, speaking: byte & 4 != 0, now_ms: r.f64()? })
}
