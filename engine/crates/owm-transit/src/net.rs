//! The network of one question: the loaded blocks' lines with the trips that run then, delays applied.

use std::sync::Arc;

use crate::block::{CellBlock, Line, Trip};
use crate::live::{Change, Live};
use crate::query::Days;

/// Trips in the order they leave: none overtakes the one before it.
#[derive(Clone, Copy, Debug)]
pub struct Chain {
    /// first of its stops in `Net::places`
    pub first: u32,
    pub len: u32,
    pub trips: u32,
    /// first of its trips in `Net::runs`, each with so many parts
    pub runs: u32,
    pub parts: u32,
    /// first of its trips in `Net::trips`
    pub names: u32,
    /// the line it is part of
    pub line: u32,
}

/// Which trip of the timetable it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Name {
    pub trip: u32,
    pub day: u8,
}

/// Where a stop's times are: the line's stops can come from several blocks, each with its own time profiles.
#[derive(Clone, Copy, Debug)]
pub struct Place {
    pub stop: u32,
    /// place in the line's full list
    pub pos: u16,
    /// 1: people get on, 2: get off
    pub flags: u8,
    /// which part of the line it comes from, and its place there
    part: u8,
    column: u16,
}

/// A trip in one part of its line: minutes to add to the profile that begins there in `Net::profiles`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Run {
    start: i16,
    profile: u32,
}

/// A question across Europe has far fewer stops of chains, and times. A few damaged bytes in the news could ask for gigabytes of them.
const MOST: usize = 4 << 20;

/// Times of interest in minutes since 1970 (UTC), and which trips are wanted.
#[derive(Clone, Copy, Debug)]
pub struct Window {
    pub from: i32,
    pub to: i32,
    /// one bit per class of vehicle
    pub classes: u32,
    /// what a trip must be able to take, see `Trip::able`
    pub able: u8,
}

#[derive(Debug, Default)]
pub struct Net {
    /// minutes since 1970 that count as 0
    pub base: i32,
    /// numbers of the stops in the timetable, ascending; everything else counts by their place here
    pub numbers: Vec<u32>,
    pub change: Vec<i16>,
    pub walks: Vec<(u32, i16)>,
    pub walk_first: Vec<u32>,
    pub chains: Vec<Chain>,
    pub places: Vec<Place>,
    runs: Vec<Run>,
    profiles: Vec<(i16, i16)>,
    pub trips: Vec<Name>,
    /// chain and place in it, per stop
    pub calls: Vec<(u32, u32)>,
    pub call_first: Vec<u32>,
    /// least minutes from each of `places` to the next one of its chain
    pub hops: Vec<i16>,
}

/// The times of a chain's trips at one of its stops.
#[derive(Clone, Copy)]
pub struct Times<'a> {
    runs: &'a [Run],
    parts: usize,
    /// from the first profile's time at this stop on
    profiles: &'a [(i16, i16)],
}

impl Times<'_> {
    pub fn at(&self, trip: usize) -> (i16, i16) {
        let run = self.runs[trip * self.parts];
        let (arrival, departure) = self.profiles[run.profile as usize];
        (run.start.saturating_add(arrival), run.start.saturating_add(departure))
    }

    /// The first of the first `trips` that leaves at `ready` or later, else `trips`.
    pub fn first(&self, trips: usize, ready: i16) -> usize {
        let (mut low, mut high) = (0, trips);
        while low < high {
            let middle = (low + high) / 2;
            if self.at(middle).1 < ready { low = middle + 1 } else { high = middle }
        }
        low
    }
}

