//! The rules of both old copies: the web app's progress.test.ts and traffic.test.ts, the Android
//! app's ProgressTest, TrafficAheadTest and the parts of NavigationSessionTest without a router.

use super::super::route::Maneuver;
use super::*;

/// On a road east along 52° N: metres from its start, and north of it.
fn at(east_m: f64, north_m: f64) -> LngLat {
    LngLat { lon: 13.0 + east_m / 68_457.0, lat: 52.0 + north_m / 111_195.0 }
}

fn road(metres: &[f64]) -> Vec<LngLat> {
    metres.iter().map(|&m| at(m, 0.0)).collect()
}

fn route(shape: Vec<LngLat>, maneuvers: Vec<Maneuver>) -> Route {
    let line = Line::new(shape);
    let time_s = line.length_m() / 10.0;
    Route { line, maneuvers, time_s }
}

fn maneuver(begin: usize, stop: Option<usize>) -> Maneuver {
    Maneuver { begin, length_m: 0.0, time_s: 0.0, stop, early: true }
}

fn snap(shape: &[LngLat], p: LngLat, last_m: Option<f64>, heading: Option<f64>, stops: &[f64]) -> Snap {
    let stops: Vec<_> = stops.iter().copied().map(Some).collect();
    let route = route(shape.to_vec(), vec![]);
    match last_m {
        Some(m) => route.snap(&car(p, m, heading), &stops, 0).unwrap().0,
        None => route.first(p, 50.0, 0.0, heading, 0.0).unwrap().0,
    }
}

fn car(at: LngLat, last_m: f64, heading: Option<f64>) -> Car {
    Car { at, accuracy_m: 0.0, heading, last_m, max_m: 50.0 }
}

/// Where the last of these positions along the road is on the route.
fn driven(shape: &[f64], fixes: &[(f64, Option<f64>)], stops: &[f64]) -> f64 {
    let shape = road(shape);
    let along = fixes
        .iter()
        .fold(None, |last, &(m, heading)| Some(snap(&shape, at(m, 0.0), last, heading, stops).along_m));
    along.unwrap()
}

#[track_caller]
fn near(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1.5, "{actual} is not {expected}");
}

fn steps(from: i32, to: i32, step: i32, heading: Option<f64>) -> Vec<(f64, Option<f64>)> {
    let count = (to - from) / step;
    (0..=count).map(|i| ((from + i * step) as f64, heading)).collect()
}

const EAST: Option<f64> = Some(90.0);
const WEST: Option<f64> = Some(270.0);

#[test]
fn a_position_stays_on_its_part_of_a_route_that_passes_itself() {
    // the way back runs 11 m north of the way out
    let shape = [at(0.0, 0.0), at(686.0, 0.0), at(1372.0, 0.0)];
    let back = [at(1372.0, 11.0), at(686.0, 11.0), at(0.0, 11.0)];
    let shape = [shape, back].concat();
    assert_eq!(snap(&shape, at(720.0, 4.0), Some(1500.0), None, &[]).index, 3);
    assert_eq!(snap(&shape, at(720.0, 8.0), Some(700.0), None, &[]).index, 1);
    // the first position has nothing to prefer, and after a gap the whole route is searched
    assert_eq!(snap(&shape, at(720.0, 4.0), None, None, &[]).index, 1);
    assert_eq!(snap(&shape, at(343.0, 0.0), Some(2700.0), None, &[]).index, 0);
}

/// 3 km out and back on one road, to a door 10 m short of the start.
fn first(p: LngLat, accuracy_m: f64, heading: Option<f64>) -> (f64, bool) {
    let route = route(road(&[0.0, 3000.0, -10.0]), vec![]);
    let (snap, sure) = route.first(p, 50.0, accuracy_m, heading, 0.0).unwrap();
    (snap.along_m, sure)
}

#[test]
fn the_first_position_is_at_the_start_though_the_way_back_is_nearer() {
    // … also when the car pulls away the other way
    for (accuracy_m, heading) in [(0.0, None), (8.0, WEST)] {
        let (along_m, sure) = first(at(-6.0, 0.0), accuracy_m, heading);
        near(along_m, 0.0);
        assert!(sure);
    }
}

#[test]
fn the_first_position_further_along_goes_by_the_direction_and_is_unsure_without_one() {
    // (the last: still pulling out of a car park beside the road)
    for (heading, expected, certain) in
        [(None, 1000.0, false), (EAST, 1000.0, true), (WEST, 5000.0, true), (Some(0.0), 1000.0, false)]
    {
        let (along_m, sure) = first(at(1000.0, 5.0), 5.0, heading);
        assert!((along_m - expected).abs() < 5.0, "{heading:?}: {along_m}");
        assert_eq!(sure, certain, "{heading:?}");
    }
}

#[test]
fn the_first_position_is_the_nearest_spot_where_only_one_part_fits_and_off_the_route() {
    let shape = vec![at(0.0, 0.0), at(3000.0, 0.0), at(3000.0, 40.0), at(0.0, 40.0)];
    let route = route(shape, vec![]);
    for (north_m, accuracy_m) in [(35.0, 8.0), (900.0, 2000.0)] {
        let (snap, sure) = route.first(at(1000.0, north_m), 50.0, accuracy_m, None, 0.0).unwrap();
        assert_eq!((snap.index, sure), (2, true));
    }
}

#[test]
fn of_two_places_equally_near_the_first_counts() {
    // out and back on one road, beside which the car is: the rounding must not choose
    for i in 0..200 {
        let (a, b, c) = (at(0.3, 0.1), at(610.7 + f64::from(i), 333.3), at(1200.1, 90.9));
        let p = at(300.0 + f64::from(i), 100.0 + f64::from(i % 7) * 13.0);
        assert_eq!(snap(&[a, b, c, b, a], p, None, None, &[]).index, 0, "{i}");
        // and at a vertex the turn there is still ahead
        assert_eq!(snap(&[a, b, c], b, Some(600.0), None, &[]).index, 0, "{i}");
        assert_eq!(snap(&[a, b, c], b, None, None, &[]).index, 0, "{i}");
    }
}

#[test]
fn the_way_back_is_followed_after_turning_round_at_a_stop_on_the_same_road() {
    let there = steps(0, 1000, 100, None);
    let back = steps(900, 0, -100, None);
    near(driven(&[0.0, 1000.0, 0.0], &[there, back].concat(), &[1000.0]), 2000.0);
    // no position at the turn itself: up to 70 m out, from 68 m back
    let (there, back) = (steps(0, 70, 10, EAST), steps(68, 0, -4, WEST));
    near(driven(&[0.0, 100.0, 0.0], &[there, back].concat(), &[100.0]), 200.0);
}

#[test]
fn the_way_back_is_followed_after_a_u_turn_of_the_route_itself() {
    // 500 m out, a U-turn (no stop there), back past the start
    let shape = [0.0, 500.0, -500.0];
    let there = steps(0, 490, 10, EAST);
    near(driven(&shape, &[there, steps(480, 300, -10, WEST)].concat(), &[]), 700.0);
    // the same with the point of the turn there twice, as where two parts of a route meet
    let there = steps(0, 490, 10, EAST);
    near(driven(&[0.0, 500.0, 500.0, -500.0], &[there, steps(480, 300, -10, WEST)].concat(), &[]), 700.0);
    // turned round early, 200 m before it: behind on the way out, and to be told a new route
    near(driven(&shape, &[steps(0, 300, 10, EAST), steps(290, 200, -10, WEST)].concat(), &[]), 200.0);
    // turned round halfway between two U-turns, far from both, on one long straight stretch
    let to_and_fro = [0.0, 500.0, -500.0, 500.0];
    let there = steps(0, 490, 10, EAST);
    let back = steps(480, 0, -10, WEST);
    near(driven(&to_and_fro, &[there, back, steps(10, 100, 10, EAST)].concat(), &[]), 900.0);
    // with a stop on the way back, which is not passed by the turn
    let there = steps(0, 490, 10, EAST);
    near(driven(&shape, &[there, steps(480, 400, -10, WEST)].concat(), &[800.0]), 600.0);
}

#[test]
fn a_car_that_turns_round_before_its_stop_stays_on_the_way_out() {
    let shape = [0.0, 200.0, 0.0];
    // 80 m short of it, and 45 m
    near(driven(&shape, &[steps(0, 120, 40, EAST), vec![(105.0, WEST)]].concat(), &[200.0]), 105.0);
    near(snap(&road(&shape), at(125.0, 0.0), Some(155.0), None, &[200.0]).along_m, 125.0);
    // no position within reach of the stop: the way back is not guessed
    near(snap(&road(&[0.0, 100.0, 0.0]), at(45.0, 0.0), Some(45.0), WEST, &[100.0]).along_m, 45.0);
    // pulling away the other way from the start: 10 m behind it, a stop 35 m ahead
    assert!(snap(&road(&[0.0, 35.0, 0.0]), at(-10.0, 0.0), Some(0.0), WEST, &[35.0]).along_m < 35.0);
}

