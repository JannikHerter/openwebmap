//! One route, from the files. In four steps, each of which can wait for blocks:
//!
//! 1. The roads next to both ends ([`snap`]), with all blocks around them and the hierarchy above them.
//! 2. An exact search in the blocks around each end until it reaches the hierarchy, and the hierarchy's own search
//!    between the two.
//! 3. Which blocks the arcs it found pass through.
//! 4. An exact search in just these blocks; in the middle of a long route only over their fast roads ([`Middle`]).
//!
//! So the hierarchy only says where to look. Every turn of the answer comes from the graph itself, and small
//! changes (a lower top speed, a slow road) are taken into account, in the middle among the fast roads.
//!
//! With a file of what is different now ([`crate::live`]) the hierarchy knows the closed roads, and steps 2 and 3 are
//! done twice: with the speeds of every day and with those of now. Step 4 has the blocks of both ways.

pub mod many;

use crate::cost::Live;
use crate::data::{Data, gather};
use crate::fast::{Fast, FastState};
use crate::files::{Around, Parent, Part};
use crate::live::{Changed, FADED, Frame, News, Way, from_byte, later};
use crate::snap::{Snap, Why, cell_of, links, metres, small_cell, snap};
use crate::states::{BlockKey, Graph, INF, NONE, Roads};
use crate::vehicle::Vehicle;
use owm_graph::shapes::{Point, Shapes};
use owm_store::{Job, Step, Stop, Store};
use std::cell::RefCell;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap, HashMap};
use std::rc::Rc;

#[derive(Clone, Debug)]
pub struct Request {
    pub from: Point,
    pub to: Point,
    pub vehicle: Vehicle,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Route {
    /// What the driver minds, in milliseconds: the time and what makes some roads worse than others.
    pub cost: u32,
    /// Milliseconds.
    pub time: u32,
    /// Metres.
    pub length: u32,
    /// Whether it leads over a road that is closed at certain hours, or where a turn is forbidden then. All of them
    /// count as open here, so without one the route is the best one at any hour; with one a server has to say.
    pub hours: bool,
    pub line: Vec<Point>,
    /// Block and number of each road, its part of `length` and, with the junction before it, of `time`.
    pub roads: Vec<((BlockKey, u32), u32, u32)>,
    pub work: Work,
}

/// What was looked at, for measuring.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Work {
    /// Nodes and arcs of the hierarchy.
    pub nodes: usize,
    pub arcs: usize,
    /// Blocks of the graph in the last search, those of which only the fast roads were read, and states it came to.
    pub blocks: usize,
    pub fast: usize,
    /// How often it had to read more search blocks.
    pub again: usize,
    pub states: usize,
    /// What the hierarchy expects the route to cost, `u32::MAX` if it found none.
    pub expected: u32,
}

/// `None`: no way, or no road near an end. [`RouteJob::places`] says where the ends are.
pub type Answer = Option<Route>;

/// Where a route begins or ends, next to the place that was asked for. In metres.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Place {
    pub away: u64,
    /// A nearer road on which it can't. So the way there isn't one to the place itself, however good it is.
    pub missed: Option<(u64, Why)>,
}

/// A state's place in the hierarchy and what it costs to get there.
type Label = ((u32, u32), u32);
/// A road, by block and number, and what it costs to begin or end there.
type Side = ((BlockKey, u32), u32);

type Kept = Option<(u32, Rc<Climb>)>;

/// An end of the route, and the search around it.
pub(crate) struct End {
    snap: Snap,
    /// Where the route can begin or end: block and road, and what that costs as [`RouteJob::begin`] says.
    sides: Vec<Side>,
    /// Only for [`many`]: by state the milliseconds from the start to the end of its road, or from there to the destination (less than
    /// nothing on the destination's own road, which isn't driven to its end).
    times: Vec<i64>,
    /// How much of that is because of the speeds of now. Only for a destination, and empty if none is known.
    late: Vec<i64>,
    /// With everyday speeds and with those of now: the search blocks a list of times was made with, and the climb
    /// over them.
    climbed: [RefCell<Kept>; 2],
    /// Where the search met the hierarchy, with the state there.
    labels: Vec<(Label, u32)>,
    /// All states it came to: cost, the one before, block and road.
    reached: Reached,
    roads: Vec<(BlockKey, u32)>,
    /// The blocks both junctions of these roads are in.
    own: BTreeSet<BlockKey>,
}

impl End {
    /// [`Snap::sides`] in other blocks: those the search around this end had, so without the ones where nobody gets
    /// to or away from.
    fn on(&self, roads: &Roads, leaving: bool) -> Result<Vec<(u32, u32)>, Stop> {
        let mut sides = self.snap.sides(roads, &BTreeMap::new(), leaving)?;
        sides.retain(|x| {
            let (b, k) = roads.place(x.0);
            self.sides.iter().any(|s| s.0 == (roads.keys[b as usize], k))
        });
        Ok(sides)
    }

    /// The blocks on the way between a state and this end.
    fn way(&self, state: u32, out: &mut BTreeSet<BlockKey>) {
        let mut v = state;
        while v != NONE {
            out.insert(self.roads[v as usize].0);
            v = self.reached.by[v as usize];
        }
    }
}

/// Costs to the destination count to the end of its road, and the rest of that road is taken off again. So that
/// this never gets below zero, everything has this much more.
const ZERO: u32 = 1 << 28;

pub struct RouteJob {
    data: Rc<Data>,
    ask: Request,
    /// What is different now.
    live: Option<Rc<Frame>>,
    /// Whether both ends may be on islands: if there is no way between them, on the mainland.
    islands: bool,
    /// Whether [`End::times`] is asked for.
    timed: bool,
    places: [Option<Place>; 2],
    ends: Option<[Option<End>; 2]>,
    corridor: Option<Corridor>,
    work: Work,
}

/// The blocks to search in.
#[derive(Default)]
struct Corridor {
    whole: BTreeSet<BlockKey>,
    /// Those whose fast roads are enough. Where the way changes from one kind to the other, a block is in both.
    fast: BTreeSet<BlockKey>,
}

impl Job for RouteJob {
    type Out = Answer;
    fn step(&mut self, store: &Store) -> Step<Answer> {
        match self.run(store) {
            Ok(a) => Step::Done(a),
            Err(Stop::Miss) => Step::Load,
            Err(Stop::Damaged) => Step::Failed,
        }
    }
}

fn no_news(_: u32) -> Live {
    Live::Unknown
}

impl RouteJob {
    pub fn new(data: Rc<Data>, ask: Request) -> Self {
        let work = Work { expected: u32::MAX, ..Work::default() };
        RouteJob {
            data,
            ask,
            live: None,
            islands: true,
            timed: false,
            places: [None; 2],
            ends: None,
            corridor: None,
            work,
        }
    }

