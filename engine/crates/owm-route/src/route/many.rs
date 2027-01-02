//! How long it takes from one place to many others, without the ways: for a list of search results.
//!
//! The search from the start is made once and each destination's is small, so many cost little more than one. The
//! time isn't what the hierarchy counts (that is what the driver minds), so its arcs have a second number for it
//! in `times-up` and `times-down`.
//!
//! With a file of what is different now, there are two ways to each destination as for a route: with the speeds of every
//! day and with those of now. No last search decides between them here, so the answer is one in between: the less
//! of the jams counts, the later one gets to them. Closed roads are closed in both.

use super::*;

#[derive(Clone, Debug)]
pub struct Many {
    pub from: Point,
    pub to: Vec<Point>,
    pub vehicle: Vehicle,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Trip {
    /// As in [`Route`], to a tenth of a second and a quarter of a percent.
    pub cost: u32,
    pub time: u32,
}

pub struct ManyJob {
    one: RouteJob,
    to: Vec<Point>,
    from: Option<Option<End>>,
    ends: Vec<Option<Rc<Option<End>>>>,
    /// The destinations on the start's own roads: each is a route of its own. Known once all ends are.
    close: Option<BTreeMap<usize, RouteJob>>,
    found: Vec<Option<Option<Trip>>>,
}

impl Job for ManyJob {
    type Out = Vec<Option<Trip>>;
    fn step(&mut self, store: &Store) -> Step<Self::Out> {
        match self.run(store) {
            Ok(a) => Step::Done(a),
            Err(Stop::Miss) => Step::Load,
            Err(Stop::Damaged) => Step::Failed,
        }
    }
}

impl ManyJob {
    pub fn new(data: Rc<Data>, ask: Many) -> Self {
        let n = ask.to.len();
        let one = Request { from: ask.from, to: ask.from, vehicle: ask.vehicle };
        ManyJob {
            // (the search around a destination is kept, for starts anywhere)
            one: RouteJob { islands: false, timed: true, ..RouteJob::new(data, one) },
            to: ask.to,
            from: None,
            ends: vec![None; n],
            close: None,
            found: vec![None; n],
        }
    }

    /// With what is different now, as [`RouteJob::now`].
    pub fn now(mut self, frame: Option<Rc<Frame>>) -> Self {
        self.one = self.one.now(frame);
        self
    }

    /// When that was known, if it is used: once there is an answer.
    pub fn live(&self) -> Option<u64> {
        self.one.live()
    }

    fn run(&mut self, s: &Store) -> Result<Vec<Option<Trip>>, Stop> {
        self.one.data.prefetch(s);
        self.find_ends(s)?;
        let Some(Some(from)) = &self.from else { return Ok(vec![None; self.to.len()]) };
        // the destinations next to the start don't wait for the others
        let own = self.close.get_or_insert_default();
        let close = gather(own.iter_mut().map(|(&i, job)| Ok((i, job.run(s)?))));
        let mut open: Vec<(usize, &End)> = Vec::new();
        for (i, to) in self.ends.iter().enumerate() {
            let to = to.as_deref().and_then(|e| e.as_ref());
            open.extend(to.filter(|_| !own.contains_key(&i)).map(|to| (i, to)));
        }
        for more in MORE.iter().map(Some).chain([None]) {
            open.retain(|x| self.found[x.0].is_none());
            let of = |to: &End| more.map_or(0, |&m| common(&from.snap.near, &to.snap.near, m));
            let Some(least) = open.iter().map(|x| of(x.1)).min() else { break };
            for (_, to) in &open {
                self.ask_above(s, [&from.snap.near, &to.snap.near], least);
            }
            // with the speeds of every day, and with those of now where they make a difference
            let faster = open.iter().any(|x| self.one.faster(from, x.1));
            let kinds = if faster { &[false, true][..] } else { &[false] };
            let ups = kinds.iter().map(|&speeds| self.climbed(s, from, true, least, speeds));
            let downs = gather(open.iter().map(|&(_, to)| {
                let kinds = if self.one.faster(from, to) { &[false, true][..] } else { &[false] };
                gather(kinds.iter().map(|&speeds| self.climbed(s, to, false, least, speeds)))
            }));
            let (ups, downs) = (gather(ups)?, downs?);
            let trips = open.iter().zip(&downs).map(|(&(i, to), downs)| {
                let mut trips = Vec::new();
                for (speeds, (up, down)) in [false, true].into_iter().zip(ups.iter().zip(downs)) {
                    let best = best(up, down);
                    if least > 0 && !proven(up, down, best.0) {
                        return Ok((i, None));
                    }
                    trips.push(self.trip(s, [from, to], [up, down], best, speeds));
                }
                let trips = gather(trips)?;
                Ok((
                    i,
                    Some(match trips[..] {
                        [Some((usual, _)), Some(now)] => Some(fade(usual, now)),
                        _ => trips[0].map(|t| t.0),
                    }),
                ))
            });
            for (i, trip) in gather(trips)? {
                self.found[i] = trip;
            }
        }
        for (i, r) in close? {
            self.found[i] = Some(r.map(|r| Trip { cost: r.cost, time: r.time }));
        }
        Ok(self.found.iter().map(|f| f.flatten()).collect())
    }

