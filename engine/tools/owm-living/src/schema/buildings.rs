//! Ported from protomaps/basemaps (BSD-3-Clause): layers/Buildings.java. Buildings, their parts, and house
//! numbers. Heights are made rougher per zoom in `post`.

use super::number::{parse_double, parse_int};
use super::{SetAttrs, feature_id, has_and_not_no, new_feature};
use crate::feature::{Feature, Geom, Layer, Source, Value};

/// "89,10" → "89.10": a comma before one or two digits at the end (a unit may follow) is a decimal point.
/// Other commas stay ("1,000").
pub fn sanitize_height(text: &str) -> String {
    for (at, _) in text.match_indices(',') {
        let after = &text[at + 1..];
        let unit = after.trim_start_matches(|c: char| c.is_ascii_digit());
        let digits = after.len() - unit.len();
        // `\s*[a-zA-Z]*`
        let letters = unit.trim_start_matches([' ', '\t', '\n', '\u{b}', '\u{c}', '\r']);
        if (1..=2).contains(&digits) && letters.bytes().all(|b| b.is_ascii_alphabetic()) {
            return format!("{}.{after}", &text[..at]);
        }
    }
    text.to_owned()
}

/// The height in metres, from the height itself or the number of levels.
pub fn parse_height(height: Option<&str>, levels: Option<&str>) -> Option<f64> {
    parse_metres(height).or_else(|| Some(parse_double(levels?)?.max(1.0) * 3.0 + 2.0))
}

pub fn parse_metres(text: Option<&str>) -> Option<f64> {
    parse_double(&sanitize_height(text?))
}

pub fn process(source: &Source, out: &mut Vec<Feature>) {
    let tags = source.tags;
    if source.can_be_polygon() && (has_and_not_no(tags, "building") || has_and_not_no(tags, "building:part"))
    {
        let is_part = tags.has("building:part");

        let mut feature = new_feature(source, Layer::Buildings, Geom::Polygon);
        feature.id = feature_id(source);
        feature.min_zoom = if is_part { 14 } else { 11 };
        feature.set("kind", if is_part { "building_part" } else { "building" });
        feature.set("sort_rank", 400);
        if let Some(layer) = tags.get("layer").and_then(parse_int) {
            feature.set_from(13, "layer", i64::from(layer));
        }
        let height = parse_height(tags.get("height"), tags.get("building:levels"));
        feature.attr("height", height.map(Value::from));
        if is_part {
            feature.set_text("kind_detail", tags.get("building:part"));
            feature.attr("min_height", parse_metres(tags.get("min_height")).map(Value::from));
        }
        out.push(feature);
    }

    if let Some(number) = tags.get("addr:housenumber") {
        let geom = if source.is_point() {
            Geom::Point
        } else if source.can_be_polygon() {
            Geom::Centroid
        } else {
            return;
        };
        let mut feature = new_feature(source, Layer::Buildings, geom);
        feature.id = feature_id(source);
        feature.min_zoom = 15;
        feature.set("kind", "address").set_text("addr_housenumber", Some(number));
        feature.set_text("addr_street", tags.get("addr:street"));
        out.push(feature);
    }
}
