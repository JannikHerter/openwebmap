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
    assert!(found.iter().all(|t| t.tags.get("addr:street") == Some("Rue Haute")));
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
}
