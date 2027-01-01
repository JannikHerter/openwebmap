//! OSM's `opening_hours`: whether a place is open, until when, and the week ahead.
//!
//! The host gives the time on the place's own clock, so no time zones are needed here, and writes
//! the times and weekdays in its language itself. What matters of a value is what it says about
//! whole minutes of local days: a day becomes a list of stretches, and all answers come from those.

mod holidays;
mod parse;
mod sun;

use crate::calendar::{DAY, Day, date_of, day_of, easter, iso_week, nth_weekday, weekday};
use crate::wire::{Reader, Writer};
use holidays::Holidays;
pub use parse::State;
use parse::{Point, PointDay, Rule, Season, Span, Steps, Time, Weekday, parse};

/// How far ahead the next change is looked for, in days.
const AHEAD: usize = 8;

/// The time at a place, by its own clock.
#[derive(Clone, Copy, Debug)]
pub struct Clock {
    pub day: Day,
    /// minutes after midnight
    pub minute: i32,
    /// minutes ahead of UTC at noon of each day from today on: only for sunrise and sunset
    pub offsets: [i32; AHEAD + 1],
}

/// Where a place is.
#[derive(Clone, Copy, Debug, Default)]
pub struct At<'a> {
    /// ISO code in lower case, if known
    pub country: &'a str,
    /// as the geocoder names it, in any language
    pub state: &'a str,
    pub lon: f64,
    pub lat: f64,
}

/// From this minute of the day on, up to the next stretch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stretch {
    pub from: i32,
    pub state: State,
}

pub struct Hours<'a> {
    rules: Vec<Rule>,
    holidays: Holidays,
    at: At<'a>,
    clock: Clock,
}

