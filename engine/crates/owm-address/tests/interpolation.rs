//! Houses along a line of `addr:interpolation`.

use owm_address::Evidence;
use owm_address::geo::{Spot, units};
use owm_address::thing::{Id, Shape, Tags, Thing};

fn at(east: f64) -> Spot {
    let zero = Spot { x: 2_219_000_000, y: 1_456_000_000 };
    Spot { x: zero.x + units(zero, east) as u32, y: zero.y }
}

/// The numbers and where they are, in metres, between houses on a line from west to east.
fn along(row: &str, houses: &[(f64, &str, &str)], more: &[(f64, &str, &str)]) -> Vec<(String, f64)> {
    let house = |(n, (east, number, street)): (usize, &(f64, &str, &str))| {
        let tags = [("addr:housenumber", *number), ("addr:street", *street), ("addr:postcode", "4000")];
        let tags = Tags::new(tags.into_iter().filter(|t| !t.1.is_empty()));
        Thing { id: Id::Node(n as i64), tags, shape: Shape::Point(at(*east)) }
    };
    let things: Vec<Thing> = houses.iter().chain(more).enumerate().map(house).collect();
    let corners = houses.iter().map(|h| at(h.0)).collect();
    let line = Thing {
        id: Id::Way(1),
        tags: Tags::new(row.split(", ").filter_map(|t| t.split_once('='))),
        shape: Shape::Lines(vec![corners]),
    };
    let found = Evidence::new(&things, &[]).houses_along(&line);
    let metres = |t: &Thing| {
        let Shape::Point(p) = t.shape else { panic!("not a point") };
        (f64::from(p.x - at(0.0).x) / units(p, 1.0)).round()
    };
    assert!(found.iter().all(|t| t.id == line.id && t.tags.get("addr:postcode") == Some("4000")));
    assert!(found.iter().all(|t| t.tags.get("addr:street").is_some_and(|s| s.starts_with("Rue Haute"))));
    found.iter().map(|t| (t.tags.get("addr:housenumber").unwrap().to_string(), metres(t))).collect()
}

#[test]
fn the_houses_between_two_ends() {
    const S: &str = "Rue Haute";
    let numbers = |row: &str, houses: &[(f64, &str, &str)]| -> Vec<String> {
        along(row, houses, &[]).into_iter().map(|h| h.0).collect()
    };
    let two = |row: &str, a: &str, b: &str| numbers(row, &[(0.0, a, S), (100.0, b, S)]).join(" ");
    assert_eq!(two("addr:interpolation=odd", "1", "7"), "3 5");
    assert_eq!(two("addr:interpolation=even", "8", "2"), "6 4");
    assert_eq!(two("addr:interpolation=all", "1", "4"), "2 3");
    assert_eq!(two("addr:interpolation=4", "1", "13"), "5 9");
    assert_eq!(two("addr:interpolation=alphabetic", "7a", "7d"), "7b 7c");
    assert_eq!(two("addr:interpolation=alphabetic", "25", "25C"), "25A 25B");
    // an end that isn't in the row, two houses with letters, too many for the length, only what could be there
    assert_eq!(two("addr:interpolation=odd", "1", "8"), "");
    assert_eq!(two("addr:interpolation=alphabetic", "7a", "9d"), "");
    assert_eq!(two("addr:interpolation=all", "1", "9999"), "");
    assert_eq!(two("addr:interpolation=odd, addr:inclusion=potential", "1", "7"), "");

    // 5 is on the map elsewhere on the street, or on another one; 6b isn't in the row, 9 is
    let row = "addr:interpolation=odd";
    let ends = [(0.0, "1", S), (90.0, "7", S)];
    assert_eq!(along(row, &ends, &[(200.0, "5", S)]), [("3".to_string(), 30.0)]);
    assert_eq!(along(row, &ends, &[(200.0, "5", "Rue Basse")]).len(), 2);
    let corners = [(0.0, "1", S), (30.0, "6b", S), (60.0, "5", S), (100.0, "9", S)];
    assert_eq!(along(row, &corners, &[]), [("3".to_string(), 30.0), ("7".to_string(), 80.0)]);

    // the street of one end does, of two different ones none
    assert_eq!(numbers(row, &[(0.0, "1", S), (90.0, "5", "")]), ["3"]);
    assert!(numbers(row, &[(0.0, "1", S), (90.0, "5", "Rue Basse")]).is_empty());
    assert_eq!(numbers(row, &[(0.0, "1", "Rue Hautestraße"), (90.0, "5", "Rue Hautestrasse")]), ["3"]);
    // a house without a street, where the number would be and elsewhere
    assert!(along(row, &[(0.0, "1", S), (90.0, "5", S)], &[(50.0, "3", "")]).is_empty());
    assert_eq!(along(row, &[(0.0, "1", S), (90.0, "5", S)], &[(300.0, "3", "")]).len(), 1);
}

fn point(id: i64, east: f64, tags: &[(&str, &str)]) -> Thing {
    Thing { id: Id::Node(id), tags: Tags::new(tags.iter().copied()), shape: Shape::Point(at(east)) }
}

fn line(corners: &[f64]) -> Thing {
    let tags = Tags::new([("addr:interpolation", "odd")]);
    Thing { id: Id::Way(1), tags, shape: Shape::Lines(vec![corners.iter().map(|c| at(*c)).collect()]) }
}

