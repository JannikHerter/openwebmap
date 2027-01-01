//! Drawn routes. The recorded ones (Geisingen → Reutlingen, Münster) are in the apps' tests, which go
//! through the whole boundary: directions/alternatives.test.ts, AlternativesTest.kt.

use super::*;
use Rejection::*;

/// Metres per degree at 48° N, where the routes lie.
const LON_M: f64 = 74_487.0;
const LAT_M: f64 = 110_540.0;

/// `x` km east and `y` km north of 9° E, 48° N.
fn km((x, y): (f64, f64)) -> LngLat {
    LngLat { lon: 9.0 + x * 1000.0 / LON_M, lat: 48.0 + y * 1000.0 / LAT_M }
}

/// A route through the points, one maneuver per stretch: `kmh` and whether it is motorway.
fn driven(points: &[(f64, f64)], how: impl Fn(usize) -> (f64, bool)) -> Route {
    let shape: Vec<LngLat> = points.iter().copied().map(km).collect();
    let line = Line::new(shape.clone());
    let maneuvers: Vec<Maneuver> = (0..points.len() - 1)
        .map(|i| {
            let (kmh, highway) = how(i);
            let time_s = (line.metres[i + 1] - line.metres[i]) / (kmh / 3.6);
            Maneuver { kind: if i == 0 { 1 } else { 10 }, begin: i, end: i + 1, time_s, highway }
        })
        .collect();
    let time_s = maneuvers.iter().map(|m| m.time_s).sum();
    Route::new(shape, line.length_m(), time_s, maneuvers)
}

fn at_kmh(kmh: f64, points: &[(f64, f64)]) -> Route {
    driven(points, |_| (kmh, false))
}

fn route(points: &[(f64, f64)]) -> Route {
    at_kmh(60.0, points)
}

/// Some of its stretches driven at `kmh`, the others at 60.
fn slowed(points: &[(f64, f64)], slow: &[usize], kmh: f64) -> Route {
    driven(points, |i| (if slow.contains(&i) { kmh } else { 60.0 }, false))
}

/// 20 km due east.
fn straight() -> Route {
    route(&[(0.0, 0.0), (5.0, 0.0), (10.0, 0.0), (15.0, 0.0), (20.0, 0.0)])
}

/// The same, but `y` km north of it between km 6 and km 14.
const fn past(y: f64) -> [(f64, f64); 6] {
    [(0.0, 0.0), (6.0, 0.0), (6.0, y), (14.0, y), (14.0, 0.0), (20.0, 0.0)]
}

fn near(actual: f64, expected: f64, by: f64) {
    assert!((actual - expected).abs() <= by, "{actual} instead of {expected}");
}

fn why(candidate: &Route, listed: &[&Route]) -> Option<Rejection> {
    rejection(candidate, listed, &CAR)
}

#[test]
fn a_maneuvers_time_is_spread_over_its_length() {
    let r = at_kmh(36.0, &[(0.0, 0.0), (1.0, 0.0), (3.0, 0.0)]);
    near(r.seconds_at(1000.0), 100.0, 0.5);
    near(r.seconds_at(2000.0), 200.0, 0.5);
    near(r.seconds_at(9000.0), 300.0, 0.5);
    // none for the second stretch: the time stands still there
    let m = Maneuver { kind: 1, begin: 0, end: 1, time_s: 50.0, highway: false };
    let half = Route::new(vec![km((0.0, 0.0)), km((1.0, 0.0)), km((3.0, 0.0))], 3000.0, 50.0, vec![m]);
    near(half.seconds_at(2500.0), 50.0, 0.0);
}

#[test]
fn limits() {
    assert_eq!([3600.0, 300.0].map(max_time_s), [4500.0, 420.0]);
    assert_eq!([40_000.0, 3_000.0, 800_000.0].map(|m| min_own_m(m, &CAR)), [6_000.0, 1_000.0, 10_000.0]);
    assert_eq!([40_000.0, 3_000.0].map(|m| min_own_m(m, &BIKE)), [6_000.0, 500.0]);
    assert_eq!([3_000.0, 1_000.0, 30_000.0].map(|m| min_own_m(m, &WALK)), [600.0, 300.0, 2_000.0]);
}

#[test]
fn the_same_route_has_no_road_of_its_own() {
    let Comparison { own_m, detours, .. } = compare(&straight(), &straight());
    assert_eq!((own_m, detours.len()), (0.0, 0));
}