    /// With what is different now. For cars: nobody measures how fast others are, and a road closed to cars may be
    /// open to them.
    pub fn now(mut self, frame: Option<Rc<Frame>>) -> Self {
        self.live = frame.filter(|_| matches!(self.ask.vehicle, Vehicle::Car(_)));
        self
    }

    /// When that was known, if it is used: once there is an answer.
    pub fn live(&self) -> Option<u64> {
        self.live.as_ref().map(|f| f.at)
    }

    fn frame(&self) -> Option<&Frame> {
        self.live.as_deref()
    }

    /// What is known about some roads.
    fn news(&self, roads: &Roads) -> Result<News, Stop> {
        self.frame().map_or(Ok(News::default()), |frame| frame.news(roads))
    }

    /// The search without the hierarchy, over all these roads: the truth, if they are all there are.
    pub fn truth(&mut self, s: &Store, roads: &Roads) -> Result<Answer, Stop> {
        loop {
            self.find_ends(s)?;
            let a = match &self.ends {
                Some([Some(from), Some(to)]) => self.finish(s, roads, &Middle::default(), from, to)?,
                _ => None,
            };
            if a.is_some() || !self.leave_islands() {
                return Ok(a);
            }
        }
    }

    /// Where the route begins and ends, once there is an answer. `None`: no road.
    pub fn places(&self) -> [Option<Place>; 2] {
        self.places
    }

    /// From now on both ends are on the mainland. `false`: they were already.
    fn leave_islands(&mut self) -> bool {
        let island = |e: &Option<End>| e.as_ref().is_some_and(|e| e.snap.island);
        let was = self.ends.as_ref().is_some_and(|e| e.iter().any(island));
        if was {
            (self.islands, self.ends, self.corridor) = (false, None, None);
        }
        was
    }

    /// Does without the live file if it isn't for these files.
    fn check_live(&mut self, s: &Store) -> Result<(), Stop> {
        if let Some(frame) = &self.live {
            match frame.fits(s, &self.data) {
                Ok(false) => self.live = None,
                // nothing can be found before this is there
                Ok(true) | Err(Stop::Miss) => {}
                Err(e) => return Err(e),
            }
        }
        Ok(())
    }

    fn find_ends(&mut self, s: &Store) -> Result<(), Stop> {
        if self.ends.is_some() {
            return Ok(());
        }
        self.check_live(s)?;
        // what a route from the places needs is known before they are
        let near = RefCell::new([None, None]);
        let snaps = [(self.ask.from, true), (self.ask.to, false)].map(|(p, leaving)| {
            snap(&self.data, s, p, leaving, self.islands, self.frame(), &|n| {
                near.borrow_mut()[usize::from(!leaving)] = Some(n.clone());
                self.ask_for(s, n)
            })
        });
        if let [Some(from), Some(to)] = &*near.borrow() {
            self.ask_above(s, [from, to], common(from, to, MORE[0]));
        }
        let snaps = <[_; 2]>::try_from(gather(snaps)?);
        if let Ok(snaps) = &snaps {
            self.places = snaps.each_ref().map(|s| {
                let s = s.as_ref()?;
                let missed = s.missed.map(|(away, why)| (away / 100, why));
                Some(Place { away: s.away / 100, missed })
            });
        }
        let Ok([Some(mut from), Some(mut to)]) = snaps else {
            self.ends = Some([None, None]);
            return Ok(());
        };
        if from.junction == to.junction {
            // a way from a junction to itself would lead around: only the roads next to the points count
            (from.junction, to.junction) = (None, None);
        }
        if from.junction.or(to.junction).is_none() && (from.block, from.edge) == (to.block, to.edge) {
            self.behind(s, &mut from, to.share)?;
        }
        let to = self.labels(s, to, &[], false)?;
        let from = self.labels(s, from, &to.sides, true)?;
        self.ends = Some([Some(from), Some(to)]);
        Ok(())
    }

    /// The destination is on the road of the start: in one direction it lies behind, and the way there begins at
    /// the junction this road leads to. Adds what a route from there needs.
    fn behind(&self, s: &Store, from: &mut Snap, to: u32) -> Result<(), Stop> {
        let mut keys = from.near.blocks.clone();
        keys.insert(from.block);
        let roads = self.data.roads(s, &keys)?;
        let road = roads.edges[roads.find(from.block).ok_or(Stop::Damaged)? as usize] + from.edge;
        let junction = if to < from.share { roads.end(road).map(|e| e.0) } else { Some(roads.start(road)) };
        let Some((block, n)) = junction else { return Ok(()) };
        let shapes = self.data.shapes(s, roads.keys[block as usize])?;
        let at = *shapes.positions.get(n as usize).ok_or(Stop::Damaged)?;
        let (cell, small) = cell_of(small_cell(at));
        if let Some((_, near)) = self.data.places(s, cell)? {
            near.add(small, &mut from.near);
        }
        self.ask_for(s, &from.near)
    }

    fn run(&mut self, s: &Store) -> Result<Answer, Stop> {
        loop {
            let a = self.search(s)?;
            if a.is_some() || !self.leave_islands() {
                return Ok(a);
            }
        }
    }

    fn search(&mut self, s: &Store) -> Result<Answer, Stop> {
        self.data.prefetch(s);
        if self.ends.is_none() {
            self.data.prefetch_ends(s, &[self.ask.from, self.ask.to]);
            self.data.prefetch_line(s, self.ask.from, self.ask.to);
        }
        self.find_ends(s)?;
        let Some([Some(from), Some(to)]) = &self.ends else { return Ok(None) };
        if self.corridor.is_none() {
            let mut work = self.work;
            let mut c = self.look_in(s, from, to, &mut work)?;
            // the shapes of the roads at both ends are there
            c.whole.extend(from.own.iter().chain(&to.own));
            self.corridor = Some(c);
            self.work = work;
        }
        let Some(corridor) = &self.corridor else { return Ok(None) };
        // asked for together with the roads, unpacked where the way goes
        self.data.prefetch_shapes(s, &corridor.whole);
        let fast = gather(corridor.fast.iter().map(|&k| Ok((k, self.data.fast(s, k)?))));
        let mut whole = corridor.whole.clone();
        if let Ok(fast) = &fast {
            // A turn restriction that began on a fast road and goes on in a whole block: the rule is where it began.
            while let Some(b) = fast
                .iter()
                .filter(|f| whole.contains(&f.0))
                .flat_map(|f| f.1.states.iter().flat_map(|s| &s.carry))
                .find(|c| !whole.contains(&c.0))
            {
                whole.insert(b.0);
            }
        }
        let roads = self.data.roads(s, &whole);
        let (fast, roads) = (fast?, roads?);
        let news = fast.iter().map(|&(key, _)| match self.frame() {
            Some(frame) => frame.roads(key),
            None => Ok(HashMap::new()),
        });
        let news = gather(news)?;
        let middle = Middle::new(&roads, fast, news);
        self.finish(s, &roads, &middle, from, to)
    }

