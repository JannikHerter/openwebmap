//! How late a vehicle will be, given what is known of it now: learned as plain counts from past days, or one fixed guess.

use crate::world::{CLASSES, NEVER, World};
use std::io::Write;

/// How late it is now: not started yet, then from "a minute early" to "over half an hour late".
const LATE: [i32; 8] = [-30, 30, 90, 180, 300, 480, 900, 1800];
/// Longer than foreseen without news: it hasn't come, and the longer that lasts the longer it still takes.
const OVERDUE: [i32; 5] = [150, 330, 660, 1200, 2100];
const STATES: usize = LATE.len() + 2 + OVERDUE.len() + 1;
/// Planned seconds from the last news to the event (not started: from the start of the trip).
const AHEAD: [i32; 7] = [90, 210, 420, 780, 1500, 2700, 5400];
const AHEADS: usize = AHEAD.len() + 1;
const LOW: i32 = -1200;
const STEP: i32 = 30;
const BINS: usize = 202;
const CELLS: usize = CLASSES * STATES * AHEADS * 2;
/// The arrival as a few possible times: the middle of each of these parts of its distribution.
const CUTS: [f32; ATOMS + 1] = [0.0, 0.15, 0.35, 0.55, 0.72, 0.85, 0.93, 0.975, 1.0];
pub const ATOMS: usize = 8;

fn bucket(limits: &[i32], v: i32) -> usize {
    limits.iter().position(|l| v <= *l).unwrap_or(limits.len())
}

/// What is known of a trip: the row of its class and state, and how late it is.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Seen {
    pub row: u16,
    pub late: i32,
    /// planned time of the last news
    pub since: i32,
}

/// An arrival or departure to come: which curve it follows, and when it is as late as the vehicle is now.
#[derive(Clone, Copy, Debug)]
pub struct Event {
    pub at: i32,
    cell: u32,
}

/// Who is early waits for the time of departure.
fn from_now(late: i32, arrival: bool) -> i32 {
    if arrival { late } else { late.max(0) }
}

pub fn event(s: Seen, planned: i32, arrival: bool) -> Event {
    Event { at: planned + from_now(s.late, arrival), cell: cell(s.row, planned - s.since, arrival) as u32 }
}

pub fn unseen(class: u8, start: i32) -> Seen {
    Seen { row: (class as usize * STATES) as u16, late: 0, since: start }
}

pub fn seen(class: u8, late: i32, planned: i32) -> Seen {
    Seen { row: (class as usize * STATES + 1 + bucket(&LATE, late)) as u16, late, since: planned }
}

/// `by` seconds after it was foreseen, the event planned for `planned` hasn't happened; `late` as if it did right now.
pub fn overdue(class: u8, late: i32, by: i32, planned: i32) -> Seen {
    Seen { row: (class as usize * STATES + 2 + LATE.len() + bucket(&OVERDUE, by)) as u16, late, since: planned }
}

/// Overdue by less counts as on its way.
pub const PATIENCE: i32 = 60;

/// What was last known at `t`: the last arrival, or departure before `t` (one that leaves right now can still be caught).
pub fn state(w: &World, trip: u32, t: i32) -> Option<Seen> {
    let calls = w.calls_of(trip);
    let class = w.trips[trip as usize].class;
    if w.trips[trip as usize].cut {
        // calls that didn't happen are in between
        let c = calls.iter().rev().find(|c| c.real_arr <= t || c.real_dep < t)?;
        return if c.real_dep < t {
            Some(seen(class, c.real_dep - c.dep, c.dep))
        } else if std::ptr::eq(c, &calls[0]) {
            None
        } else {
            Some(seen(class, c.real_arr - c.arr, c.arr))
        };
    }
    let n = calls.partition_point(|c| c.real_dep < t);
    if let Some(c) = calls.get(n).filter(|c| c.real_arr <= t && n > 0) {
        return Some(seen(class, c.real_arr - c.arr, c.arr));
    }
    let c = calls[..n].last()?;
    Some(seen(class, c.real_dep - c.dep, c.dep))
}

/// Minutes from a cancelled run of a line to a later one.
const AFTER: [i32; 5] = [20, 40, 70, 130, 250];
const AFTERS: usize = AFTER.len() + 1;

