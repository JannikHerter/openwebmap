//! Questions and answers as JSON, for the apps.
//!
//! ```text
//! {"from": [6.1296, 49.6116], "to": [5.98, 49.4958], "now": 1798000000000}
//! {"release": "…", "live": null, "from": {"away": 4, "missed": null}, "to": {"away": 812, "missed": {"away": 9, "why": "closed"}},
//!  "route": {"time": 1409.2, "length": 19736, "cost": 1691.9, "hours": false, "line": "…"}, "work": …}
//! ```
//!
//! `from` and `to` say how many metres from the place asked for the route begins or ends, and whether a nearer road
//! was `missed` because it is `closed` now or an `island`, which no road leads to or away from: then the place itself can't be
//! reached that way. Null: no road within some kilometres. `hours`: the route has a road or a turn on it that is
//! closed at certain hours; the engine doesn't know them, so a server has to say.
//!
//! For the times to several places at once (at most [`MOST`]), without the ways, `to` has all their coordinates. They
//! are from and to the nearest roads that aren't islands, and say nothing of the above. `cost` is what the driver
//! minds, in seconds too.
//!
//! ```text
//! {"from": [6.1296, 49.6116], "to": [5.98, 49.4958, 6.07, 49.52]}
//! {"release": "…", "live": null, "times": [{"time": 1409.2, "cost": 1691.9}, null]}
//! ```
//!
//! `"vehicle": "bike-city"` asks for another one than a car ([`Vehicle::NAMES`]).
//!
//! `now` is the time on the asker's clock, UTC in milliseconds. Trips by car take closed roads and measured speeds
//! into account if the engine has a [`Frame`] that isn't much older; `live` says when that was made, or null. The times
//! to several places then are estimates, mostly within some percent of the route's.
//!
//! Places are longitude and latitude, times seconds, lengths metres, the line an encoded polyline with six digits.
//! `route` is null if there is no way or no road near an end. A question with something this engine doesn't know
//! (yet) is refused with `{"error": "…"}` instead of being answered as if it weren't there.

use crate::data::Data;
use crate::live::Frame;
use crate::route::many::{Many, ManyJob, Trip};
use crate::route::{Answer, Place, Request, RouteJob};
use crate::snap::Why;
use crate::vehicle::Vehicle;
use owm_graph::shapes::Point;
use owm_store::{Job, Step, Store};
use std::fmt::Write;
use std::rc::Rc;

/// A question's fields: a text, or a number or a list of numbers.
fn fields(text: &str) -> Option<Vec<(&str, &str, Vec<f64>)>> {
    let mut rest = text.trim().strip_prefix('{')?.strip_suffix('}')?.trim();
    let mut out = Vec::new();
    while !rest.is_empty() {
        let (name, after) = rest.strip_prefix('"')?.split_once('"')?;
        let after = after.trim_start().strip_prefix(':')?.trim_start();
        let after = if let Some(after) = after.strip_prefix('"') {
            let (word, after) = after.split_once('"')?;
            out.push((name, word, Vec::new()));
            after
        } else {
            let (list, after) = match after.strip_prefix('[') {
                Some(l) => l.split_once(']')?,
                None => after.split_at(after.find(',').unwrap_or(after.len())),
            };
            let numbers = list.split(',').map(|v| v.trim().parse::<f64>().ok().filter(|v| v.is_finite()));
            out.push((name, "", numbers.collect::<Option<_>>()?));
            after
        };
        rest = after.trim_start();
        if let Some(more) = rest.strip_prefix(',') {
            rest = more.trim_start();
            if rest.is_empty() {
                return None;
            }
        } else if !rest.is_empty() {
            return None;
        }
    }
    Some(out)
}

fn point(v: &[f64]) -> Option<Point> {
    let &[lon, lat] = v else { return None };
    let inside = lon.abs() <= 180.0 && lat.abs() <= 85.0;
    inside.then(|| ((lon * 1e6).round() as i32, (lat * 1e6).round() as i32))
}

/// The most destinations of one question: as many pairs as our Valhalla answers at once.
pub const MOST: usize = 100;