    /// The blocks along the best way between two ends: by the speeds of every day, and by those of now.
    fn look_in(&self, s: &Store, from: &End, to: &End, work: &mut Work) -> Result<Corridor, Stop> {
        let mut c = Corridor::default();
        let direct = Self::direct(from, to);
        let kinds = [false, true].into_iter().filter(|&speeds| !speeds || self.faster(from, to));
        let found = gather(kinds.map(|speeds| self.hierarchy(s, from, to, speeds, work)))?;
        let found: Vec<Found> = found.into_iter().flatten().collect();
        // over there, not farther than the hierarchy begins
        let (far, near): (Vec<_>, Vec<_>) =
            found.iter().partition(|f| direct.is_none_or(|(cost, _)| cost > f.cost));
        match direct {
            Some((_, state)) if far.is_empty() || !near.is_empty() => from.way(state, &mut c.whole),
            // there is no way
            None if far.is_empty() => {
                c.whole.extend(from.snap.near.blocks.iter().chain(&to.snap.near.blocks))
            }
            _ => {}
        }
        let lists = far.iter().map(|f| gather(f.arcs.iter().map(|&a| self.blocks_of(s, a, f.speeds))));
        for (f, lists) in far.iter().zip(gather(lists)?) {
            // those upwards were found from the top
            let ups = f.arcs.iter().filter(|a| a.0).count();
            let mut at = from.roads[f.states[0] as usize].0;
            for i in (0..ups).rev().chain(ups..lists.len()) {
                let (blocks, fast) = &lists[i];
                let kind = if *fast && self.ask.vehicle.usual() { &mut c.fast } else { &mut c.whole };
                // the turn onto an arc's first road is with the road before it
                kind.insert(at);
                kind.extend(blocks);
                at = *blocks.last().unwrap_or(&at);
            }
            from.way(f.states[0], &mut c.whole);
            to.way(f.states[1], &mut c.whole);
        }
        Ok(c)
    }

    /// Whether speeds make a difference where a search between two ends looks.
    fn faster(&self, from: &End, to: &End) -> bool {
        let Some(frame) = self.frame() else { return false };
        let one = |e: &End, up| e.snap.near.search.iter().any(|&b| frame.faster(up, b));
        one(from, true) || one(to, false)
    }

    /// The blocks an arc passes through after its first road, and whether their fast roads are enough.
    fn blocks_of(
        &self,
        s: &Store,
        (up, block, arc): (bool, u32, u32),
        speeds: bool,
    ) -> Result<(Vec<BlockKey>, bool), Stop> {
        let arc = match self.part(s, up, block, speeds)? {
            Shown::Usual(_) => arc,
            Shown::Changed(c) => match c.ways.get(arc as usize).ok_or(Stop::Damaged)? {
                Way::Usual(arc) => *arc,
                Way::New(i) => return c.lists.get(*i as usize).cloned().ok_or(Stop::Damaged),
            },
        };
        self.data.way(s, up, block, arc)
    }

    /// A search block without the closed roads, and with the speeds of now if they count.
    fn part(&self, s: &Store, up: bool, block: u32, speeds: bool) -> Result<Shown, Stop> {
        if let Some(frame) = self.frame()
            && let Some(c) = frame.part(s, &self.data, up, block, speeds)?
        {
            return Ok(Shown::Changed(c));
        }
        Ok(Shown::Usual(self.data.part(s, up, block)?))
    }

    /// The best way that doesn't touch the hierarchy: its cost, and its last state in the search around the start.
    fn direct(from: &End, to: &End) -> Option<(u32, u32)> {
        let all = from.reached.cost.iter().zip(&from.roads).zip(0..);
        let ways = all.filter_map(|((&cost, road), v)| {
            let rest = to.sides.iter().find(|x| x.0 == *road)?.1;
            let sum = cost.checked_add(rest).filter(|&x| (ZERO..INF).contains(&x))?;
            Some((sum - ZERO, v))
        });
        ways.min()
    }

    /// Asks for the search blocks above both ends, from number `least` on.
    fn ask_above(&self, s: &Store, near: [&Around; 2], least: u32) {
        for (up, n) in [true, false].into_iter().zip(near) {
            for &b in n.search.range(least..) {
                self.data.prefetch_ways(s, up, b);
                let _ = self.data.part(s, up, b);
            }
        }
    }

    /// Loads the roads that a search needs that begins or ends in a map cell.
    fn ask_for(&self, s: &Store, n: &Around) -> Result<(), Stop> {
        let blocks = gather(n.blocks.iter().map(|&b| Ok((self.data.block(s, b), self.data.links(s, b)))));
        for (block, links) in blocks? {
            block?;
            links?;
        }
        Ok(())
    }

    /// The states of a road at an end and what each costs: from the point to the end of the road, or, for the
    /// destination, minus what lies behind it.
    fn begin(&self, g: &mut Graph, news: &News, sides: &[(u32, u32)], leaving: bool) -> Vec<(u32, u32)> {
        let mut out = Vec::new();
        for &(road, share) in sides {
            let rest = self.rest(g.r, road, news.at(road, 0), share);
            if leaving {
                out.push((g.base(road), rest));
            } else {
                g.base(road);
                out.extend(g.all(road).map(|s| (s, ZERO - rest)));
            }
        }
        out.retain(|x| x.0 != NONE);
        out
    }

    /// What the part of a road after `share` of it costs.
    fn rest(&self, r: &Roads, road: u32, live: Live, share: u32) -> u32 {
        let along = self.ask.vehicle.along(&r.lane(road), r.edge(road).1, live).min(ZERO / 2);
        ((u64::from(along) * u64::from(65536 - share)) >> 16) as u32
    }