#[test]
fn a_stretch_on_another_road_its_time_and_the_time_it_replaces() {
    let Comparison { own_m, detours, .. } = compare(&route(&past(2.0)), &straight());
    // 2 + 8 + 2 km apart (less the few metres where the two still lie together)
    near(own_m, 11_800.0, 300.0);
    assert_eq!(detours.len(), 1);
    // 12 km at 60 km/h against the 8 km it replaces
    near(detours[0].time_s, 720.0, 5.0);
    near(detours[0].replaced_s, 480.0, 5.0);
}

#[test]
fn a_road_that_leaves_at_a_shallow_angle_parts_where_it_leaves() {
    // off at 15° at km 10.08, back at 15° at km 10.68: still within 20 m of the route for ~75 m after
    // parting, but going another way
    let shallow = route(&[(0.0, 0.0), (10.08, 0.0), (10.38, 0.0804), (10.68, 0.0), (20.0, 0.0)]);
    let detours = compare(&shallow, &straight()).detours;
    near(detours[0].from.at, shallow.line.metres[1], 12.0);
}

#[test]
fn a_road_that_crosses_the_other_is_no_rejoin() {
    // over it at km 10 at a right angle; across it at 12° between km 8 and 12 (~190 m within 20 m of it)
    let bridge = [
        (0.0, 0.0),
        (4.0, 0.0),
        (4.0, 2.9895),
        (10.0, 2.9895),
        (10.0, -3.0),
        (16.0, -3.0),
        (16.0, 0.0),
        (20.0, 0.0),
    ];
    let detours = compare(&route(&bridge), &straight()).detours;
    assert_eq!(detours.len(), 1);
    near(detours[0].from.at, 4_000.0, 50.0);
    near(detours[0].to.at, 28_000.0, 50.0);
    near(detours[0].replaced_s, 720.0, 5.0);
    let shallow = [
        (0.0, 0.0),
        (4.0, 0.0),
        (4.0, 2.0),
        (8.0, 2.0),
        (8.0, 0.425),
        (12.0, -0.425),
        (12.0, -2.0),
        (16.0, -2.0),
        (16.0, 0.0),
        (20.0, 0.0),
    ];
    let detours = compare(&route(&shallow), &straight()).detours;
    assert_eq!(detours.len(), 1);
    near(detours[0].from.at, 4_000.0, 50.0);
}

#[test]
fn back_on_the_road_for_150_m_makes_two_stretches() {
    let twice = [
        (0.0, 0.0),
        (4.0, 0.0),
        (4.0, 1.0),
        (8.0, 1.0),
        (8.0, 0.0),
        (8.15, 0.0),
        (8.15, 1.0),
        (12.0, 1.0),
        (12.0, 0.0),
        (20.0, 0.0),
    ];
    assert_eq!(compare(&route(&twice), &straight()).detours.len(), 2);
}

#[test]
fn a_carriageway_drawn_10_m_apart_is_no_other_road() {
    let wobble = [(0.0, 0.0), (9.0, 0.0), (9.0, 0.01), (10.0, 0.01), (10.0, 0.0), (20.0, 0.0)];
    assert_eq!(compare(&route(&wobble), &straight()).own_m, 0.0);
    // 20 m is the limit
    assert_eq!(compare(&route(&past(0.019)), &straight()).own_m, 0.0);
    near(compare(&route(&past(0.021)), &straight()).own_m, 8_000.0, 200.0);
}

#[test]
fn offers_another_road_for_long_enough_that_is_not_much_slower() {
    let best = &straight();
    assert_eq!(why(&route(&past(2.0)), &[best]), None);
    assert_eq!(why(&at_kmh(40.0, &past(2.0)), &[best]), Some(Slow));
    // 1.4 km apart from the route: less than 15 % of 20 km
    let little = [(0.0, 0.0), (9.0, 0.0), (9.0, 0.2), (10.0, 0.2), (10.0, 0.0), (20.0, 0.0)];
    assert_eq!(why(&route(&little), &[best]), Some(Similar));
    // nothing listed: nothing to compare with
    assert_eq!(why(&route(&little), &[]), None);
}