pub struct Learner {
    counts: Vec<u32>,
    /// after a cancelled run: how many of the later ones ran, and how many didn't
    again: [[u32; 2]; CLASSES * AFTERS],
    /// from one stop to the next: how many went, and how many were cancelled
    hops: [[u32; 2]; CLASSES],
    /// [`Learner::counts`] of what hasn't started, and [`Learner::hops`], by how another vehicle at the same stop did within
    /// the hour before (`TROUBLE`)
    after: Vec<u32>,
    after_hops: [[u32; 2]; TROUBLES * CLASSES],
    /// the same where the last 1, 2, … `ROW` or more of its class to the same next stop didn't run
    after_same: [[u32; 2]; ROW * CLASSES],
}

/// What somebody at a stop has gone through: the last vehicle came up to so many seconds late, or later. Then the same again for somebody
/// who on the way before had one that was later than the first limit, and for one that didn't run. Before these two: one didn't run here.
const TROUBLE: [i32; 1] = [599];
const RIDES: usize = TROUBLE.len() + 1;
const TROUBLES: usize = 3 * RIDES + 1;
/// How many other vehicles are looked at for each one.
const OTHERS: usize = 3;
/// The last one counts for so many seconds.
const SAME: i32 = 7200;
const ROW: usize = 4;

impl Default for Learner {
    fn default() -> Self {
        Learner { counts: vec![0; CELLS * BINS], again: [[0; 2]; CLASSES * AFTERS], hops: [[0; 2]; CLASSES], after: vec![0; TROUBLES * CLASSES * AHEADS * 2 * BINS], after_hops: [[0; 2]; TROUBLES * CLASSES], after_same: [[0; 2]; ROW * CLASSES] }
    }
}

/// One of `n`, the same each time.
fn roll_among(n: u32, seed: u32) -> u32 {
    (seed.wrapping_mul(2_654_435_761) >> 7) % n
}

fn cell(row: u16, ahead: i32, arrival: bool) -> usize {
    (row as usize * AHEADS + bucket(&AHEAD, ahead)) * 2 + usize::from(arrival)
}

fn bin(diff: i32) -> usize {
    ((diff - LOW).div_euclid(STEP) + 1).clamp(0, BINS as i32 - 1) as usize
}

impl Learner {
    pub fn day(&mut self, w: &World) {
        for hop in &w.hops {
            for (i, c) in hop.iter().enumerate() {
                let class = w.trips[w.trip_of[*c as usize] as usize].class as usize;
                // (what is closed all day is known: nothing to learn for the others)
                if w.known(*c) {
                    continue;
                }
                self.hops[class][usize::from(!w.went(*c))] += 1;
                if w.went(*c) {
                    continue;
                }
                for d in hop[i + 1..].iter().filter(|d| !w.known(**d)) {
                    let lag = (w.calls[*d as usize].dep - w.calls[*c as usize].dep) / 60;
                    if lag > 480 {
                        break;
                    }
                    self.again[class * AFTERS + bucket(&AFTER, lag)][usize::from(!w.went(*d))] += 1;
                }
            }
        }
        self.trouble(w);
        let mut dice = 1u32;
        for (id, trip) in w.trips.iter().enumerate() {
            let calls = w.calls_of(id as u32);
            if calls[0].dep >= crate::world::DAY || trip.extra {
                continue;
            }
            if trip.cut {
                continue;
            }
            // every later event, as seen from before the start and from a third of the calls
            let mut from = |s: Seen, k: usize, departed: bool| {
                for (i, c) in calls.iter().enumerate().skip(k) {
                    if i > k {
                        self.counts[cell(s.row, c.arr - s.since, true) * BINS + bin(c.real_arr - c.arr - s.late)] += 1;
                    }
                    if (i > k || !departed) && i + 1 < calls.len() {
                        self.counts[cell(s.row, c.dep - s.since, false) * BINS + bin(c.real_dep - c.dep - from_now(s.late, false))] += 1;
                    }
                }
            };
            from(unseen(trip.class, calls[0].dep), 0, false);
            for wait in [90, 240, 500, 900, 1600, 2700] {
                if calls[0].real_dep - calls[0].dep > wait {
                    from(overdue(trip.class, wait, wait, calls[0].dep), 0, false);
                }
            }
            for (k, c) in calls.iter().enumerate().take(calls.len() - 1) {
                dice = dice.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                // waiting for it at the next stop
                let gain = calls[k + 1].real_arr - calls[k + 1].arr - (c.real_dep - c.dep);
                let wait = [90, 240, 500, 900, 1600, 2700][(dice >> 8) as usize % 6];
                if gain > wait {
                    let next = calls[k + 1];
                    from(overdue(trip.class, c.real_dep - c.dep + wait, wait, next.arr), k, true);
                }
                match dice >> 29 {
                    0 if k > 0 => from(seen(trip.class, c.real_arr - c.arr, c.arr), k, false),
                    1 | 2 => from(seen(trip.class, c.real_dep - c.dep, c.dep), k, true),
                    _ => {}
                }
            }
        }
    }

