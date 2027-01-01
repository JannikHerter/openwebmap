//! Stops the car may or may not have been at without a position: the driver is asked about them.

use crate::geo::{Line, LngLat, Snap, distance_m};

/// So far from a stop, before it and after it, no position shows that the car was there.
const UNSEEN_M: f64 = 100.0;
/// The way by the stop is this much longer than the direct one: the car may have taken that.
const DETOUR: f64 = 1.5;
/// The way there passes the car's spot (also on the other carriageway).
const SAME_ROAD_M: f64 = 40.0;
/// A longer time without a position: meanwhile the car may have been at a stop.
const GAP_MS: f64 = 60_000.0;
/// So far from where the positions came back, a new route still has to do with the gap.
const GAP_NEAR_M: f64 = 500.0;
/// Nobody drives faster (180 km/h), in a straight line.
const MAX_MPS: f64 = 50.0;

/// How many stops are reached for sure, from `from` (none of the new ones) to `found` (all), by a
/// car that was last seen `last_m` along the route and now at `to`.
pub fn surely_reached(
    line: &Line,
    stops: &[Option<f64>],
    from: usize,
    found: usize,
    last_m: Option<f64>,
    to: &Snap,
) -> usize {
    let latest = found.checked_sub(1).and_then(|i| *stops.get(i)?);
    let (Some(last_m), Some(latest)) = (last_m, latest) else { return found };
    // (near the latest one: the car got there)
    if to.along_m - latest <= UNSEEN_M {
        return found;
    }
    let last = line.point_at(last_m);
    let in_doubt = |stop_m: f64| {
        let stop = line.point_at(stop_m);
        let by_stop = distance_m(last, stop) + distance_m(stop, to.point);
        by_stop >= DETOUR * distance_m(last, to.point) || {
            let way_there = [&line.shape[..=line.stretch_at(stop_m)], &[stop]].concat();
            Line::new(way_there).nearest(to.point, last_m, SAME_ROAD_M).is_some()
        }
    };
    (from..found)
        .find(|&i| stops[i].is_some_and(|stop_m| stop_m - last_m > UNSEEN_M && in_doubt(stop_m)))
        .unwrap_or(found)
}

/// A time without a position: where the car was before and after it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Gap {
    pub from: LngLat,
    pub to: LngLat,
    pub ms: f64,
}

/// The last position, and the gap in the positions that ended shortly before it, if any.
#[derive(Clone, Copy, Debug)]
pub struct Signal {
    at: LngLat,
    ms: f64,
    pub gap: Option<Gap>,
}

impl Signal {
    /// With a new (precise) position.
    pub fn next(before: Option<Signal>, at: LngLat, ms: f64) -> Signal {
        let gap = before.and_then(|b| {
            if ms - b.ms >= GAP_MS { Some(Gap { from: b.at, to: at, ms: ms - b.ms }) } else { b.gap }
        });
        Signal { at, ms, gap: gap.filter(|gap| distance_m(gap.to, at) <= GAP_NEAR_M) }
    }
}

