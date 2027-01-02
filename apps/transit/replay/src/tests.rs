//! Small random networks, compared with trying everything.

use crate::Dice;
use crate::model::{Learner, Model, WEIGHTS, event, unseen};
use crate::ride;
use crate::scan::{Here, Scan, Sure};
use crate::world::{CLASSES, Call, NEVER, World};
use std::collections::HashMap;

/// Trips between random stops at multiples of `grid` seconds; `late` is drawn per trip.
fn country(dice: &mut Dice, stops: usize, trips: usize, grid: i32, late: bool) -> World {
    let trips: Vec<(u8, Vec<Call>)> = (0..trips)
        .map(|_| {
            let mut t = 21_600 + dice.roll(60) as i32 * grid;
            let mut delay = 0;
            let mut stop = dice.roll(stops);
            let calls = (0..2 + dice.roll(4))
                .map(|_| {
                    let arr = t;
                    let dep = t + dice.roll(2) as i32 * grid;
                    let real_arr = arr + delay;
                    if late {
                        delay += dice.roll(4) as i32 * 60;
                    }
                    let real_dep = (dep + delay).max(real_arr);
                    // now and then a stop is left out
                    let gone = late && dice.roll(12) == 0;
                    let [real_arr, real_dep] = if gone { [NEVER; 2] } else { [real_arr, real_dep] };
                    let call = Call { stop: stop as u32, arr, dep, real_arr, real_dep };
                    t = dep + (1 + dice.roll(4)) as i32 * grid;
                    stop = (stop + 1 + dice.roll(stops - 1)) % stops;
                    call
                })
                .collect();
            (dice.roll(3) as u8, calls)
        })
        .collect();
    let mut w = World::from_trips(stops, &trips, 120);
    // two stops next to each other
    w.walks[0].push((1, 180));
    w.walks[1].push((0, 180));
    // and one behind them, only near the second
    w.walks[1].push((4, 240));
    w.walks[4].push((1, 240));
    w
}

/// Every departure one after the other until nothing gets better.
fn earliest(w: &World, from: u32, start: i32, dest: u32, real: bool) -> i32 {
    // (arrived, ready) per stop
    let mut ready = vec![NEVER; w.keys.len()];
    ready[from as usize] = start;
    let mut best = NEVER;
    for (s, walk) in &w.walks[from as usize] {
        ready[*s as usize] = start + walk;
        if *s == dest {
            best = start + walk;
        }
    }
    loop {
        let before = (ready.clone(), best);
        for t in 0..w.trips.len() as u32 {
            let calls = w.calls_of(t);
            for (i, on) in calls.iter().enumerate() {
                if (real && on.real_dep == NEVER) || ready[on.stop as usize] > if real { on.real_dep } else { on.dep } {
                    continue;
                }
                for off in &calls[i + 1..] {
                    let at = if real { off.real_arr } else { off.arr };
                    if at == NEVER {
                        continue;
                    }
                    ready[off.stop as usize] = ready[off.stop as usize].min(at + w.change[off.stop as usize]);
                    if off.stop == dest {
                        best = best.min(at);
                    }
                    for (s, walk) in &w.walks[off.stop as usize] {
                        ready[*s as usize] = ready[*s as usize].min(at + walk);
                        if *s == dest {
                            best = best.min(at + walk);
                        }
                    }
                }
            }
        }
        // in reality from stop to stop on foot, too (the plans go to the next one only)
        for s in 0..w.keys.len() {
            if !real || ready[s] == NEVER {
                continue;
            }
            for (next, walk) in &w.walks[s] {
                let at = ready[s] + walk;
                ready[*next as usize] = ready[*next as usize].min(at);
                if *next == dest {
                    best = best.min(at);
                }
            }
        }
        if before == (ready.clone(), best) {
            return best;
        }
    }
}

#[test]
fn the_first_arrival_is_found() {
    for seed in 0..400 {
        let w = country(&mut Dice(seed), 8, 25, 60, true);
        let mut sure = Sure::new(&w);
        for real in [false, true] {
            let got = sure.first(2, 21_600, 3, real).map_or(NEVER, |r| r.0);
            assert_eq!(got, earliest(&w, 2, 21_600, 3, real), "seed {seed}, real {real}");
        }
    }
}

