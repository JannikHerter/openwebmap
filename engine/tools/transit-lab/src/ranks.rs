//! Ranks: up to which level a line's stop is needed by people who only pass through its cell.
//!
//! Level by level, for each cell: every way into the cell (on board of a trip, or on foot) and the
//! best ways out of it (a trip that leaves it, or a stop with a walk out), later trips first. What
//! lies on one of those gets the level's rank. Inside a cell only what its halves still need is used.

use std::sync::atomic::{AtomicU8, AtomicU32, AtomicU64, Ordering::Relaxed};

use crate::net::{Allow, INF, Net, RIDES};
use crate::partition::Cells;

pub struct Ranks {
    /// per line stop: highest level where getting on / off here is needed
    pub board: Vec<u8>,
    pub alight: Vec<u8>,
}

/// How a label came about: round before, line stop where one got on, line stop where one got off, and
/// the stop one got on at is reached by the label of `from`.
#[derive(Clone, Copy, Default)]
struct Parent {
    board: u32,
    alight: u32,
}

/// The part of a line inside the cell: positions `from..to` without a gap.
#[derive(Clone, Copy)]
struct Run {
    line: u32,
    from: u32,
    to: u32,
}

struct Local<'a> {
    net: &'a Net,
    cells: &'a Cells,
    ready: Vec<[i16; RIDES]>,
    parent: Vec<[Parent; RIDES]>,
    /// arrival at a stop with a walk out of the cell
    out_stop: Vec<[i16; RIDES]>,
    out_run: Vec<[u32; RIDES]>,
    touched: Vec<u32>,
    touched_runs: Vec<u32>,
    marked: Vec<u32>,
    is_marked: Vec<bool>,
    run_from: Vec<u32>,
    runs: Vec<u32>,
    pub searches: u64,
}

