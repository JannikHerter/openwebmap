//! What the operators say about their trips, as differences from the pack's timetable.

use std::collections::{BTreeMap, HashMap};

use owm_transit::{
    CellBlock, Change, Column, Days, EXTRA, LINES, Line, LineBlock, Live, Part, Platform, Profiles, Step,
    Walk,
};

use crate::feed::{At, Event, State, StopUpdate, TripUpdate};

/// A trip in the pack: line, number, and from which stop of the line on it has this id.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Place {
    pub line: u32,
    pub trip: u32,
    pub pos: u16,
}

#[derive(Clone, Debug, Default)]
pub struct Route {
    pub class: u8,
    pub zone: u8,
    pub name: String,
    pub agency: String,
    pub color: String,
    pub text_color: String,
}

#[derive(Clone, Debug, Default)]
pub struct Stop {
    pub number: u32,
    pub platform: String,
    pub station: u32,
}

/// What the pack and the files beside it know.
pub struct Plan<'a> {
    pub days: Days,
    /// ids with the feed's name in front, if the pack has several
    pub trips: HashMap<String, Vec<Place>>,
    pub stops: HashMap<String, Stop>,
    /// station of each stop number
    pub stations: HashMap<u32, u32>,
    pub routes: HashMap<String, Route>,
    /// of each feed
    pub zones: HashMap<String, u8>,
    /// the block of 16 lines with this number
    pub lines: Box<dyn Fn(u32) -> Option<LineBlock> + 'a>,
    /// minutes to change at a stop, and the ways on foot from there
    pub around: Box<dyn Fn(u32) -> (u16, Vec<Walk>) + 'a>,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Tally {
    pub trips: u32,
    pub unknown_trips: u32,
    pub not_that_day: u32,
    pub unknown_stops: u32,
    pub extra: u32,
    pub extra_left_out: u32,
}

/// What is said about a trip of the pack on one day.
struct Said {
    /// per stop, minutes late on arrival and departure, if something was said
    late: Vec<(Option<i32>, Option<i32>)>,
    /// see `Step`
    closed: Vec<u8>,
    apart: Vec<bool>,
}

/// Kind of vehicle: something else.
const OTHER: u8 = 15;

/// News without a date are about a run at most this far away (minutes).
const NEAR: i32 = 12 * 60;

/// Finished longer ago than this: nobody asks (minutes).
const OVER: i32 = 180;

