//! Reads the timetable of one GTFS folder. The rules are nigiri's (work/transit/notes/nigiri-rules.md) where GTFS leaves a
//! choice, so that answers can be compared; what differs on purpose says so.

use std::collections::HashMap;
use std::path::Path;
use std::process::Command;

use crate::csv::{Table, minutes};
use crate::model::{NONE, Numbered, Pattern, Route, Stop, Timetable, Trip, date, day_number};
use crate::seated;

/// Class of vehicle (nigiri's `clasz`, the filters of our apps) of a GTFS route type.
pub fn class(kind: u32) -> u8 {
    match kind {
        1100..=1199 => 0,                                       // air
        101 => 1,                                               // high speed
        102 | 104 | 114 => 2,                                   // long distance
        200..=202 | 205..=207 | 209 => 3,                       // coach
        105 => 4,                                               // night train
        1551 => 5,                                              // ride sharing
        2 | 100 | 103 | 106..=108 | 110..=113 | 115 | 117 => 6, // regional
        109 | 403 | 404 => 7,                                   // suburban
        1 | 400..=402 => 8,                                     // underground
        0 | 900..=906 => 9,                                     // tram
        3 | 11 | 203 | 204 | 208 | 700..=714 | 716 | 800 => 10, // bus
        4 | 1000..=1099 | 1200..=1299 => 11,                    // ship
        715 | 1500..=1507 => 12,                                // on demand
        5 | 7 | 116 | 1400 => 13,                               // funicular
        6 | 1300..=1302 | 1304 | 1306 | 1307 => 14,             // cable car
        _ => 15,
    }
}

/// Minutes that `zone` is ahead of UTC at noon of each day: GTFS counts times from twelve hours before noon.
fn offsets(zone: &str, first: i64, days: u32) -> Vec<i16> {
    let at = |day: i64| -> i16 {
        let (y, m, d) = date(day);
        let out = Command::new("date")
            .env("TZ", zone)
            .args(["-d", &format!("{y}-{m:02}-{d:02} 12:00"), "+%z"])
            .output();
        let text = String::from_utf8(out.expect("the program `date`").stdout).expect("text");
        let v: i16 = text.trim().parse().expect("like +0100");
        v / 100 * 60 + v % 100
    };
    // the clock changes at most once in two months
    let (from, to) = (at(first), at(first + days as i64 - 1));
    let mut lo = 0;
    if from != to {
        let mut hi = days as i64 - 1;
        while hi - lo > 1 {
            let mid = (lo + hi) / 2;
            if at(first + mid) == from { lo = mid } else { hi = mid }
        }
    } else {
        lo = days as i64;
    }
    (0..days as i64).map(|d| if d <= lo { from } else { to }).collect()
}

/// What a row of stop_times.txt says.
#[derive(Clone, Copy)]
struct Row {
    sequence: u32,
    stop: u32,
    arrival: Option<i32>,
    departure: Option<i32>,
    flags: u8,
}

struct Raw {
    route: u32,
    days: u64,
    sign: u32,
    able: u8,
    block: Vec<u8>,
}

/// Arrival and departure per row, what is missing spread evenly between its neighbours. `None`: no time at an end.
fn times(rows: &[Row]) -> Option<Vec<(i32, i32)>> {
    let known = |r: &Row| r.arrival.or(r.departure).map(|a| (a, r.departure.unwrap_or(a)));
    let mut out: Vec<(i32, i32)> = Vec::with_capacity(rows.len());
    known(rows.last()?)?;
    let mut last = 0;
    for (i, r) in rows.iter().enumerate() {
        let Some(now) = known(r) else {
            if i == 0 {
                return None;
            }
            out.push((0, 0));
            continue;
        };
        for j in last + 1..i {
            let share = (now.0 - out[last].1) as f64 * (j - last) as f64 / (i - last) as f64;
            let t = out[last].1 + share.round() as i32;
            out[j] = (t, t);
        }
        out.push(now);
        last = i;
    }
    Some(out)
}

