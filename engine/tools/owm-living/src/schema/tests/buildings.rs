//! Ported from BuildingsTest.java. `deduplicateAddress` is in `post`.

use super::super::buildings::{parse_height, parse_metres, sanitize_height};
use super::*;

cases! {
    simple: zoom 15, triangle(), ["building" = "yes", "height" = "10"] => ["height" = 10.0];
    railway_tag_is_building: zoom 12, triangle(), ["railway" = "signal_box", "building" = "yes"]
        => ["kind" = "building"];
    add_address_point_node: zoom 15, point(0.0, 0.0), ["addr:housenumber" = "12", "addr:street" = "Main Street"]
        => ["kind" = "address"];
    add_address_point_centroid: zoom 15, triangle(),
        ["building" = "yes", "addr:housenumber" = "12", "addr:street" = "Main Street"]
        => ["kind" = "building"], ["kind" = "address"];
}

// Not in the Java's tests
cases! {
    building_part: zoom 15, triangle(),
        ["building:part" = "roof", "building:levels" = "3", "min_height" = "2,5 m", "layer" = "1"]
        => ["kind" = "building_part", "kind_detail" = "roof", "height" = 11.0, "min_height" = 2.5, "layer" = 1,
            "_minzoom" = 14];
    no_building: zoom 15, triangle(), ["building" = "no"] => ;
}

#[test]
fn parse_building_heights() {
    assert_eq!(parse_height(Some("10.5"), Some("12")), Some(10.5));
    assert_eq!(parse_height(Some("2"), None), Some(2.0));
    assert_eq!(parse_metres(Some("1")), Some(1.0));
}

#[test]
fn parse_building_heights_with_comma_decimal_separator() {
    for (text, metres) in [
        ("89,10", Some(89.1)),
        ("3,5", Some(3.5)),
        ("89,1 m", Some(89.1)),
        ("3,5 m", Some(3.5)),
        ("89,100 m", Some(89100.0)),
        ("3,500", Some(3500.0)),
        ("invalid", None),
        (" ", None),
    ] {
        assert_eq!(parse_height(Some(text), None), metres, "{text}");
        assert_eq!(parse_metres(Some(text)), metres, "{text}");
    }
}

#[test]
fn parse_building_heights_from_levels() {
    assert_eq!(parse_height(None, Some("3")), Some(11.0));
    assert_eq!(parse_height(None, Some("0.5")), Some(5.0));
}

#[test]
fn sanitize_height_value() {
    for (text, expected) in [
        ("89,1", "89.1"),
        ("89,10", "89.10"),
        ("89,1 m", "89.1 m"),
        ("89,1 meters", "89.1 meters"),
        ("89,1m", "89.1m"),
        ("89.10", "89.10"),
        ("", ""),
        ("1,234", "1,234"),
        ("3,500", "3,500"),
        ("89,100", "89,100"),
    ] {
        assert_eq!(sanitize_height(text), expected);
    }
}
