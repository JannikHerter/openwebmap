//! A timetable as patterns (stop sequences), time profiles and trips, for up to 64 days.

use std::collections::HashMap;
use std::path::Path;

use crate::csv::{Table, minutes};

pub const NONE: u32 = u32::MAX;

pub struct Stop {
    pub id: String,
    pub name: String,
    pub lat: f64,
    pub lon: f64,
    pub parent: u32,
}

#[derive(Clone, PartialEq, Eq, Hash)]
pub struct Pattern {
    pub stops: Box<[u32]>,
    /// bit 0: people may get on, bit 1: off
    pub flags: Box<[u8]>,
    pub route: u32,
}

#[derive(Clone, Copy)]
pub struct Trip {
    pub pattern: u32,
    pub profile: u32,
    /// first departure, minutes of the service day (UTC offset applied)
    pub start: i32,
    /// bit i: runs on day i
    pub days: u64,
    pub id: u32,
}

pub struct Route {
    pub id: String,
    pub name: String,
    pub kind: u32,
}

#[derive(Default)]
pub struct Timetable {
    pub stops: Vec<Stop>,
    pub routes: Vec<Route>,
    pub patterns: Vec<Pattern>,
    /// arrival and departure per stop, relative to the first departure
    pub profiles: Vec<Box<[(i16, i16)]>>,
    pub trips: Vec<Trip>,
    pub trip_ids: Vec<String>,
    /// day 0 as a day number
    pub first_day: i64,
    /// from stop, to stop, seconds
    pub transfers: Vec<(u32, u32, u32)>,
}

/// Days since 1970-01-01.
pub fn day_number(yyyymmdd: u32) -> i64 {
    let (y, m, d) = ((yyyymmdd / 10000) as i64, (yyyymmdd / 100 % 100) as i64, (yyyymmdd % 100) as i64);
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468
}

fn intern<K: std::hash::Hash + Eq + Clone>(map: &mut HashMap<K, u32>, list: &mut Vec<K>, k: K) -> u32 {
    if let Some(i) = map.get(&k) {
        return *i;
    }
    list.push(k.clone());
    map.insert(k, list.len() as u32 - 1);
    list.len() as u32 - 1
}

