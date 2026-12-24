//! Small random countries: what comes out of the pack must be what trying every trip finds.

use owm_store::{Dataset, Range, Store, drive, retry};
use owm_transit::{Change, Journey, Live, ON_THE_WAY, Query, Step, Timetable as Reader, When};
use transit_build::basis::Basis;
use transit_build::model::{NONE, Pattern, Route, Stop, Timetable, Trip, day_number};
use transit_build::net::Net;
use transit_build::pack::{Need, Numbers, write};
use transit_build::{partition, ranks, walks};

const DAYS: u32 = 14;
/// The days whose needs are worked out: for the blocks of the next days, and with the other one for those of all days. From
/// tomorrow on some lines don't run any more, and others do.
const TODAY: i32 = 3;
const LATER: i32 = 9;
const STOPS: u32 = 60;
const DEPTH: u32 = 4;

struct Dice(u64);

impl Dice {
    fn below(&mut self, n: u32) -> u32 {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        ((self.0 >> 33) % n as u64) as u32
    }
}

/// Towns with local lines and a few fast ones between them, some of them through the night.
fn country(dice: &mut Dice) -> Timetable {
    let mut tt = Timetable {
        feeds: vec!["x".into()],
        first_day: day_number(20270104),
        zones: vec![vec![60; DAYS as usize]],
        ..Default::default()
    };
    for i in 0..STOPS {
        let town = i / 10;
        let mut near = || dice.below(300) as f64 / 1e4;
        tt.stops.push(Stop {
            id: format!("s{i}"),
            name: format!("s{i}"),
            lat: 50.0 + (town / 3) as f64 * 0.5 + near(),
            lon: 6.0 + (town % 3) as f64 * 0.7 + near(),
            parent: NONE,
            ..Default::default()
        });
    }
    // two stops at one corner
    for town in 0..STOPS / 10 {
        let at = &tt.stops[town as usize * 10];
        let (lat, lon) = (at.lat + 0.0004, at.lon);
        (tt.stops[town as usize * 10 + 1].lat, tt.stops[town as usize * 10 + 1].lon) = (lat, lon);
    }
    for line in 0..40 {
        let town = dice.below(STOPS / 10) * 10;
        let fast = line % 4 == 0;
        let mut stops: Vec<u32> = Vec::new();
        for _ in 0..3 + dice.below(5) {
            let s = if fast { dice.below(STOPS / 10) * 10 + dice.below(2) } else { town + dice.below(10) };
            if stops.last() != Some(&s) {
                stops.push(s);
            }
        }
        // here and there only for getting on, or off
        let flags = stops.iter().map(|_| [3, 3, 3, 3, 1, 2][dice.below(6) as usize]).collect();
        tt.routes.push(Route { id: format!("r{line}"), class: 6 + (line % 3) as u8, ..Default::default() });
        for _ in 0..2 {
            let mut t = 0;
            let profile = stops.iter().map(|_| {
                let arrival = t;
                t += dice.below(3) as i16;
                let at = (arrival, t);
                t += (if fast { 25 } else { 2 }) + dice.below(12) as i16;
                at
            });
            let profile: Vec<_> = profile.collect();
            // the first departure is the trip's start
            let first = profile[0].1;
            tt.profiles.push(profile.iter().map(|(a, d)| (a - first, d - first)).collect());
        }
        let pattern = tt.patterns.len() as u32;
        let every = 40 + dice.below(200) as i32;
        for k in 0..(1300 / every) {
            tt.trip_ids.push(format!("t{}", tt.trips.len()));
            tt.trips.push(Trip {
                pattern,
                profile: 2 * line + dice.below(2),
                start: 300 + k * every + dice.below(15) as i32,
                days: match line % 5 {
                    0 => (2 << TODAY) - 1,
                    1 => (1 << DAYS) - (2 << TODAY),
                    _ => (1 << DAYS) - 1,
                },
                id: tt.trips.len() as u32,
                sign: 0,
                able: 3,
            });
        }
        tt.patterns.push(Pattern { stops: stops.into(), flags, route: line });
    }
    tt.texts.push("\n".into());
    tt
}

type Found = (i32, i32, usize);

/// Every trip on every day as it runs: stop, arrival, departure, may get on or off.
type Runs = Vec<Vec<(u32, i32, i32, u8)>>;