impl Plan<'_> {
    /// `feeds`: each one's name with its trips. `made`: ms since 1970.
    pub fn news(&self, feeds: &[(String, Vec<TripUpdate>)], made: u64) -> (Live, Tally) {
        let now = (made / 60_000) as i32;
        let mut tally = Tally::default();
        let mut platforms: Vec<Platform> = Vec::new();
        let mut extra: Vec<Extra> = Vec::new();
        // by line, so that each block is read once
        let mut known: Vec<(Place, &str, &TripUpdate)> = Vec::new();
        for (feed, updates) in feeds {
            for u in updates {
                tally.trips += 1;
                let places = find(&self.trips, feed, &u.trip);
                match places {
                    Some(places) => known.extend(places.iter().map(|p| (*p, &feed[..], u))),
                    None if u.state == State::Added => match self.extra(feed, u, now) {
                        Some(e) => extra.push(e),
                        None => tally.extra_left_out += 1,
                    },
                    None => tally.unknown_trips += 1,
                }
            }
        }
        known.sort_by_key(|(p, _, _)| (p.line, p.trip, p.pos));
        let mut changes = Vec::new();
        for block in known.chunk_by(|a, b| a.0.line / LINES == b.0.line / LINES) {
            let Some(lines) = (self.lines)(block[0].0.line / LINES) else { continue };
            for trip in block.chunk_by(|a, b| (a.0.line, a.0.trip) == (b.0.line, b.0.trip)) {
                let Some((line, labels)) = lines.line(trip[0].0.line) else { continue };
                let number = trip[0].0.trip;
                let parts = labels.get(number as usize).and_then(|l| lines.labels.get(*l as usize));
                let (Some(parts), Some(t)) = (parts, line.trips.get(number as usize)) else { continue };
                let row = &line.profiles.0[t.profile as usize * line.columns.len()..][..line.columns.len()];
                let mut said: BTreeMap<u8, Said> = BTreeMap::new();
                for (place, feed, u) in trip {
                    // one of the runs of a trip that runs every few minutes
                    let several = find(&self.trips, feed, &u.trip).is_some_and(|p| p.len() > 1);
                    if several && clock(&u.start_time).is_some_and(|s| s != t.start) && place.pos == 0 {
                        continue;
                    }
                    let leaves = t.start + row[place.pos as usize].1 as i32;
                    let Some(day) = self.day(u, line, number, place.pos, leaves, now) else {
                        tally.not_that_day += 1;
                        continue;
                    };
                    let start = self.days.midnight(line.zone, day) + t.start;
                    if start + row[row.len() - 1].0 as i32 + OVER < now {
                        continue;
                    }
                    let n = row.len();
                    let said = said.entry(day).or_insert_with(|| Said {
                        late: vec![(None, None); n],
                        closed: vec![0; n],
                        apart: vec![false; n],
                    });
                    // the part's stops: the last one is the next part's first
                    let from = place.pos as usize;
                    let to =
                        parts.iter().map(|p| p.pos as usize).find(|p| *p > from).unwrap_or(n - 1).min(n - 1);
                    // where two parts meet, one of them comes and the other one leaves
                    let own = |i: usize| (i < to) as u8 | ((i > from) as u8) << 1;
                    if u.state == State::Cancelled {
                        (from..=to).for_each(|i| said.closed[i] |= own(i));
                        said.apart[from..to].fill(true);
                        continue;
                    }
                    let mut at = from;
                    for s in &u.stops {
                        let Some((i, instead)) = self.place(s, feed, &lines.lines, line, from, at, to) else {
                            tally.unknown_stops += 1;
                            continue;
                        };
                        let of = |e: Event, planned: i32| {
                            let planned = (start + planned) as i64;
                            e.time
                                .map(|t| (t.div_euclid(60) - planned) as i32)
                                .or(e.delay.map(|d| d.div_euclid(60)))
                        };
                        if s.at == At::Skipped {
                            said.closed[i] |= own(i);
                        }
                        let silent = (s.at == At::Silent).then_some(0);
                        let a = of(s.arrival, row[i].0 as i32).or(silent);
                        let d = of(s.departure, row[i].1 as i32).or(silent);
                        let before = said.late[i];
                        let a = if i == from && i > 0 { before.0.or(a) } else { a.or(before.0) };
                        said.late[i] = (a, d.or(before.1));
                        if let Some(p) = instead {
                            platforms.push((line.number, number, day, i as u16, p));
                        }
                        at = i + 1;
                    }
                }
                for (day, said) in said {
                    changes.push(Change { line: line.number, trip: number, day, steps: said.steps(row) });
                }
            }
        }
        tally.extra = extra.len() as u32;
        (Live::new(self.days.release, made, changes, self.block(extra), platforms), tally)
    }

    /// The service day it is about. `leaves`: when the part from `pos` on does, in minutes of that day.
    fn day(&self, u: &TripUpdate, line: &Line, trip: u32, pos: u16, leaves: i32, now: i32) -> Option<u8> {
        let t = &line.trips[trip as usize];
        let date = date(&u.start_date);
        // some feeds keep this morning's trips until the evening, when tomorrow's are nearer
        let told =
            u.stops.iter().find_map(|s| s.departure.time.or(s.arrival.time)).filter(|_| date.is_none());
        let now = told.map_or(now, |t| t.div_euclid(60).clamp(0, 1 << 30) as i32);
        let runs = |d: &i32| (0..64).contains(d) && self.days.set(t.days) >> d & 1 == 1;
        // the run that is on its way then, or the nearest
        let far = |d: &i32| {
            let start = self.days.midnight(line.zone, *d as u8) + leaves;
            (start - now).max(now - start - 60).max(0)
        };
        // a part that leaves after midnight may be of a day of its own
        let late = pos > 0 && leaves >= 1440;
        let day = match date.map(|date| date - self.days.first) {
            Some(day) => (day - late as i32..=day).filter(runs).min_by_key(far),
            None => (0..self.days.count as i32).filter(runs).min_by_key(far).filter(|d| far(d) <= NEAR),
        };
        day.map(|d| d as u8)
    }

    /// Which stop of the line is meant, between `at` and `to`; and the platform's name if it is another one of the same station.
    #[allow(clippy::too_many_arguments)]
    fn place(
        &self,
        s: &StopUpdate,
        feed: &str,
        block: &CellBlock,
        line: &Line,
        from: usize,
        at: usize,
        to: usize,
    ) -> Option<(usize, Option<String>)> {
        let number = |i: usize| block.stops[line.columns[i].stop as usize];
        let guess =
            s.sequence.map(|n| from + (n as usize).saturating_sub(1)).filter(|i| (at..=to).contains(i));
        let said = find(&self.stops, feed, &s.stop);
        let instead = |i: usize| {
            let new = find(&self.stops, feed, &s.instead).or(said)?;
            (new.number != number(i)).then(|| new.platform.clone()).filter(|p| !p.is_empty())
        };
        let Some(stop) = said else {
            return guess.filter(|_| s.stop.is_empty()).map(|i| (i, instead(i)));
        };
        let same = |i: &usize| number(*i) == stop.number;
        if let Some(i) = guess.filter(same).or_else(|| (at..=to).find(same)) {
            return Some((i, instead(i)));
        }
        // another platform of a station it calls at
        let station = |i: &usize| self.stations.get(&number(*i)) == Some(&stop.station);
        guess.filter(station).or_else(|| (at..=to).find(station)).map(|i| (i, instead(i)))
    }

    fn extra(&self, feed: &str, u: &TripUpdate, now: i32) -> Option<Extra> {
        // some feeds don't say which line it is
        let nameless =
            || Route { class: OTHER, zone: self.zones.get(feed).copied().unwrap_or(0), ..Route::default() };
        let route = find(&self.routes, feed, &u.route).cloned().unwrap_or_else(nameless);
        let mut calls = Vec::new();
        for s in u.stops.iter().filter(|s| s.at != At::Skipped) {
            let stop = find(&self.stops, feed, if s.instead.is_empty() { &s.stop } else { &s.instead })?;
            let minute = |e: Event| e.time.map(|t| t.div_euclid(60) as i32);
            let (a, d) = (minute(s.arrival), minute(s.departure));
            let last = calls.last().map_or(i32::MIN, |c: &(u32, i32, i32)| c.2);
            let a = a.or(d)?.max(last);
            calls.push((stop.number, a, d.unwrap_or(a).max(a)));
        }
        // others can wait, or are a mistake
        let soon = now - 2880..now + 2880;
        if calls.len() < 2 || !soon.contains(&calls[0].1) || !soon.contains(&calls[calls.len() - 1].2) {
            return None;
        }
        Some(Extra { id: format!("{feed}_{}", u.trip), route, calls })
    }

    /// Extra trips as lines of one trip each. Their numbers come from their ids, so that a trip keeps its number in later news.
    fn block(&self, extra: Vec<Extra>) -> LineBlock {
        let mut numbered: BTreeMap<u32, Extra> = BTreeMap::new();
        for e in extra {
            let mut number = EXTRA | owm_store::crc32(e.id.as_bytes());
            while numbered.get(&number).is_some_and(|o| o.id != e.id) {
                number = EXTRA | number.wrapping_add(1);
            }
            numbered.insert(number, e);
        }
        let mut stops: Vec<u32> = numbered.values().flat_map(|e| e.calls.iter().map(|c| c.0)).collect();
        stops.sort_unstable();
        stops.dedup();
        let mut out =
            LineBlock { texts: vec![String::new()], lines: CellBlock::empty(), ..Default::default() };
        // the ways on foot from the trips' stops and back: the timetable's stops only know those between planned trips
        let mut walks: BTreeMap<u32, Vec<Walk>> = BTreeMap::new();
        for s in &stops {
            for w in (self.around)(*s).1 {
                walks.entry(*s).or_default().push(w);
                walks.entry(w.to).or_default().push(Walk { to: *s, ..w });
            }
        }
        stops.extend(walks.keys());
        stops.sort_unstable();
        stops.dedup();
        for s in &stops {
            let mut walks = walks.remove(s).unwrap_or_default();
            walks.sort_unstable_by_key(|w| (w.to, w.minutes));
            walks.dedup();
            out.lines.change.push((self.around)(*s).0);
            out.lines.walks.extend(walks);
            out.lines.walk_first.push(out.lines.walks.len() as u32);
        }
        out.lines.stops = stops;
        for (number, e) in numbered {
            let mut text = |t: &str| {
                let i = out.texts.iter().position(|o| o == t).unwrap_or_else(|| {
                    out.texts.push(t.into());
                    out.texts.len() - 1
                });
                i as u32
            };
            let r = &e.route;
            let part = Part {
                pos: 0,
                class: r.class,
                name: text(&r.name),
                agency: text(&r.agency),
                color: text(&r.color),
                text_color: text(&r.text_color),
                sign: 0,
                short: 0,
            };
            let label = out.labels.iter().position(|l| l[0] == part).unwrap_or_else(|| {
                out.labels.push(vec![part]);
                out.labels.len() - 1
            });
            let first = e.calls[0].1;
            // the day on which it starts by the operator's clock
            let day = (0..self.days.count as u8).rev().find(|d| self.days.midnight(r.zone, *d) <= first);
            let Some(day) = day else { continue };
            let last = e.calls.len() - 1;
            let columns = e.calls.iter().enumerate().map(|(i, c)| Column {
                stop: out.lines.stops.binary_search(&c.0).expect("listed") as u32,
                pos: i as u16,
                flags: (i < last) as u8 | ((i > 0) as u8) << 1,
            });
            let times = e.calls.iter().map(|c| ((c.1 - first) as i16, (c.2 - first) as i16));
            let mut line =
                Line::new(number, 0, r.class, r.zone, columns.collect(), Profiles(times.collect()));
            line.push(0, first - self.days.midnight(r.zone, day), 0, EXTRA + day as u32, 0);
            out.lines.lines.push(line);
            out.of_trip.push(vec![label as u32]);
        }
        out
    }
}

