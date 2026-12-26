//! What to do next, from what is known at one moment. Forward once: where one can be, and when at the earliest. Then back from the
//! destination: the expected arrival with every vehicle one could sit in, where a missed change counts with its chance and with
//! what is left then (Dibbelt, Strasser, Wagner: Delay-Robust Journeys in Timetable Networks with Minimum Expected Arrival Time).

use crate::model::{Event, Model, PATIENCE, Seen, WEIGHTS, event, overdue, state, unseen};
use crate::world::{DAY, NEVER, Trip, World};

const NO: u32 = u32::MAX;
/// A walk to another stop has to win this much.
const WALK: f32 = 60.0;
/// A train that leaves this long before one is there by the forecast is still looked at: it may be late.
const MAYBE: i32 = 900;
/// Connections are looked at until this long after the first possible arrival.
const BEYOND: i32 = 2 * 3600;
/// In the evening that isn't enough: who misses the last train waits for the first one in the morning, and has to know it beforehand.
fn until(best: i32) -> i32 {
    let late = best.saturating_add(BEYOND);
    if best < NEVER && (81_000..DAY + 28_800).contains(&late) { DAY + 28_800 } else { late }
}
/// Nothing found within that: counts as so much later than the end of the search.
const LOST: f32 = 3600.0;
/// Getting on once more has to win a minute.
const BOARD: f32 = 60.0;
/// Who plans with one forecast only sees no risk, but isn't foolish: of two ways that arrive at the same time the one with more
/// time to change is better, up to this many seconds (`tight`).
const ROOMY: i32 = 600;

/// The arrival's distribution: bins of two minutes from ten minutes before the first possible arrival.
pub const SPAN: usize = 128;
const WIDE: i32 = 120;

/// One vehicle to take at a stop, or after a walk from it.
#[derive(Clone, Copy, Debug)]
pub struct Take {
    /// who arrives here by then can catch it, as foreseen
    pub leave: i32,
    pub walk: i32,
    pub call: u32,
    /// expected arrival at the destination
    pub value: f32,
    /// the same for who waits for it, and takes what comes after it if it doesn't run
    rest: f32,
    dist: u32,
    /// when the vehicle leaves, as foreseen (one forecast only)
    leaves: i32,
    departs: Event,
    runs: f32,
}

#[derive(Clone, Copy)]
struct Hop {
    dep: i32,
    call: u32,
    trip: u32,
    stop: u32,
}

/// Where the traveller is.
#[derive(Clone, Copy, Debug)]
pub struct Here {
    pub now: i32,
    pub stop: u32,
    /// from when a vehicle at this same stop can be caught
    pub ready: i32,
    /// aboard this trip, which stands at this call
    pub aboard: Option<u32>,
}

pub struct Scan<'a> {
    pub w: &'a World,
    info: Vec<Seen>,
    moved: Vec<bool>,
    /// of each call, when nothing is known of the trip yet: arrival, departure
    fresh: Vec<[Event; 2]>,
    touched: Vec<u32>,
    /// per hop: when its last known run should have left, if that one was cancelled
    trouble: Vec<i32>,
    troubled: Vec<u32>,
    /// the chance that the trip makes the hop looked at last
    onward: Vec<f32>,
    ends: Vec<i32>,
    ready: [Vec<i32>; 2],
    /// when the first vehicle gets to a stop: from there one may walk on, unlike somebody who came on foot
    came: [Vec<i32>; 2],
    boarded: [Vec<u32>; 2],
    parent: Vec<(u32, u32)>,
    value: Vec<f32>,
    trip_dist: Vec<u32>,
    takes: Vec<Vec<Take>>,
    used: Vec<u32>,
    /// the timetable by departure, with all that is needed to pass over a connection side by side
    main: Vec<Hop>,
    side: Vec<(i32, u32)>,
    line: Vec<(i32, u32)>,
    end_walk: Vec<i32>,
    /// the same of the last plan
    near: Vec<i32>,
    dists: Vec<[f32; SPAN]>,
    base: i32,
    lost: f32,
    /// value of staying on the traveller's own trip when it leaves a call, and whether to get off there
    pub stay: Vec<f32>,
    pub off: Vec<bool>,
    /// per call: whoever sits in the trip gets off there, by the last plan
    exit: Vec<bool>,
    /// `narrowed`: only the trips of `net` are looked at
    narrowed: bool,
    only: Vec<bool>,
    net: Vec<u32>,
    /// the news of this time, for a search that starts later
    known: Option<i32>,
    /// so many seconds may be missing at a change (or have to be left)
    short: i32,
    /// who gets on a vehicle that has left by the timetable counts on it being that late from there on
    lag: Vec<i32>,
    /// whether `narrow` also searches as if a change could be too short
    pub late_too: bool,
    /// whether `narrow` also searches from each change as of a quarter of an hour before one gets there: names the trains that are late by then
    pub early: bool,
    pub best: i32,
    best_way: (u32, u32),
    pub scans: u64,
    pub looked: u64,
}