impl Timetable {
    pub fn load(dir: &Path, first: u32, days: u32) -> Timetable {
        let mut tt = Timetable { first_day: day_number(first), ..Default::default() };
        let open = |name: &str| Table::open(&dir.join(name));
        let need = |name: &str| open(name).unwrap_or_else(|| panic!("no {name} in {}", dir.display()));

        // stops; entrances and other places inside stations are none
        let mut stop_ids: HashMap<Vec<u8>, u32> = HashMap::new();
        let mut parents = Vec::new();
        let mut t = need("stops.txt");
        let c = [
            "stop_id",
            "stop_name",
            "stop_lat",
            "stop_lon",
            "parent_station",
            "platform_code",
            "location_type",
        ]
        .map(|n| t.col(n));
        while t.next() {
            if matches!(t.num(c[6]), Some(2 | 3)) {
                continue;
            }
            stop_ids.insert(t.get(c[0]).to_vec(), tt.stops.len() as u32);
            parents.push(t.get(c[4]).trim_ascii().to_vec());
            tt.stops.push(Stop {
                id: t.str(c[0]),
                name: t.str(c[1]),
                platform: t.str(c[5]),
                lat: t.float(c[2]),
                lon: t.float(c[3]),
                parent: NONE,
                feed: 0,
            });
        }
        for (s, p) in tt.stops.iter_mut().zip(&parents) {
            s.parent = stop_ids.get(p).copied().unwrap_or(NONE);
        }

        // agencies; one time zone for the feed, like nigiri
        let mut agencies: HashMap<Vec<u8>, String> = HashMap::new();
        let mut t = need("agency.txt");
        let c = ["agency_id", "agency_name", "agency_timezone"].map(|n| t.col(n));
        while t.next() {
            if tt.zones.is_empty() {
                tt.zones.push(offsets(&t.str(c[2]), tt.first_day, days));
            }
            agencies.insert(t.get(c[0]).to_vec(), t.str(c[1]));
        }

        let mut route_ids: HashMap<Vec<u8>, u32> = HashMap::new();
        let mut t = need("routes.txt");
        let c = [
            "route_id",
            "route_short_name",
            "route_long_name",
            "route_type",
            "agency_id",
            "route_color",
            "route_text_color",
        ]
        .map(|n| t.col(n));
        while t.next() {
            route_ids.insert(t.get(c[0]).to_vec(), tt.routes.len() as u32);
            let short = t.str(c[1]);
            let only = || if agencies.len() == 1 { agencies.values().next().cloned() } else { None };
            tt.routes.push(Route {
                id: t.str(c[0]),
                name: if short.is_empty() { t.str(c[2]) } else { short },
                agency: agencies.get(t.get(c[4])).cloned().or_else(only).unwrap_or_default(),
                color: t.str(c[5]),
                text_color: t.str(c[6]),
                class: class(t.num(c[3]).unwrap_or(0)),
                zone: 0,
            });
        }

        // days
        let mut services: HashMap<Vec<u8>, u64> = HashMap::new();
        let day0 = tt.first_day;
        if let Some(mut t) = open("calendar.txt") {
            let week = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
            let c = week.map(|n| t.col(n));
            let (id, from, to) = (t.col("service_id"), t.col("start_date"), t.col("end_date"));
            while t.next() {
                let (Some(a), Some(b)) = (t.num(from), t.num(to)) else { continue };
                let (a, b) = (day_number(a), day_number(b));
                let runs = |d: &i64| {
                    let day = day0 + d;
                    day >= a && day <= b && t.num(c[(day + 3).rem_euclid(7) as usize]) == Some(1)
                };
                let set = (0..days as i64).filter(runs).fold(0u64, |m, d| m | 1 << d);
                services.insert(t.get(id).to_vec(), set);
            }
        }
        if let Some(mut t) = open("calendar_dates.txt") {
            let c = ["service_id", "date", "exception_type"].map(|n| t.col(n));
            while t.next() {
                let Some(d) = t.num(c[1]) else { continue };
                let d = day_number(d) - day0;
                if (0..days as i64).contains(&d) {
                    let m = services.entry(t.get(c[0]).to_vec()).or_default();
                    if t.num(c[2]) == Some(1) { *m |= 1 << d } else { *m &= !(1 << d) }
                }
            }
        }

        // trips
        let mut texts = Numbered::<String>::default();
        let mut trip_ids: HashMap<Vec<u8>, u32> = HashMap::new();
        let mut raws: Vec<Raw> = Vec::new();
        let mut t = need("trips.txt");
        let c = [
            "trip_id",
            "route_id",
            "service_id",
            "trip_headsign",
            "block_id",
            "wheelchair_accessible",
            "bikes_allowed",
            "trip_short_name",
        ]
        .map(|n| t.col(n));
        while t.next() {
            let days = services.get(t.get(c[2])).copied().unwrap_or(0);
            let Some(route) = route_ids.get(t.get(c[1])) else { continue };
            if days == 0 || trip_ids.contains_key(t.get(c[0])) {
                continue;
            }
            // where the feed says nothing, bicycles may come along in trams, trains and ships of the region
            let usual = matches!(tt.routes[*route as usize].class, 6..=9 | 11);
            let bikes = t.num(c[6]).filter(|b| *b != 0).map_or(usual, |b| b == 1);
            trip_ids.insert(t.get(c[0]).to_vec(), raws.len() as u32);
            raws.push(Raw {
                route: *route,
                days,
                sign: texts.of(format!("{}\n{}", t.str(c[3]).replace('\n', " "), t.str(c[7]))),
                able: (t.num(c[5]) == Some(1)) as u8 | (bikes as u8) << 1,
                block: t.get(c[4]).trim_ascii().to_vec(),
            });
            tt.trip_ids.push(t.str(c[0]));
        }

        // runs of a trip instead of one departure: (first, last, minutes between)
        let mut frequencies: HashMap<u32, Vec<(i32, i32, i32)>> = HashMap::new();
        if let Some(mut t) = open("frequencies.txt") {
            let c = ["trip_id", "start_time", "end_time", "headway_secs"].map(|n| t.col(n));
            while t.next() {
                let (from, to) = (minutes(t.get(c[1])), minutes(t.get(c[2])));
                let step = t.num(c[3]).map(|s| ((s as f64 / 60.0).round() as i32).max(1));
                let (Some(trip), Some(from), Some(to), Some(step)) =
                    (trip_ids.get(t.get(c[0]).trim_ascii()), from, to, step)
                else {
                    continue;
                };
                frequencies.entry(*trip).or_default().push((from, to, step));
            }
        }

        // stop times: the rows of a trip are together, or the trip is split and that is reported
        let (mut patterns, mut profiles) =
            (Numbered::<Pattern>::default(), Numbered::<Box<[(i16, i16)]>>::default());
        let mut done = vec![false; raws.len()];
        let mut split = 0;
        let mut finish = |trip: u32, rows: &mut Vec<Row>, trips: &mut Vec<Trip>| {
            if std::mem::replace(&mut done[trip as usize], true) {
                split += 1;
                return;
            }
            rows.sort_by_key(|r| r.sequence);
            if rows.len() < 2 {
                return;
            }
            let Some(times) = times(rows) else { return };
            let start = times[0].1;
            let mut now = 0;
            let profile = times.iter().enumerate().map(|(i, (a, d))| {
                let a = if i == 0 { 0 } else { (a - start).max(now) };
                let d = if i == 0 { 0 } else { (d - start).max(a) };
                now = d;
                (a as i16, d as i16)
            });
            let profile = profiles.of(profile.collect());
            let raw = &raws[trip as usize];
            let pattern = patterns.of(Pattern {
                stops: rows.iter().map(|r| r.stop).collect(),
                flags: rows.iter().map(|r| r.flags).collect(),
                route: raw.route,
            });
            let trip =
                Trip { pattern, profile, start, days: raw.days, id: trip, sign: raw.sign, able: raw.able };
            match frequencies.get(&trip.id) {
                None => trips.push(trip),
                Some(list) => {
                    for (from, to, step) in list {
                        trips.extend(
                            (*from..*to).step_by(*step as usize).map(|start| Trip { start, ..trip.clone() }),
                        );
                    }
                }
            }
        };
        let mut t = need("stop_times.txt");
        let c = [
            "trip_id",
            "stop_sequence",
            "stop_id",
            "arrival_time",
            "departure_time",
            "pickup_type",
            "drop_off_type",
        ]
        .map(|n| t.col(n));
        let (mut current, mut last_id, mut rows): (Option<u32>, Vec<u8>, Vec<Row>) = Default::default();
        while t.next() {
            if t.get(c[0]) != last_id.as_slice() {
                if let Some(trip) = current {
                    finish(trip, &mut rows, &mut tt.trips);
                }
                rows.clear();
                last_id.clear();
                last_id.extend_from_slice(t.get(c[0]));
                current = trip_ids.get(&last_id).copied();
            }
            if current.is_some() {
                let Some(stop) = stop_ids.get(t.get(c[2])) else { continue };
                let may = |col| (t.num(col) != Some(1)) as u8;
                rows.push(Row {
                    sequence: t.num(c[1]).unwrap_or(0),
                    stop: *stop,
                    arrival: minutes(t.get(c[3])),
                    departure: minutes(t.get(c[4])),
                    flags: may(c[5]) | may(c[6]) << 1,
                });
            }
        }
        if let Some(trip) = current {
            finish(trip, &mut rows, &mut tt.trips);
        }
        if split > 0 {
            eprintln!("{split} trips with rows in several places: only the first part read");
        }
        (tt.patterns, tt.profiles, tt.texts) = (patterns.list(), profiles.list(), texts.list());

        let mut seated = Vec::new();
        if let Some(mut t) = open("transfers.txt") {
            let c = [
                "from_stop_id",
                "to_stop_id",
                "transfer_type",
                "min_transfer_time",
                "from_trip_id",
                "to_trip_id",
            ]
            .map(|n| t.col(n));
            while t.next() {
                match t.num(c[2]) {
                    Some(3) => {}
                    Some(4) => {
                        let ids = (trip_ids.get(t.get(c[4])), trip_ids.get(t.get(c[5])));
                        if let (Some(a), Some(b)) = ids {
                            seated.push((*a, *b));
                        }
                    }
                    _ => {
                        let (Some(a), Some(b)) = (stop_ids.get(t.get(c[0])), stop_ids.get(t.get(c[1])))
                        else {
                            continue;
                        };
                        tt.transfers.push((*a, *b, t.num(c[3]).unwrap_or(0)));
                    }
                }
            }
        }
        let mut blocks: HashMap<&[u8], Vec<u32>> = HashMap::new();
        for (i, r) in raws.iter().enumerate().filter(|(_, r)| !r.block.is_empty()) {
            blocks.entry(&r.block).or_default().push(i as u32);
        }
        let mut blocks: Vec<Vec<u32>> = blocks.into_values().filter(|b| b.len() > 1).collect();
        blocks.sort_unstable();
        seated::join(&mut tt, seated, blocks, |id| frequencies.contains_key(&id));
        tt
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_times_are_spread_evenly() {
        let row = |t: Option<i32>| Row { sequence: 0, stop: 0, arrival: t, departure: t, flags: 3 };
        let rows = |t: &[Option<i32>]| t.iter().map(|t| row(*t)).collect::<Vec<_>>();
        assert_eq!(
            times(&rows(&[Some(5), None, None, Some(11)])).unwrap(),
            [(5, 5), (7, 7), (9, 9), (11, 11)]
        );
        assert_eq!(times(&rows(&[None, Some(1)])), None);
        assert_eq!(times(&rows(&[Some(1), None])), None);
    }

    #[test]
    fn the_clock_changes_in_the_middle() {
        let o = offsets("Europe/Amsterdam", day_number(20270320), 20);
        // summer time starts on 28 March 2027
        assert_eq!((o[7], o[8]), (60, 120));
        assert_eq!(offsets("Europe/London", day_number(20270101), 3), [0, 0, 0]);
    }
}