#[test]
fn on_a_punctual_day_everybody_arrives_as_planned() {
    let mut there = 0;
    for seed in 0..400 {
        let w = country(&mut Dice(seed), 8, 25, 300, false);
        let want = earliest(&w, 2, 21_600, 3, false);
        if want == NEVER {
            continue;
        }
        there += 1;
        let m = Model::Point { buffer: 0, tight: 0.02, usual: Vec::new(), wary: None };
        let mut s = Scan::new(&w);
        let least = earliest(&w, 2, 21_600, 3, true);
        let live = ride::adaptive(&mut s, 2, 21_600, 3, &m, false).arrival;
        assert!((least..=want).contains(&live), "seed {seed}, live: {live}, not {least} to {want}");
        assert_eq!(ride::follow(&mut s, 2, 21_600, 3, &m).arrival, want, "seed {seed}, today");
        // who takes no risks gets there too, by what was planned at the start alone
        let guess = Model::guessed();
        let asked = [ride::follow(&mut s, 2, 21_600, 3, &guess).arrival, ride::paper(&mut s, 2, 21_600, 3, &guess, 0, i32::MAX).arrival];
        assert!(asked[0] < ride::GIVE_UP && asked[1] < ride::GIVE_UP, "seed {seed}: {asked:?}");
    }
    assert!(there > 100, "{there}");
}

#[test]
fn nobody_beats_foresight() {
    let models = [Model::Point { buffer: 0, tight: 0.02, usual: Vec::new(), wary: None }, Model::Point { buffer: 180, tight: 0.02, usual: Vec::new(), wary: None }, Model::guessed()];
    for seed in 0..300 {
        let w = country(&mut Dice(seed), 8, 30, 60, true);
        let want = earliest(&w, 2, 21_600, 3, true);
        let mut s = Scan::new(&w);
        for m in &models {
            assert!(ride::adaptive(&mut s, 2, 21_600, 3, m, false).arrival >= want.min(108_000), "seed {seed}");
        }
        assert!(ride::follow(&mut s, 2, 21_600, 3, &models[0]).arrival >= want.min(108_000), "seed {seed}");
        let asked = [
            ride::follow(&mut s, 2, 21_600, 3, &models[2]).arrival,
            ride::paper(&mut s, 2, 21_600, 3, &models[2], 0, i32::MAX).arrival,
            ride::paper(&mut s, 2, 21_600, 3, &models[2], 5, 300).arrival,
            ride::among(&mut s, 2, 21_600, 3, &models[2], false, 5).arrival,
        ];
        assert!(asked.iter().all(|a| *a >= want.min(108_000)), "seed {seed}: {asked:?}");
    }
}

/// The least expected arrival over all strategies, by definition: at each stop and time every later departure is tried, aboard
/// every way to go on. With departures as planned and arrivals late, as the guess has it.
struct Every<'a> {
    w: &'a World,
    m: &'a Model,
    dest: u32,
    now: i32,
    lost: f32,
    /// the planner doesn't look at later departures
    until: i32,
    /// the curves have steps of 30 seconds: within one, a change is caught in part
    forgive: i32,
    seen: HashMap<(u32, i32), f32>,
}

impl Every<'_> {
    /// (tried from the last departure to the first: take it if it comes, or wait for the ones after it)
    fn at_stop(&mut self, stop: u32, arrived: i32, change: i32) -> f32 {
        if stop == self.dest {
            return arrived as f32;
        }
        if let Some(v) = self.seen.get(&(stop, arrived + change)) {
            return *v;
        }
        let mut on_foot = f32::MAX;
        let mut from = vec![(stop, arrived + change)];
        for (s, walk) in &self.w.walks[stop as usize] {
            from.push((*s, arrived + walk));
            if *s == self.dest {
                on_foot = on_foot.min((arrived + walk) as f32);
            }
        }
        let mut takes = Vec::new();
        for (s, ready) in from {
            for c in 0..self.w.calls.len() as u32 {
                let call = self.w.calls[c as usize];
                let trip = self.w.trips[self.w.trip_of[c as usize] as usize];
                if call.stop == s && call.dep + self.forgive >= ready && call.dep <= self.until && c + 1 < trip.first + trip.calls {
                    // (on foot one has to go before it leaves, to change one is there already)
                    let lead = if s == stop { self.w.change[s as usize] } else { ready - arrived };
                    takes.push((call.dep - lead, self.aboard(c) + 60.0, self.m.runs(trip.class, None)));
                }
            }
        }
        takes.sort_by(|a, b| (b.0, b.1).partial_cmp(&(a.0, a.1)).expect("numbers"));
        // nothing is worse than not getting there within the time looked at
        let best = takes.iter().fold(self.lost, |rest, (_, value, runs)| rest.min(runs * value + (1.0 - runs) * rest)).min(on_foot);
        self.seen.insert((stop, arrived + change), best);
        best
    }

    fn aboard(&mut self, c: u32) -> f32 {
        let trip = self.w.trips[self.w.trip_of[c as usize] as usize];
        let to = self.w.calls[c as usize + 1];
        let (atoms, n) = self.m.atoms(event(unseen(trip.class, self.w.calls[trip.first as usize].dep), to.arr, true), self.now);
        let change = self.w.change[to.stop as usize];
        let off: f32 = (0..n).map(|i| WEIGHTS[i] * self.at_stop(to.stop, atoms[i], change)).sum();
        if c + 2 < trip.first + trip.calls && to.dep <= self.until { off.min(self.aboard(c + 1)) } else { off }
    }
}