impl<'a> Scan<'a> {
    pub fn new(w: &'a World) -> Scan<'a> {
        let (stops, trips) = (w.keys.len(), w.trips.len());
        Scan {
            w,
            info: w.trips.iter().map(|t| unseen(t.class, w.calls[t.first as usize].dep)).collect(),
            moved: vec![false; trips],
            fresh: w
                .calls
                .iter()
                .zip(&w.trip_of)
                .map(|(c, t)| {
                    let trip = &w.trips[*t as usize];
                    let s = unseen(trip.class, w.calls[trip.first as usize].dep);
                    [event(s, c.arr, true), event(s, c.dep, false)]
                })
                .collect(),
            touched: Vec::new(),
            trouble: vec![0; w.hops.len()],
            troubled: Vec::new(),
            onward: vec![1.0; trips],
            // (a trip that is over can't be boarded: skipping it tells nobody anything)
            ends: w.starts.iter().map(|t| w.calls_of(*t).iter().map(|c| if c.real_arr < NEVER { c.real_arr.max(c.arr) } else { c.arr }).max().unwrap_or(0)).collect(),
            ready: [vec![NEVER; stops], vec![NEVER; stops]],
            came: [vec![NEVER; stops], vec![NEVER; stops]],
            boarded: [vec![NO; trips], vec![NO; trips]],
            parent: vec![(NO, NO); stops],
            value: vec![f32::MAX; trips],
            trip_dist: vec![NO; trips],
            takes: vec![Vec::new(); stops],
            used: Vec::new(),
            main: w.order.iter().map(|c| Hop { dep: w.calls[*c as usize].dep, call: *c, trip: w.trip_of[*c as usize], stop: w.calls[*c as usize].stop }).collect(),
            side: Vec::new(),
            line: Vec::new(),
            end_walk: vec![NEVER; stops],
            near: Vec::new(),
            dists: Vec::new(),
            base: 0,
            lost: 0.0,
            stay: Vec::new(),
            off: Vec::new(),
            exit: vec![false; w.calls.len()],
            narrowed: false,
            only: vec![false; trips],
            net: Vec::new(),
            known: None,
            short: 0,
            lag: vec![0; trips],
            late_too: true,
            early: false,
            best: NEVER,
            best_way: (NO, NO),
            scans: 0,
            looked: 0,
        }
    }

    fn clear(&mut self) {
        for (_, c) in self.line.drain(..) {
            let t = self.w.trip_of[c as usize] as usize;
            self.value[t] = f32::MAX;
            self.onward[t] = 1.0;
            self.trip_dist[t] = NO;
            self.exit[c as usize + 1] = false;
        }
        self.boarded.iter_mut().for_each(|b| b.fill(NO));
        self.ready.iter_mut().chain(&mut self.came).for_each(|r| r.fill(NEVER));
        self.parent.fill((NO, NO));
        for s in self.used.drain(..) {
            self.takes[s as usize].clear();
        }
        for t in self.touched.drain(..) {
            let trip = &self.w.trips[t as usize];
            self.info[t as usize] = unseen(trip.class, self.w.calls[trip.first as usize].dep);
            self.moved[t as usize] = false;
        }
        for h in self.troubled.drain(..) {
            self.trouble[h as usize] = 0;
        }
        self.side.clear();
        self.dists.clear();
        self.best = NEVER;
        self.best_way = (NO, NO);
    }

    /// Lays what is known at `now` over the timetable. Trips on their way, or late to start, come from a list of their own.
    fn news(&mut self, now: i32) {
        let w = self.w;
        let start = |t: &u32| w.calls[w.trips[*t as usize].first as usize].dep;
        for i in w.starts.partition_point(|t| start(t) < now - 36_000)..w.starts.partition_point(|t| start(t) < now + 60) {
            let t = w.starts[i];
            if self.ends[i] < now {
                // over; or nobody has seen it for as long as it takes
                self.moved[t as usize] = true;
                self.touched.push(t);
                continue;
            }
            let trip = &w.trips[t as usize];
            self.moved[t as usize] = true;
            self.touched.push(t);
            if let Some(s) = state(w, t, now) {
                self.info[t as usize] = s;
            }
            // the next thing it should have done, and hasn't
            let known = self.info[t as usize].late;
            let next = w.calls_of(t).iter()
                // (an arrival right now has happened, a departure right now can still be caught)
                .flat_map(|c| [(c.arr, c.real_arr - 1), (c.dep, c.real_dep)])
                .find(|(_, real)| *real >= now && *real < NEVER - 1);
            if let Some((planned, _)) = next.filter(|(planned, _)| now - planned - known > PATIENCE) {
                self.info[t as usize] = overdue(trip.class, now - planned, now - planned - known, planned);
            }
            let late = self.info[t as usize].late;
            for c in trip.first..trip.first + trip.calls - 1 {
                let call = &w.calls[c as usize];
                let gone = if call.real_dep < NEVER { call.real_dep < now } else { call.dep + late.max(0) < now };
                if !gone {
                    self.side.push(((call.dep + late.max(0)).max(now), c));
                }
            }
        }
        self.side.sort_unstable();
        // where the last run anybody knows about was cancelled
        let told = |t: &u32| w.trips[*t as usize].told;
        for t in &w.cuts[w.cuts.partition_point(|t| told(t) < now - 28_800)..w.cuts.partition_point(|t| told(t) <= now)] {
            let trip = &w.trips[*t as usize];
            for c in (trip.first..trip.first + trip.calls - 1).filter(|c| !w.went(*c)) {
                let h = w.hop[c as usize];
                if h == NO || self.trouble[h as usize] != 0 {
                    continue;
                }
                let hop = &w.hops[h as usize];
                let last = hop[..hop.partition_point(|c| w.calls[*c as usize].dep < now + 7200)].iter().rev().find(|c| {
                    let trip = &w.trips[w.trip_of[**c as usize] as usize];
                    if w.went(**c) { w.calls[**c as usize].real_dep < now } else { trip.told <= now }
                });
                self.trouble[h as usize] = last.map_or(-1, |c| if w.went(*c) { -1 } else { w.calls[*c as usize].dep.max(1) });
                self.troubled.push(h);
            }
        }
    }

    /// The chance that this trip goes from this call to the next, and whether its line is in trouble here. Once the departure is near
    /// all is known. (Not to be told apart from here: a trip that will be cut short later, and one that won't.)
    fn goes(&self, model: &Model, c: u32, trip: &Trip, now: i32) -> (f32, bool) {
        if (trip.cut && trip.told <= now) || trip.extra || self.w.calls[c as usize].dep - self.w.notice <= now {
            return (1.0, false);
        }
        let cancelled = self.trouble.get(self.w.hop[c as usize] as usize).copied().unwrap_or(0);
        let after = self.w.calls[c as usize].dep - cancelled;
        if cancelled > 0 && after > 0 { (model.runs(trip.class, Some(after)), true) } else if trip.sure <= now { (1.0, false) } else { (model.runs(trip.class, None), false) }
    }

    #[cfg(test)]
    pub fn best(&self) -> i32 {
        self.best
    }

    #[cfg(test)]
    pub fn until(&self) -> i32 {
        until(self.best)
    }

    /// What not getting there counts as.
    #[cfg(test)]
    pub fn lost(&self) -> f32 {
        self.lost
    }

    /// Fills `takes` for `model`, for somebody who is `here` and wants to `dest`. With `spread` the whole distribution, not only
    /// the expected arrival. With `forward` only the first possible arrival and its way.
    pub fn plan(&mut self, here: Here, dest: u32, model: &Model, spread: bool, forward: bool) {
        self.clear();
        self.scans += 1;
        let (w, now) = (self.w, here.now);
        let known = self.known.unwrap_or(now);
        self.news(known);
        self.end_walk[dest as usize] = 0;
        w.walks[dest as usize].iter().for_each(|(s, t)| self.end_walk[*s as usize] = *t);
        for k in 0..2 {
            self.ready[k][here.stop as usize] = here.ready;
            for (s, t) in &w.walks[here.stop as usize] {
                self.ready[k][*s as usize] = now + t;
            }
            if let Some(c) = here.aboard {
                self.boarded[k][w.trip_of[c as usize] as usize] = c;
            }
        }
        if self.end_walk[here.stop as usize] < NEVER {
            self.best = now + self.end_walk[here.stop as usize];
        }
        let maybe = if forward { 0 } else { MAYBE };
        let until = |best: i32| if forward { best } else { until(best) };
        let side = std::mem::take(&mut self.side);
        let mut side_at = 0;
        let main = std::mem::take(&mut self.main);
        let mut at = main.partition_point(|h| h.dep < now);
        loop {
            // most connections leave from where one can't be yet
            while let Some(h) = main.get(at) {
                let (t, s) = (h.trip as usize, h.stop as usize);
                if self.boarded[1][t] == NO && self.ready[1][s] > h.dep + maybe.max(self.short) && h.dep <= until(self.best) && side.get(side_at).is_none_or(|x| x.0 > h.dep) {
                    at += 1;
                } else {
                    break;
                }
            }
            let planned = main.get(at).map_or(NEVER, |h| h.dep);
            let (dep, c) = match side.get(side_at) {
                Some(s) if s.0 <= planned => {
                    side_at += 1;
                    *s
                }
                _ => {
                    let Some(h) = main.get(at) else { break };
                    at += 1;
                    if self.moved[h.trip as usize] {
                        continue;
                    }
                    (planned, h.call)
                }
            };
            if dep > until(self.best) {
                break;
            }
            self.forward(model, dep, c, known, maybe);
        }
        self.side = side;
        self.main = main;
        self.looked += self.line.len() as u64;
        if !forward {
            self.backward(here, model, spread);
        }
        self.near.clone_from(&self.end_walk);
        self.end_walk[dest as usize] = NEVER;
        w.walks[dest as usize].iter().for_each(|(s, _)| self.end_walk[*s as usize] = NEVER);
    }

    fn forward(&mut self, model: &Model, dep: i32, c: u32, now: i32, maybe: i32) {
        let w = self.w;
        let t = w.trip_of[c as usize];
        let trip = &w.trips[t as usize];
        let told = trip.told <= now;
        if (trip.extra && !told) || (self.narrowed && !self.only[t as usize]) {
            return;
        }
        if matches!(model, Model::Point { wary: Some(_), .. }) && self.goes(model, c, trip, now).0 == 0.0 {
            // counted as cancelled, for who is aboard too
            self.boarded.iter_mut().for_each(|b| b[t as usize] = NO);
            self.line.push((dep, c));
            return;
        }
        let known = trip.cut && told;
        let (call, to) = (&w.calls[c as usize], &w.calls[c as usize + 1]);
        // (one that came early to a stop where it waits leaves on time: it isn't early at the next one)
        let arr = (to.arr + self.info[t as usize].late).max(dep);
        let mut on = false;
        for (k, slack) in [(0, self.short), (1, maybe.max(self.short))] {
            let b = &mut self.boarded[k][t as usize];
            if *b == NO {
                if self.ready[k][call.stop as usize] > dep + slack || (known && call.real_dep == NEVER) {
                    continue;
                }
                *b = c;
                if k == 0 && self.short > 0 {
                    self.lag[t as usize] = (self.ready[0][call.stop as usize] - dep).max(0);
                }
            }
            on = true;
            let arr = if k == 0 && self.short > 0 { arr + self.lag[t as usize] } else { arr };
            if known && to.real_arr == NEVER {
                continue;
            }
            let from = *b;
            let came = &mut self.came[k][to.stop as usize];
            let first = arr < *came;
            *came = arr.min(*came);
            let ready = &mut self.ready[k];
            let mut reach = |s: u32, at: i32| {
                if at < ready[s as usize] {
                    ready[s as usize] = at;
                    if k == 0 {
                        self.parent[s as usize] = (from, c + 1);
                    }
                    return true;
                }
                false
            };
            if first {
                reach(to.stop, arr + w.change[to.stop as usize]);
                w.walks[to.stop as usize].iter().for_each(|(s, walk)| {
                    reach(*s, arr + walk);
                });
            }
            let end = self.end_walk[to.stop as usize];
            if k == 0 && end < NEVER && arr + end < self.best {
                self.best = arr + end;
                self.best_way = (from, c + 1);
            }
        }
        if on {
            self.line.push((dep, c));
        }
    }

    /// The rides of the first possible arrival: from call, to call.
    pub fn way(&self, from: u32) -> Vec<(u32, u32)> {
        let mut out = Vec::new();
        let mut at = self.best_way;
        while at.0 != NO && out.len() < 30 {
            out.push(at);
            let stop = self.w.calls[at.0 as usize].stop;
            if stop == from {
                break;
            }
            at = self.parent[stop as usize];
        }
        out.reverse();
        out
    }

    fn backward(&mut self, here: Here, model: &Model, spread: bool) {
        let (w, now) = (self.w, here.now);
        self.lost = until(self.best.min(now + 30 * 3600)) as f32 + LOST;
        self.base = self.best - 600;
        let own = here.aboard.map(|c| w.trip_of[c as usize]);
        if let Some(t) = own {
            self.stay = vec![f32::MAX; w.trips[t as usize].calls as usize];
            self.off = vec![false; w.trips[t as usize].calls as usize];
        }
        let line = std::mem::take(&mut self.line);
        for (dep, c) in line.iter().rev() {
            let t = w.trip_of[*c as usize];
            let trip = &w.trips[t as usize];
            let known = trip.cut && trip.told <= now;
            let (call, to) = (&w.calls[*c as usize], &w.calls[*c as usize + 1]);
            let (s, moved) = (self.info[t as usize], self.moved[t as usize]);
            let mut v = self.value[t as usize];
            // where the trouble begins the vehicle may stop short; within it, it either comes or it doesn't
            let (goes, doubt) = self.goes(model, *c, trip, now);
            if goes == 0.0 {
                // (as if it were cancelled: nobody boards here, and who is aboard has got off before)
                self.value[t as usize] = f32::MAX;
                self.onward[t as usize] = 1.0;
                continue;
            }
            let onward = if doubt { 1.0 } else { self.onward[t as usize] };
            if !(known && to.real_arr == NEVER) {
                let (atoms, n) = model.atoms(if moved { event(s, to.arr, true) } else { self.fresh[*c as usize + 1][0] }, now);
                let weights: &[f32] = if n == 1 { &[1.0] } else { &WEIGHTS };
                let mut off = f32::MAX;
                let end = self.end_walk[to.stop as usize];
                if end < NEVER {
                    off = atoms[..n].iter().zip(weights).map(|(a, w)| (*a + end) as f32 * w).sum();
                }
                let walked = off;
                off = off.min(self.wait(model, to.stop, &atoms[..n], weights, now, if onward < 1.0 { off } else { off.min(v) }));
                let short = onward < 1.0 && v < f32::MAX;
                let on = if short { onward * v + (1.0 - onward) * off.min(self.lost) } else { v };
                if off < on || short {
                    if spread {
                        let mut d = [0.0; SPAN];
                        if end < NEVER && walked <= off {
                            atoms[..n].iter().zip(weights).for_each(|(a, w)| d[self.slot((*a + end) as f32)] += w);
                        } else {
                            self.spread(model, to.stop, &atoms[..n], weights, now, &mut d);
                        }
                        if let Some(stay) = self.dists.get(self.trip_dist[t as usize] as usize).filter(|_| short && on <= off) {
                            d.iter_mut().zip(stay).for_each(|(d, s)| *d = (1.0 - onward) * *d + onward * s);
                        }
                        self.trip_dist[t as usize] = self.dists.len() as u32;
                        self.dists.push(d);
                    }
                    v = off.min(on);
                    self.exit[*c as usize + 1] = off < on;
                    if own == Some(t) && off < on {
                        self.off[(*c + 1 - trip.first) as usize] = true;
                    }
                }
            }
            self.value[t as usize] = v;
            self.onward[t as usize] = if doubt { goes } else { 1.0 };
            if own == Some(t) {
                self.stay[(*c - trip.first) as usize] = v;
            }
            if v < f32::MAX && !(known && call.real_dep == NEVER) {
                let departs = if moved { event(s, call.dep, false) } else { self.fresh[*c as usize][1] };
                let take = Take { leave: *dep - w.change[call.stop as usize], walk: 0, call: *c, value: (v + BOARD).min(self.lost), rest: 0.0, dist: self.trip_dist[t as usize],
                    leaves: model.one(departs),
                    departs,
                    runs: goes,
                };
                let even = if let Model::Point { tight, .. } = model { ROOMY as f32 * tight } else { 0.0 };
                self.offer(call.stop, take, even);
                for (s, walk) in &w.walks[call.stop as usize] {
                    self.offer(*s, Take { leave: dep - walk, walk: *walk, ..take }, even);
                }
            }
        }
        self.line = line;
    }

    /// Kept if it is better than to wait for what leaves later. What leaves later may not run: a train that arrives earlier but
    /// mostly doesn't come is no reason to let the bus go. Of two that arrive at the same time both stay, and [`Scan::target`]
    /// takes the one that leaves first: it costs nothing and leaves time at the next change.
    fn offer(&mut self, stop: u32, take: Take, even: f32) {
        let mut rest = self.lost;
        let list = &mut self.takes[stop as usize];
        if list.is_empty() {
            self.used.push(stop);
        }
        // (of two that leave together the better one is tried first)
        let i = list.iter().rposition(|o| o.leave > take.leave || (o.leave == take.leave && o.value >= take.value)).map_or(0, |i| i + 1);
        if i > 0 {
            rest = list[i - 1].rest;
            if rest + even < take.value {
                return;
            }
        }
        list.insert(i, take);
        let mut kept = i;
        for k in i..list.len() {
            let mut o = list[k];
            if k == i || o.value <= rest + even {
                rest = o.runs * o.value + (1.0 - o.runs) * rest;
                o.rest = rest;
                list[kept] = o;
                kept += 1;
            }
        }
        list.truncate(kept);
    }

    /// The chance to catch `take` for somebody who arrived at `at`.
    fn catch(model: &Model, take: &Take, need: i32, now: i32) -> f32 {
        if take.departs.at + 2700 < need {
            return 0.0;
        }
        model.later(take.departs, need, now) * take.runs
    }

    fn each(&self, model: &Model, stop: u32, atoms: &[i32], weights: &[f32], now: i32, mut f: impl FnMut(f32, &Take)) -> f32 {
        let change = self.w.change[stop as usize] + model.buffer();
        let mut none = 0.0;
        for (a, w) in atoms.iter().zip(weights) {
            let mut left = 1.0;
            for take in self.takes[stop as usize].iter().rev() {
                let need = a + if take.walk == 0 { change } else { take.walk + model.buffer() };
                let p = Self::catch(model, take, need, now);
                if p > 0.0 {
                    f(w * left * p, take);
                    left *= 1.0 - p;
                    if left < 0.005 {
                        // (as if it were caught)
                        f(w * left, take);
                        left = 0.0;
                        break;
                    }
                }
            }
            none += w * left;
        }
        none
    }

    /// Expected arrival of somebody who gets off at `stop` at one of the times `atoms`; MAX if it can't be less than `limit`.
    fn wait(&self, model: &Model, stop: u32, atoms: &[i32], weights: &[f32], now: i32, limit: f32) -> f32 {
        let Some(first) = self.takes[stop as usize].last().filter(|t| t.rest < limit) else { return f32::MAX };
        if let Model::Point { buffer, tight, .. } = model {
            return self.roomiest(stop, atoms[0] + self.w.change[stop as usize], atoms[0], *buffer, *tight, now).map_or(f32::MAX, |(_, v)| v);
        }
        // mostly there is no doubt
        let need = atoms[atoms.len() - 1] + model.buffer() + if first.walk == 0 { self.w.change[stop as usize] } else { first.walk };
        if Self::catch(model, first, need, now) > 0.995 {
            return first.value;
        }
        let mut sum = 0.0;
        let none = self.each(model, stop, atoms, weights, now, |p, t| sum += p * t.value);
        sum + none * self.lost
    }

    /// For one forecast: the best to take, and its value with what a tight change costs. `ready`: at this stop, `here`: to walk.
    fn roomiest(&self, stop: u32, ready: i32, here: i32, buffer: i32, tight: f32, now: i32) -> Option<(Take, f32)> {
        let mut best: Option<(Take, f32)> = None;
        for t in self.takes[stop as usize].iter().rev() {
            if best.is_some_and(|b| t.value > b.1) {
                break;
            }
            let room = t.leaves.max(now) - buffer - if t.walk == 0 { ready } else { here + t.walk };
            let value = t.value + (ROOMY - room).clamp(0, ROOMY) as f32 * tight + if t.walk > 0 { WALK } else { 0.0 };
            if room >= 0 && best.is_none_or(|b| value < b.1) {
                best = Some((*t, value));
            }
        }
        best
    }

    fn slot(&self, at: f32) -> usize {
        (((at as i32 - self.base) / WIDE).max(0) as usize).min(SPAN - 1)
    }

    fn spread(&self, model: &Model, stop: u32, atoms: &[i32], weights: &[f32], now: i32, d: &mut [f32; SPAN]) {
        let none = self.each(model, stop, atoms, weights, now, |p, t| {
            if let Some(from) = self.dists.get(t.dist as usize) {
                d.iter_mut().zip(from).for_each(|(a, b)| *a += p * b);
            }
        });
        d[SPAN - 1] += none;
    }

    /// Expected arrival for somebody standing `here`.
    pub fn waiting(&self, here: Here, model: &Model) -> f32 {
        let at = here.ready - self.w.change[here.stop as usize] - model.buffer();
        self.wait(model, here.stop, &[at], &[1.0], here.now, f32::MAX)
    }

    /// The vehicle to go for: the best one there is a real chance to catch.
    pub fn target(&self, here: Here, model: &Model) -> Option<(Take, f32)> {
        if let Model::Point { tight, .. } = model {
            // (once here, what counts is whether it can be caught: no buffer)
            return self.roomiest(here.stop, here.ready, here.now, 0, *tight, here.now).map(|(t, _)| (t, 1.0));
        }
        self.choose(here, model, here.now, 0.02, &[])
    }

    /// The same by the plan made at `known`, for somebody who is `here` later: what has a chance of `least`, without what is `gone`.
    pub fn choose(&self, here: Here, model: &Model, known: i32, least: f32, gone: &[u32]) -> Option<(Take, f32)> {
        let need = |t: &Take| if t.walk == 0 { here.ready } else { here.now + t.walk };
        let takes = &self.takes[here.stop as usize];
        // the value of what is left when one lets the takes up to each one go (the list is by departure, the last one leaves first)
        let mut rest = Vec::with_capacity(takes.len());
        let mut left = self.lost;
        for t in takes {
            rest.push(left);
            let p = if gone.contains(&t.call) { 0.0 } else { Self::catch(model, t, need(t), known) };
            left = p * t.value + (1.0 - p) * left;
        }
        takes.iter().zip(&rest).rev().find_map(|(t, rest)| {
            let p = if gone.contains(&t.call) { 0.0 } else { Self::catch(model, t, need(t), known) };
            // Waiting for a vehicle here costs nothing. On foot one is gone: what counts is what that stop has to offer by then, this
            // vehicle and all after it. The same bus often passes both stops.
            let go = t.walk == 0 || {
                let stop = self.w.calls[t.call as usize].stop;
                let there = self.wait(model, stop, &[here.now + t.walk - self.w.change[stop as usize]], &[1.0], known, f32::MAX);
                there + WALK < *rest
            };
            (p >= least && go).then_some((*t, p))
        })
    }

    /// From now on only the trips that `most` ordinary searches find: the first arrival, the ones that leave after it, from each change the
    /// way on if it is missed, and so on. Each also as if every change could be a quarter of an hour too short (a train that has left by the
    /// timetable may be late), the first also with 5 minutes more for every change (`late_too`), or
    /// also from each change as of a quarter of an hour before one gets there (`early`). What was found before on this trip stays. 0: all trips again.
    pub fn narrow(&mut self, here: Here, dest: u32, most: usize) {
        self.narrowed = false;
        if most == 0 {
            self.net.drain(..).for_each(|t| self.only[t as usize] = false);
            return;
        }
        let plain = Model::Point { buffer: 0, tight: 0.0, usual: Vec::new(), wary: None };
        let mut found = Vec::new();
        let mut asked = std::collections::HashSet::new();
        let mut todo = std::collections::VecDeque::from([(here, 0, 0), (here, 0, MAYBE), (here, 0, -300)]);
        todo.retain(|(_, _, short)| self.late_too || *short <= 0);
        self.known = Some(here.now);
        for _ in 0..most {
            let Some((at, later, short)) = todo.pop_front() else { break };
            self.short = short;
            self.plan(at, dest, &plain, false, true);
            let way = self.way(at.stop);
            // (somebody who could travel back in time went round in circles here)
            let rides: std::collections::HashSet<u32> = way.iter().map(|(on, _)| self.w.trip_of[*on as usize]).collect();
            assert_eq!(rides.len(), way.len(), "a way takes no vehicle twice");
            for (i, (on, off)) in way.iter().enumerate() {
                found.extend([on, off].map(|c| self.w.trip_of[*c as usize]));
                let leaves = self.w.calls[*on as usize].dep + self.info[self.w.trip_of[*on as usize] as usize].late.max(0);
                // missed: one is where the ride before ended, or still at the start
                let from = if i == 0 { at.stop } else { self.w.calls[way[i - 1].1 as usize].stop };
                let now = leaves + 1;
                if self.early && i > 0 {
                    let off = way[i - 1].1 as usize;
                    let start = (self.w.calls[off].arr + self.info[self.w.trip_of[off] as usize].late - MAYBE).max(here.now);
                    if asked.insert((from, start, 0)) {
                        todo.push_back((Here { now: start, stop: from, ready: start, aboard: None }, 0, 0));
                    }
                }
                if i > 0 || later < 4 {
                    for short in [0, MAYBE] {
                        if (short == 0 || self.late_too) && asked.insert((from, now, short)) {
                            todo.push_back((Here { now, stop: from, ready: now, aboard: None }, if i == 0 { later + 1 } else { 0 }, short));
                        }
                    }
                }
            }
        }
        self.short = 0;
        self.known = None;
        found.extend(here.aboard.map(|c| self.w.trip_of[c as usize]));
        found.iter().for_each(|t| self.only[*t as usize] = true);
        self.net.extend(found);
        self.narrowed = true;
    }

    /// How much of the timetable the last plan needed at most: connections and trips that one can catch and that still arrive by its end.
    pub fn between(&self) -> (usize, usize, usize) {
        let mut latest = vec![0; self.w.keys.len()];
        latest.iter_mut().zip(&self.near).for_each(|(l, walk)| *l = if *walk < NEVER { self.lost as i32 - LOST as i32 - walk } else { 0 });
        let (mut hops, mut trips) = (0, std::collections::HashSet::new());
        for (dep, c) in self.line.iter().rev() {
            let (t, to) = (self.w.trip_of[*c as usize], &self.w.calls[*c as usize + 1]);
            if !trips.contains(&t) && to.arr + self.info[t as usize].late > latest[to.stop as usize] {
                continue;
            }
            trips.insert(t);
            hops += 1;
            let s = self.w.calls[*c as usize].stop;
            let by = &mut latest[s as usize];
            *by = (*dep + MAYBE).max(*by);
            for (o, walk) in &self.w.walks[s as usize] {
                latest[*o as usize] = latest[*o as usize].max(dep + MAYBE - walk);
            }
        }
        (self.line.len(), hops, trips.len())
    }

    /// The next stop after this call where the last plan gets off.
    pub fn exit(&self, on: u32) -> Option<u32> {
        let trip = &self.w.trips[self.w.trip_of[on as usize] as usize];
        (on + 1..trip.first + trip.calls).find(|c| self.exit[*c as usize])
    }

    /// The rides of the last plan if everything goes as foreseen now: from call, to call.
    pub fn chain(&self, here: Here, dest: u32, model: &Model) -> Vec<(u32, u32)> {
        let (mut out, mut at) = (Vec::new(), here);
        while out.len() < 30 {
            let Some((take, _)) = self.choose(at, model, here.now, 0.5, &[]) else { break };
            if self.w.on_foot(at.stop, dest).is_some_and(|t| (at.now + t) as f32 <= take.value) {
                break;
            }
            let Some(off) = self.exit(take.call) else { break };
            out.push((take.call, off));
            let call = &self.w.calls[off as usize];
            let now = (call.arr + self.info[self.w.trip_of[off as usize] as usize].late).max(here.now);
            at = Here { now, stop: call.stop, ready: now + self.w.change[call.stop as usize], aboard: None };
        }
        out
    }

    /// The time one is there by with chance `p`, for the way that starts with waiting `here`. Upper end of the bin.
    pub fn by(&self, here: Here, model: &Model, p: &[f32]) -> Vec<i32> {
        let mut d = [0.0; SPAN];
        let at = here.ready - self.w.change[here.stop as usize] - model.buffer();
        self.spread(model, here.stop, &[at], &[1.0], here.now, &mut d);
        p.iter()
            .map(|p| {
                let mut sum = 0.0;
                let i = d.iter().position(|x| { sum += x; sum >= *p }).unwrap_or(SPAN - 1);
                if i == SPAN - 1 { NEVER } else { self.base + (i as i32 + 1) * WIDE }
            })
            .collect()
    }
}

/// The first arrival when everything goes as `at` says (planned or real times): arrival and number of rides.
pub struct Sure<'a> {
    w: &'a World,
    ready: Vec<i32>,
    came: Vec<i32>,
    boarded: Vec<u32>,
    parent: Vec<(u32, u32)>,
}