pub fn compute(net: &Net, cells: &Cells, threads: usize) -> Ranks {
    let n = net.stops.len();
    let board: Vec<AtomicU8> = (0..n).map(|_| AtomicU8::new(0)).collect();
    let alight: Vec<AtomicU8> = (0..n).map(|_| AtomicU8::new(0)).collect();
    // all runs of all lines, per level cut again
    for level in 1..=cells.depth {
        let clock = std::time::Instant::now();
        // level 1 = passing through a leaf cell: cells are leaf >> (level - 1)
        let cell = |s: u32| cells.leaf[s as usize] >> (level - 1);
        let count = 1usize << (cells.depth - level + 1);
        let mut runs: Vec<Vec<Run>> = vec![Vec::new(); count];
        for (l, line) in net.lines.iter().enumerate() {
            let stops = &net.stops[line.first as usize..(line.first + line.len) as usize];
            let mut from = 0;
            for i in 1..=stops.len() {
                if i == stops.len() || cell(stops[i]) != cell(stops[from]) {
                    runs[cell(stops[from]) as usize].push(Run { line: l as u32, from: from as u32, to: i as u32 });
                    from = i;
                }
            }
        }
        let next = AtomicU32::new(0);
        let searches = AtomicU64::new(0);
        std::thread::scope(|sc| {
            for _ in 0..threads {
                sc.spawn(|| {
                    let mut local = Local::new(net, cells);
                    loop {
                        let c = next.fetch_add(1, Relaxed) as usize;
                        let Some(r) = runs.get(c) else { break };
                        local.cell(level, c as u32, r, &board, &alight);
                    }
                    searches.fetch_add(local.searches, Relaxed);
                });
            }
        });
        let used = |v: &[AtomicU8]| v.iter().filter(|r| r.load(Relaxed) as u32 >= level).count();
        eprintln!(
            "level {level}: {count} cells, {} searches, {:.1?}, marked board {} alight {} of {n}",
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
    fn new(net: &'a Net, cells: &'a Cells) -> Self {
        let n = net.n_stops();
        Local {
            net,
            cells,
            ready: vec![[INF; RIDES]; n],
            parent: vec![[Parent::default(); RIDES]; n],
            out_stop: vec![[INF; RIDES]; n],
            out_run: Vec::new(),
            touched: Vec::new(),
            touched_runs: Vec::new(),
            marked: Vec::new(),
            is_marked: vec![false; n],
            run_from: Vec::new(),
            runs: Vec::new(),
            searches: 0,
        }
    }

    fn cell(&mut self, level: u32, cell: u32, runs: &[Run], board: &[AtomicU8], alight: &[AtomicU8]) {
        let (net, cells) = (self.net, self.cells);
        let inside = |s: u32| cells.leaf[s as usize] >> (level - 1) == cell;
        self.out_run = vec![[u32::MAX; RIDES]; runs.len()];
        self.run_from = vec![u32::MAX; runs.len()];
        // which runs stop where, only at stops of rank level - 1
        let mut at: Vec<(u32, u32, u32)> = Vec::new();
        for (r, run) in runs.iter().enumerate() {
            let line = &net.lines[run.line as usize];
            for i in run.from..run.to {
                let idx = line.first + i;
                if net.flags[idx as usize] & 1 != 0 && board[idx as usize].load(Relaxed) as u32 >= level - 1 {
                    at.push((net.stops[idx as usize], r as u32, i));
                }
            }
        }
        at.sort_unstable();
        let mut first: std::collections::HashMap<u32, (u32, u32)> = std::collections::HashMap::new();
        for (i, a) in at.iter().enumerate() {
            first.entry(a.0).or_insert((i as u32, 0)).1 = i as u32 + 1;
        }
        let walks_out = |s: u32| net.walks_from(s).iter().any(|w| !inside(w.0));
        // walks go both ways, so a walk out is also a walk in
        for (r, run) in runs.iter().enumerate() {
            let line = &net.lines[run.line as usize];
            for i in run.from..run.to {
                let idx = line.first + i;
                let by_ride = i == run.from && run.from > 0;
                let on_foot = net.flags[idx as usize] & 1 != 0
                    && board[idx as usize].load(Relaxed) as u32 >= level - 1
                    && walks_out(net.stops[idx as usize]);
                if !by_ride && !on_foot {
                    continue;
                }
                for trip in (0..line.trips).rev() {
                    // one day's entries; the other days are asked with their own timetable
                    if !(0..1440).contains(&net.time(line, trip, i).1) {
                        continue;
                    }
                    self.searches += 1;
                    if self.seed(level, runs, r as u32, i, trip, &at, &first, &inside, &walks_out, board, alight) && on_foot
                    {
                        board[idx as usize].fetch_max(level as u8, Relaxed);
                    }
                }
                self.reset();
            }
        }
    }

    fn reset(&mut self) {
        for s in self.touched.drain(..) {
            self.ready[s as usize] = [INF; RIDES];
            self.out_stop[s as usize] = [INF; RIDES];
        }
        for r in self.touched_runs.drain(..) {
            self.out_run[r as usize] = [u32::MAX; RIDES];
        }
    }

    fn improve(&mut self, round: usize, s: u32, t: i16, p: Parent) {
        if t >= self.ready[s as usize][round] {
            return;
        }
        if self.ready[s as usize][RIDES - 1] == INF {
            self.touched.push(s);
        }
        for r in round..RIDES {
            if self.ready[s as usize][r] <= t {
                break;
            }
            self.ready[s as usize][r] = t;
            self.parent[s as usize][r] = p;
        }
        if !std::mem::replace(&mut self.is_marked[s as usize], true) {
            self.marked.push(s);
        }
    }

    /// Ranks the way to `board` in round `round`: `true` if anything was found.
    fn rank(&self, level: u32, mut round: usize, last_board: u32, board: &[AtomicU8], alight: &[AtomicU8]) {
        let mut b = last_board;
        while round > 0 {
            board[b as usize].fetch_max(level as u8, Relaxed);
            let p = self.parent[self.net.stops[b as usize] as usize][round - 1];
            alight[p.alight as usize].fetch_max(level as u8, Relaxed);
            b = p.board;
            // a label may be from an earlier round
            round -= 1;
            if b == u32::MAX {
                break;
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn seed(
        &mut self,
        level: u32,
        runs: &[Run],
        r: u32,
        pos: u32,
        trip: u32,
        at: &[(u32, u32, u32)],
        first: &std::collections::HashMap<u32, (u32, u32)>,
        inside: &impl Fn(u32) -> bool,
        walks_out: &impl Fn(u32) -> bool,
        board: &[AtomicU8],
        alight: &[AtomicU8],
    ) -> bool {
        let net = self.net;
        let mut useful = false;
        self.ride(level, runs, r, pos, trip, 0, u32::MAX, inside, walks_out, board, alight, &mut useful);
        for round in 1..RIDES {
            if self.marked.is_empty() {
                break;
            }
            for s in std::mem::take(&mut self.marked) {
                self.is_marked[s as usize] = false;
                let Some((a, b)) = first.get(&s) else { continue };
                for (_, r, i) in &at[*a as usize..*b as usize] {
                    let from = &mut self.run_from[*r as usize];
                    if *from == u32::MAX {
                        self.runs.push(*r);
                    }
                    *from = (*from).min(*i);
                }
            }
            for r in std::mem::take(&mut self.runs) {
                let start = std::mem::replace(&mut self.run_from[r as usize], u32::MAX);
                let run = runs[r as usize];
                let line = &net.lines[run.line as usize];
                let mut trip = line.trips;
                let mut on = u32::MAX;
                for i in start..run.to {
                    let idx = line.first + i;
                    let s = net.stops[idx as usize];
                    if trip < line.trips {
                        self.off(level, line.first + on, idx, net.time(line, trip, i).0, round, inside, walks_out, board, alight, &mut useful);
                    }
                    if net.flags[idx as usize] & 1 != 0 && board[idx as usize].load(Relaxed) as u32 >= level - 1 {
                        let t = self.ready[s as usize][round - 1];
                        if t != INF && (trip == line.trips || t <= net.time(line, trip, i).1) {
                            if let Some(t) = net.earliest(line, i, t, trip) {
                                trip = t;
                                on = i;
                            }
                        }
                    }
                }
                if trip < line.trips && run.to < line.len {
                    self.leave(level, r, trip, round, line.first + on, board, alight, &mut useful);
                }
            }
        }
        for s in std::mem::take(&mut self.marked) {
            self.is_marked[s as usize] = false;
        }
        useful
    }

    /// The seed's own trip to the end of the run.
    #[allow(clippy::too_many_arguments)]
    fn ride(
        &mut self,
        level: u32,
        runs: &[Run],
        r: u32,
        pos: u32,
        trip: u32,
        round: usize,
        on: u32,
        inside: &impl Fn(u32) -> bool,
        walks_out: &impl Fn(u32) -> bool,
        board: &[AtomicU8],
        alight: &[AtomicU8],
        useful: &mut bool,
    ) {
        let run = runs[r as usize];
        let line = &self.net.lines[run.line as usize];
        for i in pos..run.to {
            // on board already: getting off at the entry stop is possible unless one got on there
            if i > pos || i == run.from {
                let arr = self.net.time(line, trip, i).0;
                self.off(level, on, line.first + i, arr, round, inside, walks_out, board, alight, useful);
            }
        }
        if run.to < line.len {
            self.leave(level, r, trip, round, on, board, alight, useful);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn off(
        &mut self,
        level: u32,
        on: u32,
        idx: u32,
        arr: i16,
        round: usize,
        inside: &impl Fn(u32) -> bool,
        walks_out: &impl Fn(u32) -> bool,
        board: &[AtomicU8],
        alight: &[AtomicU8],
        useful: &mut bool,
    ) {
        let net = self.net;
        if net.flags[idx as usize] & 2 == 0 || (alight[idx as usize].load(Relaxed) as u32) < level - 1 {
            return;
        }
        let s = net.stops[idx as usize];
        let p = Parent { board: on, alight: idx };
        if arr < self.out_stop[s as usize][round] && walks_out(s) {
            if self.ready[s as usize][RIDES - 1] == INF && self.out_stop[s as usize][RIDES - 1] == INF {
                self.touched.push(s);
            }
            for o in &mut self.out_stop[s as usize][round..] {
                *o = (*o).min(arr);
            }
            *useful = true;
            alight[idx as usize].fetch_max(level as u8, Relaxed);
            if on != u32::MAX {
                self.rank(level, round, on, board, alight);
            }
        }
        self.improve(round, s, arr + net.change[s as usize], p);
        for (v, w) in net.walks_from(s) {
            if inside(*v) {
                self.improve(round, *v, arr + w, p);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn leave(
        &mut self,
        level: u32,
        r: u32,
        trip: u32,
        round: usize,
        on: u32,
        board: &[AtomicU8],
        alight: &[AtomicU8],
        useful: &mut bool,
    ) {
        let out = &mut self.out_run[r as usize];
        if trip >= out[round] {
            return;
        }
        if out[RIDES - 1] == u32::MAX {
            self.touched_runs.push(r);
        }
        for o in &mut out[round..] {
            *o = (*o).min(trip);
        }
        *useful = true;
        if on != u32::MAX {
            self.rank(level, round, on, board, alight);
        }
    }
}

/// What a journey between two groups of stops may use.
pub struct Through<'a> {
    pub net: &'a Net,
    pub cells: &'a Cells,
    pub ranks: &'a Ranks,
    pub ends: Vec<u32>,
}

impl Through<'_> {
    /// Rank a line's stop needs: 0 in the leaf cells of the ends.
    #[inline]
    pub fn need(&self, idx: u32) -> u32 {
        let s = self.net.stops[idx as usize];
        self.ends.iter().map(|e| self.cells.apart(s, *e)).min().unwrap()
    }
}

impl Allow for Through<'_> {
    fn board(&self, _: u32, idx: u32) -> bool {
        self.ranks.board[idx as usize] as u32 >= self.need(idx)
    }
    fn alight(&self, _: u32, idx: u32) -> bool {
        self.ranks.alight[idx as usize] as u32 >= self.need(idx)
    }
}