/// How many of these next stops the car may have been at, one after the other, in the gap.
pub fn visitable(gap: &Gap, stops: &[Option<LngLat>]) -> usize {
    let reach_m = gap.ms / 1000.0 * MAX_MPS;
    let (mut at, mut m) = (gap.from, 0.0);
    stops
        .iter()
        .map_while(|stop| *stop)
        .take_while(|&stop| {
            m += distance_m(at, stop);
            at = stop;
            m + distance_m(stop, gap.to) <= reach_m
        })
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Metres east and north of a place in Cologne.
    fn at(east: f64, north: f64) -> LngLat {
        LngLat { lon: 6.95 + east / 70_120.0, lat: 50.943 + north / 111_195.0 }
    }

    fn line(points: &[(f64, f64)]) -> Line {
        Line::new(points.iter().map(|&(east, north)| at(east, north)).collect())
    }

    /// How many of these stops count for sure when the car is next seen at `to_m`.
    fn sure(line: &Line, stops: &[f64], last_m: Option<f64>, to_m: f64) -> usize {
        let stops: Vec<_> = stops.iter().copied().map(Some).collect();
        let (index, point) = (line.stretch_at(to_m), line.point_at(to_m));
        let to = Snap { index, point, distance_m: 0.0, along_m: to_m };
        surely_reached(line, &stops, 0, stops.len(), last_m, &to)
    }

    const THERE_AND_BACK: [(f64, f64); 3] = [(0.0, 0.0), (10_000.0, 0.0), (0.0, 0.0)];

    #[test]
    fn a_car_seen_again_on_the_way_back_may_have_turned_round_before_the_stop() {
        let there_and_back = line(&THERE_AND_BACK);
        assert_eq!(sure(&there_and_back, &[10_000.0], Some(4000.0), 13_000.0), 0);
        // also far beyond its last spot, where the two ways share the road
        assert_eq!(sure(&there_and_back, &[10_000.0], Some(40.0), 10_900.0), 0);
        // or back on another street
        let round = line(&[(0.0, 0.0), (5000.0, 0.0), (5000.0, 1000.0), (0.0, 1000.0)]);
        assert_eq!(sure(&round, &[5500.0], Some(2000.0), 9000.0), 0);
    }

    #[test]
    fn no_doubt_when_the_route_leads_on_past_the_stop_or_near_it() {
        assert_eq!(sure(&line(&[(0.0, 0.0), (20_000.0, 0.0)]), &[10_000.0], Some(4000.0), 13_000.0), 1);
        let bend = line(&[(0.0, 0.0), (10_000.0, 0.0), (10_000.0, 10_000.0)]);
        assert_eq!(sure(&bend, &[10_000.0], Some(4000.0), 16_000.0), 1);
        let there_and_back = line(&THERE_AND_BACK);
        for (last_m, to_m) in [(Some(4000.0), 10_060.0), (Some(9950.0), 13_000.0), (None, 13_000.0)] {
            assert_eq!(sure(&there_and_back, &[10_000.0], last_m, to_m), 1);
        }
    }

    #[test]
    fn several_stops_missed_in_one_gap_count_up_to_the_first_in_doubt() {
        // (the first is 50 m from the last spot)
        let stops = [4050.0, 8000.0, 10_000.0];
        assert_eq!(sure(&line(&THERE_AND_BACK), &stops, Some(4000.0), 15_000.0), 1);
        // the car drove on past the first one, but not for sure to the second
        let there_and_back = line(&[(0.0, 0.0), (12_000.0, 0.0), (0.0, 0.0)]);
        assert_eq!(sure(&there_and_back, &[3000.0, 12_000.0], Some(40.0), 15_000.0), 1);
    }

    #[test]
    fn only_a_gap_of_a_minute_and_only_near_where_it_ended_counts() {
        let next = |before, east, ms| Signal::next(Some(before), at(east, 0.0), ms);
        let from = Signal::next(None, at(0.0, 0.0), 0.0);
        assert_eq!(next(from, 500.0, 59_000.0).gap, None);
        let back = next(from, 500.0, 300_000.0);
        assert_eq!(back.gap, Some(Gap { from: at(0.0, 0.0), to: at(500.0, 0.0), ms: 300_000.0 }));
        let on = next(back, 900.0, 301_000.0);
        assert_eq!(on.gap, back.gap);
        assert_eq!(next(on, 1100.0, 302_000.0).gap, None);
    }

    #[test]
    fn the_stops_the_car_had_the_time_to_be_at_in_their_order() {
        let stops = [Some(at(5000.0, 0.0)), Some(at(8000.0, 0.0))];
        for (ms, visited) in [(100_000.0, 0), (200_000.0, 1), (310_000.0, 2)] {
            let gap = Gap { from: at(0.0, 0.0), to: at(1000.0, 0.0), ms };
            assert_eq!(visitable(&gap, &stops), visited);
        }
    }
}