struct Extra {
    id: String,
    route: Route,
    /// stop, arrival, departure in minutes since 1970
    calls: Vec<(u32, i32, i32)>,
}

impl Said {
    /// No steps: cancelled as a whole. On time: one step that says so.
    fn steps(mut self, row: &[(i16, i16)]) -> Vec<Step> {
        let all = |i: usize| (i + 1 < row.len()) as u8 | ((i > 0) as u8) << 1;
        if self.closed.iter().enumerate().all(|(i, c)| *c == all(i)) {
            return Vec::new();
        }
        // nobody gets on where nobody can get off later
        let mut off = false;
        for i in (0..row.len()).rev() {
            if self.apart[i] {
                off = false;
            }
            if !off {
                self.closed[i] |= all(i) & 1;
            }
            off |= i > 0 && self.closed[i] & 2 == 0;
        }
        let mut out = Vec::new();
        let (mut late, mut now) = (0, i32::MIN);
        for (i, plan) in row.iter().enumerate() {
            // a delay doesn't outlast a part that is cancelled
            if i > 0 && self.apart[i - 1] {
                (late, now) = (0, i32::MIN);
            }
            // what was said about the stop before holds until something else is
            let a = self.late[i].0.unwrap_or(late);
            let d = self.late[i].1.unwrap_or(a);
            // nobody drives back in time
            let arrival = (plan.0 as i32 + a).max(now);
            now = (plan.1 as i32 + d).max(arrival);
            let (a, d) = (arrival - plan.0 as i32, now - plan.1 as i32);
            let (closed, apart) = (self.closed[i], self.apart[i]);
            if (a, d) != (late, late) || closed != 0 || apart {
                let short = |v: i32| v.clamp(-1440, 1440) as i16;
                out.push(Step { pos: i as u16, arrival: short(a), departure: short(d), closed, apart });
                late = d;
            }
        }
        if out.is_empty() {
            out.push(Step { pos: 0, arrival: 0, departure: 0, closed: 0, apart: false });
        }
        out
    }
}