#[test]
fn stops_close_together_are_passed_one_after_the_other() {
    for heading in [EAST, None] {
        let on = steps(0, 280, 10, heading);
        near(driven(&[0.0, 400.0], &on, &[200.0, 230.0]), 280.0);
        near(driven(&[0.0, 400.0], &on, &[200.0, 200.0]), 280.0);
        // out of order along the route (a fallback position)
        near(driven(&[0.0, 400.0], &on, &[200.0, 150.0]), 280.0);
    }
    for heading in [WEST, None] {
        // the second at a dead end 30 m on, and back the same road
        let there = steps(0, 230, 10, heading.map(|_| 90.0));
        let drive = [there, steps(220, 50, -10, heading)].concat();
        near(driven(&[0.0, 230.0, 0.0], &drive, &[200.0, 230.0]), 410.0);
        // turned just past the first: behind on the way out, not back from beyond the second
        near(
            snap(&road(&[0.0, 260.0, 0.0]), at(195.0, 0.0), Some(218.0), heading, &[200.0, 260.0]).along_m,
            195.0,
        );
        assert!(
            snap(&road(&[0.0, 224.0, 0.0]), at(199.0, 0.0), Some(210.0), heading, &[200.0, 224.0]).along_m
                < 212.0
        );
    }
    // turned round early after a gap, back on a road 15 m beside: not past the next stop
    let shape = [at(0.0, 0.0), at(400.0, 0.0), at(400.0, 15.0), at(0.0, 15.0)];
    assert!(snap(&shape, at(30.0, 15.0), Some(200.0), None, &[200.0, 300.0]).along_m < 300.0);
}

#[test]
fn a_stop_already_reached_does_not_hold_the_position_back() {
    // two stops 23 m apart, both reached from the car park beside the first; then the car drives on
    let route = route(road(&[0.0, 1000.0]), vec![]);
    let snap = |reached| {
        let stops = [Some(200.0), Some(223.0)];
        route.snap(&car(at(250.0, 15.0), 200.0, None), &stops, reached).unwrap().0.along_m
    };
    near(snap(1), 211.5);
    near(snap(2), 250.0);
}

#[test]
fn starting_a_loop_backwards_does_not_pass_its_stop() {
    let home = at(0.0, 0.0);
    let stop = at(300.0, 300.0);
    let shape = [home, at(300.0, 0.0), stop, at(0.0, 300.0), home];
    let last = snap(&shape, home, None, Some(0.0), &[600.0]).along_m;
    let check = |p, heading, expected| {
        near(snap(&shape, p, Some(last), heading, &[600.0]).along_m, expected);
    };
    check(at(0.0, 40.0), Some(0.0), 0.0);
    check(at(0.0, 45.0), Some(180.0), 0.0); // correcting the wrong start
    check(at(0.0, 150.0), None, 0.0);
    // No fix at the stop. Far along the next street, or heading home on the last one.
    check(at(150.0, 300.0), None, 750.0);
    check(at(0.0, 150.0), Some(180.0), 1050.0);
}

#[test]
fn a_car_that_drives_away_from_its_stop_is_not_matched_beyond_it_on_the_way_back() {
    let snap = |shape: &[LngLat], p, last_m, heading, stop_m, reached| {
        let route = route(shape.to_vec(), vec![]);
        route.snap(&car(p, last_m, heading), &[Some(stop_m)], reached).unwrap().0
    };
    // a new route: 200 m to the stop and back past where it was asked for
    let turn = road(&[0.0, 200.0, -3000.0]);
    near(snap(&turn, at(-30.0, 0.0), 0.0, WEST, 200.0, 0).along_m, 0.0);
    // further on it is off the route (and gets a new one)
    let off = snap(&turn, at(-80.0, 0.0), 0.0, WEST, 200.0, 0);
    near(off.along_m, 0.0);
    near(off.distance_m, 80.0);
    // … but once the stop is reached the way back is the car's
    near(snap(&turn, at(-80.0, 0.0), 0.0, WEST, 200.0, 1).along_m, 480.0);
    // turned round 150 m short of the stop, the way back being the other carriageway
    let divided = [at(0.0, 0.0), at(400.0, 0.0), at(400.0, 15.0), at(0.0, 15.0)];
    near(snap(&divided, at(240.0, 15.0), 250.0, WEST, 400.0, 0).along_m, 240.0);
    // a stop passed in a gap between two positions, on a road straight on
    near(snap(&road(&[0.0, 1000.0]), at(300.0, 0.0), 100.0, EAST, 200.0, 0).along_m, 300.0);
}

#[test]
fn after_a_gap_of_kilometres_it_is_not_beyond_a_stop_ahead_unless_the_car_drives_back() {
    // 12 km out to the stop and back on the same road, the way back 3 m beside the way out
    let shape = vec![at(0.0, 0.0), at(12_000.0, 0.0), at(12_000.0, 3.0), at(0.0, 3.0)];
    let route = route(shape, vec![]);
    let after = |p, heading, last_m, stops: &[f64], reached| {
        let stops: Vec<_> = stops.iter().copied().map(Some).collect();
        let (snap, sure) =
            route.snap(&Car { accuracy_m: 8.0, ..car(p, last_m, heading) }, &stops, reached).unwrap();
        (snap.along_m, sure)
    };
    #[track_caller]
    fn about((along_m, _): (f64, bool), expected: f64) {
        assert!((along_m - expected).abs() < 5.0, "{along_m} is not {expected}");
    }
    let one = [12_000.0];
    // no position for 3 km; GPS puts the car nearer to the way back
    about(after(at(10_000.0, 4.0), None, 7000.0, &one, 0), 10_000.0);
    about(after(at(10_000.0, 4.0), EAST, 7000.0, &one, 0), 10_000.0);
    // it was at the stop meanwhile
    about(after(at(10_000.0, -1.0), WEST, 7000.0, &one, 0), 14_003.0);
    // on the way back from the stop it goes on there, though the way out is nearer
    about(after(at(6000.0, -1.0), None, 14_003.0, &one, 1), 18_003.0);
    // turned back before the stop, past where the signal was lost: not beyond the stop
    assert!(after(at(4000.0, 4.0), WEST, 7000.0, &one, 0).0 < 12_000.0);
    // the last position was at a stop before that one
    let both = |p, heading| after(p, heading, 7000.0, &[7000.0, 12_000.0], 1);
    about(both(at(10_000.0, -1.0), WEST), 14_003.0);
    // the further the position may be off, the less the nearer road says
    let wide = vec![at(0.0, 0.0), at(12_000.0, 0.0), at(12_000.0, 25.0), at(0.0, 25.0)];
    let wide = super::tests::route(wide, vec![]);
    let vague = Car { accuracy_m: 30.0, ..car(at(10_000.0, 25.0), 7000.0, None) };
    let (snap, sure) = wide.snap(&vague, &[Some(12_000.0)], 0).unwrap();
    near(snap.along_m, 10_000.0);
    assert!(!sure);
    // a guess without a direction along the road (a bend), but not where only one part fits
    assert!(!both(at(10_000.0, 0.0), None).1);
    assert!(!both(at(10_000.0, 0.0), Some(0.0)).1);
    assert!(both(at(12_000.0, 0.0), None).1);
}

#[test]
fn it_does_not_go_back_to_a_street_the_route_used_before_a_stop_it_has_reached() {
    // 3 km east, 500 m north and back west to the stop, then on north
    let shape = [(0.0, 0.0), (3000.0, 0.0), (3000.0, 500.0), (1000.0, 500.0), (1000.0, 4000.0)]
        .map(|(x, y)| at(x, y));
    let route = route(shape.to_vec(), vec![]);
    let stop = route.line.metres[3];
    let snap =
        |p, last_m, heading, reached| route.snap(&car(p, last_m, heading), &[Some(stop)], reached).unwrap().0;
    // a wrong turn after the stop, onto the street of the way there
    let wrong = |reached| snap(at(700.0, 0.0), stop + 200.0, EAST, reached);
    // off the route, for a new one to what is still ahead
    assert!(wrong(1).distance_m > 50.0);
    assert!(wrong(1).along_m > stop - 100.0);
    // (without a stop in between it is a way back like any other)
    near(wrong(0).along_m, 700.0);
    // nor little by little: turned round after it, and back the way it came
    let mut last = snap(at(1000.0, 520.0), stop, Some(0.0), 1);
    for x in (1020..=1200).step_by(20) {
        last = snap(at(f64::from(x), 500.0), last.along_m, EAST, 1);
    }
    near(last.distance_m, 200.0);
    // (at the stop, but on the way on from it: what comes next isn't the stop)
    assert_eq!(last.index, 3);
    // also with the stop where the route ends
    let straight = super::tests::route(road(&[0.0, 1000.0]), vec![]);
    let end = straight.line.length_m();
    near(straight.snap(&car(at(200.0, 0.0), end, None), &[Some(end)], 1).unwrap().0.along_m, end);
}

