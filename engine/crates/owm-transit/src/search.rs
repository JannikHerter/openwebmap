//! All best connections for a range of departures: round by round one ride more (RAPTOR), the last
//! departure first, so that what a later one reached cuts the search of an earlier one (rRAPTOR).

use crate::net::Net;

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
    parent: Vec<[Parent; RIDES + 1]>,
    /// got off a vehicle, and which
    off: Vec<Labels>,
    rode: Vec<Ride>,
    /// minutes on foot to the destination
    end: Vec<i16>,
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
    pub fn new(net: &'a Net) -> Search<'a> {
        let n = net.numbers.len();
        Search {
            net,
            ready: vec![[INF; RIDES + 1]; n],
            parent: vec![[START; RIDES + 1]; n],
            off: vec![[INF; RIDES + 1]; n],
            rode: vec![START.ride; n],
            end: vec![INF; n],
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
        }
    }

    /// Journeys that leave in `from..=to` and arrive by `latest`, ascending by departure. Without those that somebody who leaves
    /// after `to` still catches up with, with no more rides.
    pub fn run(&mut self, starts: Ends, ends: Ends, from: i16, to: i16, latest: i16) -> Vec<Found> {
        self.begin(ends, latest);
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
        ends.iter().for_each(|(s, _)| self.end[*s as usize] = INF);
        found.sort_unstable();
        found
    }

    /// Whether somebody at the start at `from` can be at the destination by `latest`.
    pub fn reaches(&mut self, starts: Ends, ends: Ends, from: i16, latest: i16) -> bool {
        self.begin(ends, latest);
        self.from(starts, from);
        ends.iter().for_each(|(s, _)| self.end[*s as usize] = INF);
        self.goal[RIDES] <= latest
    }

    fn begin(&mut self, ends: Ends, latest: i16) {
        self.ready.fill([INF; RIDES + 1]);
        self.off.fill([INF; RIDES + 1]);
        self.goal = [latest.saturating_add(1); RIDES + 1];
        for (s, walk) in ends {
            self.end[*s as usize] = self.end[*s as usize].min(*walk);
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
            if t < self.ready[*s as usize][0] {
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
                    if next == trips || times.at(next).1 >= self.goal[round] {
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
                if useful < self.ready[s as usize][round] && useful < self.goal[round + 1] {
                    self.improve(round, s, useful, parent);
                }
                for (v, minutes) in net.walks_from(s) {
                    let t = arrival.saturating_add(*minutes);
                    if t < self.ready[*v as usize][round] && t < self.goal[round + 1] {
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
                let off = &mut self.off[s as usize];
                if arrival < off[round].min(self.goal[round]) {
                    let ride = Ride { chain: c, trip: trip as u32, on, off: place };
                    self.rode[s as usize] = ride;
                    self.walkers.push(s);
                    for r in &mut off[round..] {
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