    /// The search around the start and around every destination. Those around destinations are kept for the next
    /// question: the same places from somewhere else cost next to nothing.
    fn find_ends(&mut self, s: &Store) -> Result<(), Stop> {
        if self.close.is_some() {
            return Ok(());
        }
        self.one.check_live(s)?;
        let vehicle = self.one.ask.vehicle;
        let live = self.one.live().unwrap_or(0);
        for (end, &at) in self.ends.iter_mut().zip(&self.to) {
            if end.is_none() {
                *end = self.one.data.end((at, vehicle, live));
            }
        }
        let left: Vec<usize> = (0..self.to.len()).filter(|&i| self.ends[i].is_none()).collect();
        let start = self.one.ask.from;
        let places: Vec<Point> = left.iter().map(|&i| self.to[i]).chain([start]).collect();
        self.one.data.prefetch_ends(s, &places);
        // one place after the other to its end, so that a few unpacked blocks are enough for all
        let mut missing = Ok(());
        let mut near = None;
        if self.from.is_none() {
            match self.end(s, start, true, &mut near) {
                Ok(end) => self.from = Some(end),
                Err(e) => missing = Err(e),
            }
        }
        if let Some(Some(from)) = &self.from {
            near = Some(from.snap.near.clone());
        }
        for i in left {
            let mut there = None;
            match self.end(s, self.to[i], false, &mut there) {
                Ok(end) => self.ends[i] = Some(self.one.data.keep_end((self.to[i], vehicle, live), end)),
                Err(e) => missing = Err(e),
            }
            if let (Some(from), Some(to)) = (&near, &there) {
                self.ask_above(s, [from, to], common(from, to, MORE[0]));
            }
        }
        missing?;
        let Some(Some(from)) = &self.from else { return Ok(()) };
        let same = |to: &End| {
            from.snap.junction.is_some() && from.snap.junction == to.snap.junction
                || from.sides.iter().any(|x| to.sides.iter().any(|y| x.0 == y.0))
                || (from.snap.block, from.snap.edge) == (to.snap.block, to.snap.edge)
        };
        let mut close = BTreeMap::new();
        for (i, end) in self.ends.iter().enumerate() {
            if end.as_deref().and_then(|e| e.as_ref()).is_some_and(same) {
                let ask = Request { to: self.to[i], ..self.one.ask.clone() };
                let job = RouteJob::new(self.one.data.clone(), ask).now(self.one.live.clone());
                close.insert(i, job);
            }
        }
        self.close = Some(close);
        Ok(())
    }

    /// The search around a place. `near` is what a route from there needs, as soon as that is known.
    fn end(
        &self,
        s: &Store,
        at: Point,
        leaving: bool,
        near: &mut Option<Around>,
    ) -> Result<Option<End>, Stop> {
        let known = RefCell::new(None);
        let snap = snap(&self.one.data, s, at, leaving, self.one.islands, self.one.frame(), &|n| {
            *known.borrow_mut() = Some(n.clone());
            self.one.ask_for(s, n)
        });
        *near = known.into_inner();
        snap?.map(|snap| self.one.labels(s, snap, &[], leaving)).transpose()
    }

    fn ask_above(&self, s: &Store, near: [&Around; 2], least: u32) {
        self.one.ask_above(s, near, least);
        for (up, n) in [true, false].into_iter().zip(near) {
            self.one.data.prefetch_times(s, up, n.search.range(least..).copied());
        }
    }

    fn climbed(&self, s: &Store, end: &End, up: bool, least: u32, speeds: bool) -> Result<Rc<Climb>, Stop> {
        let known = &end.climbed[usize::from(speeds)];
        if let Some((_, c)) = known.borrow().as_ref().filter(|c| c.0 == least) {
            return Ok(c.clone());
        }
        let labels: Vec<Label> = end.labels.iter().map(|l| l.0).collect();
        let c = Rc::new(self.one.climb(s, &labels, up, least, speeds)?);
        *known.borrow_mut() = Some((least, c.clone()));
        Ok(c)
    }