#[test]
fn a_stop_passed_without_a_position_is_asked_about_once_the_car_drives_back() {
    let bakery = || {
        let legs = vec![maneuver(0, None), maneuver(1, Some(1)), maneuver(1, None), maneuver(2, None)];
        trip(&[0.0, 12_000.0, -10.0], legs, &[0.0, 12_000.0, -10.0])
    };
    let left = |d: &Drive| d.on.progress.unwrap().left_m;
    let precise = |d: &mut Drive, metres: &[f64]| -> Vec<Event> {
        let fix = |&m| Fix { accuracy_m: 8.0, ..fix(at(m, 0.0)) };
        metres.iter().flat_map(|m| d.moved_to(fix(m), false, FULL)).collect()
    };
    let mut d = bakery();
    assert!(!precise(&mut d, &[0.0, 20.0, 40.0, 9000.0]).contains(&Event::Stop(1)));
    // it may still be on the way out
    near(left(&d), 15_010.0);
    assert_eq!(doubt(&d), (0, 0, 0));
    let said = precise(&mut d, &[8980.0, 8960.0]);
    near(left(&d), 8970.0);
    assert!(!said.contains(&Event::Stop(1)));
    assert_eq!(doubt(&d), (0, 1, 0));
    // with few positions the car goes on from the stop it was at
    let mut d = bakery();
    let said = precise(&mut d, &[9800.0, 9820.0, 12_000.0, 11_700.0, 11_680.0]);
    near(left(&d), 11_690.0);
    assert_eq!(said.iter().filter(|&&e| e == Event::Stop(1)).count(), 1);
}

#[test]
fn on_a_long_route_a_position_is_as_far_along_as_its_stops_and_turns() {
    // 200 km to the north-east
    let shape: Vec<_> =
        (0..=100).map(|i| LngLat { lon: 6.0 + i as f64 * 0.014, lat: 50.0 + i as f64 * 0.009 }).collect();
    let metres = Line::new(shape.clone()).metres;
    near(snap(&shape, shape[80], Some(metres[80] - 20.0), None, &[]).along_m, metres[80]);
    near(snap(&shape, shape[90], Some(metres[50]), None, &[]).along_m, metres[90]);
    near(snap(&shape, shape[90], None, None, &[]).along_m, metres[90]);
}

#[test]
fn the_time_left_is_each_stretchs_own() {
    // 10 km of motorway in 5 min, then 2 km of town in 6
    let stretch = |length_m, time_s| Maneuver { begin: 0, length_m, time_s, stop: None, early: false };
    let mut r = route(
        road(&[0.0, 12_000.0]),
        vec![stretch(10_000.0, 300.0), stretch(2_000.0, 360.0), stretch(0.0, 0.0)],
    );
    r.time_s = 660.0;
    assert_eq!(r.time_left_s(Some(1), 5_000.0, 7_000.0), 510.0);
    // never more than the whole of a stretch (before the start)
    assert_eq!(r.time_left_s(Some(1), 11_000.0, 12_000.0), 660.0);
    // by the distance before the first and behind the last
    near(r.time_left_s(Some(0), 0.0, 12_000.0), 660.0);
    near(r.time_left_s(None, 0.0, 1_000.0), 55.0);
}

// ---- stops ----

/// A drive along the road with these stops, to 6850 m.
fn trip(shape: &[f64], legs: Vec<Maneuver>, waypoints: &[f64]) -> Drive {
    let waypoints = waypoints.iter().map(|&m| Some(at(m, 0.0))).collect();
    Drive::new(OnRoute::new(route(road(shape), legs), waypoints, false), false)
}

fn passed(on: &OnRoute, along_m: f64, tolerance_m: f64) -> Vec<usize> {
    behind(&on.stops, along_m, tolerance_m).collect()
}

#[test]
fn a_stop_is_behind_from_forty_metres_before_it() {
    let on = trip(&[0.0, 6850.0], vec![], &[0.0, 1370.0, 5480.0, 6850.0]).on;
    assert_eq!(passed(&on, 100.0, 40.0), []);
    assert_eq!(passed(&on, 1310.0, 40.0), []);
    assert_eq!(passed(&on, 1340.0, 40.0), [1]);
    assert_eq!(passed(&on, 1340.0, 0.0), []);
    assert_eq!(passed(&on, 99_999.0, 40.0), [1, 2]);
    // the start and the destination are no stops
    assert_eq!(passed(&trip(&[0.0, 6850.0], vec![], &[0.0, 6850.0]).on, 99_999.0, 40.0), []);
}

#[test]
fn a_stop_visited_twice_is_passed_once_at_each_visit() {
    // A, B, C and back the same road: B again, A
    let on = trip(&[0.0, 2000.0, 4000.0, 2000.0, 0.0], vec![], &[0.0, 2000.0, 4000.0, 2000.0, 0.0]).on;
    assert_eq!(passed(&on, 2300.0, 40.0), [1]);
    assert_eq!(passed(&on, 4300.0, 40.0), [1, 2]);
    assert_eq!(passed(&on, 6400.0, 40.0), [1, 2, 3]);
    // a few metres apart: placed by the ends of the router's legs
    let legs = (1..=3).map(|n| maneuver(n, Some(n))).collect();
    let on = trip(&[0.0, 100.0, 120.0, 100.0, 90.0], legs, &[0.0, 100.0, 120.0, 100.0, 90.0]).on;
    assert_eq!(passed(&on, 60.5, 40.0), [1]);
    assert_eq!(passed(&on, 100.0, 40.0), [1]);
    assert_eq!(passed(&on, 140.0, 40.0), [1, 2, 3]);
}

fn fix(at: LngLat) -> Fix {
    Fix { at, accuracy_m: 5.0, speed_mps: Some(10.0), bearing: None }
}

/// The stops reached with the car at `p`, having come to `along_m` on the route.
fn reached(waypoints: &[f64], along_m: f64, p: LngLat, follows: bool, from_here: bool) -> usize {
    let mut on = trip(&[0.0, 6850.0], vec![], waypoints).on;
    let mut progress = on.progress(&fix(at(along_m, 0.0))).unwrap();
    if !follows && along_m == 0.0 {
        progress.snap.distance_m = 60.0;
    }
    on.stops_reached(&fix(p), &progress, follows, from_here)
}

#[test]
fn stops_are_reached_in_order_on_the_route_or_close_to_them() {
    let trip = [0.0, 1370.0, 1712.0, 6850.0];
    let on_route = |m| reached(&trip, m, at(m, 0.0), true, false);
    assert_eq!((on_route(1300.0), on_route(1340.0), on_route(1700.0)), (0, 1, 2));
    // in a car park 30 m beside the first, off the route; level with the second, but 300 m away
    assert_eq!(reached(&trip, 0.0, at(1370.0, 30.0), false, false), 1);
    assert_eq!(reached(&trip, 0.0, at(1712.0, 300.0), false, false), 0);
    // close to the second with the first not reached
    assert_eq!(reached(&[0.0, 5480.0, 1370.0, 6850.0], 0.0, at(1370.0, 0.0), false, false), 0);
    // on a stretch of the route 500 m before it that passes close by (the other carriageway), also
    // while a new route is asked for; from 100 m before it counts
    for follows in [true, false] {
        assert_eq!(reached(&trip, 870.0, at(1370.0, 30.0), follows, false), 0);
        assert_eq!(reached(&trip, 1270.0, at(1370.0, 30.0), follows, false), 1);
    }
    // a shop 35 m from the start is not reached before the car moves; on a route from where the car
    // was the full radius holds
    assert_eq!(reached(&[0.0, 35.0, 6850.0], 0.0, at(0.0, 0.0), true, false), 0);
    assert_eq!(reached(&[1320.0, 1370.0, 6850.0], 0.0, at(1400.0, 0.0), false, true), 1);
    assert_eq!(reached(&[1320.0, 1370.0, 6850.0], 0.0, at(1400.0, 0.0), false, false), 0);
    // two 20 m apart: one after the other
    assert_eq!(reached(&[0.0, 100.0, 120.0, 6850.0], 0.0, at(100.0, 0.0), false, false), 1);
}

