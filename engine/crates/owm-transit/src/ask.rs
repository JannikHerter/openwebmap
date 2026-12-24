//! Today's questions with today's answers: the query of `/api/transit/v6/plan` in, MOTIS' JSON out (the parts of it our apps
//! read), so that an app can ask the engine or the server without noticing.
//!
//! What this can't do (yet) is refused with `{"error": "…"}` instead of being left out silently: shared bikes, park and ride,
//! step-free walks. The host then asks the server. Besides MOTIS' parameters there is `now` (ms since 1970).
//!
//! Walks to and from the stops are estimated from the distance, until the road part of the engine works them out.

use std::cell::RefCell;
use std::fmt::Write;

use owm_store::{Dataset, Stop as Halt, Store};

use crate::live::Live;
use crate::query::{Journey, Near, Query, Timetable, When};
use crate::rides::{Call, TripView};
use crate::stops::{Stop, metres};

/// MOTIS' names of the classes.
const MODES: [&str; 16] = [
    "AIRPLANE",
    "HIGHSPEED_RAIL",
    "LONG_DISTANCE",
    "COACH",
    "NIGHT_RAIL",
    "RIDE_SHARING",
    "REGIONAL_RAIL",
    "SUBURBAN",
    "SUBWAY",
    "TRAM",
    "BUS",
    "FERRY",
    "ODM",
    "FUNICULAR",
    "AERIAL_LIFT",
    "OTHER",
];

/// Metres per minute as the crow flies: 1.3 m/s on ways that are 1.35 times as long.
const PACE: i32 = 58;

struct Plan {
    from: (i32, i32),
    to: (i32, i32),
    when: When,
    now: u64,
    count: usize,
    classes: u32,
    able: u8,
    /// most minutes on foot to the first stop, from the last one, all the way
    walk: [i32; 3],
}

/// `None`: no such time.
fn minutes_of(iso: &str) -> Option<i32> {
    let number = |a: usize, b: usize| iso.get(a..b)?.parse::<i32>().ok();
    let (y, m, d) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let (hour, minute) = (number(11, 13)?, number(14, 16)?);
    let bytes = iso.as_bytes();
    let marks = [(4, b'-'), (7, b'-'), (10, b'T'), (13, b':')].iter().all(|(i, c)| bytes.get(*i) == Some(c));
    // our apps send UTC
    let sound = marks && iso.ends_with('Z') && (1..=12).contains(&m) && (1..=31).contains(&d);
    if !sound || !(1970..2200).contains(&y) || !(0..24).contains(&hour) || !(0..60).contains(&minute) {
        return None;
    }
    let y = if m <= 2 { y - 1 } else { y };
    let (era, yoe) = (y / 400, y % 400);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let day = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    Some(day * 1440 + hour * 60 + minute)
}

fn iso(minutes: i32) -> String {
    let (day, minute) = (minutes.div_euclid(1440) as i64, minutes.rem_euclid(1440));
    let z = day + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (d, m) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    let y = yoe + era * 400 + (m <= 2) as i64;
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:00Z", minute / 60, minute % 60)
}

/// `a%2Cb+c` → `a,b c`
fn decoded(text: &str) -> Option<String> {
    let mut out = Vec::with_capacity(text.len());
    let mut rest = text.bytes();
    while let Some(b) = rest.next() {
        out.push(match b {
            b'+' => b' ',
            b'%' => {
                let digit = |b: Option<u8>| char::from(b?).to_digit(16);
                (digit(rest.next())? * 16 + digit(rest.next())?) as u8
            }
            _ => b,
        });
    }
    String::from_utf8(out).ok()
}

fn place(text: &str) -> Option<(i32, i32)> {
    let (lat, lon) = text.split_once(',')?;
    let part = |t: &str, most: f64| {
        let v = t.trim().parse::<f64>().ok().filter(|v| v.abs() <= most)?;
        Some((v * 1e5).round() as i32)
    };
    Some((part(lat, 90.0)?, part(lon, 180.0)?))
}

