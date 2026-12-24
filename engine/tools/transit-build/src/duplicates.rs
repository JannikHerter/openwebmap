//! The same train in the files of two countries: nigiri's rules with our patch (scripts/data/transit-motis/nigiri-merge.patch).
//! And the same trip twice in one file, which nigiri keeps.

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};

use crate::model::{NONE, Part, Pattern, Timetable, Trip};
use crate::walks::metres;

/// Minutes per ride between two stops that arrival and departure together may differ by.
const PER_STOP: i32 = 2;
/// Metres between the stations of two feeds that can be one station.
const APART: f64 = 600.0;

/// Takes a trip's days from it on which its feed has it twice: the same operator, line, trip number, stops and times all the way (70 a day of the
/// Swiss PostAuto line 217). Two buses that leave together have numbers of their own, so trips without a number stay.
pub fn twice(tt: &mut Timetable) -> usize {
    let hash = |v: &dyn Fn(&mut DefaultHasher)| {
        let mut h = DefaultHasher::new();
        v(&mut h);
        h.finish()
    };
    let line = |p: &Pattern| {
        let r = &tt.routes[p.route as usize];
        (&r.agency, &r.name, r.class, r.zone)
    };
    let lines: Vec<u64> =
        tt.patterns.iter().map(|p| hash(&|h| (&p.stops, &p.flags, line(p)).hash(h))).collect();
    let times: Vec<u64> = tt.profiles.iter().map(|p| hash(&|h| p.hash(h))).collect();
    let number = |t: &Trip| tt.texts[t.sign as usize].split_once('\n').map_or("", |s| s.1);
    let name = |t: &Trip| {
        hash(&|h| (lines[t.pattern as usize], times[t.profile as usize], t.start, number(t)).hash(h))
    };
    let mut names: Vec<(u64, u32)> =
        (0..).zip(&tt.trips).filter(|(_, t)| !number(t).is_empty()).map(|(i, t)| (name(t), i)).collect();
    names.sort_unstable();
    let mut days: Vec<u64> = tt.trips.iter().map(|t| t.days).collect();
    let mut found = 0;
    for same in names.chunk_by(|a, b| a.0 == b.0) {
        let mut seen = 0;
        for (_, i) in same {
            let d = &mut days[*i as usize];
            found += (*d & seen != 0) as usize;
            *d &= !seen;
            seen |= *d;
        }
    }
    keep_days(tt, &days);
    found
}

/// Takes the days on which a trip runs in another feed too from one of the two. `keep`: feeds that win against the others,
/// because realtime data names their trips.
pub fn merge(tt: &mut Timetable, keep: &[String]) -> usize {
    let root = |s: u32| {
        let p = tt.stops[s as usize].parent;
        if p == NONE { s } else { p }
    };
    let at = |s: u32| (tt.stops[root(s) as usize].lat, tt.stops[root(s) as usize].lon);
    let feed = |p: usize| tt.stops[tt.patterns[p].stops[0] as usize].feed;
    let wins: Vec<bool> = tt.feeds.iter().map(|f| keep.contains(f)).collect();
    let mut trips: Vec<Vec<u32>> = vec![Vec::new(); tt.patterns.len()];
    for (i, t) in tt.trips.iter().enumerate() {
        trips[t.pattern as usize].push(i as u32);
    }
    trips.iter_mut().for_each(|v| v.sort_by_key(|t| tt.trips[*t as usize].start));

    // patterns by length and the squares of about a kilometre their ends are in
    let square = |s: u32| ((at(s).0 * 100.0).floor() as i32, (at(s).1 * 100.0).floor() as i32);
    type Key = (usize, (i32, i32));
    let mut by_start: HashMap<Key, Vec<u32>> = HashMap::new();
    for (p, pattern) in tt.patterns.iter().enumerate() {
        by_start.entry((pattern.stops.len(), square(pattern.stops[0]))).or_default().push(p as u32);
    }
    let mut days: Vec<u64> = tt.trips.iter().map(|t| t.days).collect();
    let mut found = 0;
    for (p, pattern) in tt.patterns.iter().enumerate() {
        let n = pattern.stops.len();
        let (x, y) = square(pattern.stops[0]);
        for (dx, dy) in (-1..=1).flat_map(|dx| (-1..=1).map(move |dy| (dx, dy))) {
            for q in by_start.get(&(n, (x + dx, y + dy))).into_iter().flatten().map(|q| *q as usize) {
                if feed(p) >= feed(q) {
                    continue;
                }
                let other = &tt.patterns[q];
                let one_place = |(a, b): (&u32, &u32)| root(*a) == root(*b) || metres(at(*a), at(*b)) < APART;
                if !pattern.stops.iter().rev().zip(other.stops.iter().rev()).all(one_place) {
                    continue;
                }
                let budget = PER_STOP * (n as i32 - 1);
                // where one lets nobody on or off, the other can't be left out for it
                let covers = |a: &[u8], b: &[u8]| {
                    (0..n).all(|i| (i + 1 == n || a[i] & 1 >= b[i] & 1) && (i == 0 || a[i] & 2 >= b[i] & 2))
                };
                let (mut first, mut second) =
                    (covers(&pattern.flags, &other.flags), covers(&other.flags, &pattern.flags));
                if !first && !second {
                    continue;
                }
                if first && second && wins[feed(p) as usize] != wins[feed(q) as usize] {
                    (first, second) = (wins[feed(p) as usize], wins[feed(q) as usize]);
                }
                for a in &trips[p] {
                    let ta = &tt.trips[*a as usize];
                    // the zones of the two may differ by hours
                    let from = trips[q].partition_point(|b| tt.trips[*b as usize].start < ta.start - 240);
                    for b in &trips[q][from..] {
                        let tb = &tt.trips[*b as usize];
                        if tb.start > ta.start + 240 {
                            break;
                        }
                        let both = ta.days & tb.days;
                        if both == 0 {
                            continue;
                        }
                        let day = both.trailing_zeros() as i32;
                        let late = tt.start(tb, day) - tt.start(ta, day);
                        if late.abs() > budget {
                            continue;
                        }
                        let profiles =
                            tt.profiles[ta.profile as usize].iter().zip(&tt.profiles[tb.profile as usize]);
                        let differ = |((a, d), (b, e)): (&(i16, i16), &(i16, i16))| {
                            (late + *b as i32 - *a as i32).abs() + (late + *e as i32 - *d as i32).abs()
                        };
                        if profiles.map(differ).sum::<i32>() > budget {
                            continue;
                        }
                        let (da, db) = (days[*a as usize], days[*b as usize]);
                        let common = da & db;
                        if common == 0 {
                            continue;
                        }
                        found += 1;
                        if second && da & !db == 0 {
                            days[*a as usize] = 0;
                        } else if first && db & !da == 0 {
                            days[*b as usize] = 0;
                        } else if second {
                            days[*a as usize] &= !common;
                        } else {
                            days[*b as usize] &= !common;
                        }
                    }
                }
            }
        }
    }
    keep_days(tt, &days);
    found
}