// ---- a drive ----

const FULL: Speech = Speech { voice: Voice::Full, speaking: false, now_ms: 0.0 };

/// Turns at 2 and 3 km of a 5 km road.
fn drive() -> Drive {
    let turns = [0, 1, 2, 3].map(|i| maneuver(i, None)).into();
    trip(&[0.0, 2000.0, 3000.0, 5000.0], turns, &[0.0, 5000.0])
}

/// The events of each position.
fn go(d: &mut Drive, metres: impl IntoIterator<Item = f64>, north_m: f64) -> Vec<Event> {
    metres.into_iter().flat_map(|m| d.moved_to(fix(at(m, north_m)), false, FULL)).collect()
}

fn every(step: usize, from: usize, to: usize) -> impl Iterator<Item = f64> {
    (from..=to).step_by(step).map(|m| m as f64)
}

/// Without the metres.
fn kinds(events: &[Event]) -> Vec<Event> {
    let none = |event: &Event| match *event {
        Event::Early(n, _) => Event::Early(n, 0.0),
        Event::Turn(n, _) => Event::Turn(n, 0.0),
        Event::Report(n, _) => Event::Report(n, 0.0),
        Event::RoadClosed(n, _) => Event::RoadClosed(n, 0.0),
        other => other,
    };
    events.iter().map(none).collect()
}

#[test]
fn each_turn_is_said_ahead_of_it_and_at_it_once_and_the_arrival() {
    let mut d = drive();
    let said = go(&mut d, every(10, 0, 5000), 0.0);
    let turns = [1, 2, 3].iter().flat_map(|&n| [Event::Early(n, 0.0), Event::Turn(n, 0.0)]);
    assert_eq!(kinds(&said), turns.chain([Event::Arrived]).collect::<Vec<_>>());
    let Event::Early(_, metres) = said[0] else { panic!() };
    near(metres, 390.0);
    // after it nothing more, also back on the way
    assert_eq!(go(&mut d, [5000.0, 4000.0, 3950.0], 100.0), []);
}

#[test]
fn a_turn_waits_for_a_voice_and_is_not_said_from_a_vague_position() {
    let mut d = drive();
    let silent = Speech { voice: Voice::Silent, ..FULL };
    assert_eq!(d.moved_to(fix(at(1950.0, 0.0)), false, silent), []);
    assert_eq!(kinds(&d.due(FULL)), [Event::Turn(1, 0.0)]);
    assert_eq!(d.due(FULL), []);
    let vague = Fix { accuracy_m: 60.0, ..fix(at(2950.0, 0.0)) };
    assert_eq!(d.moved_to(vague, false, FULL), []);
    assert_eq!(kinds(&go(&mut d, [2950.0], 0.0)), [Event::Turn(2, 0.0)]);
}

#[test]
fn three_positions_off_the_route_ask_for_a_new_one_once() {
    let mut d = drive();
    go(&mut d, [500.0, 510.0], 0.0);
    assert_eq!(go(&mut d, [520.0, 530.0], 80.0), []);
    // one back on it starts the count again, and vague ones don't count
    assert_eq!(go(&mut d, [540.0], 0.0), []);
    assert_eq!(go(&mut d, [550.0, 560.0], 80.0), []);
    let vague = Fix { accuracy_m: 60.0, ..fix(at(570.0, 80.0)) };
    assert_eq!(d.moved_to(vague, false, FULL), []);
    assert_eq!(go(&mut d, [580.0, 590.0, 600.0], 80.0), [Event::Lost(Lost::OffRoute)]);
    // the answer begins on the road beside the car: from this spot it isn't asked again
    assert_eq!(go(&mut d, [600.0; 9], 80.0), []);
    assert_eq!(go(&mut d, [660.0, 670.0, 680.0], 80.0), [Event::Lost(Lost::OffRoute)]);
}

#[test]
fn a_track_prompts_once_per_detour_and_repeats_the_missed_turn_on_return() {
    let mut d = drive();
    d.on.track = true;
    let turn = [Event::Turn(1, 0.0)];
    assert_eq!(kinds(&go(&mut d, [1950.0], 0.0)), turn);
    assert_eq!(go(&mut d, [1950.0; 2], 80.0), []);
    assert_eq!(go(&mut d, [1950.0], 80.0), [Event::RejoinTrack]);
    let vague = Fix { accuracy_m: 80.0, ..fix(at(1950.0, 0.0)) };
    assert_eq!(d.moved_to(vague, false, FULL), []);
    assert_eq!(go(&mut d, [1950.0; 4], 80.0), []);
    assert_eq!(kinds(&go(&mut d, [1950.0], 0.0)), turn);
    assert_eq!(go(&mut d, [1950.0; 3], 80.0), [Event::RejoinTrack]);
}

#[test]
fn a_trip_planned_from_elsewhere_begins_with_a_route_to_it() {
    assert_eq!(go(&mut drive(), [0.0, 5.0, 10.0], 300.0), [Event::Lost(Lost::ToTrip)]);
    // planned from here: the car stands beside the road it begins on
    let mut d = drive();
    (d.asked_from, d.been_on_route) = (Some(at(0.0, 30.0)), true);
    assert_eq!(go(&mut d, [0.0; 5], 60.0), []);
    assert_eq!(go(&mut d, [0.0, 5.0, 10.0], 300.0), [Event::Lost(Lost::OffRoute)]);
}

fn heading(m: f64, north_m: f64, bearing: f64) -> Fix {
    Fix { bearing: Some(bearing), ..fix(at(m, north_m)) }
}

#[test]
fn driving_back_along_the_route_asks_for_a_new_one() {
    let mut d = drive();
    let mut back = |bearing: f64, count: usize| -> Vec<Event> {
        (0..count)
            .flat_map(|i| d.moved_to(heading(900.0 - i as f64 * 10.0, 0.0, bearing), false, FULL))
            .collect()
    };
    assert_eq!(back(90.0, 2), []);
    assert_eq!(back(270.0, 4), []);
    // a bend starts the count again
    assert_eq!(back(200.0, 1), []);
    assert_eq!(back(270.0, 5), [Event::Lost(Lost::WrongWay)]);
}

#[test]
fn the_last_metres_to_a_stop_counted_early_are_not_the_wrong_way() {
    // out to the stop and back; a position ahead of the car has it at the stop already
    let to_stop = |last: f64, then: &[(f64, f64)]| -> Vec<Event> {
        let mut d = trip(&[0.0, 1000.0, last], vec![], &[0.0, 1000.0, last]);
        assert!(go(&mut d, every(10, 800, 1000), 0.0).contains(&Event::Stop(1)));
        then.iter().flat_map(|&(m, bearing)| d.moved_to(heading(m, 0.0, bearing), false, FULL)).collect()
    };
    let wrong = Event::Lost(Lost::WrongWay);
    let last_metres: Vec<_> = every(5, 940, 990).map(|m| (m, 90.0)).collect();
    assert!(!to_stop(-3000.0, &last_metres).contains(&wrong));
    // on the way back from it, turned round further on
    let turned: Vec<_> = every(10, 800, 890).map(|m| (m, 90.0)).collect();
    let back: Vec<_> = every(20, 800, 980).map(|m| (1780.0 - m, 270.0)).chain(turned).collect();
    assert!(to_stop(-3000.0, &back).contains(&wrong));
    // … and also when that is on the last metres to the stop: it has been there
    let back = every(10, 850, 1000).map(|m| (1850.0 - m, 270.0));
    let onwards = [865.0, 875.0, 885.0, 895.0, 905.0].map(|m| (m, 90.0));
    assert!(to_stop(-3000.0, &back.chain(onwards).collect::<Vec<_>>()).contains(&wrong));
    // a road straight on past the stop, and turned round on it
    let round = [1040.0, 1080.0, 1120.0].map(|m| (m, 90.0));
    let round = round.into_iter().chain([1110.0, 1095.0, 1080.0, 1065.0, 1050.0].map(|m| (m, 270.0)));
    assert!(to_stop(5000.0, &round.collect::<Vec<_>>()).contains(&wrong));
}