#[test]
fn between_two_places_nobody_knows_where_one_ends() {
    let between = |a: &[(&str, &str)], b: &[(&str, &str)]| {
        let a = [&[("addr:housenumber", "1")], a].concat();
        let b = [&[("addr:housenumber", "5")], b].concat();
        let houses = [point(1, 0.0, &a), point(2, 90.0, &b)];
        Evidence::new(&houses, &[]).houses_along(&line(&[0.0, 90.0]))
    };
    let (street, place, other) = (("addr:street", "Weg"), ("addr:place", "Adorf"), ("addr:place", "Bdorf"));
    assert!(between(&[place], &[other]).is_empty());
    assert!(between(&[street], &[place]).is_empty());
    assert!(between(&[place], &[street]).is_empty());
    assert_eq!(between(&[place], &[place]).len(), 1);
    // one hamlet, spelled in two ways
    let house = between(&[("addr:place", "St. Peter")], &[("addr:place", "St Peter")]);
    assert_eq!((house.len(), house[0].tags.get("addr:place")), (1, Some("St. Peter")));
    // on one street the hamlets may differ
    let house = between(&[street, place], &[street, other]);
    assert_eq!(
        (house.len(), house[0].tags.get("addr:street"), house[0].tags.get("addr:place")),
        (1, Some("Weg"), None)
    );
}

#[test]
fn a_number_on_both_sides_of_a_ring_is_nowhere() {
    let street = ("addr:street", "Weg");
    let houses = [
        point(1, 0.0, &[("addr:housenumber", "1"), street]),
        point(2, 90.0, &[("addr:housenumber", "9"), street]),
    ];
    assert!(Evidence::new(&houses, &[]).houses_along(&line(&[0.0, 90.0, 0.0])).is_empty());
}

#[test]
fn a_number_on_two_streets_is_on_both() {
    let house =
        |id, east, number, street| point(id, east, &[("addr:housenumber", number), ("addr:street", street)]);
    let houses = [
        house(1, 0.0, "1", "Weg"),
        house(2, 90.0, "5", "Weg"),
        house(3, 120.0, "1", "Ring"),
        house(4, 210.0, "5", "Ring"),
    ];
    let found = Evidence::new(&houses, &[]).houses_along(&line(&[0.0, 90.0, 120.0, 210.0]));
    let found: Vec<_> =
        found.iter().map(|t| (t.tags.get("addr:street").unwrap(), t.tags.get("addr:housenumber"))).collect();
    assert_eq!(found, [("Weg", Some("3")), ("Ring", Some("3"))]);
}

#[test]
fn a_long_line_feels_its_ends() {
    let end = |number: &str| point(2, 3000.0, &[("addr:housenumber", number), ("addr:street", "Weg")]);
    let start = point(1, 0.0, &[("addr:housenumber", "1"), ("addr:street", "Weg")]);
    let along = line(&[0.0, 3000.0]);
    let count = |end: &Thing| Evidence::new([&start, end], &[]).houses_along(&along).len();
    let (old, new) = (end("7"), end("9"));
    assert_eq!((count(&old), count(&new)), (2, 3));
    // so the change has to reach the line
    assert!(new.reach().unwrap().meets(along.looks_at().unwrap()));
}

#[test]
fn what_a_line_says_itself_is_about_its_houses() {
    let end = |id, east, number, street| {
        point(id, east, &[("addr:housenumber", number), ("addr:street", street), ("addr:postcode", "4000")])
    };
    let with = |tags: &[(&str, &str)]| {
        let mut line = line(&[0.0, 90.0]);
        line.tags = Tags::new([("addr:interpolation", "odd")].iter().chain(tags).copied());
        line
    };
    let two_streets = [end(1, 0.0, "1", "Ring"), end(2, 90.0, "5", "Weg")];
    let found = |houses: &[Thing], line: &Thing| Evidence::new(houses, &[]).houses_along(line);
    assert!(found(&two_streets, &with(&[])).is_empty());
    let house = &found(&two_streets, &with(&[("addr:street", "Weg"), ("addr:postcode", "4001")]))[0];
    let says = ["addr:housenumber", "addr:street", "addr:postcode"].map(|k| house.tags.get(k).unwrap());
    assert_eq!((says, house.tags.get("addr:interpolation")), (["3", "Weg", "4001"], None));
    // the 3 of that street is on the map
    let more = [&two_streets[..], &[end(3, 200.0, "3", "Weg")]].concat();
    assert!(found(&more, &with(&[("addr:street", "Weg")])).is_empty());
    assert_eq!(found(&more, &with(&[("addr:street", "Ring")])).len(), 1);
}

#[test]
fn a_letter_is_the_same_in_capitals() {
    let end = |id, east, number| point(id, east, &[("addr:housenumber", number), ("addr:street", "Weg")]);
    let houses = [end(1, 0.0, "7a"), end(2, 60.0, "7c"), end(3, 200.0, "7B")];
    let mut line = line(&[0.0, 60.0]);
    line.tags = Tags::new([("addr:interpolation", "alphabetic")]);
    assert_eq!(Evidence::new(&houses[..2], &[]).houses_along(&line).len(), 1);
    assert!(Evidence::new(&houses, &[]).houses_along(&line).is_empty());
    // there and back: on which side is it?
    let houses = [end(1, 0.0, "7a"), end(2, 60.0, "7C"), end(3, 130.0, "7A")];
    line.shape = Shape::Lines(vec![[0.0, 60.0, 130.0].map(at).to_vec()]);
    assert!(Evidence::new(&houses, &[]).houses_along(&line).is_empty());
}

#[test]
fn a_village_stays_a_village() {
    let end = |id, east, number| {
        point(id, east, &[("addr:housenumber", number), ("addr:street", "Weg"), ("addr:village", "Log")])
    };
    let house =
        &Evidence::new(&[end(1, 0.0, "1"), end(2, 90.0, "5")], &[]).houses_along(&line(&[0.0, 90.0]))[0];
    assert_eq!((house.tags.get("addr:village"), house.tags.get("addr:city")), (Some("Log"), None));
}
