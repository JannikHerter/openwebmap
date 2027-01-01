//! One day as it was planned and as it happened. Times are seconds since midnight of the day.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::process::{Command, Stdio};

pub const NEVER: i32 = i32::MAX / 4;
pub const DAY: i32 = 86_400;
/// A cancellation is announced this long before the first departure that doesn't happen. The data doesn't say when; the same for
/// everyone. What is closed all day is known before: see [`World::closures`].
/// (`NOTICE` in the environment, in minutes, to see how much hangs on it.)
const CANCEL_NOTICE: i32 = 600;
/// So many runs of a line from one stop to the next, all cancelled: closed.
const CLOSED: usize = 4;
/// The same for trips that aren't in the timetable.
const EXTRA_NOTICE: i32 = 1800;
pub const CLASSES: usize = 8;

#[derive(Clone, Copy, Debug)]
pub struct Call {
    pub stop: u32,
    pub arr: i32,
    pub dep: i32,
    /// what happened; NEVER: didn't stop here
    pub real_arr: i32,
    pub real_dep: i32,
}

#[derive(Clone, Copy, Debug)]
pub struct Trip {
    pub first: u32,
    pub calls: u32,
    pub class: u8,
    pub line: u32,
    /// not in the timetable
    pub extra: bool,
    /// some calls don't happen
    pub cut: bool,
    /// when everybody hears that it is extra, cancelled or cut short
    pub told: i32,
    /// from then on it would be known if it didn't start
    pub sure: i32,
}

#[derive(Default)]
pub struct World {
    pub trips: Vec<Trip>,
    pub calls: Vec<Call>,
    /// trip of a call
    pub trip_of: Vec<u32>,
    /// per call: whether nobody reported how late it arrived and left (then it counts as late as at the stop before, or as at the first
    /// one that was reported)
    pub unseen: Vec<[bool; 2]>,
    pub names: Vec<String>,
    pub keys: Vec<String>,
    pub place: Vec<Option<(f32, f32)>>,
    /// seconds between two vehicles at the same stop
    pub change: Vec<i32>,
    /// other stops nearby: stop, seconds on foot with everything
    pub walks: Vec<Vec<(u32, i32)>>,
    /// calls that have a next one, by planned departure
    pub order: Vec<u32>,
    /// the same with the real departure, without what didn't run. A train passes a stop that was cancelled when it left the one before
    pub real_order: Vec<(i32, u32)>,
    /// trips by planned start
    pub starts: Vec<u32>,
    /// trips that didn't run as planned, by when that was told
    pub cuts: Vec<u32>,
    /// per call that has a next one: the hop of this line from this stop to the next, the same for all trips that make it
    pub hop: Vec<u32>,
    /// the calls that make a hop, by planned departure
    pub hops: Vec<Vec<u32>>,
    pub dropped: [usize; 2],
    pub notice: i32,
    /// nobody knows in the morning what is closed all day ([`World::closures`]), `FORESEEN=0` in the environment
    pub unforeseen: bool,
    /// hops that were cancelled, and those of them on which nothing ran all day
    pub cancelled: [usize; 2],
}

/// Coordinates and times to change by station number.
#[derive(Default)]
pub struct Places {
    pub at: HashMap<String, (f32, f32)>,
    pub change: HashMap<String, i32>,
}

pub fn open(path: &str) -> Box<dyn BufRead> {
    if path.ends_with(".zst") {
        let child = Command::new("zstd").args(["-dcq", path]).stdout(Stdio::piped()).spawn().expect("zstd");
        Box::new(BufReader::with_capacity(1 << 20, child.stdout.expect("stdout")))
    } else {
        Box::new(BufReader::new(std::fs::File::open(path).unwrap_or_else(|e| panic!("{path}: {e}"))))
    }
}

/// `8503000:0:7`, `ch:1:sloid:3000:4:7`, `Parent8503000` and `8503000` are the same station.
pub fn station(id: &str) -> String {
    if let Some(rest) = id.split("sloid:").nth(1) {
        let n: String = rest.chars().take_while(char::is_ascii_digit).collect();
        return n.parse::<u32>().map_or_else(|_| id.to_string(), |n| if n < 100_000 { (8_500_000 + n).to_string() } else { n.to_string() });
    }
    let digits: String = id.chars().skip_while(|c| !c.is_ascii_digit()).take_while(char::is_ascii_digit).collect();
    if digits.len() >= 7 { digits[..7].to_string() } else { id.to_string() }
}