#[test]
fn back_on_the_route_calls_a_new_one_off() {
    let back = |fixes: &[Fix]| -> Vec<Event> {
        let mut d = drive();
        go(&mut d, [500.0], 0.0);
        fixes.iter().flat_map(|&f| d.moved_to(f, true, FULL)).collect()
    };
    let along: Vec<Fix> = every(10, 600, 640).map(|m| fix(at(m, 2.0))).collect();
    assert_eq!(back(&along), [Event::Back]);
    assert_eq!(back(&along[..4]), []);
    // standing where the detour crosses it; with a direction along it, it counts
    assert_eq!(back(&[fix(at(600.0, 0.0)); 9]), []);
    assert_eq!(back(&[heading(600.0, 0.0, 80.0); 5]), [Event::Back]);
    assert_eq!(back(&[heading(600.0, 0.0, 180.0); 9]), []);
    // a road that crosses it at a shallow angle
    let across: Vec<Fix> = (0..9).map(|i| fix(at(600.0 + i as f64 * 10.0, i as f64 * 4.0 - 16.0))).collect();
    assert_eq!(back(&across), []);
}

#[test]
fn back_on_the_route_only_with_the_same_stops_behind() {
    for (stop, reached) in [(1000.0, 0), (3000.0, 1)] {
        let mut d = trip(&[0.0, 5000.0], vec![], &[0.0, stop, 5000.0]);
        // beyond a stop that was not reached; before one reached on the detour
        d.on.reached = reached;
        let fixes = every(10, 2000, 2100).map(|m| fix(at(m, 0.0)));
        assert_eq!(fixes.flat_map(|f| d.moved_to(f, true, FULL)).collect::<Vec<_>>(), []);
        d.on.reached = 1 - reached;
        let fixes = every(10, 2110, 2150).map(|m| fix(at(m, 0.0)));
        assert_eq!(fixes.flat_map(|f| d.moved_to(f, true, FULL)).collect::<Vec<_>>(), [Event::Back]);
    }
}

#[test]
fn arrival_needs_a_good_position_at_the_end_of_the_route_being_driven() {
    let end = at(5000.0, 0.0);
    let arrives = |f: Fix, asking| drive().moved_to(f, asking, FULL).contains(&Event::Arrived);
    assert!(arrives(fix(end), false));
    assert!(!arrives(fix(end), true));
    assert!(arrives(Fix { accuracy_m: 90.0, ..fix(end) }, false));
    assert!(!arrives(Fix { accuracy_m: 110.0, ..fix(end) }, false));
    // 300 m past it is "0 m to go" on the route
    assert!(!arrives(fix(at(5300.0, 0.0)), false));
    assert!(!arrives(fix(at(4900.0, 0.0)), false));
    // a last stop just before it is heard with the position that arrives
    let mut d = trip(&[0.0, 5000.0], vec![], &[0.0, 4990.0, 5000.0]);
    assert_eq!(go(&mut d, [5000.0], 0.0), [Event::Stop(1), Event::Arrived]);
}

// ---- traffic ----

fn write_line(w: &mut Writer, line: &[LngLat]) {
    w.count(line.len());
    for p in line {
        w.f64(p.lon);
        w.f64(p.lat);
    }
}

fn report(index: usize, points: Vec<LngLat>, flags: u8, closed_roads: &[Vec<LngLat>]) -> Vec<u8> {
    let mut w = Writer::default();
    let id = index.to_string();
    w.count(id.len());
    w.0.extend(id.as_bytes());
    w.u8(flags);
    w.f64(f64::NAN);
    write_line(&mut w, &points);
    w.count(closed_roads.len());
    for road in closed_roads {
        write_line(&mut w, road);
    }
    w.0
}

const BLOCKING: u8 = 1;
const POINT: u8 = 4;

/// Reports: points along the road (east, north), flags.
fn on(line: &Line, all: &[(&[(f64, f64)], u8)]) -> Vec<Report> {
    let mut w = Writer::default();
    w.count(all.len());
    for (i, (points, flags)) in all.iter().enumerate() {
        w.0.extend(report(i, points.iter().map(|&(e, n)| at(e, n)).collect(), *flags, &[]));
    }
    reports::read(&mut Reader(&w.0), line).unwrap()
}

fn ahead(all: &[(&[(f64, f64)], u8)], along_m: f64) -> Vec<(usize, f64)> {
    let reports = on(&Line::new(road(&[0.0, 50_000.0])), all);
    reports::ahead(&reports, along_m).iter().map(|a| (reports[a.report].index, a.ahead_m.round())).collect()
}

#[test]
fn reports_ahead_come_nearest_first_and_go_when_they_are_behind() {
    let far: &[_] = &[(10_500.0, 0.0), (11_200.0, 0.0)];
    let close: &[_] = &[(5600.0, 0.0), (6300.0, 0.0)];
    let too_far: &[_] = &[(40_000.0, 0.0), (41_000.0, 0.0)];
    let elsewhere: &[_] = &[(5600.0, 90.0), (6300.0, 90.0)];
    let all = [(far, 0), (close, 0), (too_far, 0), (elsewhere, 0)];
    let list = ahead(&all, 3500.0);
    assert_eq!(list.iter().map(|a| a.0).collect::<Vec<_>>(), [1, 0]);
    near(list[0].1, 2100.0);
    // in it: 0 m
    assert_eq!(ahead(&all, 6000.0)[0], (1, 0.0));
    assert_eq!(ahead(&all[..2], 6310.0).len(), 1);
    // it starts at its first point within 40 m, and an end off the route is none
    let partial: &[_] = &[(2800.0, 41.0), (3500.0, 39.0), (4200.0, 41.0)];
    near(ahead(&[(partial, 0)], 0.0)[0].1, 3500.0);
    assert_eq!(ahead(&[(partial, 0)], 3800.0), []);
}

#[test]
fn the_closed_road_is_told_from_an_open_one_beside_it_by_its_shape() {
    let line = |points: &[(f64, f64)]| points.iter().map(|&(e, n)| at(e, n)).collect::<Vec<_>>();
    // a lane 15 m beside the route, joined to it at both ends
    let lane = [(700.0, 0.0), (840.0, 15.0), (4760.0, 15.0), (4900.0, 0.0)];
    let along = |route: &[(f64, f64)], drawn: &[(f64, f64)], roads: &[&[(f64, f64)]]| {
        let route = Line::new(line(route));
        let roads: Vec<_> = roads.iter().map(|road| line(road)).collect();
        let request = [&1_i32.to_le_bytes()[..], &report(0, line(drawn), BLOCKING, &roads)].concat();
        reports::read(&mut Reader(&request), &route).unwrap().iter().any(|r| r.is_along(&route))
    };
    let straight = [(0.0, 0.0), (7000.0, 0.0)];
    let closed = |roads: &[&[(f64, f64)]]| along(&straight, &lane, roads);
    let back = |road: &[(f64, f64)]| road.iter().rev().copied().collect::<Vec<_>>();
    // without the closed road's shape both look alike
    assert!(closed(&[]));
    assert!(!closed(&[&lane]));
    assert!(!closed(&[&lane, &back(&lane)]));
    // the publisher's line may be off: the route's own road is closed
    let driven = [(700.0, 0.0), (4900.0, 0.0)];
    assert!(closed(&[&driven]) && closed(&[&lane, &driven]));
    // only the other way
    assert!(!closed(&[&back(&driven)]));
    // the route joins the closed road for its last 140 m
    assert!(closed(&[&[(700.0, 1100.0), (4620.0, 0.0), (4760.0, 0.0)]]));
    // a closed exit leaves the route's road slowly (3 m after 40 m); a short one is all closed
    assert!(!closed(&[&[(1400.0, 0.0), (2100.0, 52.0)]]));
    assert!(closed(&[&[(1400.0, 0.0), (1421.0, 0.0)]]));
    // a closed side street drawn 10 m into the route's road
    assert!(!closed(&[&[(3500.0, 220.0), (3500.0, 0.0), (3510.0, 0.0)]]));
    // there and back on one road, closed for one of the two or both
    let part = [(2100.0, 1100.0), (4900.0, 1450.0)];
    let there_and_back = [(0.0, 0.0), part[0], part[1], part[0], (0.0, 0.0)];
    for roads in [&[&part[..]][..], &[&back(&part)[..]], &[&part[..], &back(&part)[..]]] {
        assert!(along(&there_and_back, &part, roads));
    }
}

