//! Travellers: they decide with what is known at that minute, and then live through what really happened.

use crate::model::Model;
use crate::scan::{Here, Scan};
use crate::world::{NEVER, World};

/// How often somebody who waits looks at the news: every three minutes, less often while there is a lot of time.
const LOOK: i32 = 180;
fn look(wait: i32) -> i32 {
    (wait / 3).clamp(LOOK, 900)
}
/// Aboard, every stop where getting off was an option, and the others after that long.
const LOOK_ABOARD: i32 = 300;
/// Not there by then: stays there.
pub const GIVE_UP: i32 = 30 * 3600;

#[derive(Clone, Debug, Default)]
pub struct Trace {
    pub arrival: i32,
    pub rides: u32,
    /// "there by then" with 50, 80, 90 and 95 %, said at the start
    pub by: Vec<i32>,
    /// from call, to call
    pub took: Vec<(u32, u32)>,
}

/// Decides anew at every stop and every few minutes.
pub fn adaptive(s: &mut Scan, from: u32, start: i32, dest: u32, model: &Model, spread: bool) -> Trace {
    among(s, from, start, dest, model, spread, 0)
}

/// The same among the trips that so many ordinary searches find, each time anew (0: among all).
pub fn among(s: &mut Scan, from: u32, start: i32, dest: u32, model: &Model, spread: bool, searches: usize) -> Trace {
    let w: &World = s.w;
    let mut trace = Trace { arrival: GIVE_UP, ..Trace::default() };
    let mut here = Here { now: start, stop: from, ready: start, aboard: None };
    'stops: for step in 0..600 {
        if here.now >= GIVE_UP {
            break;
        }
        s.narrow(here, dest, searches);
        s.plan(here, dest, model, spread && step == 0, false);
        if step == 0 && spread {
            trace.by = s.by(here, model, &[0.5, 0.8, 0.9, 0.95]);
        }
        let target = s.target(here, model);
        if std::env::var("LAPS").is_ok_and(|v| v == "2") {
            let name = |c: u32| format!("{} {}", w.names[w.calls[c as usize].stop as usize], w.calls[c as usize].dep / 60);
            eprintln!("    {} at {}: first possible {}, goes for {:?}", here.now / 60, w.names[here.stop as usize], s.best / 60, target.map(|(t, _)| (name(t.call), t.value / 60.0)));
        }
        if let Some(t) = w.on_foot(here.stop, dest) {
            if target.is_none_or(|(o, _)| (here.now + t) as f32 <= o.value) {
                trace.arrival = here.now + t;
                break;
            }
        }
        let Some((take, _)) = target else {
            here.now += LOOK;
            continue;
        };
        if take.walk > 0 {
            // no need to go yet: something better may turn up
            let go = take.leave - 300;
            if go > here.now {
                here.now = go.min(here.now + look(go - here.now));
                continue;
            }
            here = Here { now: here.now + take.walk, stop: w.calls[take.call as usize].stop, ready: here.now + take.walk, aboard: None };
            continue;
        }
        let leaves = w.calls[take.call as usize].real_dep;
        let pause = look(take.leave - here.now);
        if leaves > here.now + pause {
            here.now += pause;
            continue;
        }
        if leaves < here.ready {
            // it left before one was on its platform
            here.now = (here.now + 1).max(leaves);
            continue;
        }
        // aboard: at each stop the same question, stay or get off
        trace.rides += 1;
        let on = take.call;
        let trip = &w.trips[w.trip_of[on as usize] as usize];
        let end = trip.first + trip.calls;
        let mut looked = here.now;
        // before the first stop nothing is decided; what the last look said holds for a while
        let mut off: Option<Vec<bool>> = None;
        let mut good = None;
        for c in on + 1..end {
            let call = &w.calls[c as usize];
            if call.real_arr >= NEVER {
                continue;
            }
            good = Some(c);
            let now = call.real_arr;
            if call.stop == dest {
                trace.arrival = now;
                trace.took.push((on, c));
                break 'stops;
            }
            let at = Here { now, stop: call.stop, ready: now + w.change[call.stop as usize], aboard: Some(c) };
            let last = !(c + 1..end).any(|c| w.calls[c as usize].real_arr < NEVER);
            let i = (c - trip.first) as usize;
            if !last && now - looked < LOOK_ABOARD && off.as_ref().is_some_and(|o| !o[i]) {
                continue;
            }
            let leave = last || {
                s.narrow(at, dest, searches);
                s.plan(at, dest, model, false, false);
                looked = now;
                off = Some(std::mem::take(&mut s.off));
                let walk = w.on_foot(call.stop, dest).map_or(f32::MAX, |t| (now + t) as f32);
                s.waiting(at, model).min(walk) < s.stay[i]
            };
            if leave {
                trace.took.push((on, c));
                here = Here { aboard: None, ..at };
                continue 'stops;
            }
        }
        // the rest of the trip was cancelled while aboard (or it is in the data without another stop)
        let c = good.unwrap_or(on);
        let now = w.calls[c as usize].real_arr.min(GIVE_UP).max(here.now + 1);
        trace.took.push((on, c));
        here = Here { now, stop: w.calls[c as usize].stop, ready: now + 60, aboard: None };
    }
    s.narrow(here, dest, 0);
    trace
}

