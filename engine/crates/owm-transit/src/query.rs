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
/// the same with the trips of the first `Days::soon` days only: much less to read for who leaves soon
pub const SOON: &str = "soon";
pub const STOP_BLOCKS: &str = "stops";
/// which blocks have stops in a square of one degree
pub const SQUARES: &str = "squares";
pub const LINE_BLOCKS: &str = "lines";

/// The days of a timetable, the time zones and the sets of days trips run on.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Days {
    /// days since 1970
    pub first: i32,
    pub count: u32,
    /// depth of the tree of cells
    pub depth: u32,
    /// so many days from the first one on are in `SOON` too, the last `ON_THE_WAY` of them for who has left before
    pub soon: u32,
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

    /// In the east a day begins earlier: minutes that the easternmost zone is ahead of UTC.
    fn ahead(&self) -> i32 {
        self.zones.iter().flatten().max().map_or(0, |a| *a as i32)
    }

    /// The service days whose trips may be on the way in the window: the first one and a mask from there on.
    pub fn around(&self, window: &Window) -> (u32, u64) {
        let day = |t: i32| t.div_euclid(1440).saturating_sub(self.first);
        let from = (day(window.from) - 2).max(0);
        let to = day(window.to + self.ahead()).min(self.count.min(64) as i32 - 1);
        if from > to { (0, 0) } else { (from as u32, u64::MAX >> (63 - (to - from))) }
    }

    /// Where the blocks are for these days, if nobody leaves after `last_departure`.
    fn section(&self, (first, mask): (u32, u64), last_departure: i32) -> &'static str {
        let last_day = first + 63u32.saturating_sub(mask.leading_zeros());
        let leaves = (last_departure + self.ahead()).div_euclid(1440).saturating_sub(self.first);
        // what is needed after a later departure nobody has worked out for these blocks
        if last_day < self.soon && leaves + (ON_THE_WAY as i32) < self.soon as i32 { SOON } else { CELLS }
    }

    pub fn read(bytes: &[u8]) -> Option<Days> {
        let mut r = Reader(bytes);
        let mut out = Days {
            first: r.varint()?.try_into().ok()?,
            count: r.varint()?.try_into().ok()?,
            depth: r.varint()?.try_into().ok()?,
            soon: r.varint()?.try_into().ok()?,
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
        for v in [self.first as u64, self.count as u64, self.depth as u64, self.soon as u64] {
            owm_store::put_varint(&mut out, v);
        }
        out.extend(self.release.to_le_bytes());
        out.push(self.zones.len().try_into().expect("fewer than 256 time zones"));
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
    /// at least this many journeys, if there are any within a day and a half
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

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Near {
    pub number: u32,
    pub stop: Stop,
    /// as the crow flies
    pub metres: i32,
}

/// How far around a place stops can be asked for, in metres.
const FAR: i32 = 100_000;

const DAY: i16 = 1440;

/// How far ahead to look at first, and at most.
const HOURS: [i32; 2] = [24, 60];

/// Who leaves on one of the next days may be on the way for so many more: `Days::soon` counts these too.
pub const ON_THE_WAY: u32 = 2;

/// First day and mask of days, the section, and the blocks by key.
type Cells = ((u32, u64), &'static str, HashMap<u64, Arc<CellBlock>>);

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

    /// Stops with service around a place (degrees times 100,000), the nearest first.
    pub fn near(&self, store: &Store, at: (i32, i32), metres: i32) -> Result<Vec<Near>, Halt> {
        // any question that follows needs them
        store.prefetch(&self.data, INFO, [0]);
        let metres = metres.clamp(0, FAR);
        let at = (at.0.clamp(-9_000_000, 9_000_000), at.1.clamp(-18_000_000, 18_000_000));
        let up = metres * 9 / 10 + 1;
        // how much a degree to the east is shorter than one to the north, at the end nearer to the pole
        let wide = |lat: i32| stops::metres((lat, 0), (lat, 1000)).max(20);
        let side = (metres as i64 * 1000 / wide(at.0 - up).min(wide(at.0 + up)) as i64) as i32 + 1;
        let (from, to) = ((at.0 - up, at.1 - side), (at.0 + up, at.1 + side));
        let degree = |v: i32| v.div_euclid(100_000);
        let mut keys = Vec::new();
        for lat in degree(from.0)..=degree(to.0) {
            keys.extend((degree(from.1)..=degree(to.1)).map(|lon| (lat, lon)));
        }
        store.prefetch(&self.data, SQUARES, keys.iter().map(|k| stops::square(k.0, k.1)));
        let mut blocks = Vec::new();
        for (lat, lon) in keys {
            let Some(b) = store.block(&self.data, SQUARES, stops::square(lat, lon))? else { continue };
            for (block, [south, west, north, east]) in stops::read_square(&b).ok_or(Halt::Damaged)? {
                let (y, x) =
                    (|v: u8| lat * 100_000 + v as i32 * 1000, |v: u8| lon * 100_000 + v as i32 * 1000);
                if y(south) <= to.0 && y(north) >= from.0 && x(west) <= to.1 && x(east) >= from.1 {
                    blocks.push(block);
                }
            }
        }
        blocks.sort_unstable();
        blocks.dedup();
        store.prefetch(&self.data, STOP_BLOCKS, blocks.iter().map(|b| *b as u64));
        let mut out = Vec::new();
        for b in blocks {
            let list = store.block(&self.data, STOP_BLOCKS, b as u64)?.ok_or(Halt::Damaged)?;
            for (i, stop) in stops::read(&list).ok_or(Halt::Damaged)?.into_iter().enumerate() {
                let away = stops::metres(at, (stop.lat, stop.lon));
                if stop.classes != 0 && away <= metres {
                    out.push(Near { number: b * STOPS + i as u32, stop, metres: away });
                }
            }
        }
        out.sort_by_key(|n| (n.metres, n.number));
        Ok(out)
    }

    pub(crate) fn cells(
        &self,
        store: &Store,
        wanted: &[u64],
        days: &Days,
        (first, mask): (u32, u64),
        last_departure: i32,
    ) -> Result<Vec<Arc<CellBlock>>, Halt> {
        let (seen, section, read) = &mut *self.cells.borrow_mut();
        let now = days.section((first, mask), last_departure);
        if (*seen, *section) != ((first, mask), now) {
            (*seen, *section) = ((first, mask), now);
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
            match store.block(&self.data, section, *k) {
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
        let last_departure = match query.when {
            When::After(t) => t + HOURS[1] * 60 - DAY as i32,
            When::Before(t) | When::ArriveBy(t) => t,
        };
        let around = days.around(&window(query, HOURS[1] * 60));
        let blocks = self.cells(store, &keys, &days, around, last_departure)?;
        for hours in HOURS {
            let window = window(query, hours * 60);
            let whole;
            (out, whole) = look(&blocks, live, &days, query, window);
            if whole && out.journeys.len() >= query.count {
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

/// The journeys, and whether the window was long enough to be sure of all that leave in the time searched.
fn look(
    blocks: &[Arc<CellBlock>],
    live: &Live,
    days: &Days,
    query: &Query,
    window: Window,
) -> (Answer, bool) {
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
    let last = match query.when {
        When::Before(_) => span / 3,
        // who leaves then still has a day to arrive, unless it is only the first try
        When::After(_) => (span - DAY).max(DAY),
        When::ArriveBy(_) => span,
    };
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
    // the last ones to leave might arrive after the window
    let left = span - done;
    let longest = found.iter().map(|f| f.arrival - f.departure).max().unwrap_or(0);
    let whole = !matches!(query.when, When::After(_))
        || left >= DAY
        || left >= longest.saturating_add(longest / 2)
            && (left >= DAY / 6 * 5 || search.reaches(&starts, &ends, done, span));
    let journeys = found.iter().map(|f| journey(&net, f)).collect();
    (Answer { journeys, searched, work: search.work, ..Default::default() }, whole)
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

#[cfg(test)]
mod tests {
    use owm_store::{Codec, Kind, PackWriter, drive, retry};

    use super::*;

    #[test]
    fn the_stops_near_a_place_are_found_in_one_go_across_all_borders() {
        // around Greenwich and the equator, where the signs change, every tenth without service
        let stop = |i: i32| Stop {
            lat: (i * 7919) % 260_000 - 130_000,
            lon: (i * 104_729) % 260_000 - 130_000,
            classes: (i % 10 != 0) as u32,
            ..Default::default()
        };
        let mut list: Vec<Stop> = (0..3000).map(stop).collect();
        list.sort_by_key(|s| (s.lat / 20_000, s.lon));
        let mut file = Vec::new();
        let mut pack = PackWriter::new(&mut file);
        pack.section(INFO, 1, Kind::Dense, Codec::Raw);
        pack.block(0, &[1]).unwrap();
        let mut squares = std::collections::BTreeMap::<u64, Vec<stops::Part>>::new();
        pack.section(STOP_BLOCKS, 1, Kind::Dense, Codec::Raw);
        for (b, part) in list.chunks(STOPS as usize).enumerate() {
            pack.block(b as u64, &stops::write(part)).unwrap();
            for (k, p) in stops::squares(b as u32, part) {
                squares.entry(k).or_default().push(p);
            }
        }
        pack.section(SQUARES, 1, Kind::Keyed, Codec::Raw);
        squares.iter().for_each(|(k, p)| pack.block(*k, &stops::write_square(p)).unwrap());
        let built = pack.finish().unwrap();
        for (at, metres) in [
            ((0, 0), 9_000),
            ((100_100, -100_100), 15_000),
            ((55_555, 44_444), 20_000),
            ((-70_000, 3), 9_000),
        ] {
            let store = Store::new(1 << 20);
            let timetable = Timetable::new(Dataset(vec![store.open(file.len() as u64, built.root)]));
            let read = |r: owm_store::Range| {
                file.get(r.offset as usize..r.offset as usize + r.len).map(<[u8]>::to_vec)
            };
            let (near, traffic) =
                drive(&store, &mut retry(|s| timetable.near(s, at, metres)), 0, read).unwrap();
            let mut all: Vec<(i32, u32)> = (0..)
                .zip(&list)
                .map(|(i, s)| (stops::metres(at, (s.lat, s.lon)), i))
                .filter(|(m, i)| *m <= metres && list[*i as usize].classes != 0)
                .collect();
            all.sort_unstable();
            assert_eq!(near.iter().map(|n| (n.metres, n.number)).collect::<Vec<_>>(), all);
            assert!(!all.is_empty() && near.iter().all(|n| n.stop == list[n.number as usize]));
            assert!(traffic.round_trips <= 3, "{traffic:?}");
        }
        // a degree is 111 km to the north, and half of that to the east at 60 degrees
        assert_eq!(stops::metres((0, 0), (100_000, 0)), 111_200);
        assert!((55_500..55_800).contains(&stops::metres((6_000_000, 0), (6_000_000, 100_000))));
    }
}
