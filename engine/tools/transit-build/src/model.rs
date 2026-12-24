//! A timetable as patterns (stop sequences), time profiles and trips, for up to 64 days, of one or more feeds.

use std::collections::HashMap;

pub const NONE: u32 = u32::MAX;

#[derive(Clone, Default, PartialEq, Debug)]
pub struct Stop {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub lat: f64,
    pub lon: f64,
    pub parent: u32,
    pub feed: u32,
}

#[derive(Clone, PartialEq, Eq, Hash, Debug)]
pub struct Pattern {
    pub stops: Box<[u32]>,
    /// bit 0: people may get on, bit 1: off
    pub flags: Box<[u8]>,
    pub route: u32,
}

#[derive(Clone, PartialEq, Debug)]
pub struct Trip {
    pub pattern: u32,
    pub profile: u32,
    /// first departure, minutes of the service day in the zone of its route
    pub start: i32,
    /// bit i: runs on day i
    pub days: u64,
    /// in `trip_ids`; of a joined trip: its first part
    pub id: u32,
    /// in `texts`: the headsign and, after a line break, the number of the train
    pub sign: u32,
    /// bit 0: wheelchairs, bit 1: bicycles
    pub able: u8,
}

#[derive(Clone, Default, PartialEq, Debug)]
pub struct Route {
    pub id: String,
    pub name: String,
    pub agency: String,
    /// like `FF8800`, or empty
    pub color: String,
    pub text_color: String,
    /// kind of vehicle as nigiri and our apps know it
    pub class: u8,
    pub zone: u32,
}

/// A trip that goes on from an earlier one with the passengers in their seats.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Part {
    /// the joined trip (place in `trips`)
    pub trip: u32,
    /// from this stop on it is …
    pub pos: u32,
    /// … the trip with this id, headsign and route
    pub id: u32,
    pub sign: u32,
    pub route: u32,
}

#[derive(Default, PartialEq, Debug)]
pub struct Timetable {
    /// names of the feeds
    pub feeds: Vec<String>,
    pub stops: Vec<Stop>,
    pub routes: Vec<Route>,
    pub patterns: Vec<Pattern>,
    /// arrival and departure per stop, relative to the first departure
    pub profiles: Vec<Box<[(i16, i16)]>>,
    pub trips: Vec<Trip>,
    pub trip_ids: Vec<String>,
    pub texts: Vec<String>,
    /// day 0 as a day number
    pub first_day: i64,
    /// minutes that local time is ahead of UTC, per zone and day
    pub zones: Vec<Vec<i16>>,
    /// from stop, to stop, seconds
    pub transfers: Vec<(u32, u32, u32)>,
    /// ascending by trip and place
    pub parts: Vec<Part>,
}

/// Days since 1970-01-01.
pub fn day_number(yyyymmdd: u32) -> i64 {
    let (y, m, d) = ((yyyymmdd / 10000) as i64, (yyyymmdd / 100 % 100) as i64, (yyyymmdd % 100) as i64);
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468
}

/// (year, month, day) of a day number.
pub fn date(day: i64) -> (i64, i64, i64) {
    let z = day + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (d, m) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    (yoe + era * 400 + (m <= 2) as i64, m, d)
}

/// Gives equal things one number.
pub struct Numbered<T>(HashMap<T, u32>, Vec<T>);
impl<T: std::hash::Hash + Eq + Clone> Default for Numbered<T> {
    fn default() -> Self {
        Numbered(HashMap::new(), Vec::new())
    }
}
impl<T: std::hash::Hash + Eq + Clone> Numbered<T> {
    pub fn of(&mut self, t: T) -> u32 {
        if let Some(i) = self.0.get(&t) {
            return *i;
        }
        let i = self.1.len() as u32;
        self.1.push(t.clone());
        self.0.insert(t, i);
        i
    }
    /// Goes on from a list whose things are all different.
    pub fn from(list: Vec<T>) -> Self {
        Numbered(list.iter().enumerate().map(|(i, t)| (t.clone(), i as u32)).collect(), list)
    }
    pub fn get(&self, i: u32) -> &T {
        &self.1[i as usize]
    }
    pub fn list(self) -> Vec<T> {
        self.1
    }
}

