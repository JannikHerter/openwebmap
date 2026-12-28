//! Ported from BoundariesTest.java.

use super::*;

fn relation(pairs: &[(&str, &str)]) -> Tags {
    let mut all = vec![("type", "boundary")];
    all.extend(pairs);
    tags(&all)
}

fn country() -> Tags {
    relation(&[("boundary", "administrative"), ("admin_level", "2")])
}

#[test]
fn untagged_way() {
    let features = process_member(&a_line(), &tags(&[]), &[country()]);
    assert_features(12, &features, &[&[("kind", &"country"), ("disputed", &"<null>"), ("sort_rank", &289)]]);
}

#[test]
fn disputed_osm() {
    let disputed = relation(&[("boundary", "disputed"), ("admin_level", "2")]);
    let features = process_member(&a_line(), &tags(&[]), &[disputed]);
    assert_features(12, &features, &[&[("disputed", &true)]]);
}

#[test]
fn disputed_osm_way() {
    for pair in [
        ("disputed", "yes"),
        ("disputed_by", "a"),
        ("claimed_by", "a"),
        ("boundary", "claim"),
        ("boundary", "disputed"),
    ] {
        let features = process_member(&a_line(), &tags(&[pair]), &[country()]);
        assert_features(12, &features, &[&[("disputed", &true), ("sort_rank", &288)]]);
    }
}

// Not in the Java's tests

#[test]
fn shared_way_is_drawn_once_with_the_highest_level() {
    let county = relation(&[("boundary", "administrative"), ("admin_level", "6")]);
    let parish = relation(&[("boundary", "administrative"), ("admin_level", "9")]);
    let features = process_member(&a_line(), &tags(&[]), &[parish.clone(), county, country()]);
    assert_features(12, &features, &[&[("kind", &"country"), ("kind_detail", &2)]]);
    // Levels below 8 aren't on the map
    assert_features(12, &process_member(&a_line(), &tags(&[]), &[parish]), &[]);
}

#[test]
fn coastlines_and_other_relations_are_no_boundaries() {
    for pair in [("natural", "coastline"), ("maritime", "yes")] {
        assert_features(12, &process_member(&a_line(), &tags(&[pair]), &[country()]), &[]);
    }
    let park = relation(&[("boundary", "national_park"), ("admin_level", "2")]);
    assert_features(12, &process_member(&a_line(), &tags(&[]), &[park]), &[]);
}
