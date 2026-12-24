//! The parsed timetable as one file: reading the GTFS text takes a minute for Germany.

use std::path::Path;

use crate::model::{Pattern, Route, Stop, Timetable, Trip};

#[derive(Default)]
struct W(Vec<u8>);
impl W {
    fn n(&mut self, v: u64) {
        self.0.extend_from_slice(&v.to_le_bytes());
    }
    fn s(&mut self, v: &str) {
        self.n(v.len() as u64);
        self.0.extend_from_slice(v.as_bytes());
    }
}
struct R<'a>(&'a [u8]);
impl R<'_> {
    fn n(&mut self) -> u64 {
        let (a, b) = self.0.split_first_chunk::<8>().unwrap();
        self.0 = b;
        u64::from_le_bytes(*a)
    }
    fn s(&mut self) -> String {
        let n = self.n() as usize;
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        String::from_utf8(a.to_vec()).unwrap()
    }
}

pub fn load(dir: &Path, first: u32, days: u32, utc: i32) -> Timetable {
    let file = dir.join(format!("cache-{first}-{days}.bin"));
    if let Ok(b) = std::fs::read(&file) {
        return read(&mut R(&b));
    }
    let tt = Timetable::load(dir, first, days, utc);
    std::fs::write(&file, write(&tt)).unwrap();
    tt
}

fn write(tt: &Timetable) -> Vec<u8> {
    let mut w = W::default();
    w.n(tt.first_day as u64);
    w.n(tt.stops.len() as u64);
    for s in &tt.stops {
        w.s(&s.id);
        w.s(&s.name);
        w.n(s.lat.to_bits());
        w.n(s.lon.to_bits());
        w.n(s.parent as u64);
    }
    w.n(tt.routes.len() as u64);
    for r in &tt.routes {
        w.s(&r.id);
        w.s(&r.name);
        w.n(r.kind as u64);
    }
    w.n(tt.patterns.len() as u64);
    for p in &tt.patterns {
        w.n(p.route as u64);
        w.n(p.stops.len() as u64);
        for (s, f) in p.stops.iter().zip(&p.flags) {
            w.n((*s as u64) << 8 | *f as u64);
        }
    }
    w.n(tt.profiles.len() as u64);
    for p in &tt.profiles {
        w.n(p.len() as u64);
        for (a, d) in p {
            w.0.extend_from_slice(&a.to_le_bytes());
            w.0.extend_from_slice(&d.to_le_bytes());
        }
    }
    w.n(tt.trips.len() as u64);
    for t in &tt.trips {
        w.n(t.pattern as u64);
        w.n(t.profile as u64);
        w.n(t.start as u64);
        w.n(t.days);
        w.n(t.id as u64);
    }
    w.n(tt.trip_ids.len() as u64);
    for t in &tt.trip_ids {
        w.s(t);
    }
    w.n(tt.transfers.len() as u64);
    for t in &tt.transfers {
        w.n(t.0 as u64);
        w.n(t.1 as u64);
        w.n(t.2 as u64);
    }
    w.0
}

fn read(r: &mut R) -> Timetable {
    let first_day = r.n() as i64;
    let mut list = Timetable { first_day, ..Default::default() };
    list.stops = (0..r.n())
        .map(|_| Stop {
            id: r.s(),
            name: r.s(),
            lat: f64::from_bits(r.n()),
            lon: f64::from_bits(r.n()),
            parent: r.n() as u32,
        })
        .collect();
    list.routes = (0..r.n()).map(|_| Route { id: r.s(), name: r.s(), kind: r.n() as u32 }).collect();
    list.patterns = (0..r.n())
        .map(|_| {
            let route = r.n() as u32;
            let s: Vec<u64> = (0..r.n()).map(|_| r.n()).collect();
            Pattern {
                stops: s.iter().map(|v| (v >> 8) as u32).collect(),
                flags: s.iter().map(|v| *v as u8).collect(),
                route,
            }
        })
        .collect();
    list.profiles = (0..r.n())
        .map(|_| {
            let n = r.n() as usize;
            let (a, b) = r.0.split_at(n * 4);
            r.0 = b;
            a.chunks(4).map(|c| (i16::from_le_bytes([c[0], c[1]]), i16::from_le_bytes([c[2], c[3]]))).collect()
        })
        .collect();
    list.trips = (0..r.n())
        .map(|_| Trip {
            pattern: r.n() as u32,
            profile: r.n() as u32,
            start: r.n() as i32,
            days: r.n(),
            id: r.n() as u32,
        })
        .collect();
    list.trip_ids = (0..r.n()).map(|_| r.s()).collect();
    list.transfers = (0..r.n()).map(|_| (r.n() as u32, r.n() as u32, r.n() as u32)).collect();
    list
}
