//! All best connections for a range of departures: round by round one ride more (RAPTOR), the last
//! departure first, so that what a later one reached cuts the search of an earlier one (rRAPTOR).

use crate::net::{Net, by_stop};

pub const INF: i16 = i16::MAX;
/// Most rides of a journey. MOTIS has the same limit; long ones across a country with buses at both ends do need more than 8.
pub const RIDES: usize = 15;

/// Earliest per number of rides.
type Labels = [i16; RIDES + 1];

/// One ride: a trip of a chain from one of its stops to a later one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Ride {
    pub chain: u32,
    pub trip: u32,
    pub on: u16,
    pub off: u16,
}

/// Leaves at `departure`, arrives at `arrival`, both with the way on foot at the ends: no journey
/// leaves later, arrives earlier and has fewer rides.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Found {
    pub departure: i16,
    pub arrival: i16,
    pub rides: Vec<Ride>,
}

/// How a label came about: the ride before it, and in which round.
#[derive(Clone, Copy)]
struct Parent {
    ride: Ride,
    round: u8,
}
const START: Parent = Parent { ride: Ride { chain: u32::MAX, trip: 0, on: 0, off: 0 }, round: 0 };

/// Minutes and rides.
type Ahead = (i16, u8);
const FAR: Ahead = (INF, RIDES as u8);

/// Counted, not timed: the same on every device.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Work {
    pub departures: u64,
    pub chains: u64,
    pub stops: u64,
}

pub struct Search<'a> {
    net: &'a Net,
    /// ready to get on
    ready: Vec<Labels>,
    /// the same when we last looked at what leaves there
    tried: Vec<Labels>,
    parent: Vec<[Parent; RIDES + 1]>,
    /// got off a vehicle, and which
    off: Vec<Labels>,
    rode: Vec<Ride>,
    /// minutes on foot to the destination
    end: Vec<i16>,
    /// least minutes and rides from there to the destination: for who is ready to get on, and for who just got off
    ahead: Vec<Ahead>,
    after: Vec<Ahead>,
    goal: Labels,
    goal_ride: [Parent; RIDES + 1],
    marked: Vec<u32>,
    is_marked: Vec<bool>,
    /// the round, counted over all departures, in which a stop's label last got better
    fresh: Vec<u32>,
    now: u32,
    walkers: Vec<u32>,
    chain_from: Vec<u32>,
    chains: Vec<u32>,
    pub work: Work,
}

/// Where a journey may begin or end: stop and minutes on foot.
pub type Ends<'a> = &'a [(u32, i16)];

