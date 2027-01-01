//! Ported from RoadsTest.java.

use super::*;

/// Denver to Boulder.
fn in_us() -> Place {
    line((-104.97235, 39.73867), (-105.260503, 40.010771))
}

fn in_amsterdam() -> Place {
    line((4.86, 52.36), (4.90, 52.38))
}

/// A road that is part of a road route in `network`.
fn process_in_network(place: &Place, network: &str, pairs: &[(&str, &str)]) -> Vec<Feature> {
    let route = tags(&[("type", "route"), ("route", "road"), ("network", network)]);
    process_member(place, &tags(pairs), &[route])
}

/// A motorway that is part of one route per (network, ref).
fn process_shields(place: &Place, routes: &[(&str, &str)]) -> Vec<Feature> {
    let routes: Vec<Tags> = routes
        .iter()
        .map(|&(network, number)| {
            tags(&[("type", "route"), ("route", "road"), ("network", network), ("ref", number)])
        })
        .collect();
    process_member(place, &tags(&[("highway", "motorway")]), &routes)
}

cases! {
    simple: zoom 12, a_line(), ["layer" = "1", "highway" = "motorway", "ref" = "US 1"]
        => ["kind" = "highway", "kind_detail" = "motorway", "ref" = "US 1"];
    bare_way_ref_produces_no_shield: zoom 12, a_line(), ["highway" = "motorway", "ref" = "A1"]
        => ["kind" = "highway", "network" = "<null>", "shield_text" = "<null>", "network_1" = "<null>",
            "shield_text_1" = "<null>"];
    highway_other: zoom 12, a_line(), ["highway" = "a"]
        => ["kind" = "other", "kind_detail" = "a", "_minzoom" = 14];
    highway_other_service: zoom 12, a_line(), ["highway" = "a", "service" = "b"]
        => ["kind" = "other", "kind_detail" = "b", "service" = "b", "_minzoom" = 14];
    // The Java has these two, but doesn't run them: @Test is missing
    footway_sidewalk: zoom 12, a_line(), ["highway" = "footway", "footway" = "sidewalk"]
        => ["kind_detail" = "sidewalk", "_minzoom" = 14];
    footway_crossing: zoom 12, a_line(), ["highway" = "footway", "footway" = "crossing"]
        => ["kind_detail" = "crossing", "_minzoom" = 14];
    railway: zoom 12, a_line(), ["railway" = "a"]
        => ["kind" = "rail", "kind_detail" = "a", "_minzoom" = 11];
    railway_service: zoom 12, a_line(), ["railway" = "service"]
        => ["kind" = "rail", "kind_detail" = "service", "_minzoom" = 13];
    railway_service_service: zoom 12, a_line(), ["railway" = "service", "service" = "a"]
        => ["kind" = "rail", "kind_detail" = "service", "_minzoom" = 14];
    railway_disused: zoom 12, a_line(), ["railway" = "disused"]
        => ["kind" = "rail", "kind_detail" = "disused", "_minzoom" = 15];
    aerialway_cable_car: zoom 12, a_line(), ["aerialway" = "cable_car"]
        => ["kind" = "aerialway", "kind_detail" = "cable_car", "_minzoom" = 11];
    man_made_pier: zoom 12, a_line(), ["man_made" = "pier"]
        => ["kind" = "path", "kind_detail" = "pier", "_minzoom" = 13];
    route_ferry: zoom 12, a_line(), ["route" = "ferry"] => ["kind" = "ferry", "_minzoom" = 11];
    aeroway_taxiway: zoom 12, a_line(), ["aeroway" = "taxiway"]
        => ["kind" = "aeroway", "kind_detail" = "taxiway", "_minzoom" = 10];
    aeroway_runway: zoom 12, a_line(), ["aeroway" = "runway"]
        => ["kind" = "aeroway", "kind_detail" = "runway", "_minzoom" = 9];
    avoid_buildings: zoom 12, a_line(), ["aeroway" = "runway", "building" = "a"] => ;
}

/// The networks a route is part of decide the first zoom, but only in the US.
#[test]
fn relations() {
    let paris_to_zurich = line((2.424, 48.832), (8.52332, 47.36919));
    for (network, place, min_zoom) in [
        ("US:I", in_us(), 3),
        ("US:US", in_us(), 6),
        ("some:network", in_us(), 7),
        ("US:US", paris_to_zurich, 3),
    ] {
        let features = process_in_network(&place, network, &[("highway", "motorway")]);
        assert_features(0, &features, &[&[("_minzoom", &min_zoom)]]);
    }
}