/// By the id alone, or with the feed's name in front as in a pack of several.
fn find<'a, T>(map: &'a HashMap<String, T>, feed: &str, id: &str) -> Option<&'a T> {
    if id.is_empty() {
        return None;
    }
    map.get(&format!("{feed}_{id}")).or_else(|| map.get(id))
}

/// `HH:MM:SS` in minutes.
fn clock(t: &str) -> Option<i32> {
    let mut parts = t.trim().split(':').map(|p| p.parse::<i32>().ok());
    Some(parts.next()?? * 60 + parts.next()??)
}

/// Days since 1970 of YYYYMMDD.
fn date(t: &str) -> Option<i32> {
    let v: i32 = t.parse().ok().filter(|v| *v > 19_700_000)?;
    let (y, m, d) = (v / 10_000, v / 100 % 100, v % 100);
    // the year begins in March: the leap day is its last
    let (y, m) = if m > 2 { (y, m - 3) } else { (y - 1, m + 9) };
    Some(365 * y + y / 4 - y / 100 + y / 400 + (153 * m + 2) / 5 + d - 1 - 719_468)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i32 = 20_000;

    /// One line with stops 0 to 3 at 10:00, 10:10, 10:20, 10:30, whose trip `b` goes on from `a` at stop 2.
    fn plan() -> Plan<'static> {
        let columns = (0..4).map(|i| Column { stop: i, pos: i as u16, flags: 3 }).collect();
        let times = Profiles(vec![(0, 0), (10, 11), (20, 20), (30, 30)]);
        let mut line = Line::new(5, 0, 6, 0, columns, times);
        line.push(0, 600, 0, 0, 0);
        let part = |pos| Part { pos, ..Default::default() };
        let block = LineBlock {
            lines: CellBlock {
                stops: vec![0, 1, 2, 3],
                change: vec![2; 4],
                walk_first: vec![0; 5],
                lines: vec![line],
                ..Default::default()
            },
            labels: vec![vec![part(0), part(2)]],
            of_trip: vec![vec![0]],
            ..Default::default()
        };
        let stop = |i: u32| Stop { number: i, platform: format!("p{i}"), station: i.min(3) };
        let place = |pos| vec![Place { line: 5, trip: 0, pos }];
        Plan {
            days: Days {
                first: DAY,
                count: 3,
                zones: vec![vec![60; 3]],
                sets: vec![0b111],
                ..Default::default()
            },
            trips: [("x_a".into(), place(0)), ("x_b".into(), place(2))].into(),
            // stop 4 is another platform of stop 3
            stops: (0..5).map(|i| (format!("x_{i}"), stop(i))).collect(),
            stations: (0..5).map(|i| (i, i.min(3))).collect(),
            routes: [("x_r".into(), Route { class: 9, name: "S 1".into(), ..Default::default() })].into(),
            zones: HashMap::new(),
            lines: Box::new(move |b| (b == 0).then(|| block.clone())),
            around: Box::new(|s| (4, vec![Walk { to: s + 1, minutes: 3 }])),
        }
    }

    fn update(trip: &str, stops: Vec<StopUpdate>) -> TripUpdate {
        let start_date = "20241005".into();
        TripUpdate { trip: trip.into(), start_date, stops, ..Default::default() }
    }

    fn late(stop: &str, seconds: i32) -> StopUpdate {
        let arrival = Event { delay: Some(seconds), time: None };
        StopUpdate { stop: stop.into(), arrival, ..Default::default() }
    }

    fn news(updates: Vec<TripUpdate>) -> (Live, Tally) {
        // 10:15 by the local clock
        let made = ((DAY + 1) as u64 * 1440 + 555) * 60_000;
        plan().news(&[("x".into(), updates)], made)
    }

    fn steps(live: &Live) -> Vec<(u16, i16, i16, u8)> {
        let news = live.of_trip(5, 0, 1).expect("news");
        news.steps.iter().map(|s| (s.pos, s.arrival, s.departure, s.closed)).collect()
    }

    #[test]
    fn days_are_counted_from_1970() {
        assert_eq!(date("20241005"), Some(DAY + 1));
        assert_eq!([date("19700101"), date("20000301"), date("")], [Some(0), Some(11_017), None]);
    }

    #[test]
    fn a_delay_lasts_until_other_news_and_nobody_drives_back_in_time() {
        let (live, tally) = news(vec![update("a", vec![late("1", 185)]), update("b", vec![late("3", -900)])]);
        assert_eq!(steps(&live), [(1, 3, 3, 0), (3, -7, -7, 0)]);
        assert_eq!(tally, Tally { trips: 2, ..Default::default() });
    }

    #[test]
    fn a_time_says_the_same_as_a_delay() {
        let time = Some((((DAY + 1) * 1440 + 9 * 60 + 14) * 60) as i64);
        let departure = Event { delay: None, time };
        let stop = StopUpdate { sequence: Some(2), departure, ..Default::default() };
        let (live, _) = news(vec![update("a", vec![stop])]);
        assert_eq!(steps(&live), [(1, 0, 3, 0)]);
    }

    #[test]
    fn a_part_can_be_cancelled_and_a_stop_skipped() {
        let gone = TripUpdate { state: State::Cancelled, ..update("b", vec![]) };
        let (live, _) = news(vec![gone.clone()]);
        // the part before still comes to stop 2, but nobody gets on there
        assert_eq!(steps(&live), [(2, 0, 0, 1), (3, 0, 0, 2)]);
        let first = TripUpdate { state: State::Cancelled, ..update("a", vec![]) };
        assert_eq!(steps(&news(vec![first]).0), [(0, 0, 0, 1), (1, 0, 0, 3), (2, 0, 0, 2)]);
        let (live, _) = news(vec![gone, TripUpdate { state: State::Cancelled, ..update("a", vec![]) }]);
        assert_eq!(steps(&live), []);
        let (live, _) = news(vec![update("a", vec![StopUpdate { at: At::Skipped, ..late("1", 0) }])]);
        assert_eq!(steps(&live), [(1, 0, 0, 3)]);
        // the next part leaves without stopping there: this one comes all the same
        let (live, _) = news(vec![update("b", vec![StopUpdate { at: At::Skipped, ..late("2", 0) }])]);
        assert_eq!(steps(&live), [(2, 0, 0, 1)]);
    }

    #[test]
    fn nobody_rides_through_a_part_that_is_cancelled() {
        let mut plan = plan();
        plan.trips.insert("x_m".into(), vec![Place { line: 5, trip: 0, pos: 1 }]);
        plan.lines = Box::new(|_| {
            let mut block = (self::plan().lines)(0)?;
            block.labels = vec![[0, 1, 2].map(|pos| Part { pos, ..Default::default() }).into()];
            Some(block)
        });
        let gone = TripUpdate { state: State::Cancelled, ..update("m", vec![]) };
        let (live, _) = plan.news(&[("x".into(), vec![gone])], ((DAY + 1) as u64 * 1440 + 555) * 60_000);
        assert_eq!(steps(&live), [(1, 0, 0, 1), (2, 0, 0, 2)]);
        assert_eq!(live.of_line(5)[0].steps.iter().map(|s| s.apart).collect::<Vec<_>>(), [true, false]);
        // the delay before it says nothing about what comes after it
        let gone = TripUpdate { state: State::Cancelled, ..update("m", vec![]) };
        let late = update("a", vec![late("1", 900)]);
        let (live, _) =
            plan.news(&[("x".into(), vec![gone, late])], ((DAY + 1) as u64 * 1440 + 555) * 60_000);
        assert_eq!(steps(&live), [(1, 15, 15, 1), (2, 0, 0, 2)]);
    }

    #[test]
    fn where_two_parts_meet_each_says_its_own() {
        let leaves = StopUpdate { departure: Event { delay: Some(120), time: None }, ..Default::default() };
        let leaves = StopUpdate { stop: "2".into(), ..leaves };
        let (live, _) = news(vec![update("b", vec![leaves]), update("a", vec![late("2", 600)])]);
        assert_eq!(steps(&live), [(2, 10, 10, 0)]);
        let (live, _) = news(vec![update("b", vec![late("2", 0)]), update("a", vec![late("2", 60)])]);
        assert_eq!(steps(&live), [(2, 1, 1, 0)]);
    }

    #[test]
    fn a_later_part_is_of_the_run_that_is_on_its_way() {
        // it begins its own day after midnight: the whole trip is of the day before
        let mut plan = plan();
        plan.days.first -= 1;
        plan.lines = Box::new(|_| {
            let mut block = (self::plan().lines)(0)?;
            let l = &mut block.lines.lines[0];
            let mut late =
                Line::new(l.number, l.route, l.class, l.zone, l.columns.clone(), l.profiles.clone());
            late.push(0, 1430, 0, 0, 0);
            *l = late;
            Some(block)
        });
        let made = |minute: i32| (((DAY + 1) * 1440 + minute) as u64) * 60_000;
        let day = |made| {
            let (live, _) = plan.news(&[("x".into(), vec![update("b", vec![late("3", 180)])])], made);
            live.of_line(5).iter().map(|c| c.day).collect::<Vec<_>>()
        };
        // shortly after midnight and before the next night, UTC
        assert_eq!([day(made(-50)), day(made(1300))], [[1], [2]]);
        // one that leaves in the daytime is of the day it says, also the evening before
        let gone = TripUpdate { state: State::Cancelled, ..update("b", vec![]) };
        let (live, _) = self::plan().news(&[("x".into(), vec![gone])], made(-300));
        assert_eq!(steps(&live), [(2, 0, 0, 1), (3, 0, 0, 2)]);
    }

    #[test]
    fn without_a_date_it_is_about_a_run_nearby() {
        let mut u = update("a", vec![late("1", 60)]);
        u.start_date.clear();
        let day = |minute: i32| {
            let made = (((DAY + 1) * 1440 + minute) as u64) * 60_000;
            let (live, _) = plan().news(&[("x".into(), vec![u.clone()])], made);
            live.of_line(5).iter().map(|c| c.day).collect::<Vec<_>>()
        };
        assert_eq!([day(540), day(-1440), day(3000)], [vec![1], vec![0], vec![]]);
        // this morning's trip is over in the evening, and tomorrow's is on time
        let time = Some((((DAY + 1) * 1440 + 551) * 60) as i64);
        let told = StopUpdate { arrival: Event { delay: None, time }, ..late("1", 0) };
        let told = TripUpdate { stops: vec![told], ..u.clone() };
        let days = |minute: i32| {
            let made = (((DAY + 1) * 1440 + minute) as u64) * 60_000;
            let (live, _) = plan().news(&[("x".into(), vec![told.clone()])], made);
            live.of_line(5).iter().map(|c| c.day).collect::<Vec<_>>()
        };
        assert_eq!([days(540), days(540 + 13 * 60)], [vec![1], vec![]]);
        // the last part of a trip that has been on its way since the morning
        let mut plan = plan();
        plan.lines = Box::new(|_| {
            let mut block = (self::plan().lines)(0)?;
            let l = &mut block.lines.lines[0];
            let times = Profiles(vec![(0, 0), (10, 11), (600, 600), (900, 900)]);
            let mut long = Line::new(l.number, l.route, l.class, l.zone, l.columns.clone(), times);
            long.push(0, 300, 0, 0, 0);
            *l = long;
            Some(block)
        });
        let u = TripUpdate { trip: "b".into(), stops: vec![late("3", 300)], ..u };
        let (live, _) = plan.news(&[("x".into(), vec![u])], (((DAY + 1) * 1440 + 1140) as u64) * 60_000);
        assert_eq!(live.of_line(5).iter().map(|c| c.day).collect::<Vec<_>>(), [1]);
    }

    #[test]
    fn on_time_is_news_and_another_platform_is_named() {
        let (live, tally) = news(vec![update("b", vec![late("4", 0)]), update("nobody", vec![])]);
        assert_eq!(steps(&live), [(0, 0, 0, 0)]);
        assert_eq!(live.platform(5, 0, 1, 3), Some("p4"));
        assert_eq!(tally.unknown_trips, 1);
    }

    #[test]
    fn an_extra_trip_is_a_line_of_its_own() {
        let at = |stop: &str, minute: i32| {
            let time = Some((((DAY + 1) * 1440 + minute) * 60) as i64);
            StopUpdate { departure: Event { delay: None, time }, ..late(stop, 0) }
        };
        let mut u = update("new", vec![at("3", 700), at("1", 720)]);
        (u.state, u.route) = (State::Added, "r".into());
        u.stops.iter_mut().for_each(|s| s.arrival.delay = None);
        let (live, tally) = news(vec![u.clone()]);
        assert_eq!(tally.extra, 1);
        let line = &live.extra.lines.lines[0];
        assert!(line.number >= EXTRA);
        // stops 1 and 3 with the ways to 2 and 4, and back
        let block = &live.extra.lines;
        assert_eq!(block.stops, [1, 2, 3, 4]);
        assert_eq!(block.walks_from(1), [Walk { to: 1, minutes: 3 }]);
        assert_eq!(block.change[1], 4);
        assert_eq!((line.trips[0].start, line.trips[0].days, line.class), (760, EXTRA + 1, 9));
        assert_eq!(live.extra.text(live.extra.labels[0][0].name), "S 1");
        // without a line it runs all the same
        let (unnamed, _) = news(vec![TripUpdate { route: String::new(), ..u.clone() }]);
        assert_eq!(unnamed.extra.lines.lines[0].class, OTHER);
        // the same number tomorrow, whatever else there is
        let (two, _) = news(vec![TripUpdate { trip: "other".into(), ..u.clone() }, u]);
        assert!(two.extra.line(line.number).is_some());
        assert_eq!(Live::read(&two.write()), Some(two));
    }
}
