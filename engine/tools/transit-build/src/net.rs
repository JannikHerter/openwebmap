//! One day of a timetable (with the days around it) as lines without overtaking.

use std::collections::HashMap;

use crate::model::Timetable;

pub const INF: i16 = i16::MAX;
/// most rides of a journey
pub const RIDES: usize = 8;

#[derive(Clone, Copy)]
pub struct Line {
    pub first: u32,
    pub len: u32,
    pub trips: u32,
    /// index of the first trip's first time
    pub times: u32,
    pub pattern: u32,
}

#[derive(Default)]
pub struct Net {
    pub lines: Vec<Line>,
    pub stops: Vec<u32>,
    pub flags: Vec<u8>,
    /// arrival and departure per stop and trip, minutes from the day's midnight (UTC)
    pub times: Vec<(i16, i16)>,
    /// number of the trip in the timetable, per line and trip
    pub trip_of: Vec<u32>,
    pub first_trip: Vec<u32>,
    /// the day it runs, like `trip_of`
    pub day_of: Vec<i8>,
    pub stop_lines: Vec<(u32, u32)>,
    pub stop_first: Vec<u32>,
    pub walks: Vec<(u32, i16)>,
    pub walk_first: Vec<u32>,
    /// minutes to change at the stop itself
    pub change: Vec<i16>,
}

pub fn csr<T: Copy>(n: usize, items: &[(u32, T)]) -> (Vec<u32>, Vec<T>) {
    let mut first = vec![0u32; n + 1];
    for (s, _) in items {
        first[*s as usize + 1] += 1;
    }
    for i in 0..n {
        first[i + 1] += first[i];
    }
    let mut at = first.clone();
    let mut out: Vec<T> = items.iter().map(|i| i.1).collect();
    for (s, t) in items {
        out[at[*s as usize] as usize] = *t;
        at[*s as usize] += 1;
    }
    (first, out)
}

impl Net {
    pub fn new(tt: &Timetable, day: i32, (change, walks, _): &crate::walks::Walks) -> Net {
        let mut net = Net { change: change.clone(), ..Default::default() };
        // patterns with the same stops and rules are one, whatever the route
        // stops, flags and class → start, trip and day
        type Kind<'a> = (&'a [u32], &'a [u8], u32);
        let mut same: HashMap<Kind, Vec<(i32, u32, i32)>> = HashMap::new();
        for (i, t) in tt.trips.iter().enumerate() {
            for d in (day - 1).max(0)..=day + 1 {
                if t.days >> d & 1 == 1 {
                    let p = &tt.patterns[t.pattern as usize];
                    let kind = tt.routes[p.route as usize].class as u32;
                    let midnight = (d - day) * 1440;
                    let start = tt.start(t, d);
                    if start + midnight > -1440 * 2 {
                        same.entry((&p.stops, &p.flags, kind)).or_default().push((
                            start + midnight,
                            i as u32,
                            d,
                        ));
                    }
                }
            }
        }
        let mut groups: Vec<_> = same.into_iter().collect();
        groups.sort_by(|a, b| a.0.cmp(&b.0));
        for ((stops, flags, _), mut trips) in groups {
            trips.sort_unstable();
            let mut chains: Vec<Vec<(i32, u32, i32)>> = Vec::new();
            let time = |t: &(i32, u32, i32), i: usize| {
                let (a, d) = tt.profiles[tt.trips[t.1 as usize].profile as usize][i];
                (t.0 + a as i32, t.0 + d as i32)
            };
            for t in trips {
                let fits = |c: &Vec<(i32, u32, i32)>| {
                    let l = c.last().unwrap();
                    (0..stops.len()).all(|i| {
                        let (a, b) = (time(l, i), time(&t, i));
                        a.0 <= b.0 && a.1 <= b.1
                    })
                };
                match chains.iter_mut().find(|c| fits(c)) {
                    Some(c) => {
                        // the same trip in the data twice
                        c.push(t)
                    }
                    None => chains.push(vec![t]),
                }
            }
            for c in chains {
                net.lines.push(Line {
                    first: net.stops.len() as u32,
                    len: stops.len() as u32,
                    trips: c.len() as u32,
                    times: net.times.len() as u32,
                    pattern: tt.trips[c[0].1 as usize].pattern,
                });
                net.first_trip.push(net.trip_of.len() as u32);
                net.stops.extend_from_slice(stops);
                // nobody gets on at the last stop or off at the first
                let n = stops.len();
                net.flags.extend(
                    flags
                        .iter()
                        .enumerate()
                        .map(|(i, f)| f & !(((i == n - 1) as u8) | ((i == 0) as u8) << 1)),
                );
                net.trip_of.extend(c.iter().map(|t| t.1));
                net.day_of.extend(c.iter().map(|t| t.2 as i8));
                for i in 0..n {
                    net.times.extend(c.iter().map(|t| {
                        let (a, d) = time(t, i);
                        (a as i16, d as i16)
                    }));
                }
            }
        }
        let at: Vec<(u32, (u32, u32))> = net
            .lines
            .iter()
            .enumerate()
            .flat_map(|(l, line)| (0..line.len).map(move |i| (l, line.first, i)))
            .map(|(l, first, i)| (net.stops[(first + i) as usize], (l as u32, i)))
            .collect();
        (net.stop_first, net.stop_lines) = csr(tt.stops.len(), &at);
        // a walk to a stop where nothing runs these days leads nowhere
        let runs = |s: u32| net.stop_first[s as usize] != net.stop_first[s as usize + 1];
        let w: Vec<(u32, (u32, i16))> =
            walks.iter().filter(|w| runs(w.0) && runs(w.1)).map(|w| (w.0, (w.1, w.2))).collect();
        (net.walk_first, net.walks) = csr(tt.stops.len(), &w);
        net
    }

    pub fn n_stops(&self) -> usize {
        self.change.len()
    }

    pub fn lines_at(&self, s: u32) -> &[(u32, u32)] {
        &self.stop_lines[self.stop_first[s as usize] as usize..self.stop_first[s as usize + 1] as usize]
    }

    pub fn walks_from(&self, s: u32) -> &[(u32, i16)] {
        &self.walks[self.walk_first[s as usize] as usize..self.walk_first[s as usize + 1] as usize]
    }

    #[inline]
    pub fn time(&self, l: &Line, trip: u32, pos: u32) -> (i16, i16) {
        self.times[(l.times + pos * l.trips + trip) as usize]
    }
}