/// `news`: minutes late on arrival and departure, `Step::closed`, `Step::apart`.
fn runs(tt: &Timetable, news: impl Fn(u32, i32, u16) -> Option<(i32, i32, u8, bool)>) -> Runs {
    let mut out = Vec::new();
    for (i, t) in tt.trips.iter().enumerate() {
        for d in (0..DAYS as i32).filter(|d| t.days >> d & 1 != 0) {
            let p = &tt.patterns[t.pattern as usize];
            let start = (tt.first_day as i32 + d) * 1440 + tt.start(t, d);
            let mut calls = Vec::new();
            for (k, (a, d2)) in tt.profiles[t.profile as usize].iter().enumerate() {
                let Some((x, y, closed, apart)) = news(i as u32, d, k as u16) else { break };
                let flags = p.flags[k] & !closed;
                calls.push((p.stops[k], start + *a as i32 + x, start + *d2 as i32 + y, flags));
                if apart {
                    out.push(std::mem::take(&mut calls));
                }
            }
            if !calls.is_empty() {
                out.push(calls);
            }
        }
    }
    out
}

/// All that leave in `span` and aren't beaten by one that leaves later.
fn try_everything(runs: &Runs, walks: &walks::Walks, from: u32, to: u32, span: (i32, i32)) -> Vec<Found> {
    let mut departures: Vec<i32> =
        runs.iter().flatten().filter(|c| c.0 == from && c.3 & 1 != 0).map(|c| c.2).collect();
    departures.retain(|d| (span.0..span.1 + 2880).contains(d));
    departures.sort_unstable();
    departures.dedup();
    let mut out: Vec<Found> = Vec::new();
    for departure in departures {
        let mut ready = [i32::MAX; STOPS as usize];
        ready[from as usize] = departure;
        // the earliest with fewer rides: no earlier with more is of no use
        let mut best = ready;
        for rides in 1..=owm_transit::RIDES {
            let mut off = [i32::MAX; STOPS as usize];
            for run in runs.iter().filter(|r| r.last().is_some_and(|c| c.1 >= departure)) {
                let mut on = false;
                for (stop, a, d, flags) in run {
                    if on && flags & 2 != 0 {
                        off[*stop as usize] = off[*stop as usize].min(*a);
                    }
                    on |= flags & 1 != 0 && ready[*stop as usize] <= *d;
                }
            }
            if off[to as usize] != i32::MAX {
                out.push((departure, off[to as usize], rides));
            }
            let mut next = [i32::MAX; STOPS as usize];
            for s in (0..STOPS as usize).filter(|s| off[*s] != i32::MAX) {
                next[s] = next[s].min(off[s] + walks.0[s] as i32);
            }
            for (a, b, m) in walks.1.iter().filter(|w| off[w.0 as usize] != i32::MAX) {
                next[*b as usize] = next[*b as usize].min(off[*a as usize] + *m as i32);
            }
            for (n, b) in next.iter_mut().zip(&mut best) {
                *n = if n < b { *n } else { i32::MAX };
                *b = (*b).min(*n);
            }
            ready = next;
            if ready.iter().all(|t| *t == i32::MAX) {
                break;
            }
        }
    }
    let beaten = |f: &Found| out.iter().any(|g| g != f && g.0 >= f.0 && g.1 <= f.1 && g.2 <= f.2);
    let mut best: Vec<Found> =
        out.iter().filter(|f| !beaten(f) && (span.0..=span.1).contains(&f.0)).copied().collect();
    best.sort_unstable();
    best.dedup();
    best
}

fn short(journeys: &[Journey]) -> Vec<Found> {
    journeys.iter().map(|j| (j.departure, j.arrival, j.legs.len())).collect()
}