/// Gives the trips these days. Those without any go.
fn keep_days(tt: &mut Timetable, days: &[u64]) {
    let mut place = vec![NONE; tt.trips.len()];
    let mut kept: Vec<Trip> = Vec::with_capacity(tt.trips.len());
    for (i, t) in tt.trips.iter().enumerate().filter(|(i, _)| days[*i] != 0) {
        place[i] = kept.len() as u32;
        kept.push(Trip { days: days[i], ..t.clone() });
    }
    tt.trips = kept;
    let parts = tt.parts.iter().map(|p| Part { trip: place[p.trip as usize], ..*p });
    tt.parts = parts.filter(|p| p.trip != NONE).collect();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Route, Stop};

    /// One train per feed between the same two stations, 100 m apart in the two files.
    fn two(minute: i32, days: [u64; 2], flags: [[u8; 2]; 2]) -> Timetable {
        let one = |k: usize| {
            let stop =
                |lat: f64| Stop { lat: lat + k as f64 * 0.001, lon: 6.0, parent: NONE, ..Default::default() };
            Timetable {
                stops: vec![stop(50.0), stop(51.0)],
                routes: vec![Route::default()],
                patterns: vec![Pattern { stops: [0, 1].into(), flags: flags[k].into(), route: 0 }],
                profiles: vec![[(0, 0), (60, 60)].into()],
                trips: vec![Trip {
                    pattern: 0,
                    profile: 0,
                    start: 600 + k as i32 * minute,
                    days: days[k],
                    id: 0,
                    sign: 0,
                    able: 0,
                }],
                trip_ids: vec!["1".into()],
                texts: vec![String::new()],
                zones: vec![vec![60; 5]],
                ..Default::default()
            }
        };
        Timetable::join(vec![("a".into(), one(0)), ("b".into(), one(1))])
    }
    fn left(mut tt: Timetable, keep: &[&str]) -> Vec<(u32, u64)> {
        merge(&mut tt, &keep.iter().map(|k| k.to_string()).collect::<Vec<_>>());
        tt.trips.iter().map(|t| (t.id, t.days)).collect()
    }

    #[test]
    fn a_trip_that_is_twice_in_a_feed_stays_once() {
        let days = |numbers: [&str; 3], starts: [i32; 3]| {
            let mut tt = two(0, [0, 0], [[3, 3], [3, 3]]);
            let one = tt.trips[0].clone();
            tt.texts = numbers.iter().map(|n| format!("Muri{n}")).collect();
            let trip = |i: usize, days| Trip { sign: i as u32, start: starts[i], days, ..one.clone() };
            tt.trips = vec![trip(0, 0b011), trip(1, 0b110), trip(2, 0b100)];
            twice(&mut tt);
            tt.trips.iter().map(|t| t.days).collect::<Vec<_>>()
        };
        assert_eq!(days(["\n21", "\n21", "\n21"], [600; 3]), [0b011, 0b100]);
        // two buses, another time, no number
        assert_eq!(days(["\n21", "\n22", "\n23"], [600; 3]), [0b011, 0b110, 0b100]);
        assert_eq!(days(["\n21", "\n21", "\n21"], [600, 601, 602]), [0b011, 0b110, 0b100]);
        assert_eq!(days(["", "", ""], [600; 3]), [0b011, 0b110, 0b100]);
    }

    #[test]
    fn the_same_train_stays_once() {
        let open = [[3, 3], [3, 3]];
        assert_eq!(left(two(0, [0b11, 0b111], open), &[]), [(1, 0b111)]);
        assert_eq!(left(two(0, [0b111, 0b011], open), &[]), [(0, 0b111)]);
        assert_eq!(left(two(0, [0b110, 0b011], open), &[]), [(0, 0b100), (1, 0b011)]);
        assert_eq!(left(two(0, [0b110, 0b011], open), &["a"]), [(0, 0b110), (1, 0b001)]);
        // two minutes in all are fine, four aren't
        assert_eq!(left(two(1, [1, 1], [[3, 3], [3, 3]]), &[]).len(), 2);
        assert_eq!(left(two(0, [1, 2], open), &[]).len(), 2);
        // the second file lets nobody get on
        assert_eq!(left(two(0, [1, 1], [[3, 3], [2, 3]]), &["b"]), [(0, 1)]);
    }
}