    /// Searches around an end until the hierarchy is reached. `goal`: from the start, where the route can end.
    fn labels(&self, s: &Store, snap: Snap, goal: &[Side], leaving: bool) -> Result<End, Stop> {
        let mut keys = snap.near.blocks.clone();
        keys.insert(snap.block);
        let links: BTreeMap<_, _> =
            gather(keys.iter().map(|&k| Ok((k, links(&self.data, s, k, self.islands, self.frame())?))))?
                .into_iter()
                .collect();
        let roads = self.data.roads(s, &keys)?;
        let mut g = Graph::new(&roads);
        let mut above: HashMap<u32, (u32, u32)> = HashMap::new();
        for (i, l) in links.values().enumerate() {
            for l in &l.links {
                if l.road >= roads.edges[i + 1] - roads.edges[i] {
                    return Err(Stop::Damaged);
                }
                let state = g.named(roads.edges[i] + l.road, l.phase, l.begun, l.carry.clone());
                if state != NONE {
                    above.insert(state, l.at);
                }
            }
        }
        let sides = snap.sides(&roads, &links, leaving)?;
        let starts = sides.clone();
        // how it is when one gets to the destination isn't known: here it only says where to look
        let news = self.news(&roads)?;
        let now = |road: u32| news.at(road, 0);
        let place = |road: u32| {
            let (b, k) = roads.place(road);
            (roads.keys[b as usize], k)
        };
        let own = sides.iter().flat_map(|&(r, _)| [r, roads.opposite(r)]);
        let own = own.filter(|&r| r != NONE).map(|r| place(r).0).collect();
        let mut labels = Vec::new();
        let mut reached = Reached::default();
        let ends = self.begin(&mut g, &news, &sides, leaving);
        if leaving {
            let mut next = Vec::new();
            for &(s, x) in &ends {
                let road = place(g.states[s as usize].road);
                if goal.iter().any(|&(r, rest)| r == road && x + rest < ZERO) {
                    // behind us: only what comes after this road is a place we have reached
                    g.expand(s, &self.ask.vehicle, &now, &mut next);
                    next.drain(..).for_each(|(t, w)| reached.offer(t, x.saturating_add(w), NONE));
                } else {
                    reached.offer(s, x, NONE);
                }
            }
            while let Some((d, v)) = reached.next() {
                if let Some(&at) = above.get(&v) {
                    labels.push(((at, d), v));
                    continue;
                }
                next.clear();
                g.expand(v, &self.ask.vehicle, &now, &mut next);
                for &(t, w) in &next {
                    reached.offer(t, d.saturating_add(w), v);
                }
            }
        } else {
            // the roads from which one gets here without the hierarchy, and those of it that lead to them
            let mut inside = vec![false; roads.count()];
            let mut states = Vec::new();
            let mut todo: Vec<u32> = sides.iter().map(|x| x.0).collect();
            while let Some(r) = todo.pop() {
                if r == NONE || std::mem::replace(&mut inside[r as usize], true) {
                    continue;
                }
                let base = g.base(r);
                states.extend(g.all(r));
                // the states of a road are all in the hierarchy or none of them
                if base != NONE && !above.contains_key(&base) {
                    let (block, n) = roads.start(r);
                    let first = roads.road(block, n);
                    let count = roads.blocks[block as usize].nodes[n as usize].count;
                    todo.extend((first..first + count).map(|r| roads.opposite(r)));
                }
            }
            // their turns by where they lead; that may bring up more states of these roads
            let mut back = Vec::new();
            let mut next = Vec::new();
            let mut i = 0;
            while let Some(&v) = states.get(i) {
                let known = g.states.len();
                g.expand(v, &self.ask.vehicle, &now, &mut next);
                let here = |s: u32| inside[g.states[s as usize].road as usize];
                back.extend(next.drain(..).filter(|x| here(x.0)).map(|(t, w)| (t, v, w)));
                states.extend((known as u32..g.states.len() as u32).filter(|&s| here(s)));
                i += 1;
            }
            back.sort_unstable();
            for (s, x) in self.begin(&mut g, &news, &sides, false) {
                reached.offer(s, x, NONE);
            }
            while let Some((d, v)) = reached.next() {
                if let Some(&at) = above.get(&v) {
                    labels.push(((at, d), v));
                    continue;
                }
                let from = back.partition_point(|x| x.0 < v);
                for &(_, u, w) in back[from..].iter().take_while(|x| x.0 == v) {
                    reached.offer(u, d.saturating_add(w), v);
                }
            }
        }
        // the search in the hierarchy counts tenths of seconds
        let labels = labels.into_iter().map(|((at, x), v)| ((at, (x + 50) / 100), v)).collect();
        let place = |s: u32| place(g.states[s as usize].road);
        let mut sides: Vec<_> = ends.iter().map(|&(s, x)| (place(s), x)).collect();
        sides.dedup();
        reached.fill(g.states.len());
        let all = (0..g.states.len() as u32).map(place).collect();
        let (mut times, mut late) = (Vec::new(), Vec::new());
        if self.timed {
            times = self.times(&roads, &g, &reached, &starts, &now, leaving);
            if !leaving && news.fade() {
                let usual = |r| Some(now(r)).filter(|&l| l == Live::Closed).unwrap_or(Live::Unknown);
                late = self.times(&roads, &g, &reached, &starts, &usual, leaving);
                late.iter_mut().zip(&times).for_each(|(l, t)| *l = t - *l);
            }
        }
        Ok(End { snap, sides, times, late, climbed: Default::default(), labels, reached, roads: all, own })
    }

    /// How long the ways of the search around an end take: [`End::times`].
    fn times(
        &self,
        roads: &Roads,
        g: &Graph,
        reached: &Reached,
        sides: &[(u32, u32)],
        live: &dyn Fn(u32) -> Live,
        leaving: bool,
    ) -> Vec<i64> {
        let road = |s: u32| g.states[s as usize].road;
        let time = |way: &[u32]| roads.time(&self.ask.vehicle, live, way);
        let mut out: Vec<Option<i64>> = vec![None; reached.cost.len()];
        let mut way = Vec::new();
        for s in (0..reached.cost.len() as u32).filter(|&s| reached.cost[s as usize] < u32::MAX) {
            let mut v = s;
            while v != NONE && out[v as usize].is_none() {
                way.push(v);
                v = reached.by[v as usize];
            }
            while let Some(v) = way.pop() {
                let by = reached.by[v as usize];
                out[v as usize] = Some(if by == NONE {
                    let along = time(&[road(v)])[0].1;
                    let share = sides.iter().find(|x| x.0 == road(v)).map_or(0, |x| x.1);
                    let rest = (u64::from(along) * u64::from(65536 - share)) >> 16;
                    if leaving { rest as i64 } else { -(rest as i64) }
                } else {
                    let pair = if leaving { [road(by), road(v)] } else { [road(v), road(by)] };
                    let (wait, along) = time(&pair)[1];
                    out[by as usize].unwrap_or(0) + i64::from(wait) + i64::from(along)
                });
            }
        }
        out.into_iter().map(|t| t.unwrap_or(0)).collect()
    }