#[test]
fn relation_shields_ordered_by_network_priority() {
    let features = process_shields(&in_us(), &[("US:US", "6"), ("US:I", "70")]);
    assert_features(
        12,
        &features,
        &[&[
            ("network_1", &"US:I"),
            ("shield_text_1", &"70"),
            ("network_2", &"US:US"),
            ("shield_text_2", &"6"),
            ("network", &"US:I"),
            ("shield_text", &"70"),
        ]],
    );
}

#[test]
fn carriageway_network_normalized_to_base_interstate() {
    let features = process_shields(&in_us(), &[("US:I:Local", "70")]);
    assert_features(
        12,
        &features,
        &[&[
            ("_minzoom", &3),
            ("network_1", &"US:I"),
            ("shield_text_1", &"70"),
            ("network", &"US:I"),
            ("shield_text", &"70"),
        ]],
    );
}

#[test]
fn municipal_stadsroute_normalized_to_s_road() {
    let features = process_shields(&in_amsterdam(), &[("NL:S:Amsterdam", "S100")]);
    assert_features(
        12,
        &features,
        &[&[
            ("network_1", &"NL:S-road"),
            ("shield_text_1", &"S100"),
            ("network", &"NL:S-road"),
            ("shield_text", &"S100"),
        ]],
    );
}

#[test]
fn stadsroute_ranks_below_a_and_n_roads() {
    let features = process_shields(&in_amsterdam(), &[("NL:S:Amsterdam", "S100"), ("NL:A", "10")]);
    assert_features(
        12,
        &features,
        &[&[
            ("network_1", &"NL:A"),
            ("shield_text_1", &"10"),
            ("network_2", &"NL:S-road"),
            ("shield_text_2", &"S100"),
            ("network", &"NL:A"),
        ]],
    );
}

#[test]
fn highway_excluded() {
    for highway in ["proposed", "abandoned", "razed", "demolished", "removed", "construction", "elevator"] {
        assert_features(12, &process(&a_line(), &[("highway", highway)]), &[]);
    }
}

#[test]
fn highways() {
    // Highway, kind, the first zoom elsewhere and in the US. The kind's detail is the highway
    for (highway, kind, min_zoom, us_min_zoom) in [
        ("motorway", "highway", 3, 7),
        ("motorway_link", "highway", 3, 7),
        ("trunk", "major_road", 6, 7),
        ("trunk_link", "major_road", 6, 7),
        ("primary", "major_road", 7, 7),
        ("primary_link", "major_road", 7, 7),
        ("secondary", "major_road", 9, 9),
        ("secondary_link", "major_road", 9, 9),
        ("tertiary", "major_road", 9, 9),
        ("tertiary_link", "major_road", 9, 9),
        ("residential", "minor_road", 12, 12),
        ("service", "minor_road", 13, 13),
        ("unclassified", "minor_road", 12, 12),
        ("road", "minor_road", 12, 12),
        ("raceway", "minor_road", 12, 12),
        ("pedestrian", "path", 12, 12),
        ("track", "path", 12, 12),
        ("path", "path", 13, 13),
        ("cycleway", "path", 13, 13),
        ("bridleway", "path", 13, 13),
        ("footway", "path", 13, 13),
        ("steps", "path", 13, 13),
        ("corridor", "path", 14, 14),
    ] {
        let pairs = [("highway", highway)];
        for (features, min_zoom) in [
            (process(&a_line(), &pairs), min_zoom),
            (process_in_network(&in_us(), "", &pairs), us_min_zoom),
            (process_in_network(&in_us(), "US:US", &pairs), 6),
            (process_in_network(&in_us(), "US:I", &pairs), 3),
        ] {
            let expected: Expected = &[("kind", &kind), ("kind_detail", &highway), ("_minzoom", &min_zoom)];
            assert_features(12, &features, &[expected]);
        }
    }
}

#[test]
fn railways_special() {
    for railway in
        ["funicular", "light_rail", "miniature", "monorail", "narrow_gauge", "preserved", "subway", "tram"]
    {
        let features = process(&a_line(), &[("railway", railway)]);
        assert_features(12, &features, &[&[("kind", &"rail"), ("kind_detail", &railway), ("_minzoom", &14)]]);
    }
}

#[test]
fn railway_excluded() {
    for railway in ["abandoned", "razed", "demolished", "removed", "construction", "platform", "proposed"] {
        assert_features(12, &process(&a_line(), &[("railway", railway)]), &[]);
    }
}

#[test]
fn railway_sidings() {
    for service in ["yard", "siding", "crossover"] {
        let features = process(&a_line(), &[("railway", "a"), ("service", service)]);
        assert_features(13, &features, &[&[("_minzoom", &13)]]);
        // Not in the Java's tests, see `non_highway`
        let tram = process(&a_line(), &[("railway", "tram"), ("service", service)]);
        assert_features(13, &tram, &[&[("_minzoom", &14)]]);
    }
}
