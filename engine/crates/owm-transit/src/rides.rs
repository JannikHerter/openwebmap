//! What there is to show about a trip and about a stop: names, all calls with plan and news, and a departure board.

use owm_store::{Stop as Halt, Store};

use crate::block::key;
use crate::lines::{EXTRA, LINES, LineBlock, Part};
use crate::live::Live;
use crate::net::Window;
use crate::query::{LINE_BLOCKS, Timetable};

/// Times in minutes since 1970, UTC.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Call {
    pub stop: u32,
    /// bit 0: people get on here, bit 1: they get off
    pub flags: u8,
    /// arrival and departure
    pub planned: (i32, i32),
    pub expected: (i32, i32),
    pub skipped: bool,
    /// if it isn't the planned one
    pub platform: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TripView {
    /// what it is called from which call on: name, operator, colour, text colour, headsign, number of the train
    pub parts: Vec<(Part, [String; 6])>,
    pub calls: Vec<Call>,
    pub cancelled: bool,
    /// whether there is any news of it
    pub news: bool,
}

/// A trip at a stop. What it is called: `Timetable::rides`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Departure {
    pub line: u32,
    pub trip: u32,
    pub day: u8,
    pub stop: u32,
    /// place in the line's full list of stops
    pub pos: u16,
    pub planned: i32,
    pub expected: i32,
    /// doesn't run, or not to this stop, or not on from it
    pub cancelled: bool,
}

impl Timetable {
    /// All about these trips: line, trip and day as in a `Leg` or a `Departure`.
    pub fn rides(
        &self,
        store: &Store,
        live: &Live,
        now: u64,
        trips: &[(u32, u32, u8)],
    ) -> Result<Vec<TripView>, Halt> {
        let days = self.days(store);
        let planned = trips.iter().filter(|t| t.0 < EXTRA);
        store.prefetch(&self.data, LINE_BLOCKS, planned.map(|t| (t.0 / LINES) as u64));
        let days = days?;
        let live = self.news(&days, live, now);
        let one = |&(number, trip, day): &(u32, u32, u8)| {
            let read;
            let block = if number >= EXTRA {
                &live.extra
            } else {
                let bytes = store.block(&self.data, LINE_BLOCKS, (number / LINES) as u64)?;
                read = LineBlock::read(&bytes.ok_or(Halt::Damaged)?).ok_or(Halt::Damaged)?;
                &read
            };
            let (line, labels) = block.line(number).ok_or(Halt::Damaged)?;
            let t = line.trips.get(trip as usize).ok_or(Halt::Damaged)?;
            let parts = labels.get(trip as usize).and_then(|l| block.labels.get(*l as usize));
            let parts = parts.ok_or(Halt::Damaged)?.iter().map(|p| {
                let texts = [p.name, p.agency, p.color, p.text_color, p.sign, p.short];
                (*p, texts.map(|t| block.text(t).to_string()))
            });
            let news = live.of_trip(number, trip, day);
            let start = days.midnight(line.zone, day) + t.start;
            let width = line.columns.len();
            let times = line.profiles.0.iter().skip(t.profile as usize * width);
            let calls = line.columns.iter().zip(times).map(|(c, (a, d))| {
                let planned = (start + *a as i32, start + *d as i32);
                let (arrival, departure, closed) = news.map_or((0, 0, 0), |n| n.at(c.pos));
                Call {
                    stop: block.lines.stops[c.stop as usize],
                    flags: c.flags & !closed,
                    planned,
                    expected: (planned.0 + arrival as i32, planned.1 + departure as i32),
                    skipped: closed != 0 && c.flags & !closed == 0,
                    platform: live.platform(number, trip, day, c.pos).map(String::from),
                }
            });
            Ok(TripView {
                parts: parts.collect(),
                calls: calls.collect(),
                cancelled: news.is_some_and(|n| n.steps.is_empty()),
                news: news.is_some(),
            })
        };
        trips.iter().map(one).collect()
    }

    /// What leaves these stops from `from` on for `minutes`, by the expected time.
    pub fn board(
        &self,
        store: &Store,
        live: &Live,
        now: u64,
        stops: &[u32],
        from: i32,
        minutes: i32,
    ) -> Result<Vec<Departure>, Halt> {
        let (days, about) = (self.days(store), self.stops(store, stops));
        let (days, about) = (days?, about?);
        let live = self.news(&days, live, now);
        let mut keys: Vec<u64> = about.iter().map(|s| key(0, s.cell)).collect();
        keys.sort_unstable();
        keys.dedup();
        let window = Window { from, to: from + minutes.clamp(0, 1440), classes: u32::MAX, able: 0 };
        let (first, mask) = days.around(&window);
        let blocks = self.cells(store, &keys, &days, (first, mask), from)?;
        let mut out = Vec::new();
        for block in blocks.iter().map(|b| &**b).chain([&live.extra.lines]) {
            for line in &block.lines {
                let width = line.columns.len();
                for (i, c) in line.columns.iter().enumerate() {
                    let stop = block.stops[c.stop as usize];
                    if c.flags & 1 == 0 || !stops.contains(&stop) {
                        continue;
                    }
                    for t in &line.trips {
                        let set = days.set(t.days) >> first & mask;
                        for day in (0..8).filter(|d| set >> d & 1 == 1).map(|d| (first + d) as u8) {
                            let time = line.profiles.0[t.profile as usize * width + i].1 as i32;
                            let planned = days.midnight(line.zone, day) + t.start + time;
                            // nothing is more than a day late or early
                            if planned < window.from - 1440 || planned > window.to + 1440 {
                                continue;
                            }
                            let news = live.of_trip(line.number, t.number, day);
                            let (_, late, closed) = news.map_or((0, 0, 0), |n| n.at(c.pos));
                            let expected = planned + late as i32;
                            let cancelled = closed & 1 != 0 || news.is_some_and(|n| n.steps.is_empty());
                            if (window.from..=window.to).contains(&expected) {
                                let (line, trip, pos) = (line.number, t.number, c.pos);
                                out.push(Departure {
                                    line,
                                    trip,
                                    day,
                                    stop,
                                    pos,
                                    planned,
                                    expected,
                                    cancelled,
                                });
                            }
                        }
                    }
                }
            }
        }
        out.sort_by_key(|d| (d.expected, d.line, d.trip, d.day, d.pos));
        Ok(out)
    }
}
