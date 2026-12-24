//! Small random networks, compared with trying everything.

use crate::Dice;
use crate::model::{Model, WEIGHTS, event, unseen};
use crate::ride;
use crate::scan::{Here, Scan, Sure};
use crate::world::{Call, NEVER, World};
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
    fn at_stop(&mut self, stop: u32, arrived: i32, change: i32) -> f32 {
        if stop == self.dest {
            return arrived as f32;
        }
        if let Some(v) = self.seen.get(&(stop, arrived + change)) {
            return *v;
        }
        let mut best = f32::MAX;
        let mut from = vec![(stop, arrived + change)];
        for (s, walk) in &self.w.walks[stop as usize] {
            from.push((*s, arrived + walk));
            if *s == self.dest {
                best = best.min((arrived + walk) as f32);
            }
        }
        for (s, ready) in from {
            for c in 0..self.w.calls.len() as u32 {
                let call = self.w.calls[c as usize];
                let trip = self.w.trips[self.w.trip_of[c as usize] as usize];
                if call.stop == s && call.dep + self.forgive >= ready && call.dep <= self.until && c + 1 < trip.first + trip.calls {
                    best = best.min(self.aboard(c) + 60.0);
                }
            }
        }
        // nothing is worse than not getting there within the time looked at
        best = best.min(self.lost);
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
    let m = Model::guessed();
    let (mut there, mut exact) = (0, 0);
    for seed in 0..300 {
        let w = country(&mut Dice(seed), 7, 16, 300, false);
        let here = Here { now: 21_540, stop: 2, ready: 21_540, aboard: None };
        let mut s = Scan::new(&w);
        s.plan(here, 3, &m, true, false);
        if s.best >= NEVER {
            continue;
        }
        let [most, least] = [0, 30].map(|forgive| {
            let mut every = Every { w: &w, m: &m, dest: 3, now: here.now, lost: s.lost(), until: s.until(), forgive, seen: HashMap::new() };
            every.at_stop(2, here.now, 0)
        });
        // (3 seconds: chances under 0.5 % are cut off)
        exact += u32::from(most - least < 1.0);
        let got = s.waiting(here, &m).min(w.walks[2].iter().find(|x| x.0 == 3).map_or(f32::MAX, |x| (here.now + x.1) as f32));
        assert!((least - 3.0..most + 3.0).contains(&got), "seed {seed}: {got}, trying everything {least} to {most}");
        there += 1;
        // the distribution says the same as the expected arrival: its middle is not after its end
        let by = s.by(here, &m, &[0.5, 0.95]);
        assert!(by[0] <= by[1]);
    }
    assert!(there > 100 && exact > there / 2, "{exact} of {there}");
}
