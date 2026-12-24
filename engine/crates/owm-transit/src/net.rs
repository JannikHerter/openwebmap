//! The network of one question: the loaded blocks' lines with the trips that run then, delays applied.

use std::sync::Arc;

use crate::block::{CellBlock, Line};
use crate::live::{Change, Live};
use crate::query::Days;

/// Trips in the order they leave: none overtakes the one before it.
#[derive(Clone, Copy, Debug)]
pub struct Chain {
    /// first of its stops in `Net::stops` and `Net::flags`
    pub first: u32,
    pub len: u32,
    pub trips: u32,
    /// first of its times: all trips at the first stop, then all at the second …
    pub times: u32,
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
    pub stops: Vec<u32>,
    /// place of each stop in the line's full list
    pub positions: Vec<u16>,
    pub flags: Vec<u8>,
    pub times: Vec<(i16, i16)>,
    pub trips: Vec<Name>,
    /// chain and place in it, per stop
    pub calls: Vec<(u32, u32)>,
    pub call_first: Vec<u32>,
}

impl Net {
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
        let blocks: Vec<&CellBlock> = blocks.iter().map(|b| &**b).chain([&live.extra]).collect();

        let mut stops: Vec<(u32, u16)> = Vec::with_capacity(blocks.iter().map(|b| b.stops.len()).sum());
        for b in &blocks {
            stops.extend(b.stops.iter().copied().zip(b.change.iter().copied()));
        }
        stops.sort_unstable();
        stops.dedup_by_key(|s| s.0);
        net.numbers = stops.iter().map(|s| s.0).collect();
        net.change = stops.iter().map(|s| s.1.min(i16::MAX as u16) as i16).collect();
        let places: Vec<Vec<u32>> =
            blocks.iter().map(|b| b.stops.iter().map(|s| net.stop(*s).unwrap_or(0)).collect()).collect();

        let mut lines: Vec<(u32, u32, u32)> = Vec::with_capacity(blocks.iter().map(|b| b.lines.len()).sum());
        for (b, block) in blocks.iter().enumerate() {
            lines.extend(block.lines.iter().enumerate().map(|(i, l)| (l.number, b as u32, i as u32)));
        }
        lines.sort_unstable();
        let mut maker = Maker { days, window, columns: Vec::new(), rows: Vec::new(), found: Vec::new(), chains: Vec::new() };
        let mut parts: Vec<(&Line, &[u32])> = Vec::new();
        for same in lines.chunk_by(|a, b| a.0 == b.0) {
            parts.clear();
            parts.extend(same.iter().map(|(_, b, i)| (&blocks[*b as usize].lines[*i as usize], &places[*b as usize][..])));
            maker.line(&mut net, &parts, live.of_line(same[0].0));
        }

        let n = net.numbers.len();
        let mut calls = Vec::with_capacity(net.stops.len());
        for (c, chain) in net.chains.iter().enumerate() {
            calls.extend((0..chain.len).map(|i| (net.stops[(chain.first + i) as usize], (c as u32, i))));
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
        net
    }
}

/// Puts a line's trips into chains; keeps its buffers between lines.
struct Maker<'a> {
    days: &'a Days,
    window: &'a Window,
    columns: Vec<Place>,
    /// times of the trips found, one trip after the other
    rows: Vec<(i16, i16)>,
    found: Vec<Found>,
    chains: Vec<Vec<u32>>,
}

/// A stop of the line in one of its parts.
struct Place {
    pos: u16,
    flags: u8,
    stop: u32,
    part: u32,
    column: u32,
}

struct Found {
    name: Name,
    row: u32,
    /// the stops it skips, as a list of flags of its own
    flags: Option<Vec<u8>>,
}