#[test]
fn drops_a_route_from_or_to_somewhere_else_however_quick() {
    let best = &straight();
    let around = |start: f64, end: f64| {
        at_kmh(90.0, &[(start, 0.0), (6.0, 0.0), (6.0, 2.0), (14.0, 2.0), (14.0, 0.0), (end, 0.0)])
    };
    // 1.2 km from the start, or from the goal: the router took another road there
    assert_eq!(why(&around(1.2, 20.0), &[best]), Some(Elsewhere));
    assert_eq!(why(&around(0.0, 18.8), &[best]), Some(Elsewhere));
    // half a kilometre is the limit
    assert_eq!(why(&around(0.0, 19.51), &[best]), None);
    assert_eq!(why(&around(0.0, 19.49), &[best]), Some(Elsewhere));
}

#[test]
fn finds_a_long_slanted_ferry_shared_so_nearly_the_same_trip_is_no_choice() {
    let ferry = route(&[(0.0, 0.0), (20.0, 0.0), (200.0, 240.0), (220.0, 240.0)]);
    let Comparison { own_m, detours, .. } = compare(&ferry, &ferry);
    assert_eq!((own_m, detours.len()), (0.0, 0));
    // another street for 4 km on the way to the port
    let street = [(0.0, 0.0), (5.0, 0.0), (5.0, 1.0), (7.0, 1.0), (7.0, 0.0)];
    let street = route(&[&street[..], &[(20.0, 0.0), (200.0, 240.0), (220.0, 240.0)]].concat());
    near(compare(&street, &ferry).own_m, 4_000.0, 50.0);
    assert_eq!(why(&street, &[&ferry]), Some(Similar));
}

#[test]
fn drops_a_loop_round_the_spot() {
    let best = &straight();
    // leaves at km 10, drives 1.5 km north and back, goes on from km 10: 3 km for 0 replaced
    let around = [(0.0, 0.0), (10.0, 0.0), (10.1, 1.5), (9.9, 1.5), (10.0, 0.02), (20.0, 0.0)];
    assert_eq!(why(&route(&around), &[best]), Some(Detour));
    // 1 km of the route replaced by 2 + 1 + 2 km
    let far = [(0.0, 0.0), (9.0, 0.0), (9.0, 2.0), (10.0, 2.0), (10.0, 0.0), (20.0, 0.0)];
    assert_eq!(why(&route(&far), &[best]), Some(Detour));
    // turning back for 500 m at km 3 first (a little faster, to stay within the time limit)
    let mut back = past(2.0).to_vec();
    back.splice(1..1, [(3.0, 0.0), (2.5, 0.0)]);
    assert_eq!(why(&at_kmh(70.0, &back), &[best]), Some(Detour));
}

#[test]
fn drops_a_short_exit_and_rejoin_though_it_is_no_road_of_its_own() {
    let best = &straight();
    let exit = |x: f64, out: f64, along: f64, kmh: f64| {
        let points = [(0.0, 0.0), (x, 0.0), (x, out), (x + along, out), (x + along, 0.0), (20.0, 0.0)];
        slowed(&points, &[1, 2, 3], kmh)
    };
    // 40 m out, 40 m along and 40 m back (~72 s for ~2 s)
    let short = exit(10.0, 0.04, 0.04, 6.0);
    let detours = compare(&short, best).detours;
    assert!(detours.len() == 1 && detours[0].own_m() < 150.0);
    assert_eq!(why(&short, &[best]), Some(Detour));
    // 25 m out, 10 m along, all between two of the regular samples
    assert_eq!(why(&exit(10.03, 0.025, 0.01, 5.0), &[best]), Some(Detour));
    // 18 m into a side road and back, within 20 m of the route all the time
    let stub = [(0.0, 0.0), (10.0, 0.0), (10.0, 0.018), (10.0, 0.0), (20.0, 0.0)];
    let stub = slowed(&stub, &[1, 2], 2.0);
    assert!(compare(&stub, best).detours.iter().map(super::Detour::own_m).sum::<f64>() > 30.0);
    assert_eq!(why(&stub, &[best]), Some(Detour));
}

#[test]
fn sees_a_shallow_loop_between_two_samples() {
    // up at 18° for 30 m and back down: 10 m off at its tip, 10,020–10,080 m along. At its three
    // corners the direction over 20 m is within 10° of the road's, in the middle of its two pieces not
    let x = 10_020.0 / 1000.0 * (LON_M / (111_194.93 * 48.0_f64.to_radians().cos()));
    let bump = [(0.0, 0.0), (x, 0.0), (x + 0.03, 0.0097), (x + 0.06, 0.0), (20.0, 0.0)];
    let bump = slowed(&bump, &[1, 2], 3.6);
    assert_eq!(compare(&bump, &straight()).detours.len(), 1);
    assert_eq!(why(&bump, &[&straight()]), Some(Detour));
}