    /// The best way between two ends over the hierarchy.
    fn hierarchy(
        &self,
        s: &Store,
        from: &End,
        to: &End,
        speeds: bool,
        work: &mut Work,
    ) -> Result<Option<Found>, Stop> {
        let labels = [from, to].map(|e| e.labels.iter().map(|l| l.0).collect::<Vec<_>>());
        let near = [&from.snap.near, &to.snap.near];
        let mut tries = MORE.iter().map(|&more| common(near[0], near[1], more));
        let mut least = tries.next().unwrap_or(0);
        let (up, down, best) = loop {
            let sides = [true, false].map(|up| self.climb(s, &labels[usize::from(!up)], up, least, speeds));
            let Ok([up, down]) = <[Climb; 2]>::try_from(gather(sides)?) else { return Err(Stop::Damaged) };
            let best = best(&up, &down);
            if least == 0 || proven(&up, &down, best.0) {
                break (up, down, best);
            }
            least = tries.next().unwrap_or(0);
            work.again += 1;
            self.ask_above(s, near, least);
        };
        for side in [&up, &down] {
            work.nodes += side.nodes.iter().filter(|n| n.cost < INF).count();
            work.arcs += side.arcs;
        }
        let found = path([from, to], [&up, &down], best)?.map(|f| Found { speeds, ..f });
        work.expected = found.as_ref().map_or(u32::MAX, |f| f.cost);
        Ok(found)
    }

    /// From some nodes of the hierarchy to all above them in the search blocks from number `least` on: a block has a
    /// higher number than the one above it.
    fn climb(&self, s: &Store, from: &[Label], up: bool, least: u32, speeds: bool) -> Result<Climb, Stop> {
        // the blocks from here to the top
        let mut parts = BTreeMap::new();
        let mut missing = Ok(());
        let mut next: BTreeSet<u32> = from.iter().map(|l| l.0.0).filter(|&b| b >= least).collect();
        while let Some(b) = next.pop_first() {
            match self.part(s, up, b, speeds) {
                Ok(p) => {
                    next.extend(p.above.filter(|a| *a >= least && !parts.contains_key(a)));
                    parts.insert(b, p);
                }
                Err(e) => missing = Err(e),
            }
        }
        missing?;
        // the nodes above, each once
        let mut c = Climb { out: INF, ..Climb::default() };
        for &(at, cost) in from {
            if at.0 < least {
                c.out = c.out.min(cost);
                continue;
            }
            let (mut at, mut child) = (at, None);
            loop {
                let known = c.place.get(&at).copied();
                let part: &Part = &parts[&at.0];
                let depth = *part.depth.get(at.1 as usize).ok_or(Stop::Damaged)?;
                let i = known.unwrap_or(c.nodes.len());
                if known.is_none() {
                    c.place.insert(at, i);
                    c.nodes.push(Climbed { at, depth, cost: INF, above: usize::MAX, by: None });
                }
                match child {
                    Some(k) => c.nodes[k as usize].above = i,
                    None => c.nodes[i].cost = c.nodes[i].cost.min(cost),
                }
                if known.is_some() {
                    break;
                }
                child = Some(i as u32);
                at = match part.parent[at.1 as usize] {
                    Parent::Here(k) => (at.0, k),
                    Parent::Above(k) => match part.above.ok_or(Stop::Damaged)? {
                        b if b < least => break,
                        b => (b, k),
                    },
                    Parent::Top => break,
                };
            }
        }
        // from the lowest to the top
        let mut order: Vec<usize> = (0..c.nodes.len()).collect();
        order.sort_by_key(|&i| (Reverse(c.nodes[i].depth), c.nodes[i].at));
        for i in order {
            let n = &c.nodes[i];
            let (at, cost) = (n.at, n.cost);
            if cost >= INF {
                continue;
            }
            let part: &Part = &parts[&at.0];
            let arcs = part.first[at.1 as usize]..part.first[at.1 as usize + 1];
            let mut to = i;
            for a in arcs {
                let (depth, w) = part.arcs[a as usize];
                c.arcs += 1;
                let x = cost.saturating_add(w).min(INF);
                while to != usize::MAX && c.nodes[to].depth > depth {
                    to = c.nodes[to].above;
                }
                if to == usize::MAX {
                    if least == 0 {
                        return Err(Stop::Damaged);
                    }
                    c.out = c.out.min(x);
                    continue;
                }
                if x < c.nodes[to].cost {
                    c.nodes[to].cost = x;
                    c.nodes[to].by = Some((i, at.0, a));
                }
            }
        }
        Ok(c)
    }