fn parse(request: &str) -> Result<Plan, String> {
    let (mut from, mut to, mut time, mut cursor, mut arrive) = (None, None, None, None, false);
    let mut plan = Plan {
        from: (0, 0),
        to: (0, 0),
        when: When::After(0),
        now: 0,
        count: 5,
        classes: u32::MAX,
        able: 0,
        walk: [15, 15, 30],
    };
    for pair in request.trim_start_matches('?').split('&').filter(|p| !p.is_empty()) {
        let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
        let wrong = || format!("{} is wrong", name.escape_default());
        let value = decoded(value).ok_or_else(wrong)?;
        let flag = || match &value[..] {
            "true" => Ok(true),
            "false" => Ok(false),
            _ => Err(wrong()),
        };
        let seconds =
            || value.parse::<i32>().ok().filter(|s| (0..=7200).contains(s)).map(|s| s / 60).ok_or_else(wrong);
        match name {
            "fromPlace" => from = Some(place(&value).ok_or_else(wrong)?),
            "toPlace" => to = Some(place(&value).ok_or_else(wrong)?),
            "time" => time = Some(minutes_of(&value).ok_or_else(wrong)?),
            "now" => plan.now = value.parse().map_err(|_| wrong())?,
            "arriveBy" => arrive = flag()?,
            "pageCursor" => {
                let (way, at) = value.split_once('|').ok_or_else(wrong)?;
                let at = at.parse::<i64>().ok().and_then(|t| i32::try_from(t.div_euclid(60)).ok());
                let at = at.filter(|t| *t < 200 * 366 * 1440).ok_or_else(wrong)?;
                cursor = Some(match way {
                    "LATER" => When::After(at),
                    "EARLIER" => When::Before(at),
                    _ => return Err(wrong()),
                });
            }
            "numItineraries" => {
                plan.count = value.parse().ok().filter(|n| (1..=50).contains(n)).ok_or_else(wrong)?
            }
            "maxPreTransitTime" => plan.walk[0] = seconds()?,
            "maxPostTransitTime" => plan.walk[1] = seconds()?,
            "maxDirectTime" => plan.walk[2] = seconds()?,
            "requireBikeTransport" => plan.able = (flag()? as u8) << 1,
            "transitModes" => {
                plan.classes = value.split(',').fold(0, |all, mode| all | classes(mode));
                if plan.classes == 0 {
                    return Err(wrong());
                }
            }
            "directModes" | "preTransitModes" | "postTransitModes" => {
                if value != "WALK" {
                    return Err(format!("{name}: only on foot"));
                }
            }
            "pedestrianProfile" => {
                if value != "FOOT" {
                    return Err("no step-free walks yet".into());
                }
            }
            // how MOTIS searches and writes: nothing here depends on it
            "language" | "searchWindow" | "detailedTransfers" | "detailedLegs" | "joinInterlinedLegs"
            | "timetableView" => {}
            _ => return Err(format!("{} is unknown", name.escape_default())),
        }
    }
    plan.from = from.ok_or("fromPlace is missing")?;
    plan.to = to.ok_or("toPlace is missing")?;
    let now = i32::try_from(plan.now.div_ceil(60_000)).map_err(|_| "now is wrong")?;
    let time = time.unwrap_or(now);
    plan.when = cursor.unwrap_or(if arrive { When::ArriveBy(time) } else { When::After(time) });
    Ok(plan)
}

fn classes(mode: &str) -> u32 {
    match mode {
        "TRANSIT" => u32::MAX,
        "RAIL" => 0b1_1101_0110,
        // the class of these is another one's in the timetable
        "REGIONAL_FAST_RAIL" => 1 << 6,
        "METRO" => 1 << 7,
        "CABLE_CAR" => 1 << 9,
        "AREAL_LIFT" => 1 << 14,
        _ => MODES.iter().position(|m| *m == mode).map_or(0, |i| 1 << i),
    }
}

/// JSON, piece by piece.
struct Json(String);

impl Json {
    fn text(&mut self, name: &str, value: &str) {
        self.name(name);
        self.0.push('"');
        for c in value.chars() {
            match c {
                '"' | '\\' => self.0.extend(['\\', c]),
                c if (c as u32) < 32 => {
                    let _ = write!(self.0, "\\u{:04x}", c as u32);
                }
                c => self.0.push(c),
            }
        }
        self.0.push('"');
    }

    /// … unless there is nothing to say
    fn known(&mut self, name: &str, value: &str) {
        if !value.is_empty() {
            self.text(name, value);
        }
    }

    fn plain(&mut self, name: &str, value: impl std::fmt::Display) {
        self.name(name);
        let _ = write!(self.0, "{value}");
    }

    fn name(&mut self, name: &str) {
        self.comma();
        if !name.is_empty() {
            let _ = write!(self.0, "\"{name}\":");
        }
    }