impl Net {
    pub fn times(&self, chain: &Chain, place: &Place) -> Times<'_> {
        Times {
            runs: &self.runs[chain.runs as usize + place.part as usize..],
            parts: chain.parts as usize,
            profiles: &self.profiles[place.column as usize..],
        }
    }

    pub fn stop(&self, number: u32) -> Option<u32> {
        self.numbers.binary_search(&number).ok().map(|i| i as u32)
    }

    pub fn walks_from(&self, s: u32) -> &[(u32, i16)] {
        &self.walks[self.walk_first[s as usize] as usize..self.walk_first[s as usize + 1] as usize]
    }

    pub fn calls_at(&self, s: u32) -> &[(u32, u32)] {
        &self.calls[self.call_first[s as usize] as usize..self.call_first[s as usize + 1] as usize]
    }

    pub fn new(blocks: &[Arc<CellBlock>], live: &Live, days: &Days, window: &Window) -> Net {
        let mut net = Net { base: window.from, ..Default::default() };
        let blocks: Vec<&CellBlock> = blocks.iter().map(|b| &**b).chain([&live.extra.lines]).collect();

        let mut stops: Vec<(u32, u16)> = Vec::with_capacity(blocks.iter().map(|b| b.stops.len()).sum());
        for b in &blocks {
            stops.extend(b.stops.iter().copied().zip(b.change.iter().copied()));
        }
        // each block has them in order: a sort that merges runs hardly compares
        stops.sort();
        stops.dedup_by_key(|s| s.0);
        net.numbers = stops.iter().map(|s| s.0).collect();
        net.change = stops.iter().map(|s| s.1.min(i16::MAX as u16) as i16).collect();
        let places: Vec<Vec<u32>> =
            blocks.iter().map(|b| b.stops.iter().map(|s| net.stop(*s).unwrap_or(0)).collect()).collect();

        let mut lines: Vec<(u32, u32, u32)> = Vec::with_capacity(blocks.iter().map(|b| b.lines.len()).sum());
        for (b, block) in blocks.iter().enumerate() {
            lines.extend(block.lines.iter().enumerate().map(|(i, l)| (l.number, b as u32, i as u32)));
        }
        lines.sort();
        let mut maker = Maker::new(days, window);
        let mut parts: Vec<(&Line, &[u32])> = Vec::new();
        for same in lines.chunk_by(|a, b| a.0 == b.0) {
            parts.clear();
            parts.extend(
                same.iter()
                    .map(|(_, b, i)| (&blocks[*b as usize].lines[*i as usize], &places[*b as usize][..])),
            );
            maker.line(&mut net, &parts, live.of_line(same[0].0));
        }

        let n = net.numbers.len();
        let mut calls = Vec::with_capacity(net.places.len());
        for (c, chain) in net.chains.iter().enumerate() {
            calls
                .extend((0..chain.len).map(|i| (net.places[(chain.first + i) as usize].stop, (c as u32, i))));
        }
        (net.call_first, net.calls) = by_stop(n, &calls);
        // a walk to a stop where nothing runs leads nowhere
        let mut walks = Vec::new();
        for (b, block) in blocks.iter().enumerate() {
            for (i, at) in places[b].iter().enumerate().filter(|(_, at)| !net.calls_at(**at).is_empty()) {
                for w in block.walks_from(i) {
                    if let Some(to) = net.stop(w.to).filter(|to| !net.calls_at(*to).is_empty()) {
                        walks.push((*at, (to, w.minutes.min(i16::MAX as u16) as i16)));
                    }
                }
            }
        }
        (net.walk_first, net.walks) = by_stop(n, &walks);
        net.hops = net.chains.iter().flat_map(|c| net.shortest(c)).collect();
        net
    }

    fn shortest(&self, chain: &Chain) -> Vec<i16> {
        let mut out = vec![i16::MAX; chain.len as usize];
        let parts = chain.parts as usize;
        let runs = self.runs[chain.runs as usize..].chunks(parts).take(chain.trips as usize);
        let places = &self.places[chain.first as usize..(chain.first + chain.len) as usize];
        let mut last: &[Run] = &[];
        for run in runs {
            // most run like the one before, only later
            let shift = |a: &Run, b: &Run| (a.profile == b.profile).then(|| b.start as i32 - a.start as i32);
            if last.len() == parts
                && last
                    .iter()
                    .zip(run)
                    .all(|(a, b)| shift(a, b).is_some() && shift(a, b) == shift(&last[0], &run[0]))
            {
                continue;
            }
            last = run;
            let time = |c: &Place| {
                let (a, d) = self.profiles[run[c.part as usize].profile as usize + c.column as usize];
                let start = run[c.part as usize].start;
                (start.saturating_add(a), start.saturating_add(d))
            };
            for (hop, pair) in out.iter_mut().zip(places.windows(2)) {
                *hop = (*hop).min(time(&pair[1]).0.saturating_sub(time(&pair[0]).1).max(0));
            }
        }
        out
    }
}

