//! Ranks: up to which level getting on or off a trip at a stop is needed by people who only pass
//! through the stop's cell (after T-REX, Sauer, Steil, Witt 2026, with ranks for events instead of transfers).
//!
//! Level by level, for each cell: every way into the cell (on board of a trip, or on foot) and the best
//! ways out of it (a trip that leaves it, or a stop with a walk out). What lies on one of those gets
//! the level's rank. Inside a cell only what its halves still need is used.

use std::sync::atomic::{AtomicU8, AtomicU64, AtomicUsize, Ordering::Relaxed};

use crate::net::{INF, Net, RIDES};
use crate::partition::Cells;

const NONE: u32 = u32::MAX;

/// People who come into a cell in these minutes of the day (UTC) are looked at, until they leave it: a whole day, because night
/// trains and the first ones in the morning are needed too.
pub const DAY: std::ops::Range<i16> = 120..1560;

pub struct Ranks {
    /// per stop and trip, like `Net::times`: highest level where getting on / off here is needed
    pub board: Vec<u8>,
    pub alight: Vec<u8>,
}

/// How a label came about: the events of the last ride and the stop where it began.
#[derive(Clone, Copy)]
struct Parent {
    board: u32,
    alight: u32,
    stop: u32,
}
const START: Parent = Parent { board: NONE, alight: NONE, stop: NONE };

/// The part of a line inside the cell: positions `from..to` without a gap.
#[derive(Clone, Copy)]
struct Run {
    line: u32,
    from: u32,
    to: u32,
    /// place of its stops in `Cell::stops`
    at: u32,
}

/// One cell with its own numbers for stops and runs.
struct Cell {
    runs: Vec<Run>,
    stops: Vec<u32>,
    flags: Vec<u8>,
    /// stop → (run, position)
    calls: Vec<(u32, u32)>,
    call_first: Vec<u32>,
    walks: Vec<(u32, i16)>,
    walk_first: Vec<u32>,
    change: Vec<i16>,
    /// has a walk out of (and into) the cell
    open: Vec<bool>,
}

impl Cell {
    fn new(net: &Net, runs: Vec<Run>, inside: impl Fn(u32) -> bool, number: &mut [u32]) -> Cell {
        let mut c = Cell {
            runs,
            stops: Vec::new(),
            flags: Vec::new(),
            calls: Vec::new(),
            call_first: Vec::new(),
            walks: Vec::new(),
            walk_first: vec![0],
            change: Vec::new(),
            open: Vec::new(),
        };
        let mut names = Vec::new();
        let mut calls = Vec::new();
        for (r, run) in c.runs.iter_mut().enumerate() {
            run.at = c.stops.len() as u32;
            let line = &net.lines[run.line as usize];
            for i in run.from..run.to {
                let idx = (line.first + i) as usize;
                let s = net.stops[idx];
                if number[s as usize] == NONE {
                    number[s as usize] = names.len() as u32;
                    names.push(s);
                }
                c.stops.push(number[s as usize]);
                c.flags.push(net.flags[idx]);
                if net.flags[idx] & 1 != 0 {
                    calls.push((number[s as usize], (r as u32, i - run.from)));
                }
            }
        }
        (c.call_first, c.calls) = crate::net::csr(names.len(), &calls);
        for s in &names {
            c.change.push(net.change[*s as usize]);
            let mut open = false;
            for (v, w) in net.walks_from(*s) {
                if !inside(*v) {
                    open = true;
                } else if number[*v as usize] != NONE {
                    c.walks.push((number[*v as usize], *w));
                }
            }
            c.open.push(open);
            c.walk_first.push(c.walks.len() as u32);
        }
        names.iter().for_each(|s| number[*s as usize] = NONE);
        c
    }
}

struct Local<'a> {
    net: &'a Net,
    cell: &'a Cell,
    board: &'a [AtomicU8],
    alight: &'a [AtomicU8],
    level: u8,
    ready: Vec<[i16; RIDES]>,
    parent: Vec<[Parent; RIDES]>,
    off: Vec<[i16; RIDES]>,
    /// earliest trip that leaves the cell, per run
    out: Vec<[u32; RIDES]>,
    touched: Vec<u32>,
    touched_runs: Vec<u32>,
    marked: Vec<u32>,
    is_marked: Vec<bool>,
    fresh: Vec<u32>,
    now: u32,
    walkers: Vec<(u32, i16, Parent)>,
    run_from: Vec<u32>,
    queue: Vec<u32>,
    searches: u64,
}