    /// Delays and cancellations come together: what a vehicle does, by what somebody may have gone through who changes to it.
    fn trouble(&mut self, w: &World) {
        let mut here: Vec<Vec<u32>> = vec![Vec::new(); w.names.len()];
        for (c, call) in w.calls.iter().enumerate() {
            here[call.stop as usize].push(c as u32);
        }
        // when one is there with it; by the timetable, if it doesn't come
        let comes = |c: u32| {
            let call = &w.calls[c as usize];
            if call.real_arr < NEVER { call.real_arr } else { call.arr }
        };
        for calls in &mut here {
            calls.sort_unstable_by_key(|c| comes(*c));
        }
        let trip = |c: u32| w.trip_of[c as usize];
        let end = |c: u32| w.trips[trip(c) as usize].first + w.trips[trip(c) as usize].calls;
        let gone = |c: u32| if c + 1 < end(c) { !w.went(c) } else { w.calls[c as usize].real_arr >= NEVER };
        let mut dice = 1u32;
        let mut roll = |n: usize| {
            dice = dice.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (dice >> 8) as usize % n
        };
        // some other vehicle that came within the hour before this one leaves
        let mut other = |c: u32| {
            let (calls, dep) = (&here[w.calls[c as usize].stop as usize], w.calls[c as usize].dep);
            let from = calls.partition_point(|o| comes(*o) < dep - 3600);
            let to = calls.partition_point(|o| comes(*o) < dep);
            let o = (from < to).then(|| calls[from + roll(to - from)])?;
            (trip(o) != trip(c) && !w.trips[trip(o) as usize].extra && !w.known(o)).then_some(o)
        };
        let late = |c: u32| bucket(&TROUBLE, comes(c) - w.calls[c as usize].arr);
        for calls in &here {
            let mut same = std::collections::HashMap::new();
            let mut calls = calls.clone();
            calls.sort_unstable_by_key(|c| w.calls[*c as usize].dep);
            for c in calls {
                let call = &w.calls[c as usize];
                let t = &w.trips[trip(c) as usize];
                if c + 1 >= end(c) || t.extra || w.known(c) || w.calls[t.first as usize].dep >= crate::world::DAY {
                    continue;
                }
                let gone_too = usize::from(!w.went(c));
                // (how many in a row didn't run, and when the last one should have left)
                let last: &mut (usize, i32) = same.entry((t.class, w.calls[c as usize + 1].stop)).or_default();
                if call.dep - last.1 > SAME {
                    last.0 = 0;
                }
                if last.0 > 0 {
                    self.after_same[(last.0.min(ROW) - 1) * CLASSES + t.class as usize][gone_too] += 1;
                }
                *last = (if gone_too == 0 { 0 } else { last.0 + 1 }, call.dep);
                for _ in 0..OTHERS {
                    let Some(o) = other(c) else { continue };
                    let state = if gone(o) {
                        RIDES
                    } else {
                        // somebody came with it, from one of its stops before, and had something else in mind there
                        let first = w.trips[trip(o) as usize].first;
                        if o == first || w.calls[o as usize].real_arr >= NEVER {
                            continue;
                        }
                        let on = first + roll_among(o - first, c);
                        let before = if gone(on) { None } else { other(on) };
                        match before {
                            Some(b) if gone(b) => 1 + 2 * RIDES + late(o),
                            Some(b) if late(b) > 0 => 1 + RIDES + late(o),
                            _ => late(o),
                        }
                    };
                    self.after_hops[state * CLASSES + t.class as usize][gone_too] += 1;
                    if t.cut {
                        continue;
                    }
                    let start = w.calls[t.first as usize].dep;
                    let mut count = |ahead: i32, arrival: bool, diff: i32| {
                        let cell = ((state * CLASSES + t.class as usize) * AHEADS + bucket(&AHEAD, ahead)) * 2 + usize::from(arrival);
                        self.after[cell * BINS + bin(diff)] += 1;
                    };
                    count(call.dep - start, false, call.real_dep - call.dep);
                    for x in &w.calls[c as usize + 1..end(c) as usize] {
                        count(x.arr - start, true, x.real_arr - x.arr);
                    }
                }
            }
        }
    }