impl<'a> Search<'a> {
    pub fn new(net: &'a Net, ends: Ends) -> Search<'a> {
        let n = net.numbers.len();
        let mut search = Search {
            net,
            ready: vec![[INF; RIDES + 1]; n],
            tried: vec![[INF; RIDES + 1]; n],
            parent: vec![[START; RIDES + 1]; n],
            off: vec![[INF; RIDES + 1]; n],
            rode: vec![START.ride; n],
            end: vec![INF; n],
            ahead: vec![FAR; n],
            after: vec![FAR; n],
            goal: [INF; RIDES + 1],
            goal_ride: [START; RIDES + 1],
            marked: Vec::new(),
            is_marked: vec![false; n],
            fresh: vec![0; n],
            now: 0,
            walkers: Vec::new(),
            chain_from: vec![u32::MAX; net.chains.len()],
            chains: Vec::new(),
            work: Work::default(),
        };
        for (s, walk) in ends {
            search.end[*s as usize] = search.end[*s as usize].min(*walk);
        }
        search.look_ahead(ends);
        search
    }

    /// Journeys that leave in `from..=to` and arrive by `latest`, ascending by departure. Without those that somebody who leaves
    /// after `to` still catches up with, with no more rides.
    pub fn run(&mut self, starts: Ends, from: i16, to: i16, latest: i16) -> Vec<Found> {
        self.begin(latest);
        let mut departures: Vec<i16> = Vec::new();
        for (s, walk) in starts {
            for (c, i) in self.net.calls_at(*s) {
                let chain = &self.net.chains[*c as usize];
                let place = &self.net.places[(chain.first + i) as usize];
                if place.flags & 1 != 0 {
                    let (times, trips) = (self.net.times(chain, place), chain.trips as usize);
                    let first = times.first(trips, from.saturating_add(*walk));
                    departures.extend(
                        (first..trips).map(|t| times.at(t).1.saturating_sub(*walk)).take_while(|d| *d <= to),
                    );
                }
            }
        }
        departures.sort_unstable();
        departures.dedup();
        let mut found = Vec::new();
        if !departures.is_empty() {
            self.from(starts, to.saturating_add(1));
        }
        for departure in departures.into_iter().rev() {
            let before = self.goal;
            self.from(starts, departure);
            for r in 1..=RIDES {
                if self.goal[r] < before[r] && self.goal_ride[r].round as usize == r {
                    found.push(Found { departure, arrival: self.goal[r], rides: self.way(r) });
                }
            }
        }
        found.sort_unstable();
        found
    }

    /// Whether somebody at the start at `from` can be at the destination by `latest`.
    pub fn reaches(&mut self, starts: Ends, from: i16, latest: i16) -> bool {
        self.begin(latest);
        self.from(starts, from);
        self.goal[RIDES] <= latest
    }

    fn begin(&mut self, latest: i16) {
        self.ready.fill([INF; RIDES + 1]);
        self.tried.fill([INF; RIDES + 1]);
        self.off.fill([INF; RIDES + 1]);
        self.goal = [latest.saturating_add(1); RIDES + 1];
    }

    /// Whether who is there at `t` after so many rides could still be the first at the destination with as many rides.
    fn wins(&self, t: i16, round: usize, (minutes, rides): Ahead) -> bool {
        self.goal.get(round + rides as usize).is_some_and(|goal| t.saturating_add(minutes) < *goal)
    }

    /// Goes back from the destination as if a vehicle left all the time: nobody is faster than that. Most of what a search would
    /// look at can't be on a way to there in time.
    fn look_ahead(&mut self, ends: Ends) {
        let net = self.net;
        let back: Vec<(u32, (u32, i16))> = (0..net.numbers.len() as u32)
            .flat_map(|s| net.walks_from(s).iter().map(move |(to, minutes)| (*to, (s, *minutes))))
            .collect();
        let (back_first, back) = by_stop(net.numbers.len(), &back);
        let least = |a: &mut Ahead, b: Ahead| {
            let new = (a.0.min(b.0), a.1.min(b.1));
            std::mem::replace(a, new) != new
        };
        let mut got_off: Vec<u32> = Vec::new();
        for (s, walk) in ends {
            if least(&mut self.after[*s as usize], (*walk, 0)) {
                got_off.push(*s);
            }
        }
        while !got_off.is_empty() {
            // the last place in each chain from where on something got better
            for s in got_off.drain(..) {
                for (c, i) in net.calls_at(s) {
                    if net.places[(net.chains[*c as usize].first + i) as usize].flags & 2 != 0 {
                        let to = &mut self.chain_from[*c as usize];
                        if *to == u32::MAX {
                            self.chains.push(*c);
                        }
                        *to = if *to == u32::MAX { *i } else { (*to).max(*i) };
                    }
                }
            }
            for c in self.chains.drain(..) {
                let to = std::mem::replace(&mut self.chain_from[c as usize], u32::MAX);
                let first = net.chains[c as usize].first;
                let mut riding: Ahead = FAR;
                for i in (first..=first + to).rev() {
                    let place = &net.places[i as usize];
                    let s = place.stop as usize;
                    riding.0 = riding.0.saturating_add(net.hops[i as usize]);
                    if place.flags & 1 != 0 && riding.0 != INF && least(&mut self.ahead[s], riding) {
                        self.marked.push(place.stop);
                    }
                    if place.flags & 2 != 0 {
                        let (minutes, rides) = self.after[s];
                        riding = (riding.0.min(minutes), riding.1.min(rides.saturating_add(1)));
                    }
                }
            }
            for v in self.marked.drain(..) {
                let (minutes, rides) = self.ahead[v as usize];
                let change = net.change[v as usize];
                let walks = &back[back_first[v as usize] as usize..back_first[v as usize + 1] as usize];
                for (s, walk) in walks.iter().copied().chain([(v, change)]) {
                    if least(&mut self.after[s as usize], (minutes.saturating_add(walk), rides)) {
                        got_off.push(s);
                    }
                }
            }
        }
    }

    /// The rides of the journey that just reached the goal in round `r`.
    fn way(&self, r: usize) -> Vec<Ride> {
        let mut rides = Vec::with_capacity(r);
        let mut p = self.goal_ride[r];
        while p.round > 0 {
            rides.push(p.ride);
            let chain = &self.net.chains[p.ride.chain as usize];
            let on = self.net.places[chain.first as usize + p.ride.on as usize].stop;
            p = self.parent[on as usize][p.round as usize - 1];
        }
        rides.reverse();
        rides
    }

    fn improve(&mut self, round: usize, s: u32, t: i16, p: Parent) {
        let (labels, parents) = (&mut self.ready[s as usize], &mut self.parent[s as usize]);
        for r in round..=RIDES {
            if labels[r] <= t {
                break;
            }
            (labels[r], parents[r]) = (t, p);
        }
        if !std::mem::replace(&mut self.is_marked[s as usize], true) {
            self.marked.push(s);
        }
    }

    fn from(&mut self, starts: Ends, departure: i16) {
        let net = self.net;
        self.work.departures += 1;
        for (s, walk) in starts {
            let t = departure.saturating_add(*walk);
            if t < self.ready[*s as usize][0] && self.wins(t, 0, self.ahead[*s as usize]) {
                self.improve(0, *s, t, START);
            }
        }
        for round in 1..=RIDES {
            if self.marked.is_empty() {
                break;
            }
            self.now += 1;
            for s in self.marked.drain(..) {
                self.is_marked[s as usize] = false;
                self.fresh[s as usize] = self.now;
                let ready = self.ready[s as usize][round - 1];
                let tried = std::mem::replace(&mut self.tried[s as usize][round - 1], ready);
                for (c, i) in net.calls_at(s) {
                    let from = &mut self.chain_from[*c as usize];
                    if *from <= *i {
                        continue;
                    }
                    let chain = &net.chains[*c as usize];
                    let place = &net.places[(chain.first + i) as usize];
                    if place.flags & 1 == 0 {
                        continue;
                    }
                    let (times, trips) = (net.times(chain, place), chain.trips as usize);
                    let next = times.first(trips, ready);
                    // who was there later has caught the same trip
                    if next == trips || times.at(next).1 >= self.goal[round].min(tried) {
                        continue;
                    }
                    if *from == u32::MAX {
                        self.chains.push(*c);
                    }
                    *from = *i;
                }
            }
            let mut chains = std::mem::take(&mut self.chains);
            chains.drain(..).for_each(|c| self.ride(c, round));
            self.chains = chains;
            if round == RIDES {
                self.walkers.clear();
                break;
            }
            let mut walkers = std::mem::take(&mut self.walkers);
            for s in walkers.drain(..) {
                let arrival = self.off[s as usize][round];
                let parent = Parent { ride: self.rode[s as usize], round: round as u8 };
                let useful = arrival.saturating_add(net.change[s as usize]);
                if useful < self.ready[s as usize][round] && self.wins(useful, round, self.ahead[s as usize])
                {
                    self.improve(round, s, useful, parent);
                }
                for (v, minutes) in net.walks_from(s) {
                    let t = arrival.saturating_add(*minutes);
                    if t < self.ready[*v as usize][round] && self.wins(t, round, self.ahead[*v as usize]) {
                        self.improve(round, *v, t, parent);
                    }
                }
            }
            self.walkers = walkers;
        }
        for s in self.marked.drain(..) {
            self.is_marked[s as usize] = false;
        }
    }

    /// Goes along a chain with the first trip that can be caught, and with an earlier one from where
    /// that one can be.
    fn ride(&mut self, c: u32, round: usize) {
        let net = self.net;
        let start = std::mem::replace(&mut self.chain_from[c as usize], u32::MAX);
        let chain = net.chains[c as usize];
        let trips = chain.trips as usize;
        let places = &net.places[(chain.first + start) as usize..(chain.first + chain.len) as usize];
        let (mut trip, mut on) = (trips, 0);
        self.work.chains += 1;
        self.work.stops += places.len() as u64;
        for (i, at) in places.iter().enumerate() {
            let (s, flags) = (at.stop, at.flags);
            let place = (start as usize + i) as u16;
            if trip < trips && flags & 2 != 0 {
                let arrival = net.times(&chain, at).at(trip).0;
                if arrival < self.off[s as usize][round] && self.wins(arrival, round, self.after[s as usize])
                {
                    let ride = Ride { chain: c, trip: trip as u32, on, off: place };
                    self.rode[s as usize] = ride;
                    self.walkers.push(s);
                    for r in &mut self.off[s as usize][round..] {
                        *r = (*r).min(arrival);
                    }
                    let end = self.end[s as usize];
                    if end != INF {
                        let t = arrival.saturating_add(end);
                        for r in round..=RIDES {
                            if self.goal[r] <= t {
                                break;
                            }
                            (self.goal[r], self.goal_ride[r]) = (t, Parent { ride, round: round as u8 });
                        }
                    }
                }
            }
            // an older label has been tried already
            if flags & 1 != 0 && self.fresh[s as usize] == self.now {
                let ready = self.ready[s as usize][round - 1];
                let times = net.times(&chain, at);
                let k = if trip == trips {
                    times.first(trips, ready)
                } else {
                    trip - (0..trip).rev().take_while(|t| times.at(*t).1 >= ready).count()
                };
                if k < trip {
                    (trip, on) = (k, place);
                }
            }
        }
    }
}