pub fn compute(net: &Net, cells: &Cells, levels: u32, day: std::ops::Range<i16>, threads: usize) -> Ranks {
    let n = net.times.len();
    let board: Vec<AtomicU8> = (0..n).map(|_| AtomicU8::new(0)).collect();
    let alight: Vec<AtomicU8> = (0..n).map(|_| AtomicU8::new(0)).collect();
    for level in 1..=levels {
        let clock = std::time::Instant::now();
        let of = |s: u32| cells.leaf[s as usize] >> (level - 1);
        let count = 1usize << (cells.depth - level + 1);
        let mut runs: Vec<Vec<Run>> = vec![Vec::new(); count];
        for (l, line) in net.lines.iter().enumerate() {
            let stops = &net.stops[line.first as usize..(line.first + line.len) as usize];
            let mut from = 0;
            for i in 1..=stops.len() {
                if i == stops.len() || of(stops[i]) != of(stops[from]) {
                    let run = Run { line: l as u32, from: from as u32, to: i as u32, at: 0 };
                    runs[of(stops[from]) as usize].push(run);
                    from = i;
                }
            }
        }
        let next = AtomicUsize::new(0);
        let searches = AtomicU64::new(0);
        std::thread::scope(|sc| {
            for _ in 0..threads {
                sc.spawn(|| {
                    let mut number = vec![NONE; net.n_stops()];
                    loop {
                        let c = next.fetch_add(1, Relaxed);
                        let Some(r) = runs.get(c) else { break };
                        let cell = Cell::new(net, r.clone(), |s| of(s) == c as u32, &mut number);
                        let mut local = Local::new(net, &cell, &board, &alight, level as u8);
                        local.all(&day);
                        searches.fetch_add(local.searches, Relaxed);
                    }
                });
            }
        });
        let used = |v: &[AtomicU8]| {
            let k = v.iter().filter(|r| r.load(Relaxed) as u32 >= level).count();
            100.0 * k as f64 / n as f64
        };
        eprintln!(
            "level {level}: {count} cells, {} searches, {:.1?}, needed: getting on {:.2} %, off {:.2} % of the events",
            searches.load(Relaxed),
            clock.elapsed(),
            used(&board),
            used(&alight)
        );
    }
    let plain = |v: Vec<AtomicU8>| v.into_iter().map(|a| a.into_inner()).collect();
    Ranks { board: plain(board), alight: plain(alight) }
}

impl<'a> Local<'a> {
    fn new(net: &'a Net, cell: &'a Cell, board: &'a [AtomicU8], alight: &'a [AtomicU8], level: u8) -> Self {
        let (n, r) = (cell.change.len(), cell.runs.len());
        Local {
            net,
            cell,
            board,
            alight,
            level,
            ready: vec![[INF; RIDES]; n],
            parent: vec![[START; RIDES]; n],
            off: vec![[INF; RIDES]; n],
            out: vec![[NONE; RIDES]; r],
            touched: Vec::new(),
            touched_runs: Vec::new(),
            marked: Vec::new(),
            is_marked: vec![false; n],
            fresh: vec![0; n],
            now: 0,
            walkers: Vec::new(),
            run_from: vec![NONE; r],
            queue: Vec::new(),
            searches: 0,
        }
    }

    fn all(&mut self, day: &std::ops::Range<i16>) {
        let (net, cell) = (self.net, self.cell);
        for (r, run) in cell.runs.iter().enumerate() {
            let line = &net.lines[run.line as usize];
            for i in 0..run.to - run.from {
                let column = line.times + (run.from + i) * line.trips;
                let on_foot = cell.flags[(run.at + i) as usize] & 1 != 0
                    && cell.open[cell.stops[(run.at + i) as usize] as usize];
                if i == 0 && run.from > 0 {
                    for trip in (0..line.trips).rev() {
                        if day.contains(&net.times[(column + trip) as usize].0) {
                            // labels stay: who gets out no sooner than with a later trip needn't come this early
                            self.search(r as u32, 0, trip, START);
                        }
                    }
                    self.reset();
                }
                if on_foot {
                    for trip in (0..line.trips).rev() {
                        let e = column + trip;
                        if day.contains(&net.times[e as usize].1) && self.has(self.board, e) {
                            self.search(r as u32, i, trip, Parent { board: e, alight: NONE, stop: NONE });
                        }
                    }
                    self.reset();
                }
            }
        }
    }

    #[inline]
    fn has(&self, ranks: &[AtomicU8], event: u32) -> bool {
        ranks[event as usize].load(Relaxed) + 1 >= self.level
    }

    fn reset(&mut self) {
        for s in self.touched.drain(..) {
            self.ready[s as usize] = [INF; RIDES];
            self.off[s as usize] = [INF; RIDES];
        }
        for r in self.touched_runs.drain(..) {
            self.out[r as usize] = [NONE; RIDES];
        }
    }

    /// Ranks a journey whose last ride began with `p` in `round`.
    fn rank(&self, mut p: Parent, mut round: usize) {
        while p.board != NONE {
            self.board[p.board as usize].fetch_max(self.level, Relaxed);
            if p.stop == NONE {
                return;
            }
            round -= 1;
            p = self.parent[p.stop as usize][round];
            self.alight[p.alight as usize].fetch_max(self.level, Relaxed);
        }
    }

