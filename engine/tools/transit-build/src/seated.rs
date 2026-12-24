//! Trips that go on as another trip with the passengers in their seats become one trip: nobody has to change, and the
//! search needn't know.

use std::collections::{HashMap, HashSet};

use crate::model::{NONE, Numbered, Part, Pattern, Timetable, Trip};

/// Most ways a trip may go on; a feed's error must not make millions.
const WAYS: usize = 1000;

/// Trip `to`, whose service day is `later` days after that of the trip before it.
#[derive(Clone, Copy)]
struct Next {
    to: usize,
    later: i32,
}

fn moved(days: u64, by: i32) -> u64 {
    if by >= 0 { days.checked_shr(by as u32).unwrap_or(0) } else { days.checked_shl(-by as u32).unwrap_or(0) }
}

struct Joiner<'a> {
    trips: &'a [Trip],
    next: Vec<Vec<Next>>,
    /// days on which a trip isn't part of a longer one yet
    left: Vec<u64>,
    /// a trip goes on as one other trip a day (`block_id`), not as several that part ways
    single: bool,
    /// trips with their days after the first one's, and the first one's days
    out: Vec<(Vec<Next>, u64)>,
}

impl Joiner<'_> {
    fn go(&mut self, path: &mut Vec<Next>, days: u64, limit: usize) {
        let last = path[path.len() - 1];
        let mut left = days;
        for n in self.next[last.to].clone() {
            let later = last.later + n.later;
            let (mine, its) =
                if self.single { (left, self.left[n.to]) } else { (days, self.trips[n.to].days) };
            let both = mine & moved(its, later);
            if both == 0 || self.out.len() >= limit || path.iter().any(|p| p.to == n.to) {
                continue;
            }
            left &= !both;
            path.push(Next { to: n.to, later });
            self.go(path, both, limit);
            path.pop();
        }
        if left != 0 && path.len() > 1 {
            for p in path.iter() {
                self.left[p.to] &= !moved(left, -p.later);
            }
            self.out.push((path.clone(), left));
        }
    }

    fn start(&mut self, t: usize) {
        let days = self.left[t];
        if days != 0 && !self.next[t].is_empty() {
            let limit = self.out.len() + WAYS;
            self.go(&mut vec![Next { to: t, later: 0 }], days, limit);
        }
    }
}

