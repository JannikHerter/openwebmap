//! From a question to its journeys: which blocks, which hours, and how many journeys are enough.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;

use owm_store::{Dataset, Reader, Stop as Halt, Store};

use crate::block::{CellBlock, keys};
use crate::lines::EXTRA;
use crate::live::Live;
use crate::net::{Net, Window};
use crate::search::{Found, Search, Work};
use crate::stops::{self, STOPS, Stop};

/// Sections of the pack.
pub const INFO: &str = "info";
pub const CELLS: &str = "cells";
pub const STOP_BLOCKS: &str = "stops";
pub const LINE_BLOCKS: &str = "lines";

/// The days of a timetable, the time zones and the sets of days trips run on.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Days {
    /// days since 1970
    pub first: i32,
    pub count: u32,
    /// depth of the tree of cells
    pub depth: u32,
    /// which numbers of lines and trips these are, for the news
    pub release: u64,
    /// minutes that local time is ahead of UTC, per zone and day
    pub zones: Vec<Vec<i16>>,
    /// bit i: runs on day i
    pub sets: Vec<u64>,
}

impl Days {
    /// A set of an extra trip is one day.
    pub fn set(&self, number: u32) -> u64 {
        if number >= EXTRA {
            return 1u64.checked_shl(number - EXTRA).unwrap_or(0);
        }
        self.sets.get(number as usize).copied().unwrap_or(0)
    }

    /// Start of the service day in minutes since 1970, UTC.
    pub fn midnight(&self, zone: u8, day: u8) -> i32 {
        let ahead = self.zones.get(zone as usize).and_then(|z| z.get(day as usize)).copied().unwrap_or(0);
        (self.first + day as i32) * 1440 - ahead as i32
    }

    /// The service days whose trips may be on the way in the window: the first one and a mask from there on.
    pub fn around(&self, window: &Window) -> (u32, u64) {
        let day = |t: i32| t.div_euclid(1440).saturating_sub(self.first);
        let from = (day(window.from) - 2).max(0);
        let to = (day(window.to) + 1).min(self.count.min(64) as i32 - 1);
        if from > to { (0, 0) } else { (from as u32, u64::MAX >> (63 - (to - from))) }
    }

    pub fn read(bytes: &[u8]) -> Option<Days> {
        let mut r = Reader(bytes);
        let mut out = Days {
            first: r.varint()?.try_into().ok()?,
            count: r.varint()?.try_into().ok()?,
            depth: r.varint()?.try_into().ok()?,
            release: r.u64()?,
            ..Default::default()
        };
        if out.count > 64 || out.depth > 31 || out.first > 1_000_000 {
            return None;
        }
        for _ in 0..r.u8()? {
            out.zones.push((0..out.count).map(|_| r.u16().map(|v| v as i16)).collect::<Option<_>>()?);
        }
        for _ in 0..r.count()? {
            out.sets.push(r.u64()?);
        }
        Some(out)
    }

