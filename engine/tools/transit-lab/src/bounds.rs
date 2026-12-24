//! "Who is ready in cell X at time t can't be in the destination cell before E(X, t, r) with r more
//! rides": one table per destination cell, from one backward pass over the day's connections. A
//! search that knows it leaves out everything that can't become one of the answers.

use transit_build::net::{Allow, INF, Net, RIDES};
use transit_build::partition::Cells;

/// Minutes of one step of a table.
pub const STEP: i16 = 15;
/// Tables cover minutes 0..SPAN of the day.
pub const SPAN: i16 = 2 * 1440;
const STEPS: usize = (SPAN / STEP) as usize;

/// Earliest arrival with at most 1, 2 … rides.
pub type Arrivals = [i16; RIDES];
const NEVER: Arrivals = [INF; RIDES];

#[inline]
fn min(a: &mut Arrivals, b: &Arrivals) {
    for (a, b) in a.iter_mut().zip(b) {
        *a = (*a).min(*b);
    }
}

pub struct Bounds {
    /// per cell and step
    pub earliest: Vec<Arrivals>,
}

/// One ride from a stop of a line to the next one.
#[derive(Clone, Copy)]
pub struct Hop {
    dep: i16,
    arr: i16,
    from: u32,
    to: u32,
    trip: u32,
    flags: u8,
}

/// All hops of the net, last departure first; hops of one trip in reverse order.
/// Those that leave in `span`.
pub fn hops(net: &Net, span: std::ops::Range<i16>) -> (Vec<Hop>, usize) {
    let mut out = Vec::new();
    let mut trip = 0;
    for l in &net.lines {
        for t in 0..l.trips {
            for i in (1..l.len).rev() {
                let (a, b) = (l.first + i - 1, l.first + i);
                let dep = net.time(l, t, i - 1).1;
                if span.contains(&dep) {
                    out.push(Hop {
                        dep,
                        arr: net.time(l, t, i).0,
                        from: net.stops[a as usize],
                        to: net.stops[b as usize],
                        trip,
                        flags: net.flags[a as usize] & 1 | net.flags[b as usize] & 2,
                    });
                }
            }
            trip += 1;
        }
    }
    // stable: a trip's hops with the same minute stay in reverse order
    out.sort_by_key(|h| std::cmp::Reverse(h.dep));
    (out, trip as usize)
}

/// Until when one can be there to arrive when; times fall along the list.
type Profile = Vec<(i16, Arrivals)>;

#[inline]
fn best(p: &Profile, t: i16) -> Arrivals {
    // what is asked for is nearly always at the end
    p.iter().rev().find(|e| e.0 >= t).map_or(NEVER, |e| e.1)
}

fn add(p: &mut Profile, until: i16, arr: &Arrivals) -> bool {
    let mut k = p.len();
    while k > 0 && p[k - 1].0 < until {
        k -= 1;
    }
    let before = if k > 0 { p[k - 1].1 } else { NEVER };
    let mut now = before;
    min(&mut now, arr);
    if now == before {
        return false;
    }
    if k > 0 && p[k - 1].0 == until {
        p[k - 1].1 = now;
    } else {
        p.insert(k, (until, now));
        k += 1;
    }
    for e in &mut p[k..] {
        min(&mut e.1, arr);
    }
    true
}

/// `late`: boarding may be this many minutes after the scheduled departure, for tables that stay right with delays.
pub fn towards(net: &Net, hops: &(Vec<Hop>, usize), cells: &Cells, target: u32, late: i16) -> Bounds {
    let cell = |s: u32| cells.leaf[s as usize];
    let n = net.n_stops();
    // for people ready to board at a stop, and for people who get off there
    let mut ready: Vec<Profile> = vec![Vec::new(); n];
    let mut off: Vec<Profile> = vec![Vec::new(); n];
    // the destination itself: getting off there or a walk away from it
    let mut at_goal: Vec<i16> = vec![INF; n];
    for s in (0..n as u32).filter(|s| cell(*s) == target) {
        at_goal[s as usize] = 0;
        for (v, w) in net.walks_from(s) {
            at_goal[*v as usize] = at_goal[*v as usize].min(*w);
        }
    }
    let mut on_trip = vec![NEVER; hops.1];
    for h in &hops.0 {
        let mut a = on_trip[h.trip as usize];
        if h.flags & 2 != 0 {
            let to = h.to as usize;
            if at_goal[to] != INF {
                min(&mut a, &[h.arr + at_goal[to]; RIDES]);
            }
            let next = best(&off[to], h.arr - late);
            for r in 1..RIDES {
                a[r] = a[r].min(next[r - 1]);
            }
        }
        on_trip[h.trip as usize] = a;
        if a != NEVER && h.flags & 1 != 0 && add(&mut ready[h.from as usize], h.dep, &a) {
            add(&mut off[h.from as usize], h.dep - net.change[h.from as usize], &a);
            // walks take the same time in both directions
            for (v, w) in net.walks_from(h.from) {
                add(&mut off[*v as usize], h.dep - w, &a);
            }
        }
    }
    let mut earliest = vec![NEVER; STEPS << cells.depth];
    for s in 0..n as u32 {
        let c = cell(s) as usize;
        let (p, mut k) = (&ready[s as usize], 0);
        for (q, e) in earliest[c * STEPS..(c + 1) * STEPS].iter_mut().enumerate().rev() {
            while k < p.len() && p[k].0 >= q as i16 * STEP {
                k += 1;
            }
            if k > 0 {
                min(e, &p[k - 1].1);
            }
        }
    }
    Bounds { earliest }
}

/// The table as a search uses it.
pub struct Compass<'a> {
    pub cells: &'a Cells,
    pub target: u32,
    pub table: &'a Bounds,
}

impl Allow for Compass<'_> {
    fn soonest(&self, s: u32, t: i16) -> Option<Arrivals> {
        let c = self.cells.leaf[s as usize];
        if c == self.target {
            return Some([t; RIDES]);
        }
        Some(self.table.earliest[c as usize * STEPS + (t / STEP).clamp(0, STEPS as i16 - 1) as usize])
    }
    #[inline]
    fn useful(&self, s: u32, t: i16, round: usize, goal: &[i16; RIDES + 1]) -> bool {
        let c = self.cells.leaf[s as usize];
        if c == self.target {
            return round < RIDES && t < goal[round + 1];
        }
        let e = &self.table.earliest[c as usize * STEPS + (t / STEP).clamp(0, STEPS as i16 - 1) as usize];
        (round + 1..=RIDES).any(|k| e[k - round - 1] < goal[k])
    }
}