/// The question, and what time it is for whoever asks, UTC in milliseconds.
pub fn parse(text: &str) -> Result<(Many, Option<u64>), String> {
    let (mut from, mut to, mut vehicle) = (None, None, Vehicle::default());
    let mut now = None;
    for (name, word, v) in fields(text).ok_or("not a question")? {
        let wrong = || format!("{name} is wrong");
        if v.is_empty() && matches!(name, "from" | "to" | "now") {
            return Err(wrong());
        }
        match name {
            "from" => from = Some(point(&v).ok_or_else(wrong)?),
            "to" => {
                let places: Option<Vec<Point>> = v.chunks(2).map(point).collect();
                to = Some(places.filter(|p| p.len() <= MOST).ok_or_else(wrong)?);
            }
            "vehicle" => vehicle = Vehicle::named(word).ok_or_else(wrong)?,
            "now" => match v[..] {
                [ms] if ms >= 0.0 => now = Some(ms as u64),
                _ => return Err(wrong()),
            },
            _ => return Err(format!("{} is unknown", name.escape_default().to_string().replace('\\', ""))),
        }
    }
    let (from, to) = (from.ok_or("from is missing")?, to.ok_or("to is missing")?);
    Ok((Many { from, to, vehicle }, now))
}

/// Google's encoded polyline, with six digits.
pub fn polyline(line: &[Point], out: &mut String) {
    let mut last = (0, 0);
    for p in line {
        for d in [p.1 - last.1, p.0 - last.0] {
            let mut v = (d << 1 ^ d >> 31) as u32;
            while v >= 32 {
                out.push(char::from((v & 31 | 32) as u8 + 63));
                v >>= 5;
            }
            out.push(char::from(v as u8 + 63));
        }
        last = *p;
    }
}

fn seconds(ms: u32) -> String {
    format!("{}.{}", ms / 1000, ms / 100 % 10)
}

/// `live`: when the live file was made that the times take into account.
pub fn write_times(release: &str, live: Option<u64>, trips: &[Option<Trip>]) -> String {
    let live = live.map_or("null".into(), |at| at.to_string());
    let one = |t: &Option<Trip>| match t {
        Some(t) => format!("{{\"time\":{},\"cost\":{}}}", seconds(t.time), seconds(t.cost)),
        None => "null".into(),
    };
    let all: Vec<String> = trips.iter().map(one).collect();
    format!("{{\"release\":\"{release}\",\"live\":{live},\"times\":[{}]}}", all.join(","))
}

/// `live`: when the live file was made that the route takes into account.
pub fn write(release: &str, live: Option<u64>, places: [Option<Place>; 2], a: &Answer) -> String {
    let live = live.map_or("null".into(), |at| at.to_string());
    let [from, to] = places.map(|p| {
        let Some(p) = p else { return "null".into() };
        let missed = p.missed.map_or("null".into(), |(away, why)| {
            let why = if why == Why::Closed { "closed" } else { "island" };
            format!("{{\"away\":{away},\"why\":\"{why}\"}}")
        });
        format!("{{\"away\":{},\"missed\":{missed}}}", p.away)
    });
    let mut out =
        format!("{{\"release\":\"{release}\",\"live\":{live},\"from\":{from},\"to\":{to},\"route\":");
    let Some(r) = a else { return out + "null}" };
    let _ = write!(
        out,
        "{{\"time\":{},\"length\":{},\"cost\":{},\"hours\":{},\"line\":\"",
        seconds(r.time),
        r.length,
        seconds(r.cost),
        r.hours
    );
    let mut line = String::new();
    polyline(&r.line, &mut line);
    // the only one of its letters JSON wants escaped
    out += &line.replace('\\', "\\\\");
    let w = &r.work;
    let _ = write!(
        out,
        "\"}},\"work\":{{\"roads\":{},\"nodes\":{},\"arcs\":{},\"blocks\":{},\"states\":{}}}}}",
        r.roads.len(),
        w.nodes,
        w.arcs,
        w.blocks,
        w.states
    );
    out
}

/// A question as the apps ask it.
pub enum Asked {
    Refused(String),
    Route(Rc<Data>, Box<RouteJob>),
    Times(Rc<Data>, Box<ManyJob>),
}