#[test]
fn sees_a_short_loop_right_after_a_good_stretch() {
    // around the road between km 4 and 8 (6 km for 4: fine), back on it for 20 m, then 40 m out, along
    // and back at 6 km/h. Joined, the loop's time hides in the good stretch's
    let good = [(0.0, 0.0), (4.0, 0.0), (4.0, 1.0), (8.0, 1.0), (8.0, 0.0), (20.0, 0.0)];
    let x = 8.02;
    let mut both = good.to_vec();
    both.splice(5..5, [(x, 0.0), (x, 0.04), (x + 0.04, 0.04), (x + 0.04, 0.0)]);
    let both = slowed(&both, &[5, 6, 7], 6.0);
    let Comparison { detours, parts, .. } = compare(&both, &straight());
    assert_eq!((detours.len(), parts.len()), (1, 2));
    assert_eq!(why(&both, &[&straight()]), Some(Detour));
    assert_eq!(why(&route(&good), &[&straight()]), None);
}

#[test]
fn a_long_trip_counts_only_the_road_that_is_really_its_own() {
    let long = &at_kmh(100.0, &[(0.0, 0.0), (800.0, 0.0)]);
    // three stretches of 280 m, 100 m beside the road: not the 10 km asked for
    let mut bumpy = vec![(0.0, 0.0)];
    for x in [200.0, 400.0, 600.0] {
        bumpy.extend([(x, 0.0), (x, 0.1), (x + 0.28, 0.1), (x + 0.28, 0.0)]);
    }
    bumpy.push((800.0, 0.0));
    let bumpy = at_kmh(100.0, &bumpy);
    let own = compare(&bumpy, long).own_m;
    assert!(own > 3.0 * 280.0 && own < 3.0 * 500.0);
    assert_eq!(why(&bumpy, &[long]), Some(Similar));
    // off at km 400, 1 km north and back to km 400.05
    let exit = [(0.0, 0.0), (400.0, 0.0), (400.0, 1.0), (400.05, 1.0), (400.05, 0.0), (800.0, 0.0)];
    assert_eq!(why(&at_kmh(100.0, &exit), &[long]), Some(Detour));
}

#[test]
fn compares_with_every_listed_route() {
    let (best, north, south) = (straight(), route(&past(2.0)), route(&past(-2.0)));
    assert_eq!(why(&north, &[&best, &south]), None);
    assert_eq!(why(&north, &[&best, &route(&past(2.0))]), Some(Similar));
    // the router's best (by cost) is slower than the alternative it gave: that one counts
    let slow_best = at_kmh(40.0, &[(0.0, 0.0), (10.0, 0.0), (20.0, 0.0)]);
    let candidate = at_kmh(55.0, &past(2.0));
    assert_eq!(why(&candidate, &[&slow_best]), None);
    assert_eq!(why(&candidate, &[&slow_best, &at_kmh(90.0, &past(-2.0))]), Some(Slow));
}

#[test]
fn on_foot_another_street_is_a_choice() {
    // 3 km east, and a block north (100 m) between 1 km and 1.6 km: 800 m its own
    let walk = &at_kmh(5.0, &[(0.0, 0.0), (1.0, 0.0), (1.6, 0.0), (3.0, 0.0)]);
    let block = [(0.0, 0.0), (1.0, 0.0), (1.0, 0.1), (1.6, 0.1), (1.6, 0.0), (3.0, 0.0)];
    let block = at_kmh(5.0, &block);
    assert_eq!(rejection(&block, &[walk], &CAR), Some(Similar));
    assert_eq!(rejection(&block, &[walk], &WALK), None);
    let around = [(0.0, 0.0), (1.0, 0.0), (1.0, 0.3), (1.05, 0.3), (1.05, 0.0), (3.0, 0.0)];
    assert_eq!(rejection(&at_kmh(5.0, &around), &[walk], &WALK), Some(Detour));
}