impl Maker<'_> {
    fn line(&mut self, net: &mut Net, parts: &[(&Line, &[u32])], news: &[Change]) {
        let line = parts[0].0;
        let (days, window) = (self.days, self.window);
        let columns: usize = parts.iter().map(|p| p.0.columns.len()).sum();
        let trips = parts.iter().map(|p| p.0.trips.len()).min().unwrap_or(0);
        if columns < 2 || trips == 0 || window.classes >> line.class.min(31) & 1 == 0 {
            return;
        }
        self.columns.clear();
        for (p, (line, places)) in parts.iter().enumerate() {
            self.columns.extend(line.columns.iter().enumerate().map(|(i, c)| Place {
                pos: c.pos,
                flags: c.flags,
                stop: places[c.stop as usize],
                part: p as u32,
                column: i as u32,
            }));
        }
        self.columns.sort_unstable_by_key(|c| c.pos);
        // nobody gets off at the first stop or on at the last
        self.columns[0].flags &= 1;
        self.columns[columns - 1].flags &= 2;

        self.rows.clear();
        self.found.clear();
        let (first_day, mask) = days.around(window);
        // day by day, so that they come nearly in the order they leave
        for day in (0..64).filter(|d| mask >> d & 1 != 0) {
            let bit = first_day + day;
            let day = bit as u8;
            let midnight = days.midnight(line.zone, day) - window.from;
            for (i, trip) in line.trips[..trips].iter().enumerate() {
                if days.set(trip.days) >> bit & 1 == 0 || trip.able & window.able != window.able {
                    continue;
                }
                let t = trip.number;
                let change = match news.partition_point(|c| (c.trip, c.day) < (t, day)) {
                    n if n < news.len() => Some(&news[n]).filter(|c| (c.trip, c.day) == (t, day)),
                    _ => None,
                };
                if change.is_some_and(|c| c.steps.is_empty()) {
                    continue;
                }
                let at = |c: &Place| {
                    let part = parts[c.part as usize].0;
                    let trip = &part.trips[i];
                    let (a, d) = part.profiles.0[trip.profile as usize * part.columns.len() + c.column as usize];
                    (midnight + trip.start + a as i32, midnight + trip.start + d as i32)
                };
                // most trips run at another time of the day
                let runs = || at(&self.columns[columns - 1]).0 >= 0 && at(&self.columns[0]).1 <= window.to - window.from;
                if change.is_none() && !runs() {
                    continue;
                }
                let row = self.rows.len();
                self.rows.extend(self.columns.iter().map(|c| {
                    let (a, d) = at(c);
                    (short(a), short(d))
                }));
                let mut flags = None;
                if let Some(change) = change {
                    let mut steps = change.steps.iter().peekable();
                    let mut late = 0;
                    for (i, c) in self.columns.iter().enumerate() {
                        while let Some(s) = steps.next_if(|s| s.pos < c.pos) {
                            late = s.departure;
                        }
                        let mut arrival = late;
                        if let Some(s) = steps.peek().filter(|s| s.pos == c.pos) {
                            (arrival, late) = (s.arrival, s.departure);
                            if s.skipped {
                                flags.get_or_insert_with(|| self.columns.iter().map(|c| c.flags).collect::<Vec<u8>>())[i] = 0;
                            }
                        }
                        let time = &mut self.rows[row + i];
                        *time = (time.0.saturating_add(arrival), time.1.saturating_add(late));
                    }
                }
                let ends = (self.rows[row], self.rows[row + columns - 1]);
                if ends.1.0 < 0 || ends.0.1 as i32 > window.to - window.from {
                    self.rows.truncate(row);
                    continue;
                }
                self.found.push(Found { name: Name { trip: t, day }, row: row as u32, flags });
            }
        }
        let rows = &self.rows;
        let row = |f: &Found| &rows[f.row as usize..f.row as usize + columns];
        let order = |a: &Found, b: &Found| {
            (&a.flags, row(a)[0].1, row(a)[columns - 1].0, a.name.day, a.name.trip)
                .cmp(&(&b.flags, row(b)[0].1, row(b)[columns - 1].0, b.name.day, b.name.trip))
        };
        self.found.sort_unstable_by(order);
        for same in self.found.chunk_by(|a, b| a.flags == b.flags) {
            self.chains.iter_mut().for_each(|c| c.clear());
            let mut used = 0;
            for (i, f) in same.iter().enumerate() {
                let fits = |c: &Vec<u32>| {
                    let last = row(&same[c[c.len() - 1] as usize]);
                    last.iter().zip(row(f)).all(|(a, b)| a.0 <= b.0 && a.1 <= b.1)
                };
                let c = self.chains[..used].iter().position(fits).unwrap_or(used);
                if c == self.chains.len() {
                    self.chains.push(Vec::new());
                }
                used = used.max(c + 1);
                self.chains[c].push(i as u32);
            }
            for chain in &self.chains[..used] {
                net.chains.push(Chain {
                    first: net.stops.len() as u32,
                    len: columns as u32,
                    trips: chain.len() as u32,
                    times: net.times.len() as u32,
                    names: net.trips.len() as u32,
                    line: line.number,
                });
                net.stops.extend(self.columns.iter().map(|c| c.stop));
                net.positions.extend(self.columns.iter().map(|c| c.pos));
                match &same[0].flags {
                    Some(flags) => net.flags.extend(flags),
                    None => net.flags.extend(self.columns.iter().map(|c| c.flags)),
                }
                net.trips.extend(chain.iter().map(|i| same[*i as usize].name));
                for column in 0..columns {
                    net.times.extend(chain.iter().map(|i| rows[same[*i as usize].row as usize + column]));
                }
            }
        }
    }
}

/// Minutes from the base; what is weeks away only has to stay far away.
fn short(minutes: i32) -> i16 {
    minutes.clamp(-30_000, 30_000) as i16
}

/// Sorts pairs by their stop: where each stop's items start, and the items.
fn by_stop<T: Copy>(n: usize, items: &[(u32, T)]) -> (Vec<u32>, Vec<T>) {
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