/// Puts a line's trips into chains; keeps its buffers between lines.
struct Maker<'a> {
    /// first day looked at, how many, and on which of them each set of days has trips
    first_day: u32,
    count: u32,
    days_of: Vec<u8>,
    days: &'a Days,
    window: &'a Window,
    places: Vec<Place>,
    /// where the profiles of each part begin in the net
    profiles: Vec<u32>,
    /// each trip found, in each part of the line
    runs: Vec<Run>,
    found: Vec<Found>,
    chains: Vec<Vec<u32>>,
}

struct Found {
    /// at the first and the last stop
    departure: i16,
    arrival: i16,
    name: Name,
    /// first in `runs`
    at: u32,
    /// where it can be used if that isn't as planned: flags of its own
    flags: Option<Vec<u8>>,
}

impl<'a> Maker<'a> {
    fn new(days: &'a Days, window: &'a Window) -> Maker<'a> {
        let (first_day, mask) = days.around(window);
        Maker {
            first_day,
            // a window is a few days long
            count: (u64::BITS - mask.leading_zeros()).min(8),
            days_of: days.sets.iter().map(|s| (s >> first_day & mask) as u8).collect(),
            days,
            window,
            places: Vec::new(),
            profiles: Vec::new(),
            runs: Vec::new(),
            found: Vec::new(),
            chains: Vec::new(),
        }
    }

    /// Whether `b`, which leaves no sooner than `a`, isn't faster anywhere.
    fn follows(&self, profiles: &[(i16, i16)], parts: usize, a: &Found, b: &Found) -> bool {
        let of = |f: &Found| &self.runs[f.at as usize..f.at as usize + parts];
        let (a, b) = (of(a), of(b));
        // mostly the same profile, later
        if a.iter().zip(b).all(|(a, b)| a.profile == b.profile && a.start <= b.start) {
            return true;
        }
        self.places.iter().all(|c| {
            let time = |r: &Run| {
                let t = profiles[r.profile as usize + c.column as usize];
                (r.start.saturating_add(t.0), r.start.saturating_add(t.1))
            };
            let (a, b) = (time(&a[c.part as usize]), time(&b[c.part as usize]));
            a.0 <= b.0 && a.1 <= b.1
        })
    }

    fn line(&mut self, net: &mut Net, parts: &[(&Line, &[u32])], news: &[Change]) {
        let line = parts[0].0;
        let window = self.window;
        let columns: usize = parts.iter().map(|p| p.0.columns.len()).sum();
        let trips = parts.iter().map(|p| p.0.trips.len()).min().unwrap_or(0);
        if columns < 2 || trips == 0 || window.classes >> line.class.min(31) & 1 == 0 {
            return;
        }
        // the trips of these hours, day by day: most run at another time of the day, most lines not at all
        let end = |p: &&(&Line, &[u32])| p.0.columns.last().map(|c| c.pos);
        let (Some(head), Some(tail)) =
            (parts.iter().min_by_key(|p| p.0.columns.first().map(|c| c.pos)), parts.iter().max_by_key(end))
        else {
            return;
        };
        let midnight = |d: u32| self.days.midnight(line.zone, (self.first_day + d) as u8) - window.from;
        let hours = |d: u32| {
            let from = head.0.trips.len().min(tail.0.first_at(-midnight(d))).min(trips);
            from..head.0.end_at(window.to - window.from - midnight(d)).clamp(from, trips)
        };
        let runs = |d: u32, t: &Trip| {
            (match self.days_of.get(t.days as usize) {
                Some(set) => set >> d & 1 == 1,
                // an extra trip
                None => self.days.set(t.days) >> (self.first_day + d) & 1 == 1,
            }) && t.able & window.able == window.able
        };
        if news.is_empty() && !(0..self.count).any(|d| line.trips[hours(d)].iter().any(|t| runs(d, t))) {
            return;
        }
        self.places.clear();
        for (p, (line, places)) in parts.iter().enumerate() {
            self.places.extend(line.columns.iter().enumerate().map(|(i, c)| Place {
                stop: places[c.stop as usize],
                pos: c.pos,
                flags: c.flags,
                part: p as u8,
                column: i as u16,
            }));
        }
        if parts.len() > 1 {
            self.places.sort_unstable_by_key(|c| c.pos);
        }
        // nobody gets off at the first stop or on at the last
        self.places[0].flags &= 1;
        self.places[columns - 1].flags &= 2;
        let (head, tail) = (self.places[0], self.places[columns - 1]);

        let unused = net.profiles.len();
        self.profiles.clear();
        for (line, _) in parts {
            self.profiles.push(net.profiles.len() as u32);
            net.profiles.extend_from_slice(&line.profiles.0);
        }
        self.runs.clear();
        self.found.clear();
        // day by day, so that they come nearly in the order they leave
        for d in 0..self.count {
            let day = (self.first_day + d) as u8;
            let midnight = midnight(d);
            let time = |c: &Place, i: usize| {
                let line = parts[c.part as usize].0;
                let t = &line.trips[i];
                let (a, d) = line.profiles.0[t.profile as usize * line.columns.len() + c.column as usize];
                (midnight + t.start + a as i32, midnight + t.start + d as i32)
            };
            for i in hours(d) {
                let trip = &line.trips[i];
                let planned = || news.binary_search_by_key(&(trip.number, day), |c| (c.trip, c.day)).is_err();
                if !runs(d, trip) || !news.is_empty() && !planned() {
                    continue;
                }
                let (departure, arrival) = (time(&head, i).1, time(&tail, i).0);
                if arrival < 0 || departure > window.to - window.from {
                    continue;
                }
                let at = self.runs.len() as u32;
                self.runs.extend(parts.iter().zip(&self.profiles).map(|((line, _), first)| {
                    let t = &line.trips[i];
                    Run {
                        start: short(midnight + t.start),
                        profile: first + t.profile * line.columns.len() as u32,
                    }
                }));
                let name = Name { trip: trip.number, day };
                self.found.push(Found {
                    departure: short(departure),
                    arrival: short(arrival),
                    name,
                    at,
                    flags: None,
                });
            }
            for change in news.iter().filter(|c| c.day == day) {
                if net.profiles.len() > MOST {
                    break;
                }
                let Ok(i) = line.trips[..trips].binary_search_by_key(&change.trip, |t| t.number) else {
                    continue;
                };
                if !runs(d, &line.trips[i]) {
                    continue;
                }
                let name = Name { trip: change.trip, day };
                let at = self.runs.len();
                if change.steps.is_empty() {
                    continue;
                }
                // with news it gets a profile of its own
                let own = net.profiles.len();
                for (line, _) in parts {
                    self.runs.push(Run { start: 0, profile: net.profiles.len() as u32 });
                    net.profiles.resize(net.profiles.len() + line.columns.len(), (0, 0));
                }
                let mut closed = vec![0; self.places.len()];
                let mut steps = change.steps.iter().peekable();
                let mut late = 0;
                for (k, c) in self.places.iter().enumerate() {
                    while let Some(s) = steps.next_if(|s| s.pos < c.pos) {
                        late = s.departure;
                    }
                    let mut arrival = late;
                    if let Some(s) = steps.peek().filter(|s| s.pos == c.pos) {
                        (arrival, late) = (s.arrival, s.departure);
                        closed[k] = s.closed;
                    }
                    let (a, d) = time(c, i);
                    let place = self.runs[at + c.part as usize].profile as usize + c.column as usize;
                    net.profiles[place] = (short(a + arrival as i32), short(d + late as i32));
                }
                let now = |c: &Place| {
                    net.profiles[self.runs[at + c.part as usize].profile as usize + c.column as usize]
                };
                let departure = now(&head).1;
                // the last part may be cancelled, and planned to be over before a late one is
                let arrival = self.places.iter().map(|c| now(c).0).max().unwrap_or(departure);
                if arrival < 0 || departure as i32 > window.to - window.from {
                    self.runs.truncate(at);
                    net.profiles.truncate(own);
                    continue;
                }
                let at = at as u32;
                if change.steps.iter().all(|s| s.closed == 0 && !s.apart) {
                    self.found.push(Found { departure, arrival, name, at, flags: None });
                    continue;
                }
                // one for each piece that people can ride through
                let mut from = 0;
                for to in change.steps.iter().filter(|s| s.apart).map(|s| s.pos).chain([u16::MAX]) {
                    let piece =
                        self.places.iter().zip(&closed).map(|(c, closed)| {
                            if (from..=to).contains(&c.pos) { c.flags & !closed } else { 0 }
                        });
                    let flags: Vec<u8> = piece.collect();
                    if flags.iter().any(|f| f & 1 != 0) && flags.iter().any(|f| f & 2 != 0) {
                        self.found.push(Found { departure, arrival, name, at, flags: Some(flags) });
                    }
                    from = to.saturating_add(1);
                }
            }
        }
        if self.found.is_empty() {
            net.profiles.truncate(unused);
            return;
        }
        let mut found = std::mem::take(&mut self.found);
        let order = |f: &Found| (f.departure, f.arrival, f.name.day, f.name.trip);
        found.sort_by(|a, b| a.flags.cmp(&b.flags).then_with(|| order(a).cmp(&order(b))));
        let mut chains = std::mem::take(&mut self.chains);
        for same in found.chunk_by(|a, b| a.flags == b.flags) {
            let mut used = 0;
            for (i, f) in same.iter().enumerate() {
                let fits = |c: &Vec<u32>| {
                    self.follows(&net.profiles, parts.len(), &same[c[c.len() - 1] as usize], f)
                };
                let c = chains[..used].iter().position(fits).unwrap_or(used);
                if c == chains.len() {
                    chains.push(Vec::new());
                }
                if c == used {
                    chains[c].clear();
                    used += 1;
                }
                chains[c].push(i as u32);
            }
            for chain in &chains[..used] {
                if net.places.len() > MOST {
                    break;
                }
                net.chains.push(Chain {
                    first: net.places.len() as u32,
                    len: columns as u32,
                    trips: chain.len() as u32,
                    runs: net.runs.len() as u32,
                    parts: parts.len() as u32,
                    names: net.trips.len() as u32,
                    line: line.number,
                });
                let first = net.places.len();
                net.places.extend_from_slice(&self.places);
                if let Some(flags) = &same[0].flags {
                    net.places[first..].iter_mut().zip(flags).for_each(|(c, f)| c.flags = *f);
                }
                for i in chain {
                    let f = &same[*i as usize];
                    net.trips.push(f.name);
                    net.runs.extend_from_slice(&self.runs[f.at as usize..f.at as usize + parts.len()]);
                }
            }
        }
        (self.found, self.chains) = (found, chains);
    }
}

