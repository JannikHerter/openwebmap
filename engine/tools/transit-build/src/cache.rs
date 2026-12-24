//! The parsed timetable as one file: reading the GTFS text takes a minute for Germany.

use std::path::Path;

use crate::model::{Part, Pattern, Route, Stop, Timetable, Trip};

#[derive(Default)]
pub(crate) struct W(pub(crate) Vec<u8>);
impl W {
    pub(crate) fn n(&mut self, v: u64) {
        self.0.extend_from_slice(&v.to_le_bytes());
    }
    pub(crate) fn s(&mut self, v: &str) {
        self.n(v.len() as u64);
        self.0.extend_from_slice(v.as_bytes());
    }
}
pub(crate) struct R<'a>(pub(crate) &'a [u8]);
impl R<'_> {
    pub(crate) fn n(&mut self) -> u64 {
        let (a, b) = self.0.split_first_chunk::<8>().unwrap();
        self.0 = b;
        u64::from_le_bytes(*a)
    }
    pub(crate) fn s(&mut self) -> String {
        let n = self.n() as usize;
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        String::from_utf8(a.to_vec()).unwrap()
    }
}

/// Goes up when what is written changes, or how the feeds are read (and in the keys of the transit-lab workflows).
const VERSION: u32 = 3;

pub fn load(dir: &Path, first: u32, days: u32) -> Timetable {
    let file = dir.join(format!("cache{VERSION}-{first}-{days}.bin"));
    if let Ok(b) = std::fs::read(&file) {
        return read(&mut R(&b));
    }
    let tt = Timetable::load(dir, first, days);
    std::fs::write(&file, write(&tt)).expect("room for the cache");
    tt
}

fn write(tt: &Timetable) -> Vec<u8> {
    let mut w = W::default();
    w.n(tt.first_day as u64);
    w.n(tt.feeds.len() as u64);
    tt.feeds.iter().for_each(|f| w.s(f));
    w.n(tt.stops.len() as u64);
    for s in &tt.stops {
        w.s(&s.id);
        w.s(&s.name);
        w.s(&s.platform);
        w.n(s.lat.to_bits());
        w.n(s.lon.to_bits());
        w.n((s.parent as u64) << 32 | s.feed as u64);
    }
    w.n(tt.routes.len() as u64);
    for r in &tt.routes {
        [&r.id, &r.name, &r.agency, &r.color, &r.text_color].into_iter().for_each(|t| w.s(t));
        w.n((r.zone as u64) << 8 | r.class as u64);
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
        w.n((t.pattern as u64) << 32 | t.profile as u64);
        w.n((t.start as u32 as u64) << 32 | t.able as u64);
        w.n(t.days);
        w.n((t.id as u64) << 32 | t.sign as u64);
    }
    for list in [&tt.trip_ids, &tt.texts] {
        w.n(list.len() as u64);
        list.iter().for_each(|t| w.s(t));
    }
    w.n(tt.zones.len() as u64);
    for z in &tt.zones {
        w.n(z.len() as u64);
        z.iter().for_each(|m| w.n(*m as u16 as u64));
    }
    w.n(tt.transfers.len() as u64);
    for t in &tt.transfers {
        w.n((t.0 as u64) << 32 | t.1 as u64);
        w.n(t.2 as u64);
    }
    w.n(tt.parts.len() as u64);
    for p in &tt.parts {
        w.n((p.trip as u64) << 32 | p.pos as u64);
        w.n((p.id as u64) << 32 | p.sign as u64);
        w.n(p.route as u64);
    }
    w.0
}

fn two(v: u64) -> (u32, u32) {
    ((v >> 32) as u32, v as u32)
}

fn read(r: &mut R) -> Timetable {
    let first_day = r.n() as i64;
    let feeds = (0..r.n()).map(|_| r.s()).collect();
    let stops = (0..r.n()).map(|_| {
        let (id, name, platform) = (r.s(), r.s(), r.s());
        let (lat, lon) = (f64::from_bits(r.n()), f64::from_bits(r.n()));
        let (parent, feed) = two(r.n());
        Stop { id, name, platform, lat, lon, parent, feed }
    });
    let stops = stops.collect();
    let routes = (0..r.n()).map(|_| {
        let [id, name, agency, color, text_color] = std::array::from_fn(|_| r.s());
        let v = r.n();
        Route { id, name, agency, color, text_color, class: v as u8, zone: (v >> 8) as u32 }
    });
    let routes = routes.collect();
    let patterns = (0..r.n()).map(|_| {
        let route = r.n() as u32;
        let s: Vec<u64> = (0..r.n()).map(|_| r.n()).collect();
        Pattern {
            stops: s.iter().map(|v| (v >> 8) as u32).collect(),
            flags: s.iter().map(|v| *v as u8).collect(),
            route,
        }
    });
    let patterns = patterns.collect();
    let profiles = (0..r.n()).map(|_| {
        let n = r.n() as usize;
        let (a, b) = r.0.split_at(n * 4);
        r.0 = b;
        a.chunks(4).map(|c| (i16::from_le_bytes([c[0], c[1]]), i16::from_le_bytes([c[2], c[3]]))).collect()
    });
    let profiles = profiles.collect();
    let trips = (0..r.n()).map(|_| {
        let (pattern, profile) = two(r.n());
        let (start, able) = two(r.n());
        let days = r.n();
        let (id, sign) = two(r.n());
        Trip { pattern, profile, start: start as i32, days, id, sign, able: able as u8 }
    });
    let trips = trips.collect();
    let [trip_ids, texts] = std::array::from_fn(|_| (0..r.n()).map(|_| r.s()).collect());
    let zones = (0..r.n()).map(|_| (0..r.n()).map(|_| r.n() as u16 as i16).collect()).collect();
    let transfers = (0..r.n()).map(|_| {
        let (a, b) = two(r.n());
        (a, b, r.n() as u32)
    });
    let transfers = transfers.collect();
    let parts = (0..r.n()).map(|_| {
        let ((trip, pos), (id, sign)) = (two(r.n()), two(r.n()));
        Part { trip, pos, id, sign, route: r.n() as u32 }
    });
    let parts = parts.collect();
    Timetable {
        feeds,
        stops,
        routes,
        patterns,
        profiles,
        trips,
        trip_ids,
        texts,
        first_day,
        zones,
        transfers,
        parts,
    }
}