#[test]
fn no_strategy_is_better() {
    let Model::Curves { tail, atoms, again, .. } = Model::guessed() else { unreachable!() };
    let mut some = [1.0; CLASSES];
    some[1] = 0.7;
    some[2] = 0.1;
    // everything runs; or two kinds of vehicles often don't
    for m in [Model::guessed(), Model::Curves { tail, atoms, again, runs: some }] {
        as_good_as_every(&m);
    }
}

fn as_good_as_every(m: &Model) {
    let (mut there, mut exact) = (0, 0);
    for seed in 0..300 {
        let mut w = country(&mut Dice(seed), 7, 16, 300, false);
        w.trips.iter_mut().for_each(|t| (t.told, t.sure) = (NEVER, NEVER));
        let here = Here { now: 21_540, stop: 2, ready: 21_540, aboard: None };
        let mut s = Scan::new(&w);
        s.plan(here, 3, m, true, false);
        if s.best >= NEVER {
            continue;
        }
        let [most, least] = [0, 30].map(|forgive| {
            let mut every = Every { w: &w, m, dest: 3, now: here.now, lost: s.lost(), until: s.until(), forgive, seen: HashMap::new() };
            every.at_stop(2, here.now, 0)
        });
        // (3 seconds: chances under 0.5 % are cut off)
        exact += u32::from(most - least < 1.0);
        let got = s.waiting(here, m).min(w.walks[2].iter().find(|x| x.0 == 3).map_or(f32::MAX, |x| (here.now + x.1) as f32));
        assert!((least - 3.0..most + 3.0).contains(&got), "seed {seed}: {got}, trying everything {least} to {most}");
        there += 1;
        // the distribution says the same as the expected arrival: its middle is not after its end
        let by = s.by(here, m, &[0.5, 0.95]);
        assert!(by[0] <= by[1]);
    }
    assert!(there > 100 && exact > there / 2, "{exact} of {there}");
}

/// A vehicle that is on time all the way, or that doesn't run.
fn ride_of(class: u8, stops: &[(u32, i32)], runs: bool) -> (u8, Vec<Call>) {
    let real = |t: i32| if runs { t } else { NEVER };
    (class, stops.iter().map(|(stop, t)| Call { stop: *stop, arr: *t, dep: *t, real_arr: real(*t), real_dep: real(*t) }).collect())
}

/// The bus stops here, and two minutes later seven minutes' walk away: walking there means to miss it by seconds, there and back.
#[test]
fn nobody_walks_after_the_bus_that_stops_here() {
    let buses: Vec<_> = (0..12).map(|i| 21_900 + i * 900).map(|t| ride_of(5, &[(0, t), (1, t + 120), (2, t + 480)], true)).collect();
    let mut w = World::from_trips(3, &buses, 60);
    w.walks[0].push((1, 430));
    w.walks[1].push((0, 430));
    for m in [Model::guessed(), Model::Point { buffer: 0, tight: 0.02, usual: Vec::new(), wary: None }] {
        assert_eq!(ride::adaptive(&mut Scan::new(&w), 0, 21_600, 2, &m, false).arrival, 22_380);
    }
}