/// Minutes from the base; what is weeks away only has to stay far away.
fn short(minutes: i32) -> i16 {
    minutes.clamp(-30_000, 30_000) as i16
}

/// Sorts pairs by their stop: where each stop's items start, and the items.
pub fn by_stop<T: Copy>(n: usize, items: &[(u32, T)]) -> (Vec<u32>, Vec<T>) {
    let mut first = vec![0u32; n + 1];
    items.iter().for_each(|(s, _)| first[*s as usize + 1] += 1);
    (0..n).for_each(|i| first[i + 1] += first[i]);
    let mut at = first.clone();
    let mut out: Vec<T> = items.iter().map(|i| i.1).collect();
    for (s, t) in items {
        out[at[*s as usize] as usize] = *t;
        at[*s as usize] += 1;
    }
    (first, out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::block::{Column, Profiles};
    use crate::live::Step;

    #[test]
    fn a_late_trip_whose_last_part_is_cancelled_is_still_on_its_way() {
        let columns = (0..4).map(|i| Column { stop: i, pos: i as u16, flags: 3 }).collect();
        let mut line = Line::new(5, 0, 6, 0, columns, Profiles(vec![(0, 0), (15, 15), (30, 30), (50, 50)]));
        line.push(0, 600, 0, 0, 0);
        let block = CellBlock {
            stops: vec![0, 1, 2, 3],
            change: vec![0; 4],
            walk_first: vec![0; 5],
            lines: vec![line],
            ..Default::default()
        };
        let step =
            |pos, late, closed| Step { pos, arrival: late, departure: late, closed, apart: closed == 1 };
        let steps = vec![step(0, 40, 0), step(2, 40, 1), step(3, 0, 2)];
        let news = Change { line: 5, trip: 0, day: 0, steps };
        let live = Live::new(0, 0, vec![news], Default::default(), Vec::new());
        let days = Days { count: 1, zones: vec![vec![0]], sets: vec![1], ..Default::default() };
        // planned until 10:50, and at stop 2 at 11:10
        let chains = |from| {
            let window = Window { from, to: from + 600, classes: u32::MAX, able: 0 };
            Net::new(&[Arc::new(block.clone())], &live, &days, &window).chains.len()
        };
        assert_eq!([chains(645), chains(651), chains(671)], [1, 1, 0]);
    }
}