fn fields(line: &str) -> Vec<String> {
    let (mut out, mut cur, mut quoted) = (Vec::new(), String::new(), false);
    for c in line.chars() {
        match c {
            '"' => quoted = !quoted,
            ',' if !quoted => out.push(std::mem::take(&mut cur)),
            _ => cur.push(c),
        }
    }
    out.push(cur);
    out
}

impl Places {
    /// From a GTFS timetable's stops.txt and transfers.txt.
    pub fn load(folder: &str) -> Places {
        let mut p = Places::default();
        let table = |name: &str, columns: &[&str], each: &mut dyn FnMut(&[&str])| {
            let zst = format!("{folder}/{name}.txt.zst");
            let path = if std::path::Path::new(&zst).exists() { zst } else { format!("{folder}/{name}.txt") };
            let mut lines = open(&path).lines().map_while(Result::ok);
            let head = fields(lines.next().unwrap_or_default().trim_start_matches('\u{feff}').trim_end());
            let at: Vec<usize> = columns.iter().map(|c| head.iter().position(|h| h == c).expect("column")).collect();
            for line in lines {
                let f = fields(line.trim_end());
                let row: Vec<&str> = at.iter().map(|i| f.get(*i).map_or("", String::as_str)).collect();
                each(&row);
            }
        };
        table("stops", &["stop_id", "stop_lat", "stop_lon"], &mut |r| {
            if let (Ok(lat), Ok(lon)) = (r[1].parse(), r[2].parse()) {
                p.at.entry(station(r[0])).or_insert((lat, lon));
            }
        });
        let mut changes: HashMap<String, Vec<i32>> = HashMap::new();
        table("transfers", &["from_stop_id", "to_stop_id", "min_transfer_time"], &mut |r| {
            if let (a, Ok(s)) = (station(r[0]), r[2].parse()) {
                if a == station(r[1]) {
                    changes.entry(a).or_default().push(s);
                }
            }
        });
        for (k, mut v) in changes {
            v.sort_unstable();
            p.change.insert(k, v[v.len() / 2]);
        }
        p
    }
}

/// Long-distance, regional fast, regional and suburban trains, metro, tram, bus, coach-like and the rest.
fn class(product: &str, kind: &str) -> u8 {
    match (product, kind) {
        ("Zug", "ICE" | "IC" | "EC" | "TGV" | "RJ" | "RJX" | "NJ" | "EN" | "ICD" | "ECE" | "FLX" | "IRE" | "D" | "ES" | "WB" | "TLK" | "EIC" | "THA" | "EST" | "NZ") => 0,
        ("Zug", "IR" | "RE" | "PE" | "MEX" | "FEX") => 1,
        ("Zug", "S" | "SN") => 2,
        ("Zug", _) => 3,
        ("Tram", _) => 4,
        ("Bus", _) => 5,
        ("Metro" | "Stadtbahn", _) => 6,
        _ => 7,
    }
}

struct RawCall {
    stop: u32,
    arr: Option<i32>,
    dep: Option<i32>,
    late_arr: Option<i32>,
    late_dep: Option<i32>,
    no_arr: bool,
    no_dep: bool,
    unseen: [bool; 2],
}

pub struct Options {
    pub default_change: i32,
    pub walk_metres: f64,
}

impl World {
    /// Seconds on foot between two stops next to each other; none within one.
    pub fn on_foot(&self, from: u32, to: u32) -> Option<i32> {
        if from == to { Some(0) } else { self.walks[from as usize].iter().find(|(s, _)| *s == to).map(|(_, t)| *t) }
    }