    /// The best way over the roads that are here.
    fn finish(
        &self,
        s: &Store,
        roads: &Roads,
        middle: &Middle,
        from: &End,
        to: &End,
    ) -> Result<Answer, Stop> {
        let mut g = Graph::new(roads);
        // the states of the whole blocks have the numbers after those of the fast roads
        let whole = middle.count();
        let (first, last) = (from.on(roads, true)?, to.on(roads, false)?);
        let news = self.news(roads)?;
        // where it ends, and how much of these roads is driven
        let goal: HashMap<u32, u32> = last.iter().copied().collect();
        // the most that the end of the last road can take off, however fast it is by then
        let most = last
            .iter()
            .flat_map(|&(r, share)| [0, FADED].map(|ms| self.rest(roads, r, news.at(r, ms), share)));
        let least = ZERO - most.max().unwrap_or(0);
        last.iter().for_each(|x| {
            g.base(x.0);
        });
        let starts = self.begin(&mut g, &news, &first, true);
        let mut reached = Reached::default();
        let mut best = (u32::MAX, NONE);
        let (mut next, mut jumps) = (Vec::new(), Vec::new());
        // `ms`: how long it takes to get to the end of `v`
        let mut go = |g: &mut Graph, reached: &mut Reached, v: u32, d: u32, by: u32, ms: u32| {
            if let Some(v) = v.checked_sub(whole) {
                next.clear();
                g.expand(v, &self.ask.vehicle, &|r| news.at(r, ms), &mut next);
                for &(t, w) in &next {
                    reached.offer(whole + t, d.saturating_add(w), by);
                }
            }
            jumps.clear();
            middle.jumps(g, v, &self.ask.vehicle, &|r| news.at(r, ms), ms, &mut jumps);
            for j in &jumps {
                reached.offer(j.to, d.saturating_add(j.cost), by);
            }
        };
        // Where the destination lies behind us on the same road the way leads around: then the first road isn't
        // a place we have reached, only what comes after it.
        let mut around = Vec::new();
        for (s, x) in starts {
            let road = g.states[s as usize].road;
            match goal.get(&road) {
                Some(&share) if x < self.rest(roads, road, news.at(road, 0), share) => {
                    around.push((whole + s, x))
                }
                _ => reached.offer(whole + s, x, NONE),
            }
        }
        // from one state onto the next: the wait at the junction, the time along the road and its length
        let vehicle = &self.ask.vehicle;
        let leg = |g: &mut Graph, before: Option<u32>, v: u32, ms: u32| {
            let road = |g: &Graph, v: u32| v.checked_sub(whole).map(|v| g.states[v as usize].road);
            let (time, length) = match road(g, v) {
                Some(r) => {
                    let e = roads.edge(r).1;
                    (vehicle.drive_time(&roads.lane(r), e, news.at(r, ms)), e.length)
                }
                None => (middle.state(v).time(vehicle, middle.at(v, ms)), middle.state(v).length),
            };
            let Some(before) = before else { return Ok((0, time, length)) };
            let wait = match (road(g, before), road(g, v)) {
                (Some(a), Some(b)) => roads.time(vehicle, &no_news, &[a, b])[1].0,
                _ => {
                    let mut jumps = Vec::new();
                    middle.jumps(g, before, vehicle, &no_news, 0, &mut jumps);
                    jumps.iter().filter(|j| j.to == v).min_by_key(|j| j.cost).ok_or(Stop::Damaged)?.wait
                }
            };
            Ok((wait, time, length))
        };
        // how much of the first and the last road is driven
        let share = |g: &Graph, sides: &[(u32, u32)], v: u32| {
            let road = v.checked_sub(whole).map(|v| g.states[v as usize].road)?;
            sides.iter().find(|x| x.0 == road).map(|x| x.1)
        };
        let part = |v: u32, share: u32| ((u64::from(v) * u64::from(share)) >> 16) as u32;
        let begun = |g: &Graph, v: u32, along: u32| {
            Ok(along.saturating_sub(part(along, share(g, &first, v).ok_or(Stop::Damaged)?)))
        };
        // by state how long it takes to get there; only if a speed that fades is known
        let timed = news.fade() || middle.fade();
        let mut elapsed: HashMap<u32, u32> = HashMap::new();
        for (k, &(s, x)) in around.iter().enumerate() {
            let along = leg(&mut g, None, s, 0)?.1;
            let ms = begun(&g, s, along)?;
            elapsed.insert(NONE - 1 - k as u32, ms);
            go(&mut g, &mut reached, s, x, NONE - 1 - k as u32, ms);
        }
        while let Some((d, v)) = reached.next() {
            if d.saturating_add(least) >= best.0 || d >= INF {
                break;
            }
            let by = reached.by[v as usize];
            // when it gets onto this road, and to its end
            let mut ms = [0; 2];
            if timed && by == NONE {
                let along = leg(&mut g, None, v, 0)?.1;
                ms[1] = begun(&g, v, along)?;
            } else if timed {
                ms[0] = elapsed.get(&by).copied().unwrap_or(FADED);
                ms[1] = FADED;
                if ms[0] < FADED {
                    let before = around.get((NONE - 1 - by) as usize).map_or(by, |x| x.0);
                    let (wait, along, _) = leg(&mut g, Some(before), v, ms[0])?;
                    ms[1] = ms[0].saturating_add(wait).saturating_add(along);
                }
            }
            if ms[1] < FADED {
                elapsed.insert(v, ms[1]);
            }
            let road = v.checked_sub(whole).map(|v| g.states[v as usize].road);
            if let Some((r, &share)) = road.and_then(|r| Some((r, goal.get(&r)?))) {
                best = best.min((d + ZERO - self.rest(roads, r, news.at(r, ms[0]), share), v));
            }
            go(&mut g, &mut reached, v, d, v, ms[1]);
        }
        if best.1 == NONE {
            return Ok(None);
        }
        let mut way = vec![best.1];
        loop {
            let v = reached.by[way[way.len() - 1] as usize];
            if v == NONE {
                break;
            }
            if let Some(&(s, _)) = around.get((NONE - 1 - v) as usize) {
                way.push(s);
                break;
            }
            way.push(v);
        }
        way.reverse();

        // of each road how long it takes, and the junction before it
        let end = way.len() - 1;
        let (mut times, mut waits, mut lengths) = (Vec::new(), Vec::new(), Vec::new());
        let mut ms = 0u32;
        for (i, &v) in way.iter().enumerate() {
            let (wait, along, length) = leg(&mut g, i.checked_sub(1).map(|i| way[i]), v, ms)?;
            ms = ms.saturating_add(if i == 0 { begun(&g, v, along)? } else { wait.saturating_add(along) });
            times.push(along);
            waits.push(wait);
            lengths.push(length);
        }
        let ends = (share(&g, &first, way[0]), share(&g, &last, way[end]));
        let driven = (ends.0.ok_or(Stop::Damaged)?, ends.1.ok_or(Stop::Damaged)?);
        let road = |g: &Graph, v: u32| v.checked_sub(whole).map(|v| g.states[v as usize].road);
        for v in [&mut times, &mut lengths] {
            let (first, all) = (part(v[0], driven.0), v[end]);
            v[end] -= all - part(all, driven.1).min(all);
            v[0] = v[0].saturating_sub(first);
        }
        // whoever drives only a part of the last road still waits at the junction before it
        times.iter_mut().zip(waits).for_each(|(t, wait)| *t = t.saturating_add(wait));

        let mut lines = Lines { roads, middle, shapes: BTreeMap::new(), fast: BTreeMap::new() };
        let places: Vec<Piece> = way
            .iter()
            .map(|&v| match road(&g, v) {
                // a road out of the whole blocks: the way goes on over fast ones
                Some(r) if roads.end(r).is_some() => Ok(Piece::Whole(r)),
                Some(_) => middle.same(&g, v).map(|(b, i)| Piece::Fast(b, i)).ok_or(Stop::Damaged),
                None => {
                    let (b, i) = middle.place(v);
                    Ok(Piece::Fast(b, i))
                }
            })
            .collect::<Result<_, _>>()?;
        lines.load(&self.data, s, &places)?;
        let place = |s: &Snap| match s.junction {
            Some(j) => lines.position(j).ok_or(Stop::Damaged),
            None => Ok(s.at),
        };
        let line = lines.draw(&places, place(&from.snap)?, place(&to.snap)?, driven)?;
        let mut work = self.work;
        work.blocks = roads.blocks.len();
        work.fast = middle.keys.len();
        work.states = reached.cost.iter().filter(|&&x| x < u32::MAX).count();
        let sum = |all: &[u32]| all.iter().fold(0, |a: u32, &b| a.saturating_add(b));
        let name = |v: u32| match road(&g, v) {
            Some(r) => {
                let (b, k) = roads.place(r);
                (roads.keys[b as usize], k)
            }
            None => (middle.keys[middle.place(v).0], middle.state(v).edge),
        };
        Ok(Some(Route {
            cost: best.0 - ZERO,
            time: sum(&times),
            length: sum(&lengths),
            hours: way.iter().any(|&v| road(&g, v).map_or_else(|| middle.state(v).hours, |r| roads.hours(r))),
            line,
            roads: way.iter().zip(lengths.iter().zip(&times)).map(|(&v, (&l, &t))| (name(v), l, t)).collect(),
            work,
        }))
    }
}