#[test]
fn a_report_is_where_the_closed_road_is_however_its_line_is_drawn() {
    let line = |points: &[(f64, f64)]| points.iter().map(|&(e, n)| at(e, n)).collect::<Vec<_>>();
    let placed = |route: &[(f64, f64)], roads: &[&[(f64, f64)]]| {
        let roads: Vec<_> = roads.iter().map(|road| line(road)).collect();
        // 110 m beside the road, and against the drive
        let drawn = line(&[(6300.0, 110.0), (5600.0, 110.0)]);
        let request = [&1_i32.to_le_bytes()[..], &report(0, drawn, BLOCKING, &roads)].concat();
        reports::read(&mut Reader(&request), &Line::new(line(route))).unwrap()
    };
    let ahead_m = |reports: &[Report], along_m| -> Vec<f64> {
        reports::ahead(reports, along_m).iter().map(|a| a.ahead_m).collect()
    };
    // (the test's metres are 0.3 per kilometre off the route's)
    let near = |actual: f64, expected: f64| assert!((actual - expected).abs() < 5.0, "{actual}");
    let (there, back) = ([(5600.0, 0.0), (6300.0, 0.0)], [(6300.0, 0.0), (5600.0, 0.0)]);
    let both = placed(&[(0.0, 0.0), (14_000.0, 0.0)], &[&back, &there]);
    assert_eq!(both.len(), 1);
    near(ahead_m(&both, 3500.0)[0], 2100.0);
    // in it, and past it
    assert_eq!(ahead_m(&both, 5950.0), [0.0]);
    assert!(ahead_m(&both, 6700.0).is_empty());
    // there and back on one road: only the way back is closed, or both
    let round = [(0.0, 0.0), (8400.0, 0.0), (0.0, 0.0)];
    let way_back = placed(&round, &[&back]);
    assert_eq!(way_back.len(), 1);
    near(ahead_m(&way_back, 0.0)[0], 10_500.0);
    let twice = ahead_m(&placed(&round, &[&back, &there]), 0.0);
    near(twice[0], 5600.0);
    near(twice[1], 10_500.0);
    // pieces of one closure are one
    let pieces = [[(5600.0, 0.0), (5900.0, 0.0)], [(5930.0, 0.0), (6300.0, 0.0)]];
    let joined = placed(&[(0.0, 0.0), (14_000.0, 0.0)], &[&pieces[0], &pieces[1]]);
    assert_eq!(joined.len(), 1);
    assert_eq!(ahead_m(&joined, 6200.0), [0.0]);
}

#[test]
fn a_closure_that_begins_where_the_route_turns_into_its_road_is_on_it() {
    let route = Line::new([(0.0, 0.0), (0.0, 1000.0), (900.0, 1000.0)].map(|(e, n)| at(e, n)).to_vec());
    let along = |drawn: &[(f64, f64)]| on(&route, &[(drawn, BLOCKING)])[0].is_along(&route);
    assert!(along(&[(0.0, 1000.0), (700.0, 1000.0)]));
    assert!(!along(&[(700.0, 1000.0), (0.0, 1000.0)]));
    // too short to tell: 50 m into the street on the other side
    assert!(!along(&[(0.0, 1000.0), (-50.0, 1000.0)]));
}

#[test]
fn a_closed_spot_beside_the_road_stays_unsure_where_the_closed_road_is_known() {
    // a ferry that doesn't run, reported 17 m beside its line
    let route = Line::new(road(&[0.0, 5000.0]));
    let ferry = |north_m| {
        let crossing = road(&[2000.0, 3000.0]);
        let request =
            [&1_i32.to_le_bytes()[..], &report(0, vec![at(2500.0, north_m)], BLOCKING | POINT, &[crossing])];
        reports::read(&mut Reader(&request.concat()), &route).unwrap()[0].sure
    };
    assert!(!ferry(17.0));
    assert!(ferry(5.0));
}

#[test]
fn a_report_is_announced_once_when_it_is_near_and_no_turn_is() {
    let mut d = drive();
    let jam: &[_] = &[(1500.0, 0.0), (1800.0, 0.0)];
    let bridge: &[_] = &[(4000.0, 25.0)];
    let line = Line::new(d.on.route.line.shape.clone());
    d.on.reports = on(&line, &[(jam, 0), (bridge, BLOCKING | POINT)]);
    let speaking = Speech { speaking: true, ..FULL };
    let muted = Speech { voice: Voice::Muted, ..FULL };
    assert_eq!(d.moved_to(fix(at(500.0, 0.0)), false, speaking), []);
    assert_eq!(d.moved_to(fix(at(510.0, 0.0)), false, muted), []);
    assert_eq!(kinds(&go(&mut d, every(10, 520, 1000), 0.0)), [Event::Report(0, 0.0)]);
    // an open bridge 25 m beside the road may be another road's: not shown, not announced
    let p = d.on.progress.unwrap();
    assert_eq!(d.shown(&p).map(|(i, _)| i).collect::<Vec<_>>(), [0]);
    // 300 m before a turn it waits; with alerts only it doesn't
    d.announced.clear();
    d.on.reports = on(&line, &[(&[(1950.0, 0.0), (1990.0, 0.0)], 0)]);
    assert_eq!(kinds(&go(&mut d, [1700.0], 0.0)), [Event::Early(1, 0.0)]);
    let alerts = Speech { voice: Voice::AlertsOnly, ..FULL };
    assert_eq!(kinds(&d.due(alerts)), [Event::Report(0, 0.0)]);
}

const CLOSURE: u8 = 8;
const IN_PART: u8 = 16;

/// A closure the traffic service placed on the road.
#[derive(Clone, Copy)]
struct Closed {
    id: &'static str,
    from_m: f64,
    to_m: f64,
    flags: u8,
    ends_ms: f64,
}

fn closed(id: &'static str, from_m: f64, to_m: f64) -> Closed {
    Closed { id, from_m, to_m, flags: BLOCKING | CLOSURE, ends_ms: f64::NAN }
}

fn placed(all: &[Closed]) -> Vec<Report> {
    let mut w = Writer::default();
    w.count(all.len());
    for c in all {
        let on_road = [at(c.from_m, 0.0), at(c.to_m, 0.0)];
        w.text(c.id);
        w.u8(c.flags);
        w.f64(c.ends_ms);
        write_line(&mut w, &on_road);
        // (a jam names no closed road)
        w.count((c.flags & CLOSURE != 0) as usize);
        if c.flags & CLOSURE != 0 {
            write_line(&mut w, &on_road);
        }
    }
    reports::read(&mut Reader(&w.0), &Line::new(long_road())).unwrap()
}

#[test]
fn only_a_whole_closed_carriageway_is_called_a_closed_road() {
    let called = |flags| placed(&[Closed { flags, ..closed("a", 4200.0, 4900.0) }])[0].closes_road();
    assert!(called(BLOCKING | CLOSURE));
    assert!(!called(BLOCKING | CLOSURE | IN_PART));
    // avoided where possible, or lanes only: the router doesn't close the road
    assert!(!called(CLOSURE));
    // an open bridge, or a line nobody could place: maybe the road beside ours
    let line = Line::new(long_road());
    assert!(!on(&line, &[(&[(4200.0, 0.0), (4900.0, 0.0)], BLOCKING | CLOSURE)])[0].closes_road());
}

#[test]
fn a_closure_is_news_once_however_many_records_it_has() {
    const NOW: f64 = 1_000.0;
    // the ids said one after the other, standing at a point of the road
    let said = |all: &[Closed], along_m: f64, announced: &mut Vec<String>| {
        let reports = placed(all);
        let next = || reports::announce(&reports, along_m, NOW, announced).map(|(r, _)| r.id.clone());
        std::iter::from_fn(next).collect::<Vec<_>>()
    };
    let first = |all: &[Closed]| said(all, 3500.0, &mut Vec::new());
    let (a, b) = (closed("a", 4200.0, 4900.0), closed("b", 4270.0, 4830.0));
    let mut announced = Vec::new();
    assert_eq!(said(&[a, b], 3500.0, &mut announced), ["a"]);
    // a later answer has only the other record
    assert!(said(&[b], 3570.0, &mut announced).is_empty());
    // the second record comes with a later answer, and begins 70 m before the first
    let before = closed("b", 4130.0, 4830.0);
    assert!(said(&[a, before], 3500.0, &mut vec!["a".into()]).is_empty());
    // the same for two records of a slip road, but the closed road after it is still said
    let ramp = |c: Closed| Closed { flags: c.flags | IN_PART, ..c };
    assert_eq!(first(&[ramp(a), ramp(b)]), ["a"]);
    assert_eq!(first(&[ramp(a), b]), ["a", "b"]);
    // a jam before a closure is news of its own
    let jam = Closed { flags: 0, ..closed("jam", 3850.0, 4200.0) };
    assert_eq!(first(&[jam, a]), ["jam", "a"]);

    // the next closure is said once the first is passed
    let (near, next) = (closed("near", 4200.0, 4550.0), closed("next", 4900.0, 5250.0));
    let mut announced = Vec::new();
    assert_eq!(said(&[near, next], 3500.0, &mut announced), ["near"]);
    assert!(said(&[near, next], 4340.0, &mut announced).is_empty());
    assert_eq!(said(&[near, next], 4620.0, &mut announced), ["next"]);

    // one whose time is over is not said, and holds nothing back
    let until = |c: Closed, ends_ms| Closed { ends_ms, ..c };
    assert!(first(&[until(a, NOW)]).is_empty());
    assert_eq!(first(&[until(a, NOW + 1.0)]), ["a"]);
    assert_eq!(said(&[until(near, NOW), next], 3500.0, &mut vec!["near".into()]), ["next"]);
}