    #[cfg(feature = "write")]
    pub fn write(&self) -> Vec<u8> {
        let mut out = Vec::new();
        for v in [self.first as u64, self.count as u64, self.depth as u64] {
            owm_store::put_varint(&mut out, v);
        }
        out.extend(self.release.to_le_bytes());
        out.push(self.zones.len() as u8);
        self.zones.iter().flatten().for_each(|m| out.extend(m.to_le_bytes()));
        owm_store::put_varint(&mut out, self.sets.len() as u64);
        self.sets.iter().for_each(|s| out.extend(s.to_le_bytes()));
        out
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum When {
    /// leaves then or later
    After(i32),
    /// leaves before then: the page before
    Before(i32),
    /// arrives then or earlier
    ArriveBy(i32),
}

#[derive(Clone, Debug)]
pub struct Query {
    /// stops (numbers) near the start with the minutes to get there
    pub from: Vec<(u32, u16)>,
    pub to: Vec<(u32, u16)>,
    /// minutes since 1970, UTC
    pub when: When,
    /// ms since 1970: too old news aren't used
    pub now: u64,
    /// at least this many journeys, if there are any within two days
    pub count: usize,
    /// one bit per class of vehicle
    pub classes: u32,
    /// what each trip must be able to take, see `Trip::able`
    pub able: u8,
}

/// Times in minutes since 1970, UTC, with delays.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Leg {
    pub line: u32,
    /// `Trip::number`, and the service day
    pub trip: u32,
    pub day: u8,
    /// stop, and place in the line's full list of stops
    pub from: (u32, u16),
    pub to: (u32, u16),
    pub departure: i32,
    pub arrival: i32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Journey {
    /// with the way on foot at both ends
    pub departure: i32,
    pub arrival: i32,
    pub legs: Vec<Leg>,
}

#[derive(Clone, Debug, Default)]
pub struct Answer {
    /// ascending by departure
    pub journeys: Vec<Journey>,
    /// all departures in this range (minutes since 1970) were looked at: the pages before and after go on there
    pub searched: (i32, i32),
    pub work: Work,
    /// what it was made from: the release of the timetable, and when its news are from
    pub release: u64,
    pub news: Option<u64>,
}

/// How far ahead to look at first, and at most: a journey may take so long.
const HOURS: [i32; 2] = [24, 60];

/// First day and mask of days, and the blocks by key.
type Cells = ((u32, u64), HashMap<u64, Arc<CellBlock>>);

pub struct Timetable {
    pub(crate) data: Dataset,
    /// the blocks of the last question, with the trips of these days
    cells: RefCell<Cells>,
    silence: Live,
}

impl Timetable {
    pub fn new(data: Dataset) -> Timetable {
        Timetable { data, cells: RefCell::default(), silence: Live::default() }
    }

    /// The news if they are of this release and not too old, else none.
    pub(crate) fn news<'a>(&'a self, days: &Days, live: &'a Live, now: u64) -> &'a Live {
        if live.fits(days.release, now) { live } else { &self.silence }
    }

    pub fn days(&self, store: &Store) -> Result<Days, Halt> {
        let block = store.block(&self.data, INFO, 0)?.ok_or(Halt::Damaged)?;
        Days::read(&block).ok_or(Halt::Damaged)
    }

    pub fn stops(&self, store: &Store, numbers: &[u32]) -> Result<Vec<Stop>, Halt> {
        store.prefetch(&self.data, STOP_BLOCKS, numbers.iter().map(|n| (n / STOPS) as u64));
        let one = |n: &u32| {
            let block = store.block(&self.data, STOP_BLOCKS, (n / STOPS) as u64)?.ok_or(Halt::Damaged)?;
            let list = stops::read(&block).ok_or(Halt::Damaged)?;
            list.get((n % STOPS) as usize).cloned().ok_or(Halt::Damaged)
        };
        numbers.iter().map(one).collect()
    }

    pub(crate) fn cells(
        &self,
        store: &Store,
        wanted: &[u64],
        days: &Days,
        (first, mask): (u32, u64),
    ) -> Result<Vec<Arc<CellBlock>>, Halt> {
        let (seen, read) = &mut *self.cells.borrow_mut();
        if *seen != (first, mask) {
            *seen = (first, mask);
            read.clear();
        }
        // the last question's blocks are often the next one's too
        read.retain(|k, _| wanted.contains(k));
        let (mut out, mut miss) = (Vec::new(), false);
        for k in wanted {
            if let Some(b) = read.get(k) {
                out.push(b.clone());
                continue;
            }
            match store.block(&self.data, CELLS, *k) {
                Ok(Some(b)) => {
                    let b = Arc::new(
                        CellBlock::read(&b, |set| days.set(set) >> first & mask != 0).ok_or(Halt::Damaged)?,
                    );
                    read.insert(*k, b.clone());
                    out.push(b);
                }
                Ok(None) => {}
                Err(Halt::Miss) => miss = true,
                Err(e) => return Err(e),
            }
        }
        if miss { Err(Halt::Miss) } else { Ok(out) }
    }

    pub fn ask(&self, store: &Store, query: &Query, live: &Live) -> Result<Answer, Halt> {
        let ends: Vec<u32> = query.from.iter().chain(&query.to).map(|e| e.0).collect();
        let (days, stops) = (self.days(store), self.stops(store, &ends));
        let (days, stops) = (days?, stops?);
        let live = self.news(&days, live, query.now);
        let mut leaves: Vec<u32> = stops.iter().map(|s| s.cell).collect();
        leaves.sort_unstable();
        leaves.dedup();
        let keys = keys(days.depth, &leaves);
        let mut out = Answer::default();
        // read once, whichever hours are looked at in the end
        let blocks = self.cells(store, &keys, &days, days.around(&window(query, HOURS[1] * 60)))?;
        for hours in HOURS {
            let window = window(query, hours * 60);
            out = look(&blocks, live, &days, query, window);
            if out.journeys.len() >= query.count {
                break;
            }
        }
        out.release = days.release;
        out.news = (!live.is_empty()).then_some(live.made);
        Ok(out)
    }
}

/// The time in which the journeys have to take place, `horizon` minutes long.
fn window(query: &Query, horizon: i32) -> Window {
    let from = match query.when {
        When::After(t) => t,
        // the last departure is just before `t`, so what it reaches must be in the net
        When::Before(t) => t - horizon / 2,
        When::ArriveBy(t) => t - horizon,
    };
    // what leaves just before `t` may be on the way until the next day
    let more = if let When::Before(_) = query.when { horizon / 2 } else { 0 };
    let to = from + horizon + more;
    Window { from, to, classes: query.classes, able: query.able }
}

fn look(blocks: &[Arc<CellBlock>], live: &Live, days: &Days, query: &Query, window: Window) -> Answer {
    let (from, horizon) = (window.from, window.to - window.from);
    let net = Net::new(blocks, live, days, &window);
    let place = |ends: &[(u32, u16)]| -> Vec<(u32, i16)> {
        ends.iter().filter_map(|(s, w)| Some((net.stop(*s)?, (*w).min(1440) as i16))).collect()
    };
    let (starts, ends) = (place(&query.from), place(&query.to));
    let mut search = Search::new(&net);
    let mut found: Vec<Found> = Vec::new();
    let span = horizon as i16;
    // departures to look at: an hour, then the two after it …
    let (mut done, mut step) = (0i16, 60i16);
    let last = if matches!(query.when, When::Before(_)) { span / 3 } else { span };
    let mut empty = false;
    while done < last && found.len() < query.count {
        // nothing in the last hours: perhaps nothing comes any more
        let first = if matches!(query.when, When::After(_)) { done } else { 0 };
        if empty && !search.reaches(&starts, &ends, first, span) {
            done = last;
            break;
        }
        let next = done.saturating_add(step).min(last);
        let (a, b) = match query.when {
            When::After(_) => (done, next - 1),
            _ => (last - next, last - done - 1),
        };
        let new = search.run(&starts, &ends, a, b, span);
        empty = new.is_empty();
        found.extend(new);
        found = best(found);
        (done, step) = (next, step.saturating_mul(2));
    }
    let searched = match query.when {
        When::After(_) => (from, from + done as i32 - 1),
        _ => (from + (last - done) as i32, from + last as i32 - 1),
    };
    let journeys = found.iter().map(|f| journey(&net, f)).collect();
    Answer { journeys, searched, work: search.work, ..Default::default() }
}

/// Without those that another one leaves later, arrives no later and needs no more rides than.
fn best(mut found: Vec<Found>) -> Vec<Found> {
    found.sort_unstable();
    let beaten = |f: &Found| {
        found.iter().any(|g| {
            let (a, b) = ((g.departure, g.arrival, g.rides.len()), (f.departure, f.arrival, f.rides.len()));
            a != b && a.0 >= b.0 && a.1 <= b.1 && a.2 <= b.2
        })
    };
    let keep: Vec<bool> = found.iter().map(|f| !beaten(f)).collect();
    let mut keep = keep.into_iter();
    found.retain(|_| keep.next().unwrap_or(false));
    found
}

fn journey(net: &Net, f: &Found) -> Journey {
    let legs = f.rides.iter().map(|r| {
        let c = &net.chains[r.chain as usize];
        let name = net.trips[(c.names + r.trip) as usize];
        let at = |i: u16| {
            let place = &net.places[c.first as usize + i as usize];
            ((net.numbers[place.stop as usize], place.pos), net.times(c, place).at(r.trip as usize))
        };
        let ((from, on), (to, off)) = (at(r.on), at(r.off));
        Leg {
            line: c.line,
            trip: name.trip,
            day: name.day,
            from,
            to,
            departure: net.base + on.1 as i32,
            arrival: net.base + off.0 as i32,
        }
    });
    Journey {
        departure: net.base + f.departure as i32,
        arrival: net.base + f.arrival as i32,
        legs: legs.collect(),
    }
}