/// The fast roads of some blocks as one graph. Their states have the numbers from 0, those of the whole blocks the
/// ones after them. A block that is there as a whole too takes part with its whole roads; from these the way goes
/// on over fast ones where the next block isn't there as a whole.
#[derive(Default)]
struct Middle {
    keys: Vec<BlockKey>,
    blocks: Vec<Rc<Fast>>,
    /// Before each block: how many states.
    first: Vec<u32>,
    /// Its place among the whole ones.
    whole: Vec<Option<u32>>,
    /// Of the blocks that are in both: the states of a road (of the whole graph).
    both: HashMap<u32, Vec<(usize, u32)>>,
    /// By block and road what is known now.
    news: Vec<HashMap<u32, u8>>,
}

/// A turn from or onto a fast road.
struct Jump {
    to: u32,
    /// With the road after it.
    cost: u32,
    wait: u32,
}

impl Middle {
    /// `blocks`: sorted by key.
    fn new(roads: &Roads, blocks: Vec<(BlockKey, Rc<Fast>)>, news: Vec<HashMap<u32, u8>>) -> Self {
        let (keys, blocks): (Vec<_>, Vec<_>) = blocks.into_iter().unzip();
        let mut m = Middle { first: vec![0], news, ..Middle::default() };
        for (b, (&key, block)) in keys.iter().zip(&blocks).enumerate() {
            m.first.push(m.first[b] + block.states.len() as u32);
            let whole = roads.find(key);
            m.whole.push(whole);
            if let Some(w) = whole {
                for (s, i) in block.states.iter().zip(0..) {
                    let road = roads.edges[w as usize].saturating_add(s.edge);
                    m.both.entry(road).or_default().push((b, i));
                }
            }
        }
        Middle { keys, blocks, ..m }
    }

    fn count(&self) -> u32 {
        self.first.last().copied().unwrap_or(0)
    }

    /// The block of a fast state, and its number there.
    fn place(&self, v: u32) -> (usize, u32) {
        let b = self.first.partition_point(|&f| f <= v) - 1;
        (b, v - self.first[b])
    }

    fn state(&self, v: u32) -> &FastState {
        let (b, i) = self.place(v);
        &self.blocks[b].states[i as usize]
    }

    /// What is known about its road when one gets there after so many milliseconds.
    fn at(&self, v: u32, ms: u32) -> Live {
        let (b, i) = self.place(v);
        self.known(b, &self.blocks[b].states[i as usize], ms)
    }

    fn known(&self, block: usize, s: &FastState, ms: u32) -> Live {
        let byte = self.news.get(block).and_then(|n| n.get(&s.edge));
        byte.map_or(Live::Unknown, |&b| later(from_byte(b, s.speed), s.speed, ms))
    }

    /// Whether a speed is known.
    fn fade(&self) -> bool {
        self.news.iter().flat_map(|n| n.values()).any(|&b| b != 0)
    }

    /// The fast state that is the same as one of a whole block.
    fn same(&self, g: &Graph, v: u32) -> Option<(usize, u32)> {
        let v = v - self.count();
        let s = &g.states[v as usize];
        self.both.get(&s.road)?.iter().copied().find(|&(b, i)| {
            let f = &self.blocks[b].states[i as usize];
            (f.phase, f.begun) == (s.phase, s.begun) && f.carry == *g.carry_of(v)
        })
    }

    /// The turns of a state that only the fast roads know, when one gets there after so many milliseconds. `live`:
    /// what is known then about the roads of the whole blocks.
    fn jumps(
        &self,
        g: &mut Graph,
        v: u32,
        vehicle: &Vehicle,
        live: &dyn Fn(u32) -> Live,
        ms: u32,
        out: &mut Vec<Jump>,
    ) {
        let count = self.count();
        let Some((b, i)) = (if v < count { Some(self.place(v)) } else { self.same(g, v) }) else { return };
        let before = match v.checked_sub(count) {
            Some(v) => live(g.states[v as usize].road),
            None => self.at(v, ms),
        };
        for t in self.blocks[b].turns_of(i) {
            let c = match t.block {
                None => Ok(b),
                Some(k) => self.keys.binary_search(&self.blocks[b].others[k as usize]),
            };
            // a way out of the corridor
            let Ok(c) = c else { continue };
            let Some(s) = self.blocks[c].states.get(t.state as usize) else { continue };
            let (to, now) = match self.whole[c] {
                // the whole blocks know this turn
                Some(_) if v >= count => continue,
                Some(w) => {
                    let road = g.r.edges[w as usize].saturating_add(s.edge);
                    if road >= g.r.edges[w as usize + 1] {
                        continue;
                    }
                    match g.named(road, s.phase, s.begun, s.carry.clone()) {
                        NONE => continue,
                        s => (count + s, live(road)),
                    }
                }
                None => (self.first[c] + t.state, self.known(c, s, ms)),
            };
            let turn = if before == Live::Unknown { t.cost } else { t.cost.saturating_sub(t.less) };
            out.push(Jump { to, cost: s.along(vehicle, now).saturating_add(turn).min(INF), wait: t.wait });
        }
    }
}

/// A route first reads the search blocks up to the lowest one above both ends and so many more. If that doesn't prove
/// that the ones left out don't matter, it reads some more, and then all. Measured from Paris to Berlin: for trips of
/// 5 km that is a third less than all at once, and seldom another round trip.
const MORE: [usize; 2] = [3, 8];

/// The number of the lowest search block above both ends that has `more` blocks above both ends below it; 0 = the top
/// one. A block has a higher number than the one above it.
fn common(a: &Around, b: &Around, more: usize) -> u32 {
    a.search.intersection(&b.search).copied().collect::<Vec<_>>().into_iter().rev().nth(more).unwrap_or(0)
}

/// Where the searches from both ends meet: what the best way costs, and the node.
fn best(up: &Climb, down: &Climb) -> (u32, (u32, u32)) {
    let mut best = (u32::MAX, (0, 0));
    for (at, &i) in &up.place {
        if let Some(&j) = down.place.get(at) {
            best = best.min((up.nodes[i].cost.saturating_add(down.nodes[j].cost), *at));
        }
    }
    best
}

/// Whether no way over the blocks that were left out can be as good: it has to go up to them and come down again.
fn proven(up: &Climb, down: &Climb, best: u32) -> bool {
    up.out.saturating_add(down.out) > best.min(INF)
}

/// The way by the node where the searches meet.
fn path(ends: [&End; 2], sides: [&Climb; 2], best: (u32, (u32, u32))) -> Result<Option<Found>, Stop> {
    if best.0 >= INF {
        return Ok(None);
    }
    let mut arcs = Vec::new();
    let mut states = [NONE; 2];
    for (k, side) in sides.into_iter().enumerate() {
        let mut at = side.place[&best.1];
        while let Some((before, block, arc)) = side.nodes[at].by {
            arcs.push((k == 0, block, arc));
            at = before;
        }
        let end = ends[k].labels.iter().find(|l| l.0.0 == side.nodes[at].at);
        states[k] = end.ok_or(Stop::Damaged)?.1;
    }
    // rounding can take a few metres below zero
    let cost = best.0.saturating_sub(ZERO / 100).saturating_mul(100);
    Ok(Some(Found { cost, arcs, states, speeds: false }))
}