#[test]
fn a_closed_road_is_told_from_another_closure_when_announced_and_when_gone_round() {
    let fresh = Line::new(around().shape[43..].to_vec());
    let a = closed("a", 7000.0, 7140.0);
    for (flags, event, verdict) in [
        (a.flags, Event::RoadClosed(0, 0.0), Verdict::RoundClosedRoad),
        (a.flags | IN_PART, Event::Report(0, 0.0), Verdict::RoundClosure),
    ] {
        let shape = long_road();
        let ends = vec![shape.first().copied(), shape.last().copied()];
        let mut d = Drive::new(OnRoute::new(route(shape, vec![]), ends, false), false);
        d.on.reports = placed(&[Closed { flags, ..a }]);
        go(&mut d, [3010.0], 0.0);
        assert_eq!(d.ask_for_other(false), 2);
        assert_eq!(d.judge(&fresh, None, 0.0, true, true), verdict);
        // (with alerts only: this route has no turns, which full guidance takes for one right here)
        let alerts = Speech { voice: Voice::AlertsOnly, ..FULL };
        assert_eq!(kinds(&d.moved_to(fix(at(5500.0, 0.0)), false, alerts)), [event]);
    }
}

#[test]
fn a_report_does_not_wait_for_an_early_word_that_there_is_none_of() {
    for (early, said) in [(true, Event::Early(1, 0.0)), (false, Event::Report(0, 0.0))] {
        let mut d = drive();
        d.on.route.maneuvers[1].early = early;
        let line = Line::new(d.on.route.line.shape.clone());
        d.on.reports = on(&line, &[(&[(1690.0, 0.0), (1800.0, 0.0)], 0)]);
        // at 20 m/s, 420 m before the turn and 110 m before the jam
        let fast = Fix { speed_mps: Some(20.0), ..fix(at(1580.0, 0.0)) };
        assert_eq!(kinds(&d.moved_to(fast, false, FULL)), [said]);
    }
}

/// 14 km, a point every 70 m.
fn long_road() -> Vec<LngLat> {
    (0..=200).map(|i| at(i as f64 * 70.0, 0.0)).collect()
}

/// The long road with a way 110 m beside it from point 99 to 104.
fn around() -> Line {
    let road = long_road();
    Line::new([&road[..99], &[at(6930.0, 110.0), at(7210.0, 110.0)], &road[104..]].concat())
}

#[test]
fn a_way_round_a_closure_is_told_from_one_through_it() {
    let (road, around) = (Line::new(long_road()), around());
    let closure: &[_] = &[(7000.0, 0.0), (7140.0, 0.0)];
    let opposite: &[_] = &[(7140.0, 0.0), (7000.0, 0.0)];
    let avoids = |all: &[(&[(f64, f64)], u8)], fresh: &Line, unsure_ok| {
        avoids(&on(&road, all), fresh, &road, unsure_ok)
    };
    assert!(avoids(&[(closure, BLOCKING)], &around, true));
    assert!(!avoids(&[(closure, BLOCKING)], &road, true));
    // the other carriageway's
    assert!(avoids(&[(opposite, BLOCKING)], &road, true));
    // an open bridge 15 m from our road, our other carriageway's or another road's: the router tells
    let bridge: &[_] = &[(7070.0, 15.0)];
    assert!(avoids(&[(bridge, BLOCKING | POINT)], &around, true));
    assert!(!avoids(&[(bridge, BLOCKING | POINT)], &road, true));
    // not when the driver chose this road over the fastest
    assert!(!avoids(&[(bridge, BLOCKING | POINT)], &around, false));
    // one beside the road doesn't stop the way round a real closure
    let beside: &[_] = &[(10_500.0, 15.0)];
    assert!(avoids(&[(closure, BLOCKING), (beside, BLOCKING | POINT)], &around, true));
    assert!(!avoids(&[(closure, BLOCKING), (beside, BLOCKING | POINT)], &road, true));
}

#[test]
fn another_way_can_be_followed_while_its_turn_off_is_far_enough_ahead() {
    let shape = long_road();
    let road = Line::new(shape.clone());
    let follow = |fresh: Vec<LngLat>, car: usize, lead_m| {
        can_still_follow(&Line::new(fresh), &road, shape[car], lead_m)
    };
    let turns_off = [&shape[..11], &[at(700.0, 1100.0), at(14_000.0, 1100.0)]].concat();
    assert!(follow(turns_off.clone(), 5, 200.0));
    assert!(follow(turns_off[5..].to_vec(), 5, 200.0));
    assert!(!follow(turns_off.clone(), 5, 400.0));
    assert!(!follow(turns_off.clone(), 9, 100.0));
    assert!(!follow(turns_off, 14, 100.0));
    // a ramp that stays 30 m beside the road, a lane 8 m beside it
    let ramp: Vec<_> = (0..20).map(|i| at(770.0 + i as f64 * 70.0, 30.0)).collect();
    let ramp = [&shape[..11], &ramp].concat();
    assert!(!follow(ramp.clone(), 13, 100.0));
    assert!(follow(ramp, 4, 200.0));
    assert!(!follow((0..=200).map(|i| at(i as f64 * 70.0, 8.0)).collect(), 10, 200.0));
    // one that starts back the way the car came
    let back: Vec<_> = shape[5..11].iter().rev().copied().collect();
    assert!(!follow([&back[..], &[at(350.0, 1100.0)]].concat(), 10, 200.0));
    // the same road to the end, and one that ends within the lead
    assert!(follow(shape.clone(), 100, 300.0));
    assert!(follow(shape[..12].to_vec(), 10, 300.0));
    // a fork on a long straight piece: the driven road bends away for 800 m and comes back
    let bent = [at(0.0, 0.0), at(700.0, 0.0), at(1100.0, 165.0), at(1500.0, 0.0), at(3500.0, 0.0)];
    let straight = Line::new(super::tests::road(&[0.0, 700.0, 1500.0, 3500.0]));
    let bent = Line::new(bent.to_vec());
    assert!(!can_still_follow(&straight, &bent, at(680.0, 0.0), 625.0));
    assert!(can_still_follow(&straight, &bent, at(0.0, 0.0), 400.0));
}

#[test]
fn a_faster_way_is_another_one_that_saves_enough() {
    let road = Line::new(long_road());
    let detour = Line::new(vec![at(0.0, 0.0), at(0.0, 2200.0), at(14_000.0, 2200.0), at(14_000.0, 0.0)]);
    let saving = |fresh_s, fresh: &Line, gap_s| saving_s(3600.0, &road, fresh_s, fresh, gap_s);
    assert_eq!(saving(3000.0, &detour, 0.0), Some(600.0));
    assert_eq!(saving(3480.0, &detour, 0.0), None);
    // lighter traffic on the same road
    assert_eq!(saving(3000.0, &road, 0.0), None);
    // the driver chose a way that was 8 min slower
    assert_eq!(saving(3000.0, &detour, 480.0), None);
    // at least three minutes
    assert_eq!(saving_s(600.0, &road, 430.0, &detour, 0.0), None);
}

