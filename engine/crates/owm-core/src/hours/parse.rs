//! Reads an OSM `opening_hours` value (https://wiki.openstreetmap.org/wiki/Key:opening_hours/specification)
//! and the common ways to write one wrongly ("9-18 Uhr", "8.00–12.00").

use crate::calendar::DAY;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Closed = 0,
    Open = 1,
    /// "by appointment", "18:00+" after the known hours
    Unknown = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sun {
    Dawn,
    Rise,
    Set,
    Dusk,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Time {
    /// minutes after midnight, past 24:00 on the next day
    At(i32),
    /// and minutes to add
    Sun(Sun, i32),
}

impl Time {
    /// What the order of two times is judged by, before the day is known.
    pub fn usual(self) -> i32 {
        match self {
            Time::At(minutes) => minutes,
            Time::Sun(sun, plus) => {
                plus + match sun {
                    Sun::Dawn => 5 * 60 + 30,
                    Sun::Rise => 6 * 60,
                    Sun::Set => 18 * 60,
                    Sun::Dusk => 18 * 60 + 30,
                }
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Span {
    pub from: Time,
    pub to: Time,
    /// ends on the next day; `At` counts on from the first ("18:00-02:00": 1560)
    pub overnight: bool,
    /// "18:00+": may still be open until about then
    pub open_end: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Weekday {
    /// Monday 0; the last may be before the first ("Fr-Mo")
    Days(i32, i32),
    /// "Mo[2] +1 day": which, which one (-1: the last), days to add
    Nth(i32, i32, i32),
    /// "PH -1 day": the day before one
    Public(i32),
    School,
}

/// One end of "Mar Su[-1]-Oct 15".
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Point {
    pub year: Option<i32>,
    pub day: PointDay,
    pub plus: i32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PointDay {
    /// month, day
    Date(i32, i32),
    Easter,
    /// month, weekday, which one
    Nth(i32, i32, i32),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Season {
    /// from, to
    Months(i32, i32),
    /// without an end: from then on
    Range(Point, Option<Point>),
    /// "Jan 1-31/7": first, last, every how many days
    Days(Option<i32>, i32, i32, i32, i32),
}

/// first, last, every how many
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Steps(pub i32, pub i32, pub i32);

/// What stands between two semicolons, or a part of it after a comma ("Mo 8:00-12:00, Tu …").
/// A list without entries doesn't restrict the rule.
#[derive(Clone, Debug)]
pub struct Rule {
    pub years: Vec<Steps>,
    pub seasons: Vec<Season>,
    pub weeks: Vec<Steps>,
    pub weekdays: Vec<Weekday>,
    /// "PH Mo-Fr": holidays that only narrow the weekdays down
    pub holidays: Vec<Weekday>,
    pub times: Vec<Span>,
    pub state: State,
    /// after a comma: adds to the rules before it instead of replacing them
    pub additional: bool,
    /// after "||": only when nothing before it applies
    pub fallback: bool,
}

impl Rule {
    pub fn is_daily(&self) -> bool {
        self.years.is_empty()
            && self.seasons.is_empty()
            && self.weeks.is_empty()
            && self.weekdays.is_empty()
            && self.holidays.is_empty()
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Token {
    Number(i32),
    Year(i32),
    Weekday(i32),
    /// 1..=12
    Month(i32),
    Holiday(Weekday),
    Sun(Sun),
    Easter,
    Week,
    Days,
    Always,
    State(State),
    Comment,
    /// one of ; | , - + : / ( ) [ ]
    Sign(u8),
}

/// A line per meaning, in the order of `meaning`: the specification's word, then what mappers
/// write instead in the languages of the countries we cover.
const WORDS: &str = "\
mo|mon|monday|mondays|montag|montags|lu|lun|lundi|maandag
tu|tue|tues|tuesday|di|die|dienstag|dienstags|ma|mardi|dinsdag
we|wed|wednesday|mi|mit|mittwoch|mittwochs|me|mer|mercredi|wo|woe|woensdag
th|thu|thur|thurs|thursday|do|don|donnerstag|donnerstags|je|jeu|jeudi|donderdag
fr|fri|friday|freitag|freitags|ve|ven|vendredi|vr|vrijdag
sa|sat|saturday|samstag|samstags|sam|samedi|za|zat|zaterdag
su|sun|sunday|so|son|sonntag|sonntags|dim|dimanche|zo|zon|zondag
jan|january|januar|janvier|januari
feb|february|februar|février|februari
mar|march|mär|märz|mars|maart|mrt
apr|april|avril
may|mai|mei
jun|june|juni|juin
jul|july|juli|juillet
aug|august|août|augustus
sep|sept|september|septembre
oct|october|okt|oktober|octobre
nov|november|novembre
dec|december|dez|dezember|déc|décembre
ph|feiertag|feiertage|feiertags|feiertagen
sh|schulferien|ferien
off|closed|geschlossen|ruhetag|fermé|gesloten
open|offen
unknown
sunrise
sunset
dawn
dusk
easter|ostern
week
day|days
and|und|u|et|en
to|bis|à|tot|until|till
uhr|hrs|von|geöffnet|täglich|daily";

/// None: a word that says nothing ("täglich", "Uhr").
fn meaning(line: usize) -> Option<Token> {
    Some(match line {
        0..=6 => Token::Weekday(line as i32),
        7..=18 => Token::Month(line as i32 - 6),
        19 => Token::Holiday(Weekday::Public(0)),
        20 => Token::Holiday(Weekday::School),
        21 => Token::State(State::Closed),
        22 => Token::State(State::Open),
        23 => Token::State(State::Unknown),
        24 => Token::Sun(Sun::Rise),
        25 => Token::Sun(Sun::Set),
        26 => Token::Sun(Sun::Dawn),
        27 => Token::Sun(Sun::Dusk),
        28 => Token::Easter,
        29 => Token::Week,
        30 => Token::Days,
        31 => Token::Sign(b','),
        32 => Token::Sign(b'-'),
        _ => return None,
    })
}

/// The first characters that pass, and the rest.
fn split(text: &str, pass: impl Fn(char) -> bool) -> (&str, &str) {
    text.find(|c| !pass(c)).and_then(|end| text.split_at_checked(end)).unwrap_or((text, ""))
}

fn is_letter(c: char) -> bool {
    c.is_ascii_alphabetic() || ('À'..='ž').contains(&c)
}

/// "ma" is maandag in Dutch and mardi in French: "vr", "za" or "zo" in the value tell which.
fn is_dutch(value: &str) -> bool {
    value
        .as_bytes()
        .split(|b| !b.is_ascii_alphabetic())
        .any(|word| matches!(word, [b'v' | b'V', b'r' | b'R'] | [b'z' | b'Z', b'a' | b'A' | b'o' | b'O']))
}

fn tokens(value: &str) -> Option<Vec<Token>> {
    let mut out = Vec::new();
    let mut rest = value;
    while let Some(first) = rest.chars().next() {
        if let Some(after) = rest.strip_prefix("24/7") {
            out.push(Token::Always);
            rest = after;
        } else if first.is_ascii_digit() {
            let (digits, after) = split(rest, |c| c.is_ascii_digit());
            let number: i32 = digits.parse().ok()?;
            out.push(match number {
                ..=1900 => Token::Number(number),
                1901..=2999 => Token::Year(number),
                _ => return None,
            });
            rest = after;
        } else if is_letter(first) {
            let (word, after) = split(rest, is_letter);
            rest = after;
            if word.eq_ignore_ascii_case("h") {
                // "9h30", "9 h"
                if rest.starts_with(|c: char| c.is_ascii_digit()) {
                    out.push(Token::Sign(b':'));
                }
                continue;
            }
            let known = |line: &str| line.split('|').any(|known| known.eq_ignore_ascii_case(word));
            out.extend(if word.eq_ignore_ascii_case("ma") && is_dutch(value) {
                Some(Token::Weekday(0))
            } else {
                meaning(WORDS.split('\n').position(known)?)
            });
            // "Mo. - Fr."
            rest = rest.strip_prefix('.').unwrap_or(rest);
        } else {
            let mut after = rest.chars();
            after.next();
            rest = after.as_str();
            let sign = match first {
                '"' | '„' | '“' | '”' | '«' | '\'' => {
                    rest = match first {
                        '"' | '\'' => rest.split_once(first),
                        _ => rest.split_once(['"', '“', '”', '»']),
                    }?
                    .1;
                    out.push(Token::Comment);
                    continue;
                }
                '|' => {
                    rest = rest.strip_prefix('|')?;
                    first
                }
                '.' => ':',
                '&' => ',',
                '–' | '—' | '−' | '‐' | '‑' | '‒' => '-',
                ';' | ',' | '-' | '+' | ':' | '/' | '(' | ')' | '[' | ']' => first,
                ' ' | '\t' | '\n' | '\r' | '\u{a0}' | '\u{ad}' | '\u{200b}' | '\u{202f}' => continue,
                _ => return None,
            };
            out.push(Token::Sign(sign as u8));
        }
    }
    Some(out)
}

/// None for a value that can't be read: nobody knows then whether the place is open.
pub fn parse(value: &str) -> Option<Vec<Rule>> {
    let tokens = tokens(value)?;
    let mut rules = Vec::new();
    let mut p = Parser { tokens: &tokens, at: 0 };
    let mut fallback = false;
    loop {
        p.group(fallback, &mut rules)?;
        match p.next() {
            None => break,
            Some(Token::Sign(b';')) => fallback = false,
            Some(Token::Sign(b'|')) => fallback = true,
            Some(_) => return None,
        }
    }
    (!rules.is_empty()).then_some(rules)
}

struct Parser<'a> {
    tokens: &'a [Token],
    at: usize,
}

impl Parser<'_> {
    fn peek(&self, ahead: usize) -> Option<Token> {
        self.tokens.get(self.at + ahead).copied()
    }

    fn next(&mut self) -> Option<Token> {
        self.at += 1;
        self.tokens.get(self.at - 1).copied()
    }

    fn is(&self, ahead: usize, sign: u8) -> bool {
        self.peek(ahead) == Some(Token::Sign(sign))
    }

    fn take(&mut self, sign: u8) -> bool {
        let found = self.is(0, sign);
        self.at += usize::from(found);
        found
    }

    fn number(&mut self) -> Option<i32> {
        match self.next() {
            Some(Token::Number(n)) => Some(n),
            _ => None,
        }
    }

    fn weekday(&mut self) -> Option<i32> {
        match self.next() {
            Some(Token::Weekday(n)) => Some(n),
            _ => None,
        }
    }

    /// "10:00", but not the day in "Jan 1: off" or "May 10: 10:00-21:00"
    fn is_time(&self, ahead: usize) -> bool {
        let number = |ahead| matches!(self.peek(ahead), Some(Token::Number(_)));
        number(ahead) && self.is(ahead + 1, b':') && number(ahead + 2) && !self.is(ahead + 3, b':')
    }

    fn at_end(&self) -> bool {
        matches!(self.peek(0), None | Some(Token::Sign(b';' | b'|')))
    }

    /// Everything up to the next semicolon: a rule, and more after a comma.
    fn group(&mut self, fallback: bool, rules: &mut Vec<Rule>) -> Option<()> {
        let mut additional = false;
        while !self.at_end() {
            let mut rule = Rule {
                years: Vec::new(),
                seasons: Vec::new(),
                weeks: Vec::new(),
                weekdays: Vec::new(),
                holidays: Vec::new(),
                times: Vec::new(),
                state: State::Open,
                additional,
                fallback,
            };
            self.rule(&mut rule)?;
            rules.push(rule);
            additional = true;
        }
        Some(())
    }

    /// Up to a comma that starts another rule (it is taken) or the group's end.
    fn rule(&mut self, rule: &mut Rule) -> Option<()> {
        let start = self.at;
        let mut said = false;
        while !self.at_end() {
            match self.peek(0)? {
                Token::Weekday(_) => self.weekdays(&mut rule.weekdays)?,
                Token::Holiday(_) => {
                    let before = self.at;
                    let holiday = self.holiday()?;
                    if self.is(0, b',') && matches!(self.peek(1), Some(Token::Weekday(_) | Token::Holiday(_)))
                    {
                        self.at = before;
                        self.weekdays(&mut rule.weekdays)?;
                    } else {
                        rule.holidays.push(holiday);
                    }
                }
                Token::Month(_) | Token::Easter => self.seasons(&mut rule.seasons)?,
                Token::Year(_) => {
                    let date = match self.peek(1) {
                        Some(Token::Easter) => true,
                        // (not "2026 Dec 10:00-12:00")
                        Some(Token::Month(_)) => match self.peek(2) {
                            Some(Token::Number(_)) => !self.is_time(2),
                            Some(Token::Weekday(_)) => self.is(3, b'['),
                            _ => false,
                        },
                        _ => false,
                    };
                    if date { self.seasons(&mut rule.seasons)? } else { self.years(&mut rule.years)? }
                }
                Token::Week => self.weeks(&mut rule.weeks)?,
                Token::Always => {
                    self.at += 1;
                    rule.times.push(ALL_DAY);
                }
                // "Mo-Fr: 9:00-17:00"
                Token::Sign(b':') if self.at > start => self.at += 1,
                Token::Number(_) | Token::Sun(_) | Token::Sign(b'(') => {
                    if self.times(&mut rule.times)? {
                        return Some(());
                    }
                }
                Token::State(state) => {
                    self.at += 1;
                    rule.state = state;
                    said = true;
                    if self.take(b',') {
                        return Some(());
                    }
                }
                Token::Comment => {
                    self.at += 1;
                    // "by appointment" alone says that nobody knows
                    if !said {
                        rule.state = State::Unknown;
                    }
                    said = true;
                    if self.take(b',') {
                        return Some(());
                    }
                }
                _ => return None,
            }
        }
        Some(())
    }

    fn holiday(&mut self) -> Option<Weekday> {
        match self.next() {
            Some(Token::Holiday(Weekday::Public(_))) => Some(Weekday::Public(self.plus_days())),
            Some(Token::Holiday(school)) => Some(school),
            _ => None,
        }
    }

    /// "+1 day", " -2 days"; 0 without one.
    fn plus_days(&mut self) -> i32 {
        let sign = match self.peek(0) {
            Some(Token::Sign(b'+')) => 1,
            Some(Token::Sign(b'-')) => -1,
            _ => return 0,
        };
        match (self.peek(1), self.peek(2)) {
            (Some(Token::Number(n)), Some(Token::Days)) => {
                self.at += 3;
                sign * n
            }
            _ => 0,
        }
    }

    fn weekdays(&mut self, out: &mut Vec<Weekday>) -> Option<()> {
        loop {
            if let Some(Token::Holiday(_)) = self.peek(0) {
                let holiday = self.holiday()?;
                out.push(holiday);
            } else {
                let from = self.weekday()?;
                if self.take(b'[') {
                    let mut which = Vec::new();
                    loop {
                        let first = self.which()?;
                        let last = if first > 0 && self.take(b'-') { self.which()? } else { first };
                        which.extend(first..=last);
                        if !self.take(b',') {
                            break;
                        }
                    }
                    if !self.take(b']') {
                        return None;
                    }
                    let plus = self.plus_days();
                    out.extend(which.into_iter().map(|n| Weekday::Nth(from, n, plus)));
                } else if self.is(0, b'-') && matches!(self.peek(1), Some(Token::Weekday(_))) {
                    self.at += 1;
                    out.push(Weekday::Days(from, self.weekday()?));
                } else {
                    out.push(Weekday::Days(from, from));
                }
            }
            if !(self.is(0, b',') && matches!(self.peek(1), Some(Token::Weekday(_) | Token::Holiday(_)))) {
                return Some(());
            }
            self.at += 1;
        }
    }

    /// Which weekday of a month: 1 to 5, -1 to -5.
    fn which(&mut self) -> Option<i32> {
        let sign = if self.take(b'-') { -1 } else { 1 };
        let n = self.number()?;
        (1..=5).contains(&n).then_some(sign * n)
    }

    /// "/2"
    fn step(&mut self) -> Option<i32> {
        if !self.take(b'/') {
            return Some(1);
        }
        self.number().filter(|n| *n > 0)
    }

    fn years(&mut self, out: &mut Vec<Steps>) -> Option<()> {
        loop {
            let Some(Token::Year(from)) = self.next() else { return None };
            let to = match (self.peek(0), self.peek(1)) {
                (Some(Token::Sign(b'-')), Some(Token::Year(to))) => {
                    self.at += 2;
                    to
                }
                (Some(Token::Sign(b'+')), _) => {
                    self.at += 1;
                    i32::MAX
                }
                (Some(Token::Sign(b'/')), _) => i32::MAX,
                _ => from,
            };
            if to < from {
                return None;
            }
            let step = self.step()?;
            out.push(Steps(from, to, step));
            if !(self.is(0, b',') && matches!(self.peek(1), Some(Token::Year(_)))) {
                return Some(());
            }
            self.at += 1;
        }
    }

    fn weeks(&mut self, out: &mut Vec<Steps>) -> Option<()> {
        loop {
            if self.peek(0) == Some(Token::Week) {
                self.at += 1;
            }
            let from = self.number()?;
            let to = if self.take(b'-') { self.number()? } else { from };
            if from < 1 || to < from || to > 53 {
                return None;
            }
            let step = self.step()?;
            out.push(Steps(from, to, step));
            if !(self.is(0, b',') && matches!(self.peek(1), Some(Token::Week | Token::Number(_)))) {
                return Some(());
            }
            self.at += 1;
        }
    }

    fn seasons(&mut self, out: &mut Vec<Season>) -> Option<()> {
        loop {
            self.season(out)?;
            if !(self.is(0, b',')
                && matches!(self.peek(1), Some(Token::Month(_) | Token::Year(_) | Token::Easter)))
            {
                return Some(());
            }
            self.at += 1;
        }
    }

    fn season(&mut self, out: &mut Vec<Season>) -> Option<()> {
        if let (Some(Token::Month(from)), next) = (self.peek(0), self.peek(1)) {
            // "Dec 10:00-12:00": the number is an hour
            let hour = self.is_time(1);
            // "Mar Su[-1]-Oct": a date. "Jan,Dec Sa[2]": months, and the weekday counts in both.
            let start = self.at;
            let nth = self.is(2, b'[') && self.point().is_some() && (self.is(0, b'+') || self.before_point());
            self.at = start;
            if hour || !nth && !matches!(next, Some(Token::Number(_))) {
                self.at += 1;
                let to = match self.peek(1) {
                    Some(Token::Month(to)) if self.is(0, b'-') => {
                        self.at += 2;
                        to
                    }
                    _ => from,
                };
                out.push(Season::Months(from, to));
                return Some(());
            }
        }
        let from = self.point()?;
        if self.take(b'+') {
            out.push(Season::Range(from, None));
            return Some(());
        }
        if self.before_point() {
            self.at += 1;
            let mut to = self.point()?;
            // "2026 Dec 24-Jan 2"
            if let (Some(year), None) = (from.year, to.year) {
                let order = |p: Point| match p.day {
                    PointDay::Date(month, day) => month * 32 + day,
                    PointDay::Nth(month, ..) => month * 32,
                    PointDay::Easter => 4 * 32,
                };
                to.year = Some(if order(to) < order(from) { year + 1 } else { year });
            }
            out.push(Season::Range(from, Some(to)));
            return Some(());
        }
        let PointDay::Date(month, mut first) = from.day else {
            out.push(Season::Range(from, Some(from)));
            return Some(());
        };
        // "Dec 24,25,31", "Jan 1-31/7"
        loop {
            let last = match (self.is(0, b'-'), self.peek(1)) {
                (true, Some(Token::Number(last))) => {
                    self.at += 2;
                    last
                }
                _ => first,
            };
            if last < first || !is_date(month, last) {
                return None;
            }
            let step = self.step()?;
            out.push(Season::Days(from.year, month, first, last, step));
            match (self.is(0, b','), self.peek(1)) {
                // (not the hour of a time)
                (true, Some(Token::Number(next))) if !self.is_time(1) => {
                    self.at += 2;
                    first = next;
                }
                _ => return Some(()),
            }
        }
    }

    /// Whether the "-" to the last date of a range comes next.
    fn before_point(&self) -> bool {
        self.is(0, b'-')
            && match self.peek(1) {
                Some(Token::Month(_) | Token::Easter) => true,
                Some(Token::Year(_)) => matches!(self.peek(2), Some(Token::Month(_) | Token::Easter)),
                _ => false,
            }
    }

    fn point(&mut self) -> Option<Point> {
        let year = match self.peek(0) {
            Some(Token::Year(year)) => {
                self.at += 1;
                Some(year)
            }
            _ => None,
        };
        let day = match self.next()? {
            Token::Easter => PointDay::Easter,
            Token::Month(month) => match self.next()? {
                Token::Number(day) if is_date(month, day) => {
                    return Some(Point { year, day: PointDay::Date(month, day), plus: 0 });
                }
                Token::Weekday(weekday) if self.take(b'[') => {
                    let which = self.which()?;
                    if !self.take(b']') {
                        return None;
                    }
                    PointDay::Nth(month, weekday, which)
                }
                _ => return None,
            },
            _ => return None,
        };
        Some(Point { year, day, plus: self.plus_days() })
    }

    /// True when a comma after the times started another rule.
    fn times(&mut self, out: &mut Vec<Span>) -> Option<bool> {
        loop {
            self.span(out)?;
            if !self.take(b',') {
                return Some(false);
            }
            if !matches!(self.peek(0), Some(Token::Number(_) | Token::Sun(_) | Token::Sign(b'('))) {
                return Some(true);
            }
        }
    }

    fn span(&mut self, out: &mut Vec<Span>) -> Option<()> {
        let from = self.time()?;
        if from.usual() >= DAY {
            return None;
        }
        if self.take(b'+') {
            out.push(if from == Time::At(0) { ALL_DAY } else { open_end(from) });
            return Some(());
        }
        // a point in time ("Mo 10:00") is no opening time
        if !self.take(b'-') {
            return None;
        }
        let mut to = self.time()?;
        // (no night ends at sunset: "20:00-sunset" has hours in summer only)
        let evening = matches!(to, Time::Sun(Sun::Set | Sun::Dusk, _));
        let mut overnight = to.usual() < from.usual() && !evening;
        if let Time::At(b) = to {
            // ("08:00-08:00" is a whole day)
            overnight |= from == to;
            if overnight {
                to = Time::At(b + DAY);
            }
            overnight |= b > DAY;
        }
        if matches!(to, Time::At(to) if to > 2 * DAY) || self.is(0, b'/') {
            return None;
        }
        if self.take(b'+') {
            // (first, so that the known hours count where both apply)
            out.push(open_end(to));
        }
        out.push(Span { from, to, overnight, open_end: false });
        Some(())
    }

    fn time(&mut self) -> Option<Time> {
        match self.next()? {
            Token::Number(hours) => {
                let minutes = if self.is(0, b':') && matches!(self.peek(1), Some(Token::Number(_))) {
                    self.at += 1;
                    self.number()?
                } else {
                    0
                };
                (minutes < 60 && hours <= 48).then_some(Time::At(hours * 60 + minutes))
            }
            Token::Sun(sun) => Some(Time::Sun(sun, 0)),
            Token::Sign(b'(') => {
                let Some(Token::Sun(sun)) = self.next() else { return None };
                let sign = match self.next()? {
                    Token::Sign(b'+') => 1,
                    Token::Sign(b'-') => -1,
                    _ => return None,
                };
                let Time::At(plus) = self.time()? else { return None };
                self.take(b')').then_some(Time::Sun(sun, sign * plus))
            }
            _ => None,
        }
    }
}

const ALL_DAY: Span = Span { from: Time::At(0), to: Time::At(DAY), overnight: false, open_end: false };

/// Until midnight; from the evening on into the night, as the npm package `opening_hours` guesses.
fn open_end(from: Time) -> Span {
    let start = from.usual();
    let to = match start % DAY {
        _ if start >= DAY => start + 8 * 60,
        m if m >= 22 * 60 => start + 8 * 60,
        m if m >= 17 * 60 => start + 10 * 60,
        _ => DAY,
    };
    Span { from, to: Time::At(to), overnight: to > DAY, open_end: true }
}

fn is_date(month: i32, day: i32) -> bool {
    let last = match month {
        2 => 29,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    (1..=last).contains(&day)
}