/// A way over the hierarchy.
struct Found {
    cost: u32,
    /// Upwards, search block, arc.
    arcs: Vec<(bool, u32, u32)>,
    /// Where it leaves the search around the start and enters that around the destination.
    states: [u32; 2],
    /// Whether it was found with the speeds of now: the arcs are those of that [`RouteJob::part`].
    speeds: bool,
}

/// A block of the hierarchy as a search sees it.
enum Shown {
    Usual(Rc<Part>),
    Changed(Rc<Changed>),
}

impl std::ops::Deref for Shown {
    type Target = Part;
    fn deref(&self) -> &Part {
        match self {
            Shown::Usual(p) => p,
            Shown::Changed(c) => &c.part,
        }
    }
}

struct Climbed {
    at: (u32, u32),
    depth: u32,
    cost: u32,
    /// The node above.
    above: usize,
    /// The node before, and the search block and number of the arc from there.
    by: Option<(usize, u32, u32)>,
}

#[derive(Default)]
pub(crate) struct Climb {
    /// The cheapest way into a block that was left out.
    out: u32,
    arcs: usize,
    nodes: Vec<Climbed>,
    place: BTreeMap<(u32, u32), usize>,
}

/// Dijkstra's list: the cheapest first, equal ones by their number.
#[derive(Default)]
struct Reached {
    /// By state; `u32::MAX` = not yet.
    cost: Vec<u32>,
    by: Vec<u32>,
    open: BinaryHeap<Reverse<(u32, u32)>>,
}

impl Reached {
    /// Room for so many states.
    fn fill(&mut self, count: usize) {
        if count > self.cost.len() {
            self.cost.resize(count, u32::MAX);
            self.by.resize(count, NONE);
        }
    }

    fn offer(&mut self, s: u32, cost: u32, by: u32) {
        let i = s as usize;
        self.fill(i + 1);
        if cost < self.cost[i].min(INF) {
            self.cost[i] = cost;
            self.by[i] = by;
            self.open.push(Reverse((cost, s)));
        }
    }

    fn next(&mut self) -> Option<(u32, u32)> {
        while let Some(Reverse((d, s))) = self.open.pop() {
            if d == self.cost[s as usize] {
                return Some((d, s));
            }
        }
        None
    }
}

/// Where the line of a road is.
#[derive(Clone, Copy)]
enum Piece {
    Whole(u32),
    /// Block and state.
    Fast(usize, u32),
}

/// The lines of the roads of a way.
struct Lines<'a> {
    roads: &'a Roads,
    middle: &'a Middle,
    shapes: BTreeMap<BlockKey, Shapes>,
    /// By the block's place, with the roads they belong to.
    fast: BTreeMap<usize, (Vec<u32>, Vec<Vec<Point>>)>,
}

impl Lines<'_> {
    fn load(&mut self, data: &Data, s: &Store, way: &[Piece]) -> Result<(), Stop> {
        let (mut whole, mut fast) = (BTreeSet::new(), BTreeSet::new());
        for &p in way {
            match p {
                Piece::Whole(r) => {
                    whole.insert(self.roads.place(r).0);
                    // a road's shape may be with its other direction
                    whole.extend(self.roads.end(r).map(|e| e.0.0));
                }
                Piece::Fast(b, _) => {
                    fast.insert(b);
                }
            }
        }
        let whole = whole.into_iter().map(|b| self.roads.keys[b as usize]);
        let whole = gather(whole.map(|k| Ok((k, data.shapes(s, k)?))));
        let fast = gather(fast.into_iter().map(|b| {
            let lines = data.fast_lines(s, self.middle.keys[b])?;
            Ok((b, (self.middle.blocks[b].edges(), lines)))
        }));
        self.shapes = whole?.into_iter().collect();
        self.fast = fast?.into_iter().collect();
        Ok(())
    }

    fn position(&self, (block, n): (BlockKey, u32)) -> Option<Point> {
        self.shapes.get(&block)?.positions.get(n as usize).copied()
    }

    fn junction(&self, j: (u32, u32)) -> Option<Point> {
        self.position((self.roads.keys[j.0 as usize], j.1))
    }

    /// A road's points without its last one.
    fn of(&self, p: Piece) -> Option<Vec<Point>> {
        match p {
            Piece::Whole(r) => {
                let mut l = vec![self.junction(self.roads.start(r))?];
                l.append(&mut inner(self.roads, &self.shapes, r)?);
                Some(l)
            }
            Piece::Fast(b, i) => {
                let (edges, lines) = self.fast.get(&b)?;
                let edge = self.middle.blocks[b].states[i as usize].edge;
                lines.get(edges.binary_search(&edge).ok()?).cloned()
            }
        }
    }

    /// The line of a way from one point on its first road to another on its last.
    fn draw(
        &self,
        way: &[Piece],
        from: Point,
        to: Point,
        (begin, end): (u32, u32),
    ) -> Result<Vec<Point>, Stop> {
        let mut out = vec![from];
        for (i, &road) in way.iter().enumerate() {
            let (first, last) = (i == 0, i + 1 == way.len());
            let mut line = self.of(road).ok_or(Stop::Damaged)?;
            if first || last {
                // only the part between the two points
                let mut whole = std::mem::take(&mut line);
                if let Piece::Whole(r) = road {
                    whole.extend(self.roads.end(r).and_then(|e| self.junction(e.0)));
                }
                let steps: Vec<u64> = whole.windows(2).map(|w| metres(w[0], w[1]).max(1)).collect();
                let sum: u64 = steps.iter().sum();
                let (low, high) = (if first { begin } else { 0 }, if last { end } else { 65536 });
                let mut at = 0u64;
                for (k, p) in whole.iter().enumerate() {
                    let share = (at * 65536).checked_div(sum).unwrap_or(0) as u32;
                    let inside =
                        share > low && share < high || k == 0 && !first || k + 1 == whole.len() && !last;
                    if inside {
                        line.push(*p);
                    }
                    at += steps.get(k).copied().unwrap_or(0);
                }
            }
            out.append(&mut line);
        }
        out.push(to);
        out.dedup();
        Ok(out)
    }
}

/// The points of a road between its ends.
pub fn inner(roads: &Roads, shapes: &BTreeMap<BlockKey, Shapes>, road: u32) -> Option<Vec<Point>> {
    let of = |road: u32| {
        let (b, k) = roads.place(road);
        shapes.get(&roads.keys[b as usize])?.line(&roads.blocks[b as usize], k as usize)
    };
    of(road).or_else(|| {
        let mut l = of(Some(roads.opposite(road)).filter(|&o| o != NONE)?)?;
        l.reverse();
        Some(l)
    })
}