impl Timetable {
    /// `utc`: minutes to add to local time to get UTC (Central Europe in winter: -60).
    pub fn load(dir: &Path, first: u32, days: u32, utc: i32) -> Timetable {
        let mut tt = Timetable { first_day: day_number(first), ..Default::default() };
        // stops
        let mut stop_ids: HashMap<Vec<u8>, u32> = HashMap::new();
        let mut t = Table::open(&dir.join("stops.txt")).expect("stops.txt");
        let c = ["stop_id", "stop_name", "stop_lat", "stop_lon", "parent_station"].map(|n| t.col(n));
        let mut parents = Vec::new();
        while t.next() {
            stop_ids.insert(t.get(c[0]).to_vec(), tt.stops.len() as u32);
            parents.push(t.get(c[4]).to_vec());
            tt.stops.push(Stop {
                id: t.str(c[0]),
                name: t.str(c[1]),
                lat: t.float(c[2]),
                lon: t.float(c[3]),
                parent: NONE,
            });
        }
        for (s, p) in tt.stops.iter_mut().zip(&parents) {
            s.parent = stop_ids.get(p).copied().unwrap_or(NONE);
        }
        // routes
        let mut route_ids: HashMap<Vec<u8>, u32> = HashMap::new();
        let mut t = Table::open(&dir.join("routes.txt")).expect("routes.txt");
        let c = ["route_id", "route_short_name", "route_type"].map(|n| t.col(n));
        while t.next() {
            route_ids.insert(t.get(c[0]).to_vec(), tt.routes.len() as u32);
            tt.routes.push(Route { id: t.str(c[0]), name: t.str(c[1]), kind: t.num(c[2]).unwrap_or(3) });
        }
        // days
        let mut services: HashMap<Vec<u8>, u64> = HashMap::new();
        let day0 = tt.first_day;
        if let Some(mut t) = Table::open(&dir.join("calendar.txt")) {
            let week = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
            let c = week.map(|n| t.col(n));
            let (id, from, to) = (t.col("service_id"), t.col("start_date"), t.col("end_date"));
            while t.next() {
                let (a, b) = (day_number(t.num(from).unwrap()), day_number(t.num(to).unwrap()));
                let mut m = 0u64;
                for d in 0..days as i64 {
                    let day = day0 + d;
                    if day >= a && day <= b && t.num(c[(day + 3).rem_euclid(7) as usize]) == Some(1) {
                        m |= 1 << d;
                    }
                }
                services.insert(t.get(id).to_vec(), m);
            }
        }
        if let Some(mut t) = Table::open(&dir.join("calendar_dates.txt")) {
            let c = ["service_id", "date", "exception_type"].map(|n| t.col(n));
            while t.next() {
                let d = day_number(t.num(c[1]).unwrap()) - day0;
                if (0..days as i64).contains(&d) {
                    let m = services.entry(t.get(c[0]).to_vec()).or_default();
                    if t.num(c[2]) == Some(1) { *m |= 1 << d } else { *m &= !(1 << d) }
                }
            }
        }
        // trips
        struct Raw {
            route: u32,
            days: u64,
        }
        let mut trip_ids: HashMap<Vec<u8>, u32> = HashMap::new();
        let mut raws = Vec::new();
        let mut t = Table::open(&dir.join("trips.txt")).expect("trips.txt");
        let c = ["trip_id", "route_id", "service_id"].map(|n| t.col(n));
        while t.next() {
            let days = services.get(t.get(c[2])).copied().unwrap_or(0);
            if days == 0 {
                continue;
            }
            trip_ids.insert(t.get(c[0]).to_vec(), raws.len() as u32);
            raws.push(Raw { route: route_ids[t.get(c[1])], days });
            tt.trip_ids.push(t.str(c[0]));
        }
        // stop times: rows of a trip are together, or the trip is split and that is reported
        let mut t = Table::open(&dir.join("stop_times.txt")).expect("stop_times.txt");
        let c = ["trip_id", "stop_sequence", "stop_id", "arrival_time", "departure_time", "pickup_type", "drop_off_type"]
            .map(|n| t.col(n));
        let (mut patterns, mut profiles) = (HashMap::new(), HashMap::new());
        let mut done = vec![false; raws.len()];
        let mut split = 0;
        let mut current: Option<u32> = None;
        let mut last_id: Vec<u8> = Vec::new();
        let mut rows: Vec<(u32, u32, Option<i32>, Option<i32>, u8)> = Vec::new();
        let mut finish = |tt: &mut Timetable, trip: u32, rows: &mut Vec<(u32, u32, Option<i32>, Option<i32>, u8)>| {
            if std::mem::replace(&mut done[trip as usize], true) {
                split += 1;
                return;
            }
            rows.sort_unstable_by_key(|r| r.0);
            if rows.len() < 2 {
                return;
            }
            let mut times: Vec<Option<(i32, i32)>> =
                rows.iter().map(|r| r.2.or(r.3).map(|a| (a, r.3.unwrap_or(a)))).collect();
            // times between two given ones: evenly
            let mut last = 0;
            for i in 0..times.len() {
                if let Some(b) = times[i] {
                    if let Some(a) = times[last] {
                        for j in last + 1..i {
                            let t = a.1 + (b.0 - a.1) * (j - last) as i32 / (i - last) as i32;
                            times[j] = Some((t, t));
                        }
                    }
                    last = i;
                }
            }
            if times.iter().any(|t| t.is_none()) {
                return;
            }
            let start = times[0].unwrap().1;
            let mut now = 0;
            let profile: Box<[(i16, i16)]> = times
                .iter()
                .enumerate()
                .map(|(i, t)| {
                    let (a, d) = t.unwrap();
                    let a = if i == 0 { 0 } else { (a - start).max(now) };
                    let d = if i == 0 { 0 } else { (d - start).max(a) };
                    now = d;
                    (a as i16, d as i16)
                })
                .collect();
            let raw = &raws[trip as usize];
            let pattern = Pattern {
                stops: rows.iter().map(|r| r.1).collect(),
                flags: rows.iter().map(|r| r.4).collect(),
                route: raw.route,
            };
            let pattern = intern(&mut patterns, &mut tt.patterns, pattern);
            let profile = intern(&mut profiles, &mut tt.profiles, profile);
            tt.trips.push(Trip { pattern, profile, start: start + utc, days: raw.days, id: trip });
        };
        while t.next() {
            if t.get(c[0]) != last_id.as_slice() {
                if let Some(trip) = current {
                    finish(&mut tt, trip, &mut rows);
                }
                rows.clear();
                last_id.clear();
                last_id.extend_from_slice(t.get(c[0]));
                current = trip_ids.get(&last_id).copied();
            }
            if current.is_some() {
                let no = |col| (t.num(col) == Some(1)) as u8;
                let flags = (no(c[5]) ^ 1) | (no(c[6]) ^ 1) << 1;
                rows.push((
                    t.num(c[1]).unwrap(),
                    stop_ids[t.get(c[2])],
                    minutes(t.get(c[3])),
                    minutes(t.get(c[4])),
                    flags,
                ));
            }
        }
        if let Some(trip) = current {
            finish(&mut tt, trip, &mut rows);
        }
        if split > 0 {
            eprintln!("{split} trips with rows in several places: only the first part read");
        }
        if let Some(mut t) = Table::open(&dir.join("transfers.txt")) {
            let c = ["from_stop_id", "to_stop_id", "transfer_type", "min_transfer_time"].map(|n| t.col(n));
            while t.next() {
                let (Some(a), Some(b)) = (stop_ids.get(t.get(c[0])), stop_ids.get(t.get(c[1]))) else { continue };
                if !matches!(t.num(c[2]), Some(3 | 4)) {
                    tt.transfers.push((*a, *b, t.num(c[3]).unwrap_or(0)));
                }
            }
        }
        tt
    }
}