    /// The day of `path`, and the morning after it from `next`.
    pub fn load(path: &str, next: Option<&str>, places: &Places, o: &Options) -> World {
        let notice = std::env::var("NOTICE").ok().and_then(|m| m.parse::<i32>().ok()).map_or(CANCEL_NOTICE, |m| m * 60);
        let unforeseen = std::env::var("FORESEEN").is_ok_and(|f| f == "0");
        let mut w = World { notice, unforeseen, ..World::default() };
        let mut stops = HashMap::new();
        let mut lines = HashMap::new();
        w.read(&mut *open(path), 0, &mut stops, &mut lines);
        if let Some(next) = next {
            w.read(&mut *open(next), DAY, &mut stops, &mut lines);
        }
        for (i, key) in w.keys.iter().enumerate() {
            let _ = i;
            w.place.push(places.at.get(key).copied());
            w.change.push(places.change.get(key).copied().unwrap_or(o.default_change).clamp(60, 900));
        }
        w.find_walks(o.walk_metres);
        w.finish();
        w
    }

    fn read(&mut self, input: &mut dyn Read, shift: i32, stops: &mut HashMap<String, u32>, lines: &mut HashMap<String, u32>) {
        let mut head: Option<(u8, u32, bool)> = None;
        let mut raw: Vec<RawCall> = Vec::new();
        for line in BufReader::with_capacity(1 << 20, input).lines() {
            let line = line.expect("line");
            let f: Vec<&str> = line.split('\t').collect();
            match f[0] {
                "T" => {
                    if let Some(h) = head {
                        self.add(h, &mut raw, shift);
                    }
                    let n = lines.len() as u32;
                    let line = *lines.entry(format!("{} {} {}", f[2], f[4], f[5])).or_insert(n);
                    // (the Swiss trip's own "cancelled" is only its first stop's: what counts is said at each stop)
                    head = Some((class(f[3], f[4]), line, f[7].contains('x')));
                }
                "S" => {
                    if let Some(i) = stops.get(&station(f[1])) {
                        self.names[*i as usize] = f[2].to_string();
                    }
                }
                _ => {
                    let flags = f[7];
                    if flags.contains('p') {
                        continue;
                    }
                    let key = station(f[0]);
                    let stop = *stops.entry(key.clone()).or_insert_with(|| {
                        self.keys.push(key);
                        self.names.push(String::new());
                        (self.keys.len() - 1) as u32
                    });
                    let at = |s: &str| s.parse::<i32>().ok().map(|m| m * 60 + shift);
                    let late = |s: &str| s.parse::<i32>().ok();
                    let gone = flags.contains('c');
                    raw.push(RawCall {
                        stop,
                        arr: at(f[1]),
                        dep: at(f[4]),
                        late_arr: late(f[2]),
                        late_dep: late(f[5]),
                        no_arr: gone || flags.contains('A'),
                        no_dep: gone || flags.contains('D'),
                        // (N: the German data fills in the planned time)
                        unseen: [2, 5].map(|i| late(f[i]).is_none() || f[i + 1] == "N"),
                    });
                }
            }
        }
        if let Some(h) = head {
            self.add(h, &mut raw, shift);
        }
    }

    fn add(&mut self, (class, line, extra): (u8, u32, bool), raw: &mut Vec<RawCall>, shift: i32) {
        let mut raw = std::mem::take(raw);
        raw.retain(|c| c.arr.is_some() || c.dep.is_some());
        let start = raw.first().and_then(|c| c.dep.or(c.arr)).unwrap_or(NEVER);
        // of the next day only the morning; nobody can ride a trip with one stop, or one whose times go back
        if raw.len() < 2 || (shift > 0 && start > shift + 36_000) {
            return;
        }
        let mut before = i32::MIN;
        for c in &raw {
            for t in [c.arr, c.dep].into_iter().flatten() {
                if t < before {
                    self.dropped[1] += 1;
                    return;
                }
                before = t;
            }
        }
        let gone = raw.iter().all(|c| c.no_arr && c.no_dep);
        let known = |c: &RawCall| c.late_arr.is_some() || c.late_dep.is_some();
        if !gone && !raw.iter().any(known) {
            // nobody reported how it went: not in the replay at all, neither as punctual nor as cancelled
            self.dropped[0] += 1;
            return;
        }
        let mut late = raw.iter().find_map(|c| c.late_arr.or(c.late_dep)).unwrap_or(0);
        let mut last = i32::MIN;
        let first = self.calls.len() as u32;
        let mut cut = gone;
        for c in &raw {
            let (arr, dep) = (c.arr.or(c.dep).unwrap_or(0), c.dep.or(c.arr).unwrap_or(0));
            late = c.late_arr.unwrap_or(late);
            let real_arr = (arr + late).max(last);
            late = c.late_dep.unwrap_or(late);
            let real_dep = (dep + late).max(real_arr).max(dep - 60);
            last = real_dep;
            let (no_arr, no_dep) = (gone || c.no_arr, gone || c.no_dep);
            cut |= no_arr || no_dep;
            self.calls.push(Call {
                stop: c.stop,
                arr,
                dep,
                real_arr: if no_arr { NEVER } else { real_arr },
                real_dep: if no_dep { NEVER } else { real_dep },
            });
            self.trip_of.push(self.trips.len() as u32);
            self.unseen.push(c.unseen);
        }
        let sure = start - self.notice;
        let told = if extra {
            start - EXTRA_NOTICE
        } else {
            let calls = &self.calls[first as usize..];
            calls.windows(2).find(|c| c[0].real_dep == NEVER || c[1].real_arr == NEVER).map_or(sure, |c| c[0].dep - self.notice)
        };
        self.trips.push(Trip { first, calls: raw.len() as u32, class, line, extra, cut, told, sure });
    }