    pub fn merge(&mut self, other: &Learner) {
        self.counts.iter_mut().zip(&other.counts).for_each(|(a, b)| *a += b);
        self.after.iter_mut().zip(&other.after).for_each(|(a, b)| *a += b);
        for (a, b) in self.hops.iter_mut().chain(&mut self.again).chain(&mut self.after_hops).chain(&mut self.after_same).zip(other.hops.iter().chain(&other.again).chain(&other.after_hops).chain(&other.after_same)) {
            a[0] += b[0];
            a[1] += b[1];
        }
    }

    pub fn save(&self, path: &str) {
        let mut f = std::io::BufWriter::new(std::fs::File::create(path).expect("model file"));
        for t in self.hops.iter().chain(&self.again) {
            writeln!(f, "{} {}", t[0], t[1]).expect("write");
        }
        for (i, c) in self.counts.iter().enumerate().filter(|(_, c)| **c > 0) {
            writeln!(f, "{i} {c}").expect("write");
        }
        // (a file of its own: the travellers here don't use it, delay_curves.py does)
        let mut f = std::io::BufWriter::new(std::fs::File::create(format!("{path}.trouble")).expect("trouble file"));
        for t in self.after_hops.iter().chain(&self.after_same) {
            writeln!(f, "{} {}", t[0], t[1]).expect("write");
        }
        for (i, c) in self.after.iter().enumerate().filter(|(_, c)| **c > 0) {
            writeln!(f, "{i} {c}").expect("write");
        }
    }

    pub fn load(path: &str) -> Learner {
        let mut l = Learner::default();
        for (n, line) in std::fs::read_to_string(path).expect("model file").lines().enumerate() {
            let (a, b) = line.split_once(' ').expect("two numbers");
            if n < CLASSES + CLASSES * AFTERS {
                let pair = [a.parse().expect("number"), b.parse().expect("number")];
                if n < CLASSES { l.hops[n] = pair } else { l.again[n - CLASSES] = pair }
            } else {
                l.counts[a.parse::<usize>().expect("number")] = b.parse().expect("number");
            }
        }
        l
    }
}

/// How arrivals and departures are foreseen.
pub enum Model {
    /// One time for everything: as late as now, or as such vehicles usually are then (`usual`, per curve). A change needs
    /// `buffer` seconds more than it takes, and each second of time to spare that is missing to ten minutes counts as `tight`.
    /// `wary`: counts on no vehicle of a line whose last run was cancelled, where such lines mostly stay away.
    Point { buffer: i32, tight: f32, usual: Vec<i32>, wary: Option<[f32; CLASSES * AFTERS]> },
    /// `tail`: the chance of at least so much more delay than now, per bin. `atoms`: likely values of it.
    Curves { tail: Vec<f32>, atoms: Vec<[i32; ATOMS]>, runs: [f32; CLASSES], again: [f32; CLASSES * AFTERS] },
}

pub const WEIGHTS: [f32; ATOMS] = {
    let mut w = [0.0; ATOMS];
    let mut i = 0;
    while i < ATOMS {
        w[i] = CUTS[i + 1] - CUTS[i];
        i += 1;
    }
    w
};