impl Asked {
    /// `data`: the files for a vehicle, by its name. `live`: what is different now, for cars.
    pub fn new(data: impl Fn(&str) -> Option<Rc<Data>>, live: Option<Rc<Frame>>, request: &[u8]) -> Self {
        let ask = str::from_utf8(request).map_err(|_| "not a text".into()).and_then(parse);
        let ready = ask.and_then(|(m, now)| {
            let name = m.vehicle.name();
            Ok((data(name).ok_or_else(|| format!("no files for {name}"))?, m, now))
        });
        match ready {
            Ok((data, m, now)) => {
                let live = live.filter(|f| now.is_some_and(|now| f.fresh(now)));
                match m.to[..] {
                    [to] => {
                        let r = Request { from: m.from, to, vehicle: m.vehicle };
                        Asked::Route(data.clone(), Box::new(RouteJob::new(data, r).now(live)))
                    }
                    _ => Asked::Times(data.clone(), Box::new(ManyJob::new(data, m).now(live))),
                }
            }
            Err(e) => Asked::Refused(e),
        }
    }
}

impl Job for Asked {
    type Out = Vec<u8>;
    fn step(&mut self, s: &Store) -> Step<Vec<u8>> {
        match self {
            Asked::Refused(e) => Step::Done(format!("{{\"error\":\"{e}\"}}").into_bytes()),
            Asked::Route(data, job) => {
                named(data, s, job.step(s), |release, a| write(release, job.live(), job.places(), a))
            }
            Asked::Times(data, job) => {
                named(data, s, job.step(s), |release, a| write_times(release, job.live(), a))
            }
        }
    }
}

/// The answer as text, with the release's name. None from files that don't belong together.
fn named<T>(data: &Data, s: &Store, step: Step<T>, write: impl Fn(&str, &T) -> String) -> Step<Vec<u8>> {
    match step {
        Step::Load => Step::Load,
        Step::Failed => Step::Failed,
        Step::Done(a) => match (data.release(s), data.fits(s)) {
            (Ok(release), Ok(true)) => Step::Done(write(&release, &a).into_bytes()),
            _ => Step::Failed,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_question_is_read() {
        let (r, now) =
            parse("{\"from\": [6.1296, 49.6116], \"to\":[5.98,-49.4958] ,\"now\":1.7e12}").unwrap();
        assert_eq!(now, Some(1_700_000_000_000));
        let to = vec![(5_980_000, -49_495_800)];
        assert_eq!((r.from, r.to), ((6_129_600, 49_611_600), to));
        assert_eq!(parse("{\"from\":[1,2],\"to\":[1,2,3,4]}").unwrap().0.to.len(), 2);
        for name in Vehicle::NAMES {
            let r = parse(&format!("{{\"from\":[1,2],\"vehicle\":\"{name}\",\"to\":[1,2]}}")).unwrap();
            assert_eq!(r.0.vehicle.name(), name);
        }
    }

    #[test]
    fn what_it_does_not_know_is_refused() {
        let wrong = [
            ("", "not a question"),
            ("{\"from\":[1,2],}", "not a question"),
            ("{\"from\":[1,2]}", "to is missing"),
            ("{\"from\":[1,99],\"to\":[1,2]}", "from is wrong"),
            ("{\"from\":[1,2],\"to\":[1,2,3]}", "to is wrong"),
            ("{\"from\":[1,2],\"to\":[1,2],\"avoid\":1}", "avoid is unknown"),
            ("{\"from\":[1,2],\"to\":[1,2],\"avoid\":\"ferries\"}", "avoid is unknown"),
            ("{\"from\":[1,nan]}", "not a question"),
            ("{\"from\":[1,2],\"to\":[1,2],\"vehicle\":\"boat\"}", "vehicle is wrong"),
            ("{\"from\":[1,2],\"to\":\"here\"}", "to is wrong"),
        ];
        for (text, why) in wrong {
            assert_eq!(parse(text).unwrap_err(), why, "{text}");
        }
    }

    #[test]
    fn a_line_is_encoded_as_everywhere() {
        let mut out = String::new();
        polyline(&[(-120_200_000, 38_500_000), (-120_950_000, 40_700_000)], &mut out);
        assert_eq!(out, "_izlhA~rlgdF_{geC~ywl@");
    }
}