    fn find_walks(&mut self, metres: f64) {
        self.walks = vec![Vec::new(); self.keys.len()];
        let cell = |p: (f32, f32)| ((f64::from(p.0) * 111_320.0 / metres).floor() as i32, (f64::from(p.1) * 75_000.0 / metres).floor() as i32);
        let mut grid: HashMap<(i32, i32), Vec<u32>> = HashMap::new();
        if metres > 0.0 {
            for (i, p) in self.place.iter().enumerate() {
                if let Some(p) = p {
                    grid.entry(cell(*p)).or_default().push(i as u32);
                }
            }
        }
        for i in 0..self.keys.len() {
            let Some(p) = self.place[i] else { continue };
            let (x, y) = cell(p);
            for near in (x - 1..=x + 1).flat_map(|x| (y - 1..=y + 1).filter_map(move |y| Some((x, y)))) {
                for j in grid.get(&near).into_iter().flatten() {
                    let d = distance(p, self.place[*j as usize].expect("in the grid"));
                    if *j as usize != i && d <= metres {
                        // a third longer than the straight line, 4.5 km/h, a minute to find the way
                        self.walks[i].push((*j, (d * 1.33 / 1.25) as i32 + 60));
                    }
                }
            }
        }
        // the parts of one station with numbers of their own ("Frankfurt (Main) Hbf", and its platforms underground) share the name
        if metres == 0.0 {
            let mut same: HashMap<&str, Vec<u32>> = HashMap::new();
            for (i, n) in self.names.iter().enumerate().filter(|(_, n)| !n.is_empty()) {
                same.entry(n).or_default().push(i as u32);
            }
            for group in same.values() {
                for a in group {
                    self.walks[*a as usize].extend(group.iter().filter(|b| *b != a).map(|b| (*b, 360)));
                }
            }
        }
    }

    fn finish(&mut self) {
        let last = |w: &World, c: u32| {
            let t = &w.trips[w.trip_of[c as usize] as usize];
            c + 1 == t.first + t.calls
        };
        self.order = (0..self.calls.len() as u32).filter(|c| !last(self, *c)).collect();
        self.order.sort_by_key(|c| (self.calls[*c as usize].dep, *c));
        self.hop = vec![u32::MAX; self.calls.len()];
        let mut ids: HashMap<(u32, u32, u32), u32> = HashMap::new();
        for c in &self.order {
            let trip = &self.trips[self.trip_of[*c as usize] as usize];
            if !trip.extra {
                let n = ids.len() as u32;
                let id = *ids.entry((trip.line, self.calls[*c as usize].stop, self.calls[*c as usize + 1].stop)).or_insert(n);
                if id == n {
                    self.hops.push(Vec::new());
                }
                self.hop[*c as usize] = id;
                self.hops[id as usize].push(*c);
            }
        }
        self.closures();
        self.cuts = (0..self.trips.len() as u32).filter(|t| self.trips[*t as usize].cut && !self.trips[*t as usize].extra).collect();
        self.cuts.sort_by_key(|t| self.trips[*t as usize].told);
        let mut order = Vec::with_capacity(self.order.len());
        for t in 0..self.trips.len() as u32 {
            let first = self.trips[t as usize].first;
            let mut left = NEVER;
            for (i, c) in self.calls_of(t).iter().enumerate().take(self.trips[t as usize].calls as usize - 1) {
                left = if c.real_dep < NEVER { c.real_dep } else { left };
                if left < NEVER {
                    order.push((left, first + i as u32));
                }
            }
        }
        order.sort_unstable();
        self.real_order = order;
        self.starts = (0..self.trips.len() as u32).collect();
        self.starts.sort_by_key(|t| self.calls[self.trips[*t as usize].first as usize].dep);
    }