    fn search(&mut self, r: u32, pos: u32, trip: u32, seed: Parent) {
        self.searches += 1;
        let cell = self.cell;
        self.ride(r, pos, trip, 0, seed);
        for round in 1..=RIDES {
            // walks after the rides of the round before
            let mut walkers = std::mem::take(&mut self.walkers);
            if round < RIDES {
                for (s, arr, p) in walkers.drain(..) {
                    self.improve(round - 1, s, arr + cell.change[s as usize], p);
                    for w in cell.walk_first[s as usize]..cell.walk_first[s as usize + 1] {
                        let (v, w) = cell.walks[w as usize];
                        self.improve(round - 1, v, arr + w, p);
                    }
                }
            }
            walkers.clear();
            self.walkers = walkers;
            if self.marked.is_empty() {
                break;
            }
            self.now += 1;
            for s in self.marked.drain(..) {
                self.is_marked[s as usize] = false;
                self.fresh[s as usize] = self.now;
                let (a, b) = (cell.call_first[s as usize], cell.call_first[s as usize + 1]);
                for (r, i) in &cell.calls[a as usize..b as usize] {
                    let from = &mut self.run_from[*r as usize];
                    if *from == NONE {
                        self.queue.push(*r);
                    }
                    *from = (*from).min(*i);
                }
            }
            let mut queue = std::mem::take(&mut self.queue);
            for r in queue.drain(..) {
                self.scan(r, round);
            }
            self.queue = queue;
        }
    }

    fn improve(&mut self, round: usize, s: u32, t: i16, p: Parent) {
        let labels = &mut self.ready[s as usize];
        if t >= labels[round] {
            return;
        }
        for r in round..RIDES {
            if labels[r] <= t {
                break;
            }
            labels[r] = t;
            self.parent[s as usize][r] = p;
        }
        self.touched.push(s);
        if !std::mem::replace(&mut self.is_marked[s as usize], true) {
            self.marked.push(s);
        }
    }

    /// Someone who can take the trip of event `e` gets off at its stop, from that trip or the next one
    /// of the line (`last`: the last trip's event) that is needed there.
    #[inline]
    fn get_off(&mut self, s: u32, mut e: u32, last: u32, round: usize, on: Parent) {
        let off = &mut self.off[s as usize];
        loop {
            if self.net.times[e as usize].0 >= off[round] {
                return;
            }
            if self.alight[e as usize].load(Relaxed) + 1 >= self.level {
                break;
            }
            if e == last {
                return;
            }
            e += 1;
        }
        let arr = self.net.times[e as usize].0;
        for o in &mut off[round..] {
            *o = (*o).min(arr);
        }
        self.touched.push(s);
        self.walkers.push((s, arr, Parent { alight: e, ..on }));
        if self.cell.open[s as usize] {
            self.alight[e as usize].fetch_max(self.level, Relaxed);
            self.rank(on, round);
        }
    }

    /// Someone on `trip` leaves the cell.
    #[inline]
    fn leave(&mut self, r: u32, trip: u32, round: usize, on: Parent) {
        let out = &mut self.out[r as usize];
        if trip >= out[round] {
            return;
        }
        for o in &mut out[round..] {
            *o = (*o).min(trip);
        }
        self.touched_runs.push(r);
        self.rank(on, round);
    }

    fn ride(&mut self, r: u32, pos: u32, trip: u32, round: usize, on: Parent) {
        let run = self.cell.runs[r as usize];
        let line = &self.net.lines[run.line as usize];
        for i in pos..run.to - run.from {
            // who comes on foot gets on at `pos`
            if (i > pos || on.board == NONE) && self.cell.flags[(run.at + i) as usize] & 2 != 0 {
                let e = line.times + (run.from + i) * line.trips + trip;
                self.get_off(self.cell.stops[(run.at + i) as usize], e, e - trip + line.trips - 1, round, on);
            }
        }
        if run.to < line.len {
            self.leave(r, trip, round, on);
        }
    }

    fn scan(&mut self, r: u32, round: usize) {
        let start = std::mem::replace(&mut self.run_from[r as usize], NONE);
        let run = self.cell.runs[r as usize];
        let line = &self.net.lines[run.line as usize];
        let trips = line.trips;
        let mut trip = trips;
        let mut on = START;
        // trips from the first one that has left already with fewer rides or later on are of no use for leaving,
        // but may be for getting off
        for i in start..run.to - run.from {
            let (s, flags) = (self.cell.stops[(run.at + i) as usize], self.cell.flags[(run.at + i) as usize]);
            let column = line.times + (run.from + i) * trips;
            if trip < trips && flags & 2 != 0 && round < RIDES {
                self.get_off(s, column + trip, column + trips - 1, round, on);
            }
            if flags & 1 != 0 && self.fresh[s as usize] == self.now {
                let t = self.ready[s as usize][round - 1];
                let times = &self.net.times[column as usize..(column + trip.min(trips)) as usize];
                let first = if trip == trips {
                    times.partition_point(|x| x.1 < t)
                } else {
                    trip as usize - times.iter().rev().take_while(|x| x.1 >= t).count()
                };
                let found = (first as u32..trip.min(trips)).find(|k| self.has(self.board, column + k));
                if let Some(k) = found {
                    trip = k;
                    on = Parent { board: column + k, alight: NONE, stop: s };
                }
            }
        }
        if trip < trips && run.to < line.len && round < RIDES {
            self.leave(r, trip, round, on);
        }
    }
}
