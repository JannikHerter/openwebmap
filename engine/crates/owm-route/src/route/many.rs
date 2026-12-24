//! How long a car takes from one place to many others, without the ways: for a list of search results.
//!
//! The search from the start is made once and each destination's is small, so many cost little more than one. The
//! time isn't what the hierarchy counts (that is what the driver minds), so its arcs have a second number for it
//! in `times-up` and `times-down`.

use super::*;

#[derive(Clone, Debug)]
pub struct Many {
    pub from: Point,
    pub to: Vec<Point>,
    pub car: Car,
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
    ends: Vec<Option<Option<End>>>,
    /// The destinations on the start's own roads: each is a route of its own.
    close: BTreeMap<usize, RouteJob>,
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
        let one = Request { from: ask.from, to: ask.from, car: ask.car };
        ManyJob {
            one: RouteJob::new(data, one),
            to: ask.to,
            from: None,
            ends: (0..n).map(|_| None).collect(),
            close: BTreeMap::new(),
            found: vec![None; n],
        }
    }

    fn run(&mut self, s: &Store) -> Result<Vec<Option<Trip>>, Stop> {
        self.one.data.prefetch(s);
        self.find_ends(s)?;
        let Some(Some(from)) = &self.from else { return Ok(vec![None; self.to.len()]) };
        // the destinations next to the start don't wait for the others
        let close = self.close.iter_mut().map(|(&i, job)| Ok((i, job.run(s)?)));
        let close = gather(close);
        let mut open = Vec::new();
        for (i, to) in self.ends.iter().enumerate() {
            match to {
                Some(Some(to)) if self.found[i].is_none() && !self.close.contains_key(&i) => {
                    open.push((i, to))
                }
                _ => {}
            }
        }
        let labels = |e: &End| e.labels.iter().map(|l| l.0).collect::<Vec<_>>();
        let start = labels(from);
        for more in MORE.iter().map(Some).chain([None]) {
            let of = |to: &End| more.map_or(0, |&m| common(&from.snap.near, &to.snap.near, m));
            let Some(least) = open.iter().map(|x| of(x.1)).min() else { break };
            for (_, to) in &open {
                self.ask_above(s, [&from.snap.near, &to.snap.near], least);
            }
            let up = self.one.climb(s, &start, true, least);
            let downs = gather(open.iter().map(|x| self.one.climb(s, &labels(x.1), false, least)));
            let (up, downs) = (up?, downs?);
            let trips = open.iter().zip(&downs).map(|(&(i, to), down)| {
                let best = best(&up, down);
                let done = least == 0 || proven(&up, down, best.0);
                Ok((i, if done { Some(self.trip(s, from, to, &up, down, best)?) } else { None }))
            });
            for (i, trip) in gather(trips)? {
                self.found[i] = trip;
            }
            open.retain(|x| self.found[x.0].is_none());
        }
        for (i, r) in close? {
            self.found[i] = Some(r.map(|r| Trip { cost: r.cost, time: r.time }));
        }
        Ok(self.found.iter().map(|f| f.flatten()).collect())
    }

    /// The search around the start and around every destination.
    fn find_ends(&mut self, s: &Store) -> Result<(), Stop> {
        if self.from.is_some() && self.ends.iter().all(|e| e.is_some()) {
            return Ok(());
        }
        let places: Vec<Point> = std::iter::once(self.one.ask.from).chain(self.to.iter().copied()).collect();
        self.one.data.prefetch_ends(s, &places);
        let near = RefCell::new(vec![None; places.len()]);
        let snaps: Vec<_> = (0..places.len())
            .map(|i| {
                snap(&self.one.data, s, places[i], i == 0, &|n| {
                    near.borrow_mut()[i] = Some(n.clone());
                    self.one.ask_for(s, n)
                })
            })
            .collect();
        let near = near.into_inner();
        if let Some(from) = &near[0] {
            for to in near[1..].iter().flatten() {
                self.ask_above(s, [from, to], common(from, to, MORE[0]));
            }
        }
        let mut snaps = gather(snaps)?.into_iter();
        let Some(from) = snaps.next().flatten() else {
            self.from = Some(None);
            self.ends.iter_mut().for_each(|e| *e = Some(None));
            return Ok(());
        };
        for (i, to) in snaps.enumerate() {
            let same = |to: &Snap| {
                from.junction.is_some() && from.junction == to.junction
                    || (from.block, from.edge) == (to.block, to.edge)
            };
            if to.as_ref().is_some_and(same) {
                self.close(i);
                self.ends[i] = Some(None);
            } else {
                self.ends[i] = Some(to.map(|to| self.one.labels(s, to, &[], false)).transpose()?);
            }
        }
        let from = self.one.labels(s, from, &[], true)?;
        for i in 0..self.ends.len() {
            let Some(Some(to)) = &self.ends[i] else { continue };
            if from.sides.iter().any(|x| to.sides.iter().any(|y| x.0 == y.0)) {
                self.close(i);
            }
        }
        self.from = Some(Some(from));
        Ok(())
    }

    fn ask_above(&self, s: &Store, near: [&Around; 2], least: u32) {
        self.one.ask_above(s, near, least);
        for (up, n) in [true, false].into_iter().zip(near) {
            self.one.data.prefetch_times(s, up, n.search.range(least..).copied());
        }
    }

    fn close(&mut self, i: usize) {
        let ask = Request { to: self.to[i], ..self.one.ask.clone() };
        self.close.insert(i, RouteJob::new(self.one.data.clone(), ask));
    }

    /// Cost and time of the best way: over the hierarchy, or one that doesn't come to it.
    fn trip(
        &self,
        s: &Store,
        from: &End,
        to: &End,
        up: &Climb,
        down: &Climb,
        best: (u32, (u32, u32)),
    ) -> Result<Option<Trip>, Stop> {
        let far = path([from, to], [up, down], best)?;
        let near = RouteJob::direct(from, to);
        if let Some((cost, state)) = near.filter(|x| far.as_ref().is_none_or(|f| x.0 <= f.cost)) {
            let time =
                self.time(s, from, state, true)? - self.rest(s, to, from.roads[state as usize], false)?;
            return Ok(Some(Trip { cost, time: time.max(0) as u32 }));
        }
        let Some(f) = far else { return Ok(None) };
        let ends = [self.time(s, from, f.states[0], true), self.time(s, to, f.states[1], false)];
        let arcs = f.arcs.iter().map(|&(up, block, arc)| self.one.data.time(s, up, block, arc));
        let arcs = gather(arcs).map(|x| x.into_iter().map(i64::from).sum());
        let time: i64 = gather(ends.into_iter().chain([arcs]))?.into_iter().sum();
        Ok(Some(Trip { cost: f.cost, time: time.clamp(0, INF.into()) as u32 }))
    }

    /// How long the way between a state and an end takes. The road of this state counts with the start.
    fn time(&self, s: &Store, end: &End, state: u32, leaving: bool) -> Result<i64, Stop> {
        let mut way = Vec::new();
        let mut v = state;
        while v != NONE {
            way.push(end.roads[v as usize]);
            v = end.reached.by[v as usize];
        }
        let place = way[way.len() - 1];
        if leaving {
            way.reverse();
        }
        let roads = self.one.data.roads(s, &way.iter().map(|r| r.0).collect())?;
        let way: Vec<u32> = way
            .iter()
            .map(|&(b, k)| Ok(roads.edges[roads.find(b).ok_or(Stop::Damaged)? as usize] + k))
            .collect::<Result<_, Stop>>()?;
        let times = roads.time(&self.one.ask.car, &no_news, &way);
        let all: i64 = times[usize::from(!leaving)..].iter().map(|t| i64::from(t.0) + i64::from(t.1)).sum();
        Ok(all - self.rest(s, end, place, leaving)?)
    }

    /// The part of a road at an end that isn't driven.
    fn rest(&self, s: &Store, end: &End, road: (BlockKey, u32), leaving: bool) -> Result<i64, Stop> {
        let mut keys = end.own.clone();
        keys.insert(end.snap.block);
        keys.extend(end.snap.junction.map(|j| j.0));
        let roads = self.one.data.roads(s, &keys)?;
        let r = roads.edges[roads.find(road.0).ok_or(Stop::Damaged)? as usize] + road.1;
        let sides = end.snap.sides(&roads, &BTreeMap::new(), leaving)?;
        let share = sides.iter().find(|x| x.0 == r).ok_or(Stop::Damaged)?.1;
        let time = roads.time(&self.one.ask.car, &no_news, &[r])[0].1;
        let driven = |share: u32| ((u64::from(time) * u64::from(share)) >> 16) as i64;
        Ok(if leaving { driven(share) } else { i64::from(time) - driven(share) })
    }
}