    fn comma(&mut self) {
        if !self.0.is_empty() && !self.0.ends_with(['{', '[', ':']) {
            self.0.push(',');
        }
    }

    /// An object, or a list with `[]`.
    fn inside(&mut self, name: &str, ends: [char; 2], write: impl FnOnce(&mut Json)) {
        self.name(name);
        self.0.push(ends[0]);
        write(self);
        self.0.push(ends[1]);
    }

    fn degrees(&mut self, at: (i32, i32)) {
        self.plain("lat", at.0 as f64 / 1e5);
        self.plain("lon", at.1 as f64 / 1e5);
    }
}

/// A timetable with the newest news.
pub struct Transit {
    timetable: Timetable,
    live: RefCell<Live>,
}

impl Transit {
    pub fn new(data: Dataset) -> Transit {
        Transit { timetable: Timetable::new(data), live: RefCell::default() }
    }

    pub fn plan(&self, store: &Store, request: &[u8]) -> Result<Vec<u8>, Halt> {
        plan(&self.timetable, store, &self.live.borrow(), request)
    }

    /// `false`: that's no news, the ones before stay.
    pub fn news(&self, file: &[u8]) -> bool {
        let news = Live::read(file);
        let sound = news.is_some();
        if let Some(news) = news {
            self.live.replace(news);
        }
        sound
    }
}

/// The answer to `/api/transit/v6/plan?<request>`.
pub fn plan(timetable: &Timetable, store: &Store, live: &Live, request: &[u8]) -> Result<Vec<u8>, Halt> {
    let plan = match str::from_utf8(request).map_err(|_| "not a question".to_string()).and_then(parse) {
        Ok(plan) => plan,
        Err(why) => return Ok(error(&why)),
    };
    let ends = [(plan.from, plan.walk[0] * PACE), (plan.to, plan.walk[1] * PACE)];
    let mut cells = Vec::new();
    for (at, metres) in ends {
        cells.extend(timetable.patches(store, at, metres)?.iter().map(|p| p.cell));
    }
    let mut query = Query {
        from: Vec::new(),
        to: Vec::new(),
        cells,
        when: plan.when,
        now: plan.now,
        count: plan.count,
        classes: plan.classes,
        able: plan.able,
    };
    // the stops and the timetable in one go
    timetable.prefetch(store, &query)?;
    let [from, to] = ends.map(|(at, metres)| timetable.near(store, at, metres));
    let on_foot = |list: Vec<Near>| list.iter().map(|n| (n.number, minutes(n.metres) as u16)).collect();
    (query.from, query.to) = (on_foot(from?), on_foot(to?));
    let answer = timetable.ask(store, &query, live)?;
    let legs = answer.journeys.iter().flat_map(|j| &j.legs);
    let trips: Vec<_> = legs.map(|l| (l.line, l.trip, l.day)).collect();
    let rides = timetable.rides(store, live, plan.now, &trips)?;
    let mut calls: Vec<u32> = rides.iter().flat_map(|r| r.calls.iter().map(|c| c.stop)).collect();
    calls.sort_unstable();
    calls.dedup();
    let stops = timetable.stops(store, &calls)?;
    let page = Page { calls, stops, release: answer.release };
    let mut out = Json(String::new());
    out.inside("", ['{', '}'], |out| {
        // times are planned ones if there is no news
        out.text("release", &format!("{:016x}", answer.release));
        out.plain("news", answer.news.map_or("null".into(), |n| n.to_string()));
        out.inside("direct", ['[', ']'], |out| {
            let far = metres(plan.from, plan.to);
            if minutes(far) <= plan.walk[2] && !matches!(plan.when, When::Before(_)) {
                let t = match plan.when {
                    When::After(t) | When::Before(t) => t,
                    When::ArriveBy(t) => t - minutes(far),
                };
                let ends = [End::Place("START", plan.from), End::Place("END", plan.to)];
                out.inside("", ['{', '}'], |out| {
                    summary(out, t, t + minutes(far), 0);
                    out.inside("legs", ['[', ']'], |out| page.walk(out, ends, t, t + minutes(far)));
                });
            }
        });
        out.inside("itineraries", ['[', ']'], |out| {
            let mut rides = &rides[..];
            for j in &answer.journeys {
                let (own, rest) = rides.split_at(j.legs.len());
                rides = rest;
                out.inside("", ['{', '}'], |out| page.journey(out, &plan, j, own));
            }
        });
        out.text("previousPageCursor", &format!("EARLIER|{}", answer.searched.0 as i64 * 60));
        out.text("nextPageCursor", &format!("LATER|{}", (answer.searched.1 as i64 + 1) * 60));
    });
    Ok(out.0.into_bytes())
}