/// Each train of the line is cancelled, and it is told ten minutes before. Others of the same kind run. After the first one it is
/// better to take the slow bus.
#[test]
fn a_line_that_is_cut_is_not_waited_for() {
    let hour = 3600;
    let mut trips: Vec<_> = (0..12).map(|i| 27_000 + i * hour).map(|t| ride_of(1, &[(0, t), (2, t + 1800)], false)).collect();
    trips.extend((0..12).map(|i| 26_100 + i * hour).map(|t| ride_of(5, &[(0, t), (3, t + hour), (2, t + 2 * hour)], true)));
    trips.extend((0..60).map(|i| 21_600 + i * 900).map(|t| ride_of(1, &[(4, t), (5, t + 1800)], true)));
    let mut w = World::from_trips(6, &trips, 60);
    for i in 0..w.trips.len() {
        w.trips[i].told = w.calls[w.trips[i].first as usize].dep - 600;
    }
    let mut l = Learner::default();
    // (a few cases alone don't make it give up on a line)
    (0..20).for_each(|_| l.day(&w));
    assert_eq!(ride::adaptive(&mut Scan::new(&w), 0, 8 * hour, 2, &Model::learned(&l), true).arrival, 29_700 + 2 * hour);
}

/// The tram came 18 minutes early to where it waits, and leaves on time: nobody is there before it has left, so that a change it
/// could be too late for doesn't lead round in circles.
#[test]
fn early_where_it_waits_is_not_early_after_it() {
    let (_, mut tram) = ride_of(4, &[(3, 21_000), (0, 22_800), (1, 22_800), (2, 23_100)], true);
    tram[1].real_arr -= 1080;
    let mut w = World::from_trips(4, &[(4, tram)], 60);
    w.walks[0].push((1, 240));
    w.walks[1].push((0, 240));
    let mut s = Scan::new(&w);
    let here = Here { stop: 0, ready: 21_900, now: 21_900, aboard: None };
    s.plan(here, 2, &Model::Point { buffer: 0, tight: 0.0, usual: Vec::new(), wary: None }, false, true);
    assert_eq!(s.best(), 22_800);
    s.narrow(Here { ready: 23_100, ..here }, 2, 10);
}

/// The train to change to is 4 minutes late and would leave as one arrives. Only the search that starts before that names it.
#[test]
fn asked_early_a_late_train_is_named() {
    let (_, mut late) = ride_of(1, &[(3, 21_600), (1, 21_900), (2, 22_800)], true);
    late.iter_mut().for_each(|c| (c.real_arr, c.real_dep) = (c.real_arr + 240, c.real_dep + 240));
    let w = World::from_trips(4, &[ride_of(1, &[(0, 21_960), (1, 22_200)], true), (1, late), ride_of(1, &[(1, 25_800), (2, 26_700)], true)], 60);
    let plain = Model::Point { buffer: 0, tight: 0.0, usual: Vec::new(), wary: None };
    let here = Here { stop: 0, ready: 21_900, now: 21_900, aboard: None };
    for (early, arrives) in [(false, 26_700), (true, 23_040)] {
        let mut s = Scan::new(&w);
        (s.late_too, s.early) = (false, early);
        s.narrow(here, 2, 10);
        s.plan(Here { stop: 1, ..here }, 2, &plain, false, true);
        assert_eq!(s.best(), arrives, "early: {early}");
    }
}

/// What is cancelled, and when one hears of it, as the converters write it down.
#[test]
fn a_cancellation_is_only_where_it_is_said() {
    let stop = |id: u32, at: i32, flag: &str| format!("85{id:05}\t{at}\t0\tR\t{at}\t0\tR\t{flag}\n");
    // cancelled to the third stop, and running from there; the "c" of the trip is the first stop's
    let mut day = format!("T\t1\tSBB\tZug\tRE\tRE1\t\tc\n{}{}{}{}", stop(1, 600, "c"), stop(2, 620, "c"), stop(3, 640, ""), stop(4, 660, ""));
    // runs to the third stop, and is cut short there
    day += &format!("T\t2\tSBB\tZug\tRE\tRE1\t\t\n{}{}{}{}", stop(1, 700, ""), stop(2, 720, ""), stop(3, 760, ""), stop(4, 780, "c"));
    // closed all day between 5 and 6
    for i in 0..4 {
        day += &format!("T\t{}\tSBB\tZug\tS\tS1\t\t\n{}{}", 10 + i, stop(5, 700 + 60 * i as i32, "c"), stop(6, 710 + 60 * i as i32, "c"));
    }
    let w = World::from_text(&day, false);
    let went = |t: usize| (w.trips[t].first..w.trips[t].first + 3).map(|c| w.went(c)).collect::<Vec<_>>();
    assert_eq!((went(0), w.trips[0].told), (vec![false, false, true], 590 * 60));
    assert_eq!((went(1), w.trips[1].told, w.trips[1].sure), (vec![true, true, false], 750 * 60, 690 * 60));
    assert!((2..6).all(|t| w.known(w.trips[t].first)) && !w.known(0) && !w.known(4));
    assert_eq!(w.cancelled, [7, 4]);
    // the same when nobody knows it in the morning
    let w = World::from_text(&day, true);
    assert_eq!((w.cancelled, w.trips[2].told), ([7, 0], 690 * 60));
}