impl Model {
    pub fn learned(l: &Learner) -> Model {
        let mut tail = vec![0.0; CELLS * BINS];
        let mut atoms = vec![[0; ATOMS]; CELLS];
        // a thin cell leans on the same state of all classes together
        let mut all = vec![0.0f64; STATES * AHEADS * 2 * BINS];
        let per_class = STATES * AHEADS * 2 * BINS;
        for (i, c) in l.counts.iter().enumerate() {
            all[i % per_class] += f64::from(*c);
        }
        for c in 0..CELLS {
            let general = &all[(c * BINS) % per_class..][..BINS];
            let sum = general.iter().sum::<f64>();
            let own = &l.counts[c * BINS..][..BINS];
            let mut p: Vec<f64> = own.iter().zip(general).map(|(o, g)| f64::from(*o) + if sum > 0.0 { 100.0 * g / sum } else { 0.0 }).collect();
            if p.iter().sum::<f64>() == 0.0 {
                p[bin(0)] = 1.0;
            }
            Self::fill(&p, &mut tail[c * BINS..][..BINS], &mut atoms[c]);
        }
        let runs = l.hops.map(|[ran, gone]| if ran + gone == 0 { 1.0 } else { ran as f32 / (ran + gone) as f32 });
        // (a little of "it runs" where there is little to learn from)
        let again = l.again.map(|[ran, not]| (ran as f32 + 5.0) / ((ran + not) as f32 + 5.0));
        Model::Curves { tail, atoms, runs, again }
    }

    /// The middle of each curve, as one forecast.
    pub fn usual(l: &Learner, buffer: i32, tight: f32, wary: bool) -> Model {
        let Model::Curves { tail, again, .. } = Model::learned(l) else { unreachable!() };
        let usual = tail.chunks(BINS).map(|t| LOW + (t.partition_point(|p| *p > 0.5) as i32 - 1) * STEP - STEP / 2).collect();
        Model::Point { buffer, tight, usual, wary: wary.then_some(again) }
    }

    /// [`Model::guessed`], for a country without a delay ever measured, with what cancelled lines do elsewhere.
    pub fn borrowed(l: &Learner) -> Model {
        let (Model::Curves { runs, again, .. }, Model::Curves { tail, atoms, .. }) = (Model::learned(l), Model::guessed()) else { unreachable!() };
        Model::Curves { tail, atoms, runs, again }
    }

    /// The transit service's `lateChance` (#800): the arriving train is more than x minutes late with a chance of
    /// some · e^(-x / fade), the next one leaves as foreseen.
    pub fn guessed() -> Model {
        let mut tail = vec![0.0; CELLS * BINS];
        let mut atoms = vec![[0; ATOMS]; CELLS];
        for c in 0..CELLS {
            let (some, fade) = match c / (STATES * AHEADS * 2) {
                0 => (0.65, 12.0),
                1..=3 => (0.35, 5.0),
                _ => (0.3, 4.0),
            };
            let mut p = vec![0.0; BINS];
            if c % 2 == 0 {
                p[bin(0)] = 1.0;
            } else {
                p[bin(0)] = 1.0 - some;
                let more = |s: i32| some * (-f64::from(s) / 60.0 / fade).exp();
                for (b, p) in p.iter_mut().enumerate().skip(bin(0)) {
                    let from = (b as i32 - bin(0) as i32) * STEP;
                    *p += if b == BINS - 1 { more(from) } else { more(from) - more(from + STEP) };
                }
            }
            Self::fill(&p, &mut tail[c * BINS..][..BINS], &mut atoms[c]);
        }
        Model::Curves { tail, atoms, runs: [1.0; CLASSES], again: [1.0; CLASSES * AFTERS] }
    }

    fn fill(p: &[f64], tail: &mut [f32], atoms: &mut [i32; ATOMS]) {
        let sum: f64 = p.iter().sum();
        let mut left = 1.0;
        for (t, p) in tail.iter_mut().zip(p) {
            *t = left as f32;
            left -= p / sum;
        }
        for (a, cut) in atoms.iter_mut().zip(CUTS.windows(2)) {
            let want = 1.0 - (cut[0] + cut[1]) / 2.0;
            let b = tail.partition_point(|t| *t > want).max(1) - 1;
            // inside the bin in proportion
            let (hi, lo) = (tail[b], tail.get(b + 1).copied().unwrap_or(0.0));
            let part = if hi > lo { (hi - want) / (hi - lo) } else { 0.5 };
            *a = LOW + ((b as f32 - 1.0 + part.clamp(0.0, 1.0)) * STEP as f32) as i32;
        }
    }

