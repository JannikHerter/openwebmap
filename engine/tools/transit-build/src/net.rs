//! One day of a timetable (with the days around it) as lines without overtaking, and the exact search on it.

use std::collections::HashMap;

use crate::live::Live;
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
    pub fn new(tt: &Timetable, day: i32, (change, walks, _): &crate::walks::Walks, live: &Live) -> Net {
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
                    let (start, flags) = match live.0.get(&(i as u32, d)) {
                        Some(None) => continue,
                        Some(Some(run)) => (run.times[0].1, &run.flags),
                        None => (tt.start(t, d), &p.flags),
                    };
                    if start + midnight > -1440 * 2 {
                        same.entry((&p.stops, flags, kind)).or_default().push((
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
                if let Some(Some(run)) = live.0.get(&(t.1, t.2)) {
                    let (a, d) = run.times[i];
                    return (a + (t.2 - day) * 1440, d + (t.2 - day) * 1440);
                }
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

    /// First trip leaving `pos` at `t` or later, before trip `end`.
    pub fn earliest(&self, l: &Line, pos: u32, t: i16, end: u32) -> Option<u32> {
        let at = (l.times + pos * l.trips) as usize;
        let k = self.times[at..at + end as usize].partition_point(|x| x.1 < t) as u32;
        (k < end).then_some(k)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Found {
    pub dep: i16,
    pub arr: i16,
    pub rides: u8,
}

/// What a search may leave out.
pub trait Allow {
    /// Whether who is ready at a stop at `t` after `round` rides can still get to one of the
    /// `goal`s (latest useful arrival per number of rides) in time.
    fn useful(&self, _stop: u32, t: i16, round: usize, goal: &[i16; RIDES + 1]) -> bool {
        round < RIDES && t < goal[round + 1]
    }
    /// Earliest possible arrival with at most 1, 2 … rides, if known.
    fn soonest(&self, _stop: u32, _t: i16) -> Option<[i16; RIDES]> {
        None
    }
    /// Rank that getting on or off at a stop must have.
    #[inline]
    fn need(&self, _stop: u32) -> u8 {
        0
    }
    #[inline]
    fn board(&self, _need: u8, _event: usize) -> bool {
        true
    }
    #[inline]
    fn alight(&self, _need: u8, _event: usize) -> bool {
        true
    }
}
pub struct All;
impl Allow for All {}

#[derive(Default, Clone, Copy, Debug)]
pub struct Work {
    pub lines: u64,
    pub stops: u64,
    pub lookups: u64,
    pub labels: u64,
    pub departures: u64,
    /// stops looked at before the first goals were known
    pub first: u64,
    /// lines looked at from a stop that got better
    pub calls: u64,
    pub walks: u64,
}

/// Labels of one stop: earliest per number of rides.
type Labels = [i16; RIDES + 1];

/// Search over a range of departures (rRAPTOR): latest departure first, labels are kept.
pub struct Search<'a> {
    net: &'a Net,
    /// ready to board
    ready: Vec<Labels>,
    /// got off a vehicle
    off: Vec<Labels>,
    /// minutes on foot to the destination
    end: Vec<i16>,
    goal: Labels,
    marked: Vec<u32>,
    is_marked: Vec<bool>,
    /// the round (of all departures) in which a stop's label last got better
    fresh: Vec<u32>,
    now: u32,
    /// stops where somebody got off in this round
    walkers: Vec<u32>,
    line_from: Vec<u32>,
    lines: Vec<u32>,
    pub work: Work,
}

impl<'a> Search<'a> {
    pub fn new(net: &'a Net) -> Search<'a> {
        let n = net.n_stops();
        Search {
            net,
            ready: vec![[INF; RIDES + 1]; n],
            off: vec![[INF; RIDES + 1]; n],
            end: vec![INF; n],
            goal: [INF; RIDES + 1],
            marked: Vec::new(),
            is_marked: vec![false; n],
            fresh: vec![0; n],
            now: 0,
            walkers: Vec::new(),
            line_from: vec![u32::MAX; net.lines.len()],
            lines: Vec::new(),
            work: Work::default(),
        }
    }

    fn clear(&mut self) {
        self.ready.fill([INF; RIDES + 1]);
        self.off.fill([INF; RIDES + 1]);
    }

    /// All Pareto-optimal (departure later, arrival earlier, fewer rides) journeys that leave
    /// in `from..=to`; `starts`/`ends`: stops with minutes on foot.
    pub fn run<A: Allow>(
        &mut self,
        allow: &A,
        starts: &[(u32, i16)],
        ends: &[(u32, i16)],
        from: i16,
        to: i16,
    ) -> Vec<Found> {
        self.clear();
        self.goal = [INF; RIDES + 1];
        let mut deps: Vec<i16> = Vec::new();
        for (s, w) in starts {
            for (l, i) in self.net.lines_at(*s) {
                let line = &self.net.lines[*l as usize];
                if self.net.flags[(line.first + i) as usize] & 1 == 1 {
                    let first = self.net.earliest(line, *i, from + w, line.trips).unwrap_or(line.trips);
                    let times = (first..line.trips).map(|t| self.net.time(line, t, *i).1 - w);
                    deps.extend(times.take_while(|d| *d <= to));
                }
            }
        }
        deps.sort_unstable();
        deps.dedup();
        ends.iter().for_each(|(s, w)| self.end[*s as usize] = *w);
        let mut found = Vec::new();
        // what leaving later still catches up with isn't worth it
        self.from(allow, starts, to.saturating_add(1));
        for dep in deps.into_iter().rev() {
            let before = self.goal;
            self.from(allow, starts, dep);
            for r in 1..=RIDES {
                if self.goal[r] < before[r] && (1..r).all(|q| self.goal[q] > self.goal[r]) {
                    found.push(Found { dep, arr: self.goal[r], rides: r as u8 });
                }
            }
        }
        ends.iter().for_each(|(s, _)| self.end[*s as usize] = INF);
        found.sort_unstable();
        found
    }

    fn improve(&mut self, round: usize, s: u32, t: i16) {
        self.work.labels += 1;
        lower(&mut self.ready[s as usize], round, t);
        if !std::mem::replace(&mut self.is_marked[s as usize], true) {
            self.marked.push(s);
        }
    }

    fn from<A: Allow>(&mut self, allow: &A, starts: &[(u32, i16)], dep: i16) {
        let net = self.net;
        self.work.departures += 1;
        for (s, w) in starts {
            if dep + w < self.ready[*s as usize][0] {
                self.improve(0, *s, dep + w);
            }
        }
        for round in 1..=RIDES {
            if self.marked.is_empty() {
                break;
            }
            self.now += 1;
            for s in self.marked.drain(..) {
                self.is_marked[s as usize] = false;
                self.fresh[s as usize] = self.now;
                let (a, b) = (net.stop_first[s as usize], net.stop_first[s as usize + 1]);
                let ready = self.ready[s as usize][round - 1];
                self.work.calls += (b - a) as u64;
                for (l, i) in &net.stop_lines[a as usize..b as usize] {
                    let from = &mut self.line_from[*l as usize];
                    if *from <= *i {
                        continue;
                    }
                    // a line that has no trip any more, or none that leaves before the arrival known
                    let line = &net.lines[*l as usize];
                    let at = (line.times + i * line.trips) as usize;
                    let column = &net.times[at..at + line.trips as usize];
                    if net.flags[(line.first + i) as usize] & 1 == 0 || column[column.len() - 1].1 < ready {
                        continue;
                    }
                    let next = if column[0].1 >= ready { 0 } else { column.partition_point(|x| x.1 < ready) };
                    if column[next].1 >= self.goal[round] {
                        continue;
                    }
                    if *from == u32::MAX {
                        self.lines.push(*l);
                    }
                    *from = (*from).min(*i);
                }
            }
            let mut lines = std::mem::take(&mut self.lines);
            for l in lines.drain(..) {
                self.scan(allow, l, round);
            }
            self.lines = lines;
            let mut walkers = std::mem::take(&mut self.walkers);
            for s in walkers.drain(..) {
                let arr = self.off[s as usize][round];
                self.work.walks += net.walks_from(s).len() as u64;
                let r = arr + net.change[s as usize];
                if r < self.ready[s as usize][round] && allow.useful(s, r, round, &self.goal) {
                    self.improve(round, s, r);
                }
                for (v, w) in net.walks_from(s) {
                    if arr + w < self.ready[*v as usize][round]
                        && allow.useful(*v, arr + w, round, &self.goal)
                    {
                        self.improve(round, *v, arr + w);
                    }
                }
            }
            self.walkers = walkers;
        }
        for s in self.marked.drain(..) {
            self.is_marked[s as usize] = false;
        }
    }

    #[inline]
    fn scan<A: Allow>(&mut self, allow: &A, l: u32, round: usize) {
        let net = self.net;
        let start = std::mem::replace(&mut self.line_from[l as usize], u32::MAX);
        let line = net.lines[l as usize];
        let trips = line.trips as usize;
        let range = (line.first + start) as usize..(line.first + line.len) as usize;
        let mut event = (line.times + start * line.trips) as usize;
        let mut times = &net.times[event..(line.times + line.len * line.trips) as usize];
        let mut trip = trips;
        self.work.lines += 1;
        self.work.stops += range.len() as u64;
        for (&s, &flags) in net.stops[range.clone()].iter().zip(&net.flags[range]) {
            let (column, rest) = times.split_at(trips);
            times = rest;
            let first = event;
            event += trips;
            if trip < trips && flags & 2 != 0 {
                let off = &mut self.off[s as usize];
                let latest = off[round].min(self.goal[round]);
                let mut arr = column[trip].0;
                if arr < latest {
                    // if nobody needs to get off this trip here, then from the next one where somebody does
                    let need = allow.need(s);
                    if !allow.alight(need, first + trip) {
                        let next = (trip + 1..trips).take_while(|k| column[*k].0 < latest);
                        arr = next
                            .into_iter()
                            .find(|k| allow.alight(need, first + k))
                            .map_or(INF, |k| column[k].0);
                    }
                }
                if arr < latest {
                    self.walkers.push(s);
                    lower(off, round, arr);
                    let end = self.end[s as usize];
                    if end != INF {
                        lower(&mut self.goal, round, arr + end);
                    }
                }
            }
            // an older label has been tried
            if flags & 1 != 0 && self.fresh[s as usize] == self.now {
                let r = self.ready[s as usize][round - 1];
                let k = if trip == trips {
                    column.partition_point(|x| x.1 < r)
                } else {
                    trip - column[..trip].iter().rev().take_while(|x| x.1 >= r).count()
                };
                self.work.lookups += 1;
                if k < trip {
                    let need = allow.need(s);
                    if let Some(k) = (k..trip).find(|k| allow.board(need, first + k)) {
                        trip = k;
                    }
                }
            }
        }
    }
}

/// A label counts for journeys with more rides too.
#[inline]
fn lower(labels: &mut Labels, round: usize, t: i16) {
    for r in &mut labels[round..] {
        if *r <= t {
            break;
        }
        *r = t;
    }
}