#[test]
fn picks_the_quickest_first_until_the_list_is_full() {
    let north = || route(&past(2.0));
    let south = || at_kmh(58.0, &past(-2.0));
    let far = || at_kmh(64.0, &[(0.0, 0.0), (4.0, 0.0), (4.0, 3.0), (16.0, 3.0), (16.0, 0.0), (20.0, 0.0)]);
    assert_eq!(pick(&[straight()], &[south(), north(), north()], &CAR), [1, 0]);
    assert_eq!(pick(&[straight(), south()], &[north(), far()], &CAR), [0]);
    assert!(pick(&[straight(), south(), north()], &[far()], &CAR).is_empty());
}

/// The spots, in km along a route due east.
fn spots_km(route: &Route, scale: &Scale) -> Vec<f64> {
    spots(route, scale).iter().map(|s| (s.at.lon - 9.0) * LON_M / 1000.0).collect()
}

#[test]
fn spots_lie_in_the_middle_of_the_route_in_its_direction() {
    let found = spots(&straight(), &CAR);
    assert!(found.iter().all(|s| s.heading == 90.0));
    let at = spots_km(&straight(), &CAR);
    assert_eq!(at.len(), 3);
    for (at, expected) in at.into_iter().zip([10.0, 6.0, 14.0]) {
        near(at, expected, 0.1);
    }
    assert!(spots(&route(&[(0.0, 0.0), (1.5, 0.0)]), &CAR).is_empty());
}

#[test]
fn spots_keep_off_the_motorway_where_there_is_a_road() {
    // motorway from km 2 to km 18, but for a road from km 8 to km 9
    let points = [(0.0, 0.0), (2.0, 0.0), (8.0, 0.0), (9.0, 0.0), (18.0, 0.0), (20.0, 0.0)];
    let mixed = driven(&points, |i| (100.0, i == 1 || i == 3));
    // the middle (km 10) moves to the road, 60 m short of its end (a junction)
    near(spots_km(&mixed, &CAR)[0], 8.94, 0.05);
    let motorway = driven(&[(0.0, 0.0), (20.0, 0.0), (40.0, 0.0)], |_| (120.0, true));
    assert_eq!(spots(&motorway, &CAR).len(), 3);
    // a ramp is like a motorway, whatever the router says about it
    let mut ramp = driven(&points, |_| (100.0, false));
    for i in [1, 3] {
        ramp.maneuvers[i].kind = 20;
    }
    near(spots_km(&ramp, &CAR)[0], 8.94, 0.05);
}

#[test]
fn spots_keep_away_from_junctions_ends_roundabouts_and_ferries() {
    let every = |step: f64, n: usize| -> Vec<(f64, f64)> { (0..n).map(|i| (i as f64 * step, 0.0)).collect() };
    let check = |at: Vec<f64>, step: f64, clear: f64, low: f64, high: f64| {
        assert!(!at.is_empty());
        for x in at {
            let to_junction = (x % step).min(step - x % step);
            assert!(to_junction >= clear && x >= low && x <= high, "{x}");
        }
    };
    check(spots_km(&route(&every(0.5, 41)), &CAR), 0.5, 0.059, 2.0, 18.0);
    // a walk of 1.5 km: nearer to both
    check(spots_km(&at_kmh(5.0, &every(0.1, 16)), &WALK), 0.1, 0.019, 0.199, 1.301);
    for (kind, long) in [(26, 0.2), (28, 2.0)] {
        let (from, to) = (10.0 - long / 2.0, 10.0 + long / 2.0);
        let mut r = route(&[(0.0, 0.0), (from, 0.0), (to, 0.0), (20.0, 0.0)]);
        r.maneuvers[1].kind = kind;
        let at = spots_km(&r, &CAR);
        assert!(!at.is_empty() && at.iter().all(|x| !(from..=to).contains(x)), "{kind}: {at:?}");
    }
}

#[test]
fn routes_without_a_line_give_nothing() {
    let none = || Route::new(vec![], 0.0, 0.0, vec![]);
    let maneuver = Maneuver { kind: 1, begin: 3, end: 9, time_s: 5.0, highway: false };
    let point = Route::new(vec![km((0.0, 0.0))], 0.0, 0.0, vec![maneuver]);
    assert!(spots(&none(), &CAR).is_empty() && spots(&point, &CAR).is_empty());
    for r in [&none(), &point] {
        why(r, &[&straight()]);
        why(&straight(), &[r]);
    }
    assert!(answer_pick(&[0, 1, 0, 0, 0]).is_none() && answer_spots(&[7]).is_none());
}