fn error(why: &str) -> Vec<u8> {
    let mut out = Json(String::new());
    out.inside("", ['{', '}'], |out| out.text("error", why));
    out.0.into_bytes()
}

fn minutes(metres: i32) -> i32 {
    (metres + PACE - 1) / PACE
}

fn summary(out: &mut Json, from: i32, to: i32, transfers: usize) {
    out.plain("duration", (to - from) * 60);
    out.text("startTime", &iso(from));
    out.text("endTime", &iso(to));
    out.plain("transfers", transfers);
}

#[derive(Clone, Copy)]
enum End<'a> {
    Place(&'a str, (i32, i32)),
    Call(&'a Call),
}

struct Page {
    /// numbers of the stops, ascending
    calls: Vec<u32>,
    stops: Vec<Stop>,
    release: u64,
}

impl Page {
    fn stop(&self, number: u32) -> &Stop {
        &self.stops[self.calls.binary_search(&number).expect("all calls are there")]
    }

    fn at(&self, end: &End) -> (i32, i32) {
        match end {
            End::Place(_, at) => *at,
            End::Call(c) => (self.stop(c.stop).lat, self.stop(c.stop).lon),
        }
    }

    fn end(
        &self,
        out: &mut Json,
        name: &str,
        end: End,
        arrival: Option<[i32; 2]>,
        departure: Option<[i32; 2]>,
    ) {
        out.inside(name, ['{', '}'], |out| {
            match end {
                End::Place(name, _) => out.text("name", name),
                End::Call(c) => {
                    let stop = self.stop(c.stop);
                    out.text("name", &stop.name);
                    out.text("stopId", &c.stop.to_string());
                    out.text("parentId", &stop.station.to_string());
                    out.known("scheduledTrack", &stop.platform);
                    out.known("track", c.platform.as_deref().unwrap_or(&stop.platform));
                    if c.skipped {
                        out.plain("cancelled", true);
                    }
                }
            }
            out.degrees(self.at(&end));
            for (time, names) in
                [(arrival, ["arrival", "scheduledArrival"]), (departure, ["departure", "scheduledDeparture"])]
            {
                if let Some(time) = time {
                    names.iter().zip(time).for_each(|(n, t)| out.text(n, &iso(t)));
                }
            }
        });
    }

    fn walk(&self, out: &mut Json, [from, to]: [End; 2], start: i32, end: i32) {
        out.inside("", ['{', '}'], |out| {
            out.text("mode", "WALK");
            self.end(out, "from", from, None, Some([start; 2]));
            self.end(out, "to", to, Some([end; 2]), None);
            out.plain("duration", (end - start) * 60);
            for (name, t) in [
                ("startTime", start),
                ("endTime", end),
                ("scheduledStartTime", start),
                ("scheduledEndTime", end),
            ] {
                out.text(name, &iso(t));
            }
            out.plain("realTime", false);
            line(out);
        });
    }

    fn journey(&self, out: &mut Json, plan: &Plan, j: &Journey, rides: &[TripView]) {
        summary(out, j.departure, j.arrival, j.legs.len() - 1);
        out.inside("legs", ['[', ']'], |out| {
            let mut last = End::Place("START", plan.from);
            let mut now = j.departure;
            for (leg, ride) in j.legs.iter().zip(rides) {
                let (from, to) = (leg.from.1 as usize, leg.to.1 as usize);
                let Some(calls) = ride.calls.get(from..=to) else { continue };
                // the walk, or the change; it ends when the vehicle leaves, or when it takes no longer
                let on = End::Call(&calls[0]);
                let there = now + minutes(metres(self.at(&last), self.at(&on)));
                let there = if let End::Place(..) = last { leg.departure } else { there.min(leg.departure) };
                self.walk(out, [last, on], now, there);
                self.ride(out, ride, leg.from.1, calls, (leg.line, leg.trip, leg.day));
                last = End::Call(&calls[calls.len() - 1]);
                now = leg.arrival;
            }
            self.walk(out, [last, End::Place("END", plan.to)], now, j.arrival);
        });
    }

    /// One leg, or several where the vehicle goes on under another name.
    fn ride(&self, out: &mut Json, ride: &TripView, first: u16, calls: &[Call], trip: (u32, u32, u8)) {
        let end = first as usize + calls.len() - 1;
        for (i, (part, texts)) in ride.parts.iter().enumerate() {
            let from = (part.pos).max(first) as usize;
            let to = ride.parts.get(i + 1).map_or(end, |p| end.min(p.0.pos as usize));
            if from >= to {
                continue;
            }
            let calls = &calls[from - first as usize..=to - first as usize];
            let (on, off) = (&calls[0], &calls[calls.len() - 1]);
            let of = |c: &Call| {
                let both = |f: fn((i32, i32)) -> i32| Some([f(c.expected), f(c.planned)]);
                (both(|t| t.0), both(|t| t.1))
            };
            let [name, agency, color, text_color, sign, short] = texts;
            out.inside("", ['{', '}'], |out| {
                out.text("mode", MODES[(part.class as usize).min(MODES.len() - 1)]);
                self.end(out, "from", End::Call(on), None, of(on).1);
                self.end(out, "to", End::Call(off), of(off).0, None);
                out.plain("duration", (off.expected.0 - on.expected.1) * 60);
                out.text("startTime", &iso(on.expected.1));
                out.text("endTime", &iso(off.expected.0));
                out.text("scheduledStartTime", &iso(on.planned.1));
                out.text("scheduledEndTime", &iso(off.planned.0));
                out.plain("realTime", ride.news);
                if from > first as usize {
                    out.plain("interlineWithPreviousLeg", true);
                }
                out.known("headsign", sign);
                out.known("routeColor", color);
                out.known("routeTextColor", text_color);
                out.known("agencyName", agency);
                out.known("routeShortName", name);
                out.known("tripShortName", short);
                out.known("displayName", name);
                out.text("tripId", &format!("{:016x}_{}_{}_{}", self.release, trip.0, trip.1, trip.2));
                if ride.cancelled {
                    out.plain("cancelled", true);
                }
                out.inside("intermediateStops", ['[', ']'], |out| {
                    for c in &calls[1..calls.len() - 1] {
                        self.end(out, "", End::Call(c), of(c).0, of(c).1);
                    }
                });
                line(out);
            });
        }
    }
}

/// No way known: the apps then draw it from stop to stop.
fn line(out: &mut Json) {
    out.inside("legGeometry", ['{', '}'], |out| {
        out.text("points", "");
        out.plain("precision", 6);
        out.plain("length", 0);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_are_read_as_they_are_written() {
        for t in [0, 29_985_540, 30_066_719, 28_401_120, 29_743_199] {
            assert_eq!(minutes_of(&iso(t)), Some(t));
        }
        assert_eq!(iso(29_985_540), "2027-01-05T07:00:00Z");
        assert_eq!(minutes_of("2027-01-05T07:00:59.999Z"), Some(29_985_540));
        for wrong in
            ["", "2027-01-05T07:00:00", "2027-13-05T07:00Z", "2027-01-05 07:00Z", "20é7-01-05T07:00Z"]
        {
            assert_eq!(minutes_of(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn what_it_cannot_do_is_refused() {
        let ask = |more: &str| parse(&format!("fromPlace=49.6%2C6.13&toPlace=49.84,6.1&{more}"));
        let plan =
            ask("time=2027-01-05T07:00:00.000Z&transitModes=BUS,TRAM&arriveBy=true&maxPreTransitTime=2700")
                .unwrap();
        assert_eq!((plan.from, plan.when), ((4_960_000, 613_000), When::ArriveBy(29_985_540)));
        assert_eq!((plan.classes, plan.walk), (1 << 9 | 1 << 10, [45, 15, 30]));
        assert_eq!(ask("pageCursor=EARLIER%7C1799132400").unwrap().when, When::Before(29_985_540));
        for (more, why) in [
            ("preTransitModes=WALK,RENTAL", "preTransitModes: only on foot"),
            ("pedestrianProfile=WHEELCHAIR", "no step-free walks yet"),
            ("via=1", "via is unknown"),
            ("time=%zz", "time is wrong"),
            ("transitModes=ROCKET", "transitModes is wrong"),
        ] {
            assert_eq!(ask(more).err().as_deref(), Some(why));
        }
        assert_eq!(String::from_utf8(error("a \"b\"\n")).unwrap(), "{\"error\":\"a \\\"b\\\"\\u000a\"}");
    }
}