    /// The chance that the event happens at `y` or later; it hasn't by `now`.
    #[inline]
    pub fn later(&self, e: Event, y: i32, now: i32) -> f32 {
        if y <= now {
            return 1.0;
        }
        match self {
            Model::Point { usual, .. } => f32::from((e.at + usual.get(e.cell as usize).unwrap_or(&0)).max(now) >= y),
            Model::Curves { tail, .. } => {
                let row = &tail[e.cell as usize * BINS..][..BINS];
                let at = |y: i32| {
                    let x = (y - e.at - LOW) as f32 / STEP as f32 + 1.0;
                    if x <= 0.0 {
                        return 1.0;
                    }
                    let b = x as usize;
                    if b + 1 >= BINS { row[BINS - 1] * 0.5 } else { row[b] + (row[b + 1] - row[b]) * (x - b as f32) }
                };
                if e.at + LOW - STEP > now {
                    return at(y);
                }
                let (p, all) = (at(y), at(now));
                if all < 0.01 { (-(y - now) as f32 / 900.0).exp() } else { (p / all).min(1.0) }
            }
        }
    }

    /// The one time it is foreseen for.
    #[inline]
    pub fn one(&self, e: Event) -> i32 {
        match self {
            Model::Point { usual, .. } => e.at + usual.get(e.cell as usize).unwrap_or(&0),
            Model::Curves { .. } => e.at,
        }
    }

    /// Likely times of an arrival, ascending.
    #[inline]
    pub fn atoms(&self, e: Event, now: i32) -> ([i32; ATOMS], usize) {
        match self {
            Model::Point { usual, .. } => {
                let mut a = [0; ATOMS];
                a[0] = (e.at + usual.get(e.cell as usize).unwrap_or(&0)).max(now);
                (a, 1)
            }
            Model::Curves { atoms, .. } => (atoms[e.cell as usize].map(|d| (e.at + d).max(now)), ATOMS),
        }
    }

    /// The chance that a trip runs that nobody has said anything about yet; `after`: seconds since the last known run of the line
    /// here was cancelled.
    pub fn runs(&self, class: u8, after: Option<i32>) -> f32 {
        match (self, after) {
            (Model::Point { wary: Some(again), .. }, Some(s)) if again[class as usize * AFTERS + bucket(&AFTER, s / 60)] < 0.5 => 0.0,
            (Model::Point { .. }, _) => 1.0,
            (Model::Curves { runs, .. }, None) => runs[class as usize],
            (Model::Curves { again, .. }, Some(s)) => again[class as usize * AFTERS + bucket(&AFTER, s / 60)],
        }
    }

    pub fn buffer(&self) -> i32 {
        if let Model::Point { buffer, .. } = self { *buffer } else { 0 }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_guess_is_the_one_of_the_service() {
        let m = Model::guessed();
        let s = unseen(0, 0);
        for minutes in [1, 5, 10, 20] {
            let p = m.later(event(s, 36_000, true), 36_000 + minutes * 60, 0);
            let want = 0.65 * (-minutes as f32 / 12.0).exp();
            assert!((p - want).abs() < 0.02, "{minutes}: {p} {want}");
        }
        assert_eq!(m.later(event(s, 36_000, false), 36_000, 0), 1.0);
        assert!(m.later(event(s, 36_000, false), 36_060, 0) < 0.01);
    }

    #[test]
    fn atoms_have_the_mean_of_the_curve() {
        let m = Model::guessed();
        let (a, n) = m.atoms(event(unseen(1, 0), 10_000, true), 0);
        let mean: f32 = a[..n].iter().zip(WEIGHTS).map(|(a, w)| (*a - 10_000) as f32 * w).sum();
        // 0.35 * 5 minutes, and half a bin for what is on time
        assert!((mean - 105.0).abs() < 25.0, "{mean}");
    }
}