/// A first delay that is only reported at the third stop counts from the first one on, and is marked there.
#[test]
fn what_nobody_reported_is_marked() {
    let day = "T\t1\tSBB\tZug\tRE\tRE1\t\t\n8500001\t-\t-\t-\t600\t-\t-\t\n8500002\t620\t-\t-\t621\t-\t-\t\n8500003\t640\t1200\tR\t641\t1200\tR\t\n8500004\t660\t0\tN\t-\t-\t-\t\n";
    let w = World::from_text(day, false);
    assert_eq!(w.calls[0].real_dep, 620 * 60);
    assert_eq!([(0, 2), (1, 2), (2, 2), (2, 3)].map(|ride| w.is_unseen(ride)), [true, true, false, true]);
}

/// Who waits up to 20 minutes for a vehicle counts from its departure, not from when one has to be there for it.
#[test]
fn patience_begins_when_it_should_leave() {
    let (at, minute) = (30_000, 60);
    let searches = |late: i32| {
        let call = |stop: u32, t: i32, by: i32| Call { stop, arr: t, dep: t, real_arr: t + by, real_dep: t + by };
        let w = World::from_trips(2, &[(1, vec![call(0, at, late), call(1, at + 1800, late)])], 4 * minute);
        let mut s = Scan::new(&w);
        let there = ride::paper(&mut s, 0, at - 600, 1, &Model::guessed(), 0, 1200).arrival;
        assert_eq!(there, at + 1800 + late);
        s.scans
    };
    assert_eq!((searches(0), searches(18 * minute)), (1, 1));
    assert!(searches(25 * minute) > 1);
}

/// `CASES=<file> cargo test cases`: small timetables with what this finds, for the tests of its port (scripts/data/transit-motis/nigiri.strategy.patch).
#[test]
fn cases_for_the_port() {
    let Ok(path) = std::env::var("CASES") else { return };
    let (m, mut out) = (Model::guessed(), Vec::new());
    for seed in 0..300 {
        let w = country(&mut Dice(seed), 7, 16, 300, false);
        let here = Here { now: 21_540, stop: 2, ready: 21_540, aboard: None };
        let mut s = Scan::new(&w);
        s.plan(here, 3, &m, true, false);
        // (a direct walk isn't part of it)
        if s.best >= NEVER || w.walks[2].iter().any(|x| x.0 == 3) || out.len() == 40 {
            continue;
        }
        let mut trips = Vec::new();
        for t in &w.trips {
            let calls = &w.calls[t.first as usize..(t.first + t.calls) as usize];
            // (it doesn't look at what leaves later)
            let kept: Vec<_> = calls.iter().enumerate().take_while(|(i, _)| *i == 0 || calls[i - 1].dep <= s.until()).map(|(_, c)| format!("[{},{},{}]", c.stop, c.arr, c.dep)).collect();
            if kept.len() > 1 {
                trips.push(format!("{{\"kind\":{},\"calls\":[{}]}}", t.class, kept.join(",")));
            }
        }
        let by = s.by(here, &m, &[0.5, 0.95]);
        out.push(format!("{{\"lost\":{},\"trips\":[{}],\"mean\":{},\"by\":[{},{}]}}", s.lost(), trips.join(","), s.waiting(here, &m), by[0], by[1]));
    }
    std::fs::write(path, format!("[{}]\n", out.join(",\n"))).expect("write");
}