    /// Cost and time of the best way: over the hierarchy, or one that doesn't come to it.
    fn trip(
        &self,
        s: &Store,
        [from, to]: [&End; 2],
        sides: [&Climb; 2],
        best: (u32, (u32, u32)),
        speeds: bool,
    ) -> Result<Option<(Trip, Jams)>, Stop> {
        let far = path([from, to], sides, best)?;
        let near = RouteJob::direct(from, to);
        let (cost, time, jams) = match (near, far) {
            (Some((cost, state)), f) if f.as_ref().is_none_or(|f| cost <= f.cost) => {
                let road = from.roads[state as usize];
                let last = (0..to.roads.len()).find(|&v| to.roads[v] == road && to.reached.by[v] == NONE);
                (cost, from.times[state as usize] + to.times[last.ok_or(Stop::Damaged)?], Jams::default())
            }
            (_, Some(f)) => {
                let begun = from.times[f.states[0] as usize];
                let (arcs, jams) = self.arcs(s, &f, speeds, begun)?;
                let state = f.states[1] as usize;
                // the jams around the destination
                let (ms, end) = (begun + arcs, to.times[state]);
                let late = to.late.get(state).map_or(0, |&l| l.max(0));
                let gone = late - late * counts((end - late).max(1), end.max(1), ms) / 65536;
                ((i64::from(f.cost) - gone).max(0) as u32, ms + end - gone, jams)
            }
            _ => return Ok(None),
        };
        Ok(Some((Trip { cost, time: time.clamp(0, INF.into()) as u32 }, jams)))
    }

    /// How long an arc takes: what it costs more than when that was written down is all delay. And its number before
    /// the speeds of now.
    fn arc(&self, s: &Store, up: bool, block: u32, arc: u32, speeds: bool) -> Result<(i64, u32), Stop> {
        let part = self.one.part(s, up, block, speeds)?;
        let cost = part.arcs.get(arc as usize).ok_or(Stop::Damaged)?.1;
        let usual = |arc: u32| {
            let part = self.one.data.part(s, up, block)?;
            let cost = part.arcs.get(arc as usize).ok_or(Stop::Damaged)?.1;
            Ok((cost, self.one.data.time(s, up, block, arc)?))
        };
        let ((then, time), was) = match &part {
            Shown::Usual(_) => (usual(arc)?, arc),
            Shown::Changed(c) => {
                let takes = match (c.takes[arc as usize], c.ways[arc as usize]) {
                    (Some(takes), _) => takes,
                    (None, Way::Usual(arc)) => usual(arc)?,
                    (None, Way::New(_)) => return Err(Stop::Damaged),
                };
                // (a block without news of speeds is the one with the closed roads)
                let news = self.one.frame().is_some_and(|f| f.faster(up, block));
                (takes, if news { c.was[arc as usize] } else { arc })
            }
        };
        let time = i64::from(time) + (i64::from(cost) - i64::from(then)) * 100;
        Ok((time.clamp(0, INF.into()), was))
    }

    /// How long the arcs of a way take that begins with so many milliseconds.
    fn arcs(&self, s: &Store, f: &Found, speeds: bool, begun: i64) -> Result<(i64, Jams), Stop> {
        // those upwards were found from the top
        let ups = f.arcs.iter().filter(|a| a.0).count();
        let arcs = f.arcs[..ups].iter().rev().chain(&f.arcs[ups..]);
        let all = gather(arcs.map(|&(up, block, arc)| {
            let (time, was) = self.arc(s, up, block, arc, speeds)?;
            // the way round a closed road isn't a jam
            let before = if speeds && was != NONE { self.arc(s, up, block, was, false)?.0 } else { time };
            Ok((before, time))
        }))?;
        let mut ms = begun;
        let mut jams = Jams::default();
        for (before, time) in all {
            let delay = (time - before).max(0);
            jams.all += delay;
            jams.counts += delay * counts(before, time, ms + before / 2) / 65536;
            ms += time;
        }
        Ok((ms - begun, jams))
    }
}

/// How much longer a way takes because of the speeds of now, in milliseconds, and how much of that is left when one
/// gets there.
#[derive(Clone, Copy, Default)]
struct Jams {
    all: i64,
    counts: i64,
}

/// How much of a delay is left when one gets there after so many milliseconds, in 65536ths. `before` and `now`: how
/// long the way takes without it and now. The speed goes back to the usual one evenly, so of a bad jam little is
/// left soon.
fn counts(before: i64, now: i64, ms: i64) -> i64 {
    let ms = ms.clamp(0, FADED.into());
    let all = i64::from(FADED);
    (before * (all - ms)) / ((before * all + (now - before) * ms) >> 16).max(1)
}

/// Between two trips, with the speeds of every day and with those of now: these say less the later one gets there.
fn fade(usual: Trip, (now, jams): (Trip, Jams)) -> Trip {
    // a delay that isn't on this way: it is one around a jam
    let more = |a: u32, b: u32| i64::from(b) - i64::from(a);
    let longer = more(usual.cost, now.cost).max(more(usual.time, now.time));
    let around = (longer - jams.all).max(i64::from(jams.all == 0));
    let left = jams.counts + around * counts(1, 2, i64::from(usual.time) / 2) / 65536;
    let share = left * 65536 / (jams.all + around);
    let between = |a, b| (i64::from(a) + more(a, b) * share / 65536).max(0) as u32;
    Trip { cost: between(usual.cost, now.cost), time: between(usual.time, now.time) }
}