/// Follows the first answer; looks for a new one only when it can't be followed any more.
pub fn follow(s: &mut Scan, from: u32, start: i32, dest: u32, model: &Model) -> Trace {
    let w: &World = s.w;
    let mut trace = Trace { arrival: GIVE_UP, ..Trace::default() };
    let mut here = Here { now: start, stop: from, ready: start, aboard: None };
    'plans: for _ in 0..200 {
        if here.now >= GIVE_UP {
            break;
        }
        // (the first possible arrival by the timetable, or the way with the least expected one)
        let first = matches!(model, Model::Point { .. });
        s.plan(here, dest, model, false, first);
        let way = if first { s.way(here.stop) } else { s.chain(here, dest, model) };
        if way.is_empty() && s.best >= NEVER {
            here.now += LOOK;
            continue;
        }
        for (on, off) in way {
            let (first, last) = (&w.calls[on as usize], &w.calls[off as usize]);
            if first.stop != here.stop {
                let walk = w.walks[here.stop as usize].iter().find(|(o, _)| *o == first.stop).map_or(600, |(_, t)| *t);
                here = Here { now: here.now + walk, stop: first.stop, ready: here.now + walk, aboard: None };
            }
            if first.real_dep >= NEVER {
                here.now = (here.now + 1).max(w.trips[w.trip_of[on as usize] as usize].told);
                continue 'plans;
            }
            if first.real_dep < here.ready {
                here.now = (here.now + 1).max(first.real_dep);
                continue 'plans;
            }
            trace.rides += 1;
            let arrived = if last.real_arr < NEVER { Some(off) } else { (on + 1..off).rev().find(|c| w.calls[*c as usize].real_arr < NEVER) };
            let c = arrived.unwrap_or(on);
            let now = if arrived.is_some() { w.calls[c as usize].real_arr } else { first.real_dep + 60 };
            trace.took.push((on, c));
            let stop = w.calls[c as usize].stop;
            here = Here { now, stop, ready: now + w.change[stop as usize], aboard: None };
            if c != off {
                continue 'plans;
            }
        }
        if let Some(t) = w.on_foot(here.stop, dest) {
            trace.arrival = here.now + t;
            break;
        }
        here.now += LOOK;
    }
    trace
}

/// Has the whole strategy of the start on paper, with what to take after a missed change. Hears no news on the way, and asks again only
/// when the vehicle on the paper is cancelled, nothing on it is left, or the next one leaves only in more than `patience` seconds or is
/// overdue by as much.
/// `searches`: as for [`among`].
pub fn paper(s: &mut Scan, from: u32, start: i32, dest: u32, model: &Model, searches: usize, patience: i32) -> Trace {
    let w: &World = s.w;
    let mut trace = Trace { arrival: GIVE_UP, ..Trace::default() };
    let mut here = Here { now: start, stop: from, ready: start, aboard: None };
    'asks: for _ in 0..200 {
        if here.now >= GIVE_UP {
            break;
        }
        s.narrow(here, dest, searches);
        s.plan(here, dest, model, false, false);
        let known = here.now;
        let mut gone = Vec::new();
        for _ in 0..200 {
            let take = s.choose(here, model, known, 0.02, &gone).map(|(t, _)| t);
            if let Some(t) = w.on_foot(here.stop, dest).filter(|t| take.is_none_or(|o| (here.now + t) as f32 <= o.value)) {
                trace.arrival = here.now + t;
                break 'asks;
            }
            let Some(take) = take else {
                here.now += if here.now == known { LOOK } else { 0 };
                continue 'asks;
            };
            // (when the vehicle leaves as foreseen, not when one has to set out for it)
            let foreseen = take.leave + if take.walk > 0 { take.walk } else { w.change[here.stop as usize] };
            if here.now > known && foreseen - here.now > patience {
                continue 'asks;
            }
            if take.walk > 0 {
                let now = here.now.max(take.leave - 300) + take.walk;
                here = Here { now, stop: w.calls[take.call as usize].stop, ready: now, aboard: None };
                continue;
            }
            let leaves = w.calls[take.call as usize].real_dep;
            let trip = &w.trips[w.trip_of[take.call as usize] as usize];
            if leaves >= NEVER {
                here.now = (here.now + 1).max(trip.told);
                continue 'asks;
            }
            if leaves < here.ready {
                here.now = here.now.max(leaves);
                gone.push(take.call);
                continue;
            }
            // (it doesn't come: after a while anybody looks for something else)
            let enough = foreseen.max(here.now).saturating_add(patience);
            if leaves > enough {
                here.now = enough;
                continue 'asks;
            }
            trace.rides += 1;
            let served = |c: &u32| w.calls[*c as usize].real_arr < NEVER;
            let planned = s.exit(take.call);
            let end = trip.first + trip.calls;
            // (where it doesn't stop or go: the stop after it, or the last one)
            let off = planned.and_then(|c| (c..end).find(served)).or_else(|| (take.call + 1..end).rev().find(served));
            let c = off.unwrap_or(take.call);
            let now = if off.is_some() { w.calls[c as usize].real_arr } else { leaves + 60 };
            trace.took.push((take.call, c));
            let stop = w.calls[c as usize].stop;
            here = Here { now, stop, ready: now + w.change[stop as usize], aboard: None };
            if off != planned || off.is_none() {
                continue 'asks;
            }
        }
    }
    s.narrow(here, dest, 0);
    trace
}