#[test]
fn a_pack_answers_like_trying_every_trip() {
    let (mut asked, mut journeys, mut late, mut worse) = (0, 0, 0, 0);
    for seed in 1..=3 {
        let mut dice = Dice(seed);
        let tt = country(&mut dice);
        let walks = walks::links(&tt, 100.0);
        let cells = partition::cut(&tt, &walks, DEPTH);
        let numbers = Numbers::new(&tt, &Basis::default());
        let need = |days: &[i32]| {
            let of = |day: &i32| {
                let net = Net::new(&tt, *day, &walks);
                Need::new(&tt, &[(&net, &ranks::compute(&net, &cells, DEPTH, ranks::DAY, 1))])
            };
            let mut need = Need::any(days.iter().map(of).collect());
            need.share(&tt, &Basis::default(), &numbers, &cells);
            need
        };
        let soon = (&need(&[TODAY]), TODAY as u32 + 1 + ON_THE_WAY);
        let mut file = Vec::new();
        let built =
            write(&mut file, &tt, &walks, &cells, &need(&[TODAY, LATER]), Some(soon), &numbers).unwrap();
        // every fifth trip runs late, some are cancelled, some between two stops only, some skip a stop
        let mut changes = Vec::new();
        for (p, trips) in numbers.trips.iter().enumerate() {
            for t in 0..trips.len() as u32 {
                let from = dice.below(3) as u16;
                let minutes = 1 + dice.below(25) as i16;
                let step = |pos, closed, apart| Step { pos, arrival: 0, departure: 0, closed, apart };
                let steps = match dice.below(20) {
                    0 => vec![],
                    1..5 => vec![Step {
                        pos: from,
                        arrival: minutes,
                        departure: minutes,
                        closed: 0,
                        apart: false,
                    }],
                    5 => vec![step(from, 1, true), step(from + 1, 2, false)],
                    6 => vec![step(from, 3, false)],
                    _ => continue,
                };
                changes.push(Change { line: numbers.line[p], trip: t, day: TODAY as u8, steps });
            }
        }
        let changed = |trip: u32, day: i32, pos: u16| {
            let line = tt.trips[trip as usize].pattern as usize;
            let number = numbers.trips[line].iter().position(|t| *t == trip).unwrap() as u32;
            let mut news = changes.iter();
            match news.find(|c| (c.line, c.trip, c.day as i32) == (numbers.line[line], number, day)) {
                Some(c) if c.steps.is_empty() => None,
                Some(c) => {
                    let (arrival, departure, closed) = c.at(pos);
                    let apart = c.steps.iter().any(|s| s.pos == pos && s.apart);
                    Some((arrival as i32, departure as i32, closed, apart))
                }
                None => Some((0, 0, 0, false)),
            }
        };
        let live = Live::new(numbers.release(&tt), 0, changes.clone(), Default::default(), Vec::new());
        let (plan, today) = (runs(&tt, |_, _, _| Some((0, 0, 0, false))), runs(&tt, changed));
        let midnight = (tt.first_day as i32 + TODAY) * 1440;
        let store = Store::new(1 << 24);
        let reader = Reader::new(Dataset(vec![store.open(file.len() as u64, built.root)]));
        let read = |r: Range| file.get(r.offset as usize..r.offset as usize + r.len).map(<[u8]>::to_vec);
        for i in 0..45 {
            let (from, to) = (dice.below(STOPS), dice.below(STOPS));
            if from == to {
                continue;
            }
            let time =
                midnight + [0, LATER - TODAY, 1][i as usize % 3] * 1440 + 240 + dice.below(1000) as i32;
            let ask = |when: When, live: &Live| {
                let query = Query {
                    from: vec![(numbers.stop[from as usize], 0)],
                    to: vec![(numbers.stop[to as usize], 0)],
                    when,
                    now: 0,
                    count: 4,
                    classes: u32::MAX,
                    able: 0,
                    cells: Vec::new(),
                };
                drive(&store, &mut retry(|s| reader.ask(s, &query, live)), 0, read).unwrap().0
            };
            // what leaves within two hours: not the trips that end here
            let board = drive(
                &store,
                &mut retry(|s| {
                    reader.board(s, &Live::default(), 0, &[numbers.stop[from as usize]], time, 120)
                }),
                0,
                read,
            );
            let ours: Vec<i32> = board.unwrap().0.iter().map(|d| d.expected).collect();
            let calls = plan.iter().flat_map(|run| &run[..run.len() - 1]);
            let mut leaving: Vec<i32> = calls
                .filter(|c| c.0 == from && c.3 & 1 != 0 && (time..=time + 120).contains(&c.2))
                .map(|c| c.2)
                .collect();
            leaving.sort_unstable();
            assert_eq!(ours, leaving, "seed {seed}, from {from} at {time}");
            for when in [When::After(time), When::Before(time), When::ArriveBy(time)] {
                let answer = ask(when, &Live::default());
                let mut truth = try_everything(&plan, &walks, from, to, answer.searched);
                truth.retain(|f| !matches!(when, When::ArriveBy(t) if f.1 > t));
                assert_eq!(short(&answer.journeys), truth, "seed {seed}, {from} to {to}, {when:?}");
                (asked, journeys) = (asked + 1, journeys + truth.len());
            }
            if i % 3 != 0 {
                continue;
            }
            let answer = ask(When::After(time), &live);
            assert_eq!(answer.news, Some(0));
            let truth = try_everything(&today, &walks, from, to, answer.searched);
            let ours = short(&answer.journeys);
            let covers = |a: &Found, b: &Found| a.0 >= b.0 && a.1 <= b.1 && a.2 <= b.2;
            // never a journey that doesn't exist, and hardly ever a worse one: needs are worked out without delays
            for f in &ours {
                assert!(
                    truth.iter().any(|t| covers(t, f)),
                    "seed {seed}, {from} to {to}: {f:?} of {truth:?}"
                );
            }
            late += truth.len();
            worse += truth.iter().filter(|t| !ours.iter().any(|f| covers(f, t))).count();
        }
    }
    println!("{asked} questions, {journeys} journeys; with delays {worse} of {late} worse");
    assert!(
        asked > 150 && journeys > 300 && worse * 100 < late,
        "{journeys} journeys, {worse} of {late} worse"
    );
}
