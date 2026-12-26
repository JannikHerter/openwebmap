//! How long it takes from one place to many others, without the ways: for a list of search results.
//!
//! The search from the start is made once and each destination's is small, so many cost little more than one. The
//! time isn't what the hierarchy counts (that is what the driver minds), so its arcs have a second number for it
//! in `times-up` and `times-down`.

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
            one: RouteJob { islands: false, ..RouteJob::new(data, one) },
            to: ask.to,
            from: None,
            ends: vec![None; n],
            close: None,
            found: vec![None; n],
        }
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
            let up = self.climbed(s, from, true, least);
            let downs = gather(open.iter().map(|x| self.climbed(s, x.1, false, least)));
            let (up, downs) = (up?, downs?);
            let trips = open.iter().zip(&downs).map(|(&(i, to), down)| {
                let best = best(&up, down);
                let done = least == 0 || proven(&up, down, best.0);
                Ok((i, if done { Some(self.trip(s, [from, to], [&up, down], best)?) } else { None }))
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
        let vehicle = self.one.ask.vehicle;
        for (end, &at) in self.ends.iter_mut().zip(&self.to) {
            if end.is_none() {
                *end = self.one.data.end(at, vehicle);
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
                Ok(end) => self.ends[i] = Some(self.one.data.keep_end(self.to[i], vehicle, end)),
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
                close.insert(i, RouteJob::new(self.one.data.clone(), ask));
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
        let snap = snap(&self.one.data, s, at, leaving, self.one.islands, None, &|n| {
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

    fn climbed(&self, s: &Store, end: &End, up: bool, least: u32) -> Result<Rc<Climb>, Stop> {
        if let Some((_, c)) = end.climbed.borrow().as_ref().filter(|c| c.0 == least) {
            return Ok(c.clone());
        }
        let labels: Vec<Label> = end.labels.iter().map(|l| l.0).collect();
        let c = Rc::new(self.one.climb(s, &labels, up, least, false)?);
        *end.climbed.borrow_mut() = Some((least, c.clone()));
        Ok(c)
    }

    /// Cost and time of the best way: over the hierarchy, or one that doesn't come to it.
    fn trip(
        &self,
        s: &Store,
        [from, to]: [&End; 2],
        sides: [&Climb; 2],
        best: (u32, (u32, u32)),
    ) -> Result<Option<Trip>, Stop> {
        let far = path([from, to], sides, best)?;
        let near = RouteJob::direct(from, to);
        let (cost, time) = match (near, far) {
            (Some((cost, state)), f) if f.as_ref().is_none_or(|f| cost <= f.cost) => {
                let road = from.roads[state as usize];
                let last = (0..to.roads.len()).find(|&v| to.roads[v] == road && to.reached.by[v] == NONE);
                (cost, from.times[state as usize] + to.times[last.ok_or(Stop::Damaged)?])
            }
            (_, Some(f)) => {
                let arcs = f.arcs.iter().map(|&(up, block, arc)| self.one.data.time(s, up, block, arc));
                let arcs: i64 = gather(arcs)?.into_iter().map(i64::from).sum();
                (f.cost, from.times[f.states[0] as usize] + arcs + to.times[f.states[1] as usize])
            }
            _ => return Ok(None),
        };
        Ok(Some(Trip { cost, time: time.clamp(0, INF.into()) as u32 }))
    }
}