impl Timetable {
    /// First departure on a day in minutes from midnight UTC of that day.
    pub fn start(&self, trip: &Trip, day: i32) -> i32 {
        let zone =
            &self.zones[self.routes[self.patterns[trip.pattern as usize].route as usize].zone as usize];
        trip.start - zone[day.clamp(0, zone.len() as i32 - 1) as usize] as i32
    }

    /// Several feeds as one timetable. Ids get the feed's name in front if there is more than one.
    pub fn join(feeds: Vec<(String, Timetable)>) -> Timetable {
        let mut out = Timetable { first_day: feeds[0].1.first_day, ..Default::default() };
        let several = feeds.len() > 1;
        for (name, tt) in feeds {
            assert_eq!(tt.first_day, out.first_day, "feeds read from the same day on");
            let named = |id: String| if several { format!("{name}_{id}") } else { id };
            let feed = out.feeds.len() as u32;
            // most feeds have the same few time zones
            let zones: Vec<u32> = (tt.zones.into_iter())
                .map(|z| {
                    let known = out.zones.iter().position(|o| *o == z);
                    known.unwrap_or_else(|| {
                        out.zones.push(z);
                        out.zones.len() - 1
                    }) as u32
                })
                .collect();
            let (stops, routes, patterns, profiles, trips, ids, texts) = (
                out.stops.len() as u32,
                out.routes.len() as u32,
                out.patterns.len() as u32,
                out.profiles.len() as u32,
                out.trips.len() as u32,
                out.trip_ids.len() as u32,
                out.texts.len() as u32,
            );
            out.stops.extend(tt.stops.into_iter().map(|s| Stop {
                id: named(s.id),
                parent: if s.parent == NONE { NONE } else { s.parent + stops },
                feed,
                ..s
            }));
            out.routes.extend(tt.routes.into_iter().map(|r| Route {
                id: named(r.id),
                zone: zones[r.zone as usize],
                ..r
            }));
            out.patterns.extend(tt.patterns.into_iter().map(|p| Pattern {
                stops: p.stops.iter().map(|s| s + stops).collect(),
                route: p.route + routes,
                ..p
            }));
            out.profiles.extend(tt.profiles);
            out.trips.extend(tt.trips.into_iter().map(|t| Trip {
                pattern: t.pattern + patterns,
                profile: t.profile + profiles,
                id: t.id + ids,
                sign: t.sign + texts,
                ..t
            }));
            out.trip_ids.extend(tt.trip_ids.into_iter().map(named));
            out.texts.extend(tt.texts);
            out.transfers.extend(tt.transfers.into_iter().map(|(a, b, t)| (a + stops, b + stops, t)));
            out.parts.extend(tt.parts.into_iter().map(|p| Part {
                trip: p.trip + trips,
                id: p.id + ids,
                sign: p.sign + texts,
                route: p.route + routes,
                ..p
            }));
            out.feeds.push(name);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn many_feeds_share_their_time_zones() {
        let feed = |i: u32| {
            let zones = vec![vec![(i % 3) as i16 * 60; 5]];
            let route = Route { id: "r".into(), ..Default::default() };
            (format!("f{i}"), Timetable { zones, routes: vec![route], ..Default::default() })
        };
        let all = Timetable::join((0..400).map(feed).collect());
        assert_eq!(all.zones, [[0; 5], [60; 5], [120; 5]]);
        assert_eq!(all.routes[..4].iter().map(|r| r.zone).collect::<Vec<_>>(), [0, 1, 2, 0]);
    }

    #[test]
    fn days_and_dates() {
        assert_eq!(day_number(19700101), 0);
        for d in [20240229, 20270103, 20261231, 20000301] {
            let (y, m, dd) = date(day_number(d));
            assert_eq!((y * 10000 + m * 100 + dd) as u32, d);
        }
    }
}