impl<'a> Hours<'a> {
    /// None for a value that can't be read.
    pub fn read(value: &str, at: At<'a>, clock: Clock) -> Option<Hours<'a>> {
        let rules = parse(value)?;
        let asks = |w: &Weekday| matches!(w, Weekday::Public(_) | Weekday::School);
        let holidays = if rules.iter().any(|r| r.weekdays.iter().chain(&r.holidays).any(asks)) {
            Holidays::around(at.country, at.state, clock.day)
        } else {
            Holidays::default()
        };
        Some(Hours { rules, holidays, at, clock })
    }

    /// The state now, and in how many minutes from today's midnight on it changes: on the clock,
    /// which may skip or repeat an hour until then. None: not in the next eight days.
    pub fn now(&self) -> (State, Option<i32>) {
        let minute = self.clock.minute;
        let mut state = State::Closed;
        for (ahead, start) in (0..=AHEAD).map(|n| (n, n as i32 * DAY)) {
            for stretch in self.day(ahead) {
                let from = start + stretch.from;
                if from <= minute {
                    state = stretch.state;
                } else if from >= minute + AHEAD as i32 * DAY {
                    return (state, None);
                } else if stretch.state != state {
                    return (state, Some(from));
                }
            }
        }
        (state, None)
    }

    /// A day from today on, without gaps, starting at midnight.
    pub fn day(&self, ahead: usize) -> Vec<Stretch> {
        let day = self.clock.day + ahead as i32;
        let (rules, before) = (self.rules_on(day), self.rules_on(day - 1));
        // the state only changes where a time begins or ends
        let mut edges = vec![0];
        for (rules, night) in [(&before, true), (&rules, false)] {
            for span in rules.iter().flat_map(|&i| &self.rules[i].times) {
                let Some((from, to)) = self.on_day(span, day, ahead, night) else { continue };
                for edge in [from, to] {
                    if let (0..DAY, Err(place)) = (edge, edges.binary_search(&edge)) {
                        edges.insert(place, edge);
                    }
                }
            }
        }
        let mut out: Vec<Stretch> = Vec::new();
        for from in edges {
            let state = self.state(&rules, &before, day, ahead, from);
            if out.last().is_none_or(|s| s.state != state) {
                out.push(Stretch { from, state });
            }
        }
        out
    }

    /// From, to, state of a day's hours, without the closed ones.
    fn open_on(&self, ahead: usize) -> Vec<(i32, i32, State)> {
        let day = self.day(ahead);
        let ends = day.iter().skip(1).map(|s| s.from).chain([DAY]);
        day.iter()
            .zip(ends)
            .filter(|(s, _)| s.state != State::Closed)
            .map(|(s, to)| (s.from, to, s.state))
            .collect()
    }

    /// The rules for the hours that begin on a day: a later one for it replaces those before.
    fn rules_on(&self, day: Day) -> Vec<usize> {
        let mut out = Vec::new();
        let mut before_daily = false;
        for (i, rule) in self.rules.iter().enumerate() {
            let daily = rule.is_daily();
            if self.applies(rule, day) {
                // ("off" closes the hours before it, it doesn't replace them)
                let replaces = !rule.additional && !rule.fallback && rule.state != State::Closed;
                if replaces && (!daily || rule.state == State::Open && before_daily) {
                    out.clear();
                }
                out.push(i);
            }
            before_daily = daily;
        }
        out
    }

    /// What a minute of a day has from the evening before, by the `rules` of that evening. A night
    /// belongs to the day it begins on. The specification ends it at midnight if the new day has a
    /// rule of its own, which few mappers know (docs/data-sources/opening-hours.md).
    fn night(&self, rules: &[usize], day: Day, ahead: usize, minute: i32) -> State {
        let mut state = State::Closed;
        for rule in rules.iter().map(|&i| &self.rules[i]) {
            if rule.fallback && state != State::Closed {
                continue;
            }
            // closed just before midnight: the night before didn't get that far
            let evening = || self.during(rules, rule, day - 1, ahead.saturating_sub(1), false, DAY - 1);
            if rule.times.is_empty() || rule.state == State::Closed && evening().is_some() {
                state = State::Closed;
            }
            state = self.during(rules, rule, day, ahead, true, minute).unwrap_or(state);
        }
        state
    }

    /// `before`: the rules of the evening before.
    fn state(&self, rules: &[usize], before: &[usize], day: Day, ahead: usize, minute: i32) -> State {
        let mut night = self.night(before, day, ahead, minute);
        let mut state = night;
        for (i, rule) in self.rules.iter().enumerate() {
            if rules.contains(&i) && !(rule.fallback && state != State::Closed) {
                let all_day = rule.times.is_empty();
                let says = if all_day {
                    Some(rule.state)
                } else {
                    self.during(rules, rule, day, ahead, false, minute)
                };
                if let Some(says) = says {
                    // only who names these hours can end the night: "Fr 00:00-02:00 off", not "Fr off"
                    if !all_day && rule.state != State::Open {
                        night = State::Closed;
                    }
                    state = if night == State::Open || says == State::Closed { night } else { says };
                }
            }
            // "open; 23:00-06:00 off" closes the next morning too
            if rule.state == State::Closed
                && before.contains(&i)
                && self.during(before, rule, day, ahead, true, minute).is_some()
            {
                state = night;
            }
        }
        state
    }

    /// What the times of a rule say about a minute, if one covers it. `rules`: all of its day.
    fn during(
        &self,
        rules: &[usize],
        rule: &Rule,
        day: Day,
        ahead: usize,
        night: bool,
        minute: i32,
    ) -> Option<State> {
        let mut state = None;
        for span in &rule.times {
            let perhaps = span.open_end && rule.state == State::Open;
            let within = self.on_day(span, day, ahead, night).is_some_and(|(a, b)| a <= minute && minute < b);
            if within && !(perhaps && self.is_over(rules, span, day, ahead, night, minute)) {
                state = Some(if perhaps { State::Unknown } else { rule.state });
            }
        }
        state
    }

    /// Whether an open end ("11:00+") is over because the next hours of its day began since.
    fn is_over(&self, rules: &[usize], end: &Span, day: Day, ahead: usize, night: bool, minute: i32) -> bool {
        let (day, ahead, minute) =
            if night { (day - 1, ahead.saturating_sub(1), minute + DAY) } else { (day, ahead, minute) };
        rules.iter().map(|&i| &self.rules[i]).any(|rule| {
            let began = |span: &Span| {
                let from = self.on_day(span, day, ahead, false).map_or(0, |(from, _)| from);
                !span.open_end && end.from.usual() < from && from <= minute
            };
            !rule.fallback && rule.state == State::Open && rule.times.iter().any(began)
        })
    }

    /// A time on a day's clock. None if the sun doesn't rise or set then.
    fn minute(&self, time: Time, day: Day, ahead: usize) -> Option<i32> {
        Some(match time {
            Time::At(minutes) => minutes,
            Time::Sun(sun, plus) => {
                plus + sun::minute(sun, day, self.at.lon, self.at.lat, self.clock.offsets[ahead])?
            }
        })
    }

    /// The minutes of a day a time covers, or those of the night after it (`night`: `day` is the
    /// day after the rule's). None if the sun doesn't rise or set, or not in that order.
    fn on_day(&self, span: &Span, day: Day, ahead: usize, night: bool) -> Option<(i32, i32)> {
        // Whether it goes on after midnight is known once the sun's times are: "dawn-05:00" is an hour
        // in June and a night in December.
        let overnight = |day, ahead| {
            span.overnight
                && match (span.from, span.to) {
                    (Time::At(_), Time::At(_)) => true,
                    (from, Time::At(to)) => self.minute(from, day, ahead).is_some_and(|from| to - DAY < from),
                    (from, to) => self.minute(from, day, ahead) > self.minute(to, day, ahead),
                }
        };
        let (from, to) = if night {
            if !overnight(day - 1, ahead.saturating_sub(1)) {
                return None;
            }
            let from = match span.from {
                // "18:00-02:00+": the open end begins after midnight
                Time::At(from) if from >= DAY => from - DAY,
                _ => 0,
            };
            let to = match span.to {
                Time::At(minutes) => minutes - DAY,
                sun => self.minute(sun, day, ahead)?,
            };
            (from, to)
        } else {
            let to = match span.to {
                _ if overnight(day, ahead) => DAY,
                // (written as the next day's, but the sun was up before)
                Time::At(minutes) if span.overnight => minutes - DAY,
                time => self.minute(time, day, ahead)?,
            };
            (self.minute(span.from, day, ahead)?, to)
        };
        (from < to).then_some((from, to))
    }

    fn applies(&self, rule: &Rule, day: Day) -> bool {
        let (year, ..) = date_of(day);
        let any = |list: &[Weekday]| list.is_empty() || list.iter().any(|w| self.is_weekday(*w, day));
        (rule.years.is_empty() || rule.years.iter().any(|s| s.contain(year)))
            && (rule.seasons.is_empty() || rule.seasons.iter().any(|s| in_season(s, day)))
            && (rule.weeks.is_empty() || rule.weeks.iter().any(|s| s.contain(iso_week(day))))
            && any(&rule.weekdays)
            && any(&rule.holidays)
    }

    fn is_weekday(&self, wanted: Weekday, day: Day) -> bool {
        match wanted {
            Weekday::Days(from, to) => {
                let today = weekday(day);
                if from <= to { from <= today && today <= to } else { today >= from || today <= to }
            }
            Weekday::Nth(which, n, plus) => {
                let base = day - plus;
                let (year, month, _) = date_of(base);
                weekday(base) == which && nth_weekday(year, month, which, n) == base
            }
            Weekday::Public(plus) => self.holidays.is_public(day - plus),
            Weekday::School => self.holidays.is_school(day),
        }
    }
}

/// Answers for a whole list at once, a place card being a list of one.
///
/// Request: the clocks (day, minute, offset of each day), then the places: number of its clock,
/// country, state, longitude, latitude, value, and 1 for the week as well. Answer, per place: the
/// state (3: unreadable, nothing follows), the minute it changes (-1: not soon), and for the week
/// seven lists of from, to, state.
pub fn answer(request: &[u8]) -> Option<Vec<u8>> {
    let mut r = Reader(request);
    let mut clocks = Vec::new();
    for _ in 0..r.count()? {
        let mut clock = Clock { day: r.i32()?, minute: r.i32()?, offsets: [0; AHEAD + 1] };
        for offset in &mut clock.offsets {
            *offset = r.i32()?;
        }
        clocks.push(clock);
    }
    let mut w = Writer::default();
    for _ in 0..r.count()? {
        let clock = *clocks.get(r.count()?)?;
        let at = At { country: r.text()?, state: r.text()?, lon: r.f64()?, lat: r.f64()? };
        let value = r.text()?;
        let week = r.u8()? != 0;
        let Some(hours) = Hours::read(value, at, clock) else {
            w.u8(3);
            continue;
        };
        let (state, next) = hours.now();
        w.u8(state as u8);
        w.i32(next.unwrap_or(-1));
        for ahead in 0..if week { 7 } else { 0 } {
            let open = hours.open_on(ahead);
            w.count(open.len());
            for (from, to, state) in open {
                w.i32(from);
                w.i32(to);
                w.u8(state as u8);
            }
        }
    }
    Some(w.0)
}

impl Steps {
    fn contain(self, n: i32) -> bool {
        self.0 <= n && n <= self.1 && (n - self.0) % self.2 == 0
    }
}

fn in_season(season: &Season, day: Day) -> bool {
    let (year, month, of_month) = date_of(day);
    match *season {
        Season::Months(from, to) if from <= to => from <= month && month <= to,
        Season::Months(from, to) => month >= from || month <= to,
        Season::Days(only, in_month, from, to, step) => {
            only.is_none_or(|y| y == year) && month == in_month && Steps(from, to, step).contain(of_month)
        }
        Season::Range(from, None) => day >= on(from, year),
        Season::Range(from, Some(to)) => {
            let (from_day, to_day) = (on(from, year), on(to, year));
            if from.year.is_some() || from_day <= to_day {
                from_day <= day && day <= to_day
            } else {
                // over New Year
                day >= from_day || day <= to_day
            }
        }
    }
}

fn on(point: Point, year: i32) -> Day {
    let year = point.year.unwrap_or(year);
    point.plus
        + match point.day {
            // 29 February of other years: the day after the 28th
            PointDay::Date(month, day) => day_of(year, month, day),
            PointDay::Easter => easter(year),
            PointDay::Nth(month, which, n) => nth_weekday(year, month, which, n),
        }
}