impl<'a> Sure<'a> {
    pub fn new(w: &'a World) -> Sure<'a> {
        Sure { w, ready: Vec::new(), came: Vec::new(), boarded: Vec::new(), parent: Vec::new() }
    }

    /// Walks on from stop to stop, as the travellers may: from `stop`, reached at `at`. The first arrival at the destination on foot.
    fn on_foot(&mut self, stop: u32, at: i32, way: (u32, u32), ends: &[i32]) -> i32 {
        let mut best = NEVER;
        let mut todo = vec![(stop, at)];
        while let Some((s, at)) = todo.pop() {
            if ends[s as usize] < NEVER {
                best = best.min(at + ends[s as usize]);
            }
            for (next, walk) in &self.w.walks[s as usize] {
                if at + walk < self.ready[*next as usize] {
                    self.ready[*next as usize] = at + walk;
                    self.parent[*next as usize] = way;
                    todo.push((*next, at + walk));
                }
            }
        }
        best
    }

    pub fn first(&mut self, from: u32, start: i32, dest: u32, real: bool) -> Option<(i32, usize)> {
        let w = self.w;
        self.ready.clear();
        self.ready.resize(w.keys.len(), NEVER);
        self.came.clear();
        self.came.resize(w.keys.len(), NEVER);
        self.boarded.clear();
        self.boarded.resize(w.trips.len(), NO);
        self.parent.clear();
        self.parent.resize(w.keys.len(), (NO, NO));
        self.ready[from as usize] = start;
        if !real {
            w.walks[from as usize].iter().for_each(|(s, t)| self.ready[*s as usize] = start + t);
        }
        let end = |s: u32| if s == dest { Some(0) } else { w.walks[dest as usize].iter().find(|(o, _)| *o == s).map(|(_, t)| *t) };
        let mut ends = vec![NEVER; w.keys.len()];
        ends[dest as usize] = 0;
        w.walks[dest as usize].iter().for_each(|(s, t)| ends[*s as usize] = *t);
        let mut best = end(from).map_or(NEVER, |t| start + t);
        let mut last = (NO, NO);
        if real {
            best = self.on_foot(from, start, (NO, NO), &ends).min(best);
        }
        let planned = if real { &[][..] } else { &w.order[w.order.partition_point(|c| w.calls[*c as usize].dep < start)..] };
        let happened = if real { &w.real_order[w.real_order.partition_point(|x| x.0 < start)..] } else { &[] };
        for (leaves, c) in planned.iter().map(|c| (w.calls[*c as usize].dep, *c)).chain(happened.iter().copied()) {
            let c = &c;
            if leaves > best {
                break;
            }
            let t = w.trip_of[*c as usize] as usize;
            if !real && w.trips[t].extra {
                continue;
            }
            let call = &w.calls[*c as usize];
            if self.boarded[t] == NO {
                if self.ready[call.stop as usize] > leaves || (real && call.real_dep >= NEVER) {
                    continue;
                }
                self.boarded[t] = *c;
            }
            let to = &w.calls[*c as usize + 1];
            let arr = if real { to.real_arr } else { to.arr };
            if arr >= NEVER {
                continue;
            }
            if ends[to.stop as usize] < NEVER && arr + ends[to.stop as usize] < best {
                best = arr + ends[to.stop as usize];
                last = (self.boarded[t], *c + 1);
            }
            let way = (self.boarded[t], *c + 1);
            if arr < self.came[to.stop as usize] {
                self.came[to.stop as usize] = arr;
                if real {
                    let end = self.on_foot(to.stop, arr, way, &ends);
                    if end < best {
                        best = end;
                        last = way;
                    }
                } else {
                    for (s, walk) in &w.walks[to.stop as usize] {
                        if arr + walk < self.ready[*s as usize] {
                            self.ready[*s as usize] = arr + walk;
                            self.parent[*s as usize] = way;
                        }
                    }
                }
                let at = arr + w.change[to.stop as usize];
                if at < self.ready[to.stop as usize] {
                    self.ready[to.stop as usize] = at;
                    self.parent[to.stop as usize] = way;
                }
            }
        }
        if best >= NEVER {
            return None;
        }
        let mut rides = 0;
        while last.0 != NO && rides < 30 {
            rides += 1;
            let stop = w.calls[last.0 as usize].stop;
            if stop == from {
                break;
            }
            last = self.parent[stop as usize];
        }
        Some((best, rides))
    }
}