/// `pairs`: trip ids that go on as each other (transfer type 4). `blocks`: ids of trips by one vehicle.
pub fn join(tt: &mut Timetable, pairs: Vec<(u32, u32)>, blocks: Vec<Vec<u32>>, often: impl Fn(u32) -> bool) {
    if pairs.is_empty() && blocks.is_empty() {
        return;
    }
    let of: HashMap<u32, usize> =
        tt.trips.iter().enumerate().filter(|(_, t)| !often(t.id)).map(|(i, t)| (t.id, i)).collect();
    let arrival = |t: &Trip| t.start + tt.profiles[t.profile as usize].last().map_or(0, |x| x.0) as i32;
    let ends = |t: &Trip| {
        let s = &tt.patterns[t.pattern as usize].stops;
        (s[0], s[s.len() - 1])
    };
    let days: Vec<u64> = tt.trips.iter().map(|t| t.days).collect();
    let none = vec![Vec::new(); tt.trips.len()];
    let mut joiner =
        Joiner { trips: &tt.trips, next: none.clone(), left: days, single: false, out: Vec::new() };

    let paired: HashSet<u32> = pairs.iter().flat_map(|p| [p.0, p.1]).collect();
    let mut follows = vec![false; tt.trips.len()];
    let mut pairs = pairs;
    pairs.sort_unstable();
    pairs.dedup();
    for (a, b) in pairs {
        let (Some(&a), Some(&b)) = (of.get(&a), of.get(&b)) else { continue };
        let (end, start) = (arrival(&tt.trips[a]), tt.trips[b].start);
        let wait = (start - end).rem_euclid(1440);
        if wait < 120 {
            joiner.next[a].push(Next { to: b, later: (end + wait - start) / 1440 });
            follows[b] = true;
        }
    }
    let mut order: Vec<usize> = (0..tt.trips.len()).filter(|t| !joiner.next[*t].is_empty()).collect();
    order.sort_by_key(|t| (follows[*t], tt.trips[*t].start, *t));
    order.iter().for_each(|t| joiner.start(*t));

    (joiner.next, joiner.single) = (none, true);
    let mut order = Vec::new();
    for block in blocks {
        if block.iter().any(|id| paired.contains(id)) {
            continue;
        }
        let mut list: Vec<usize> = block.iter().filter_map(|id| of.get(id).copied()).collect();
        list.sort_by_key(|t| (tt.trips[*t].start, *t));
        for (i, a) in list.iter().enumerate() {
            let next = list[i + 1..].iter().filter(|b| {
                ends(&tt.trips[**b]).0 == ends(&tt.trips[*a]).1
                    && tt.trips[**b].start >= arrival(&tt.trips[*a])
            });
            joiner.next[*a].extend(next.map(|b| Next { to: *b, later: 0 }));
        }
        order.extend(list);
    }
    order.iter().for_each(|t| joiner.start(*t));

    let (left, joined) = (joiner.left, joiner.out);
    let mut patterns = Numbered::from(std::mem::take(&mut tt.patterns));
    let mut profiles = Numbered::from(std::mem::take(&mut tt.profiles));
    let mut trips: Vec<Trip> = Vec::with_capacity(tt.trips.len());
    trips.extend(
        tt.trips
            .iter()
            .zip(&left)
            .filter(|(_, days)| **days != 0)
            .map(|(t, days)| Trip { days: *days, ..t.clone() }),
    );
    for (path, days) in joined {
        let first = &tt.trips[path[0].to];
        let (mut stops, mut flags, mut times): (Vec<u32>, Vec<u8>, Vec<(i16, i16)>) = Default::default();
        let mut able = u8::MAX;
        for (i, n) in path.iter().enumerate() {
            let t = &tt.trips[n.to];
            let (p, profile) = (patterns.get(t.pattern).clone(), profiles.get(t.profile).clone());
            let base = t.start + n.later * 1440 - first.start;
            let mut from = 0;
            if i > 0 {
                let last = stops.len() - 1;
                if stops[last] == p.stops[0] {
                    flags[last] = flags[last] & 2 | p.flags[0] & 1;
                    times[last].1 = times[last].0.max(base as i16);
                    from = 1;
                }
            }
            tt.parts.push(Part {
                trip: trips.len() as u32,
                pos: (stops.len() - from) as u32,
                id: t.id,
                sign: t.sign,
                route: p.route,
            });
            stops.extend(&p.stops[from..]);
            flags.extend(&p.flags[from..]);
            for (a, d) in &profile[from..] {
                let now = times.last().map_or(0, |t| t.1);
                let a = ((*a as i32 + base) as i16).max(now);
                times.push((a, ((*d as i32 + base) as i16).max(a)));
            }
            able &= t.able;
        }
        let route = patterns.get(first.pattern).route;
        let pattern = patterns.of(Pattern { stops: stops.into(), flags: flags.into(), route });
        trips.push(Trip { pattern, profile: profiles.of(times.into()), days, able, ..first.clone() });
    }
    (tt.patterns, tt.profiles, tt.trips) = (patterns.list(), profiles.list(), trips);
    debug_assert!(tt.trips.iter().all(|t| t.pattern != NONE));
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Trips given by stops, first departure and days; each stop takes 10 minutes.
    fn timetable(trips: &[(&[u32], i32, u64)]) -> Timetable {
        let mut tt = Timetable::default();
        for (i, (stops, start, days)) in trips.iter().enumerate() {
            tt.patterns.push(Pattern {
                stops: (*stops).into(),
                flags: vec![3; stops.len()].into(),
                route: i as u32,
            });
            tt.profiles.push((0..stops.len() as i16).map(|k| (k * 10, k * 10)).collect());
            let i = i as u32;
            tt.trips.push(Trip {
                pattern: i,
                profile: i,
                start: *start,
                days: *days,
                id: i,
                sign: i,
                able: 3,
            });
        }
        // equal profiles would be one in a real timetable
        for (i, p) in tt.profiles.iter_mut().enumerate() {
            p.last_mut().unwrap().1 += i as i16;
        }
        tt
    }

    fn runs(tt: &Timetable) -> Vec<(Vec<u32>, i32, u64)> {
        let mut out: Vec<_> = tt
            .trips
            .iter()
            .map(|t| (tt.patterns[t.pattern as usize].stops.to_vec(), t.start, t.days))
            .collect();
        out.sort();
        out
    }

    #[test]
    fn a_trip_goes_on_as_the_next_one_on_the_days_both_run() {
        let mut tt = timetable(&[(&[1, 2], 100, 0b011), (&[2, 3], 115, 0b110)]);
        join(&mut tt, vec![(0, 1)], vec![], |_| false);
        assert_eq!(
            runs(&tt),
            [(vec![1, 2], 100, 0b001), (vec![1, 2, 3], 100, 0b010), (vec![2, 3], 115, 0b100)]
        );
        assert_eq!(
            tt.parts.iter().map(|p| (p.trip, p.pos, p.id)).collect::<Vec<_>>(),
            [(2, 0, 0), (2, 1, 1)]
        );
        let t = &tt.trips[2];
        assert_eq!(*tt.profiles[t.profile as usize], [(0, 0), (10, 15), (25, 26)]);
    }

    #[test]
    fn a_train_that_splits_is_two_trips() {
        let mut tt = timetable(&[(&[1, 2], 0, 1), (&[2, 3], 20, 1), (&[2, 4], 20, 1)]);
        join(&mut tt, vec![(0, 1), (0, 2)], vec![], |_| false);
        assert_eq!(runs(&tt), [(vec![1, 2, 3], 0, 1), (vec![1, 2, 4], 0, 1)]);
    }

    #[test]
    fn over_midnight_the_next_trip_is_of_the_next_day() {
        let mut tt = timetable(&[(&[1, 2], 1430, 0b01), (&[2, 3], 5, 0b10)]);
        join(&mut tt, vec![(0, 1)], vec![], |_| false);
        assert_eq!(runs(&tt), [(vec![1, 2, 3], 1430, 0b01)]);
    }

    #[test]
    fn a_vehicle_goes_on_once_a_day() {
        let mut tt = timetable(&[(&[1, 2], 0, 1), (&[2, 3], 20, 1), (&[3, 1], 50, 1), (&[2, 9], 60, 1)]);
        join(&mut tt, vec![], vec![vec![0, 1, 2, 3]], |_| false);
        assert_eq!(runs(&tt), [(vec![1, 2, 3, 1], 0, 1), (vec![2, 9], 60, 1)]);
    }
}