    /// Where no vehicle of a line runs all day although several should, everybody knows it in the morning (works on the line,
    /// mostly). A storm that lasts all day counts too, which helps those who believe the timetable.
    fn closures(&mut self) {
        let mut open = vec![false; self.trips.len()];
        for hop in &self.hops {
            for day in [false, true] {
                let runs = || hop.iter().filter(|c| (self.calls[**c as usize].dep >= DAY) == day);
                let gone = runs().filter(|c| !self.went(**c)).count();
                let closed = !self.unforeseen && gone >= CLOSED && gone == runs().count();
                if !closed {
                    runs().filter(|c| !self.went(**c)).for_each(|c| open[self.trip_of[*c as usize] as usize] = true);
                }
                if !day {
                    self.cancelled[0] += gone;
                    self.cancelled[1] += if closed { gone } else { 0 };
                }
            }
        }
        for (trip, open) in self.trips.iter_mut().zip(open) {
            if trip.cut && !trip.extra && !open {
                trip.told = -DAY;
            }
        }
    }

    /// For tests: a day in the format of the converters.
    #[cfg(test)]
    pub fn from_text(day: &str, unforeseen: bool) -> World {
        let mut w = World { notice: CANCEL_NOTICE, unforeseen, ..World::default() };
        w.read(&mut day.as_bytes(), 0, &mut HashMap::new(), &mut HashMap::new());
        w.change = vec![120; w.keys.len()];
        w.place = vec![None; w.keys.len()];
        w.walks = vec![Vec::new(); w.keys.len()];
        w.finish();
        w
    }

    /// For tests: trips as lists of calls.
    #[cfg(test)]
    pub fn from_trips(stops: usize, trips: &[(u8, Vec<Call>)], change: i32) -> World {
        let mut w = World { change: vec![change; stops], walks: vec![Vec::new(); stops], ..World::default() };
        w.names = (0..stops).map(|i| i.to_string()).collect();
        w.keys = w.names.clone();
        w.place = vec![None; stops];
        for (class, calls) in trips {
            let first = w.calls.len() as u32;
            let cut = calls.iter().any(|c| c.real_dep == NEVER);
            w.trips.push(Trip { first, calls: calls.len() as u32, class: *class, line: 0, extra: false, cut, told: -NEVER, sure: -NEVER });
            w.calls.extend(calls);
            w.trip_of.extend(calls.iter().map(|_| w.trips.len() as u32 - 1));
        }
        w.finish();
        w
    }

    /// Whether the vehicle went from this call to the next.
    pub fn went(&self, c: u32) -> bool {
        self.calls[c as usize].real_dep < NEVER && self.calls[c as usize + 1].real_arr < NEVER
    }

    /// Whether a ride hangs on a time that nobody reported.
    pub fn is_unseen(&self, (on, off): (u32, u32)) -> bool {
        self.unseen.get(on as usize).is_some_and(|u| u[1]) || self.unseen.get(off as usize).is_some_and(|u| u[0])
    }

    /// Whether everybody knew in the morning that this trip is cut.
    pub fn known(&self, c: u32) -> bool {
        self.trips[self.trip_of[c as usize] as usize].told == -DAY
    }

    pub fn calls_of(&self, trip: u32) -> &[Call] {
        let t = &self.trips[trip as usize];
        &self.calls[t.first as usize..(t.first + t.calls) as usize]
    }
}

pub fn distance(a: (f32, f32), b: (f32, f32)) -> f64 {
    let (la, lb) = (f64::from(a.0).to_radians(), f64::from(b.0).to_radians());
    let x = (f64::from(b.1) - f64::from(a.1)).to_radians() * ((la + lb) / 2.0).cos();
    (x * x + (lb - la) * (lb - la)).sqrt() * 6_371_000.0
}