#[test]
fn another_way_is_asked_for_and_judged() {
    let start = |car_m: f64| {
        let shape = long_road();
        let ends = vec![shape.first().copied(), shape.last().copied()];
        let mut d = Drive::new(OnRoute::new(route(shape, vec![]), ends, false), false);
        go(&mut d, [car_m], 0.0);
        d
    };
    let closure: &[_] = &[(7000.0, 0.0), (7140.0, 0.0)];
    let fresh = Line::new(around().shape[43..].to_vec());
    let judge = |d: &mut Drive, times| d.judge(&fresh, times, 0.0, true, true);
    let mut d = start(3010.0);
    // no closure: only for the time, and not close to the end
    assert_eq!(d.ask_for_other(false), 1);
    assert_eq!(judge(&mut d, Some((800.0, 1100.0))), Verdict::Keep);
    assert_eq!(start(10_000.0).ask_for_other(false), 0);
    // the phone's own router knows no jams
    assert_eq!(d.ask_for_other(true), 0);
    let line = Line::new(long_road());
    d.on.reports = on(&line, &[(closure, BLOCKING)]);
    assert_eq!(d.ask_for_other(true), 0);
    assert_eq!(d.ask_for_other(false), 2);
    assert_eq!(judge(&mut d, None), Verdict::RoundClosure);
    // each answer is judged once, and one over a closed road is not taken
    assert_eq!(judge(&mut d, None), Verdict::Keep);
    d.ask_for_other(false);
    assert_eq!(d.judge(&around(), None, 0.0, true, false), Verdict::Keep);
    // too close to its turn-off when it comes
    d.ask_for_other(false);
    go(&mut d, [6700.0], 0.0);
    assert_eq!(judge(&mut d, None), Verdict::AskSoon);
    // a stop reached meanwhile
    let mut d = start(3010.0);
    d.on.reports = on(&line, &[(closure, BLOCKING)]);
    d.ask_for_other(false);
    d.on.reached = 1;
    assert_eq!(judge(&mut d, None), Verdict::AskSoon);
    // or one in doubt: the answer would go back to it
    let mut d = start(3010.0);
    d.on.reports = on(&line, &[(closure, BLOCKING)]);
    d.ask_for_other(false);
    d.on.held = 1;
    assert_eq!(judge(&mut d, None), Verdict::AskSoon);
    d.on.held = 0;
    // in the closure already: there is no way round it
    go(&mut d, [7050.0], 0.0);
    assert_eq!(d.ask_for_other(false), 1);
}

// ---- stops in doubt ----

/// How many stops are reached, behind on the route only, and ahead on it though maybe visited.
fn doubt(d: &Drive) -> (usize, usize, usize) {
    (d.on.reached, d.on.held, d.on.maybe)
}

/// Home, a bakery 12 km down the road, a shop a kilometre before home again.
fn errands() -> Drive {
    trip(&[0.0, 12_000.0, 0.0], vec![], &[0.0, 12_000.0, 1000.0, 0.0])
}

/// … seen 40 m from home, then 9 km out on the way back: it may have turned before the bakery.
fn back_unseen() -> Drive {
    let mut d = errands();
    assert_eq!(go(&mut d, [0.0, 20.0, 40.0, 9000.0, 8980.0, 8960.0], 0.0), []);
    assert_eq!(doubt(&d), (0, 1, 0));
    d
}

#[test]
fn a_stop_the_route_says_is_behind_stays_in_doubt_until_the_answer() {
    let mut d = back_unseen();
    go(&mut d, [8940.0, 8920.0], 0.0);
    assert_eq!(doubt(&d), (0, 1, 0));
    // no way that would lead back to it, and "yes" needs no new route
    assert_eq!(d.ask_for_other(false), 0);
    assert!(!d.answered(true, false));
    assert_eq!(doubt(&d), (1, 0, 0));
    assert_eq!(d.ask_for_other(false), 1);
    // nothing more to answer
    assert!(!d.answered(true, false));
    assert_eq!(doubt(&d), (1, 0, 0));
    // "no": a new route to it, asked from here once
    let mut d = back_unseen();
    assert!(d.answered(false, false));
    assert_eq!((doubt(&d), d.asked_from), ((0, 0, 0), Some(at(8960.0, 0.0))));
    // at the bakery after all, or at the shop already
    for (m, reached) in [(12_000.0, 1), (1000.0, 2)] {
        let mut d = back_unseen();
        go(&mut d, [m], 0.0);
        assert_eq!(doubt(&d), (reached, 0, 0));
    }
}

#[test]
fn the_doubt_goes_on_on_a_new_route_to_the_same_stops() {
    let mut d = back_unseen();
    assert_eq!(go(&mut d, [8900.0, 8880.0, 8860.0], 100.0), [Event::Lost(Lost::OffRoute)]);
    let to = |waypoints: &[f64]| trip(&[8860.0, 12_000.0, 0.0], vec![], waypoints).on;
    d.take(to(&[8860.0, 12_000.0, 1000.0, 0.0]), true);
    assert_eq!(doubt(&d), (0, 0, 1));
    // it goes there already; or it has to be another one
    assert!(!d.answered(false, false));
    d.on.maybe = 1;
    assert!(d.answered(true, false));
    assert_eq!(doubt(&d), (1, 0, 0));
    // of two in doubt the first one still is when another stop comes between them
    let mut d = back_unseen();
    (d.on.held, d.on.maybe) = (0, 2);
    d.take(to(&[8860.0, 12_000.0, 5000.0, 1000.0, 0.0]), true);
    assert_eq!(doubt(&d), (0, 0, 1));
    // a route without that stop, or with another one before it
    for waypoints in [&[8860.0, 1000.0, 0.0][..], &[8860.0, 9500.0, 12_000.0, 1000.0, 0.0]] {
        let mut d = back_unseen();
        d.take(to(waypoints), true);
        assert_eq!(doubt(&d), (0, 0, 0));
    }
}

#[test]
fn while_a_new_route_is_asked_for_only_yes_asks_again() {
    let mut d = back_unseen();
    assert!(d.answered(true, true));
    assert_eq!(doubt(&d), (1, 0, 0));
    let mut d = back_unseen();
    assert!(!d.answered(false, true));
    assert_eq!(doubt(&d), (0, 0, 0));
}

#[test]
fn a_new_route_after_a_long_gap_asks_about_the_stops_there_was_time_for() {
    for (minutes, maybe) in [(2.0, 0), (6.0, 1), (12.0, 2)] {
        let mut d = errands();
        go(&mut d, [0.0, 20.0, 1500.0, 3000.0, 5000.0], 0.0);
        let later = Speech { now_ms: minutes * 60_000.0, ..FULL };
        let said: Vec<Event> = [3000.0, 2980.0, 2960.0]
            .iter()
            .flat_map(|&m| d.moved_to(fix(at(m, 200.0)), false, later))
            .collect();
        assert_eq!(said, [Event::Lost(Lost::OffRoute)]);
        assert_eq!(doubt(&d), (0, 0, maybe), "{minutes}");
    }
}

#[test]
fn a_stop_the_car_is_really_at_counts_also_with_a_later_one_in_doubt() {
    let mut d = trip(&[0.0, 12_000.0, 0.0], vec![], &[0.0, 9000.0, 12_000.0, 0.0]);
    let to = Snap { index: 1, point: at(9000.0, 0.0), distance_m: 0.0, along_m: 15_000.0 };
    d.on.count_stops(2, 1, Some(40.0), &to);
    assert_eq!(doubt(&d), (1, 1, 0));
}

#[test]
fn a_gap_that_was_answered_for_is_not_asked_about_again() {
    let after = Speech { now_ms: 720_000.0, ..FULL };
    let mut d = errands();
    go(&mut d, [0.0, 20.0, 40.0], 0.0);
    for m in [9000.0, 8980.0, 8960.0] {
        d.moved_to(fix(at(m, 0.0)), false, after);
    }
    assert_eq!(doubt(&d), (0, 1, 0));
    assert!(d.answered(false, false));
    d.take(trip(&[8960.0, 12_000.0, 0.0], vec![], &[8960.0, 12_000.0, 1000.0, 0.0]).on, true);
    let off = [9020.0, 9040.0, 9060.0].map(|m| d.moved_to(fix(at(m, 100.0)), false, after));
    assert_eq!(off.concat(), [Event::Lost(Lost::OffRoute)]);
    assert_eq!(doubt(&d), (0, 0, 0));
}

#[test]
fn at_the_end_nothing_is_asked_any_more() {
    let mut d = trip(&[0.0, 12_000.0, 0.0], vec![], &[0.0, 12_000.0, 0.0]);
    go(&mut d, [0.0, 20.0, 40.0, 9000.0, 8980.0], 0.0);
    let counts = |d: &Drive| {
        let mut w = Writer::default();
        d.answer(&[], &mut w);
        let mut r = Reader(&w.0);
        (r.count().unwrap(), r.count().unwrap(), r.count().unwrap())
    };
    assert_eq!(counts(&d), (0, 1, 0));
    assert!(go(&mut d, [5000.0, 0.0], 0.0).contains(&Event::Arrived));
    assert_eq!(counts(&d), (0, 0, 0));
}
