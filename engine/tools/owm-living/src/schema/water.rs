//! Ported from protomaps/basemaps (BSD-3-Clause): layers/Water.java. Lakes, rivers and their labels, and
//! the labels of seas. The oceans themselves come from the coastlines, not from here.

use super::earth::PIXEL_TOLERANCE;
use super::names::set_names_with;
use super::number::parse_int;
use super::{SetAttrs, feature_id, new_feature, value, zoom};
use crate::feature::{Feature, Geom, Layer, Source};

/// What the rules say about an object.
struct Match<'a> {
    kind: &'a str,
    detail: Option<&'a str>,
    min_zoom: Option<i32>,
    /// Whether the polygon is drawn, not only its label.
    keep_polygon: bool,
    /// The name to show instead of the tag's.
    name: Option<&'a str>,
}

/// `osmIndex`: the last rule that sets something counts.
fn rules<'a>(source: &Source<'a>) -> Option<Match<'a>> {
    let tags = source.tags;
    let natural = tags.get("natural").unwrap_or("");
    let mut kind = None;
    let mut detail = None;
    let mut min_zoom = None;
    let mut keep_polygon = true;
    let mut name = None;

    if natural == "reef" {
        kind = Some("reef");
        detail = tags.get("reef").filter(|v| ["coral", "rock", "sand"].contains(v));
    }
    let waterway = tags.get("waterway").unwrap_or("");
    let line_zoom = match waterway {
        "drain" | "ditch" => Some(15),
        "stream" => Some(13),
        "river" => Some(9),
        "canal" => Some(if tags.is("boat", &["yes"]) { 9 } else { 10 }),
        _ => None,
    };
    if line_zoom.is_some() {
        kind = Some(waterway);
        min_zoom = line_zoom;
    }
    if tags.is("amenity", &["swimming_pool"]) || tags.is("leisure", &["swimming_pool"]) {
        kind = Some("swimming_pool");
    }
    match tags.get("landuse") {
        Some("reservoir") => kind = Some("lake"),
        Some("basin") => kind = Some("basin"),
        _ => {}
    }
    if ["fjord", "strait", "bay"].contains(&natural) {
        kind = Some(natural);
        keep_polygon = false;
    }
    if natural == "water" {
        kind = Some("water");
        detail = match tags.get("water") {
            Some(water @ ("basin" | "canal" | "ditch" | "drain" | "lake" | "river" | "stream")) => {
                Some(water)
            }
            Some("lagoon" | "oxbow" | "pond" | "reservoir" | "wastewater") => Some("lake"),
            _ => None,
        };
    }
    if tags.is("amenity", &["fountain"]) {
        kind = Some("fountain");
    }
    if waterway == "dock" || waterway == "riverbank" {
        kind = Some(waterway);
    }
    if tags.is("covered", &["yes"]) {
        kind = None;
    }
    if tags.is("place", &["sea"]) {
        let english = tags.get("name:en");
        let english_name = english.unwrap_or("");
        if source.can_be_polygon() {
            kind = Some("sea");
            keep_polygon = false;
            match english_name {
                "North Sea" | "Alboran Sea" => kind = None,
                "Caspian Sea" | "Red Sea" | "Persian Gulf" | "Sea of Oman" | "Gulf of Aden"
                | "Gulf of Thailand" | "Sea of Japan" => min_zoom = Some(5),
                "Arabian Sea" | "Bay of Bengal" | "Black Sea" => min_zoom = Some(3),
                _ => {}
            }
        }
        if ["North Sea", "Baltic Sea", "Black Sea", "Caspian Sea"].contains(&english_name) {
            name = english;
        }
        if source.is_point() {
            kind = Some("sea");
            min_zoom = Some(match english_name {
                "North Atlantic Ocean"
                | "South Atlantic Ocean"
                | "Caribbean Sea"
                | "Gulf of Mexico"
                | "Mediterranean Sea"
                | "North Sea"
                | "Philippine Sea"
                | "Tasman Sea"
                | "Fiji Sea"
                | "South China Sea"
                | "North Pacific Ocean"
                | "South Pacific Ocean"
                | "Scotia Sea"
                | "Weddell Sea"
                | "Indian Ocean"
                | "Bering Sea"
                | "Gulf of Alaska"
                | "Gulf of Guinea" => 3,
                _ => 6,
            });
        }
    }
    if tags.is("place", &["ocean"]) {
        kind = Some("ocean");
        min_zoom = Some(0);
    }
    Some(Match { kind: kind?, detail, min_zoom, keep_polygon, name: name.or(tags.get("name")) })
}

/// From which zoom a polygon has a label. `area` is a share of the world.
fn label_zoom(area: f64) -> i32 {
    // 70,000 square metres at the equator
    const EQUATOR_METRES: f64 = 2.0 * std::f64::consts::PI * 6_378_137.0;
    let area = area / (70_000.0 / (EQUATOR_METRES * EQUATOR_METRES));
    (6..15).find(|&zoom| area > 4f64.powi(15 - zoom)).unwrap_or(15)
}

pub fn process(source: &Source, out: &mut Vec<Feature>) {
    let tags = source.tags;
    let Some(Match { kind, detail, min_zoom, keep_polygon, name }) = rules(source) else { return };
    let layer = value(tags, "layer").and_then(parse_int);
    let set_layer = |feature: &mut Feature| {
        if let Some(layer) = layer {
            feature.set_from(14, "layer", i64::from(layer));
        }
    };

    // polygons
    if source.can_be_polygon() && keep_polygon {
        let mut feature = new_feature(source, Layer::Water, Geom::Polygon);
        feature
            .set("kind", kind)
            .set_text("kind_detail", detail)
            .set("sort_rank", 200)
            .set_text_from(14, "bridge", tags.get("bridge"))
            .set_text_from(14, "tunnel", tags.get("tunnel"));
        set_layer(&mut feature);
        feature.tolerance = PIXEL_TOLERANCE;
        feature.min_zoom = 6;
        feature.min_size = 1.0;
        feature.buffer = 8.0;
        out.push(feature);
    }

    // lines
    if source.can_be_line() && !source.can_be_polygon() {
        let min_zoom = min_zoom.unwrap_or(12);
        let mut feature = new_feature(source, Layer::Water, Geom::Line);
        feature.id = feature_id(source);
        feature.set("kind", kind).set("min_zoom", i64::from(min_zoom) + 1).set("sort_rank", 200);
        set_layer(&mut feature);
        feature.sort_key = min_zoom;
        feature.min_size = 0.0;
        feature.tolerance = 0.0;
        feature.min_zoom = zoom(min_zoom);
        set_names_with(&mut feature, tags, name, 0);
        out.push(feature);
    }

    // points
    if source.is_point() {
        let min_zoom = min_zoom.unwrap_or(15);
        let mut feature = new_feature(source, Layer::Water, Geom::Point);
        feature.id = feature_id(source);
        feature.set("kind", kind).set("min_zoom", i64::from(min_zoom) + 1);
        feature.sort_key = min_zoom;
        feature.min_zoom = zoom(min_zoom);
        set_names_with(&mut feature, tags, name, 0);
        out.push(feature);
    }

    // points from polygons
    if source.can_be_polygon() && name.is_some() {
        let min_zoom = min_zoom.unwrap_or_else(|| label_zoom(source.area));
        let mut feature = new_feature(source, Layer::Water, Geom::PointOnSurface);
        feature
            .set("kind", kind)
            .set_text("kind_detail", detail)
            // While other layers don't need min_zoom, physical point labels do for more
            // predictable client-side label collisions
            // 512 px zooms versus 256 px logical zooms
            .set("min_zoom", i64::from(min_zoom) + 1)
            .set("sort_rank", 200);
        feature.min_zoom = zoom(min_zoom);
        feature.sort_key = min_zoom;
        feature.buffer = 128.0;
        set_names_with(&mut feature, tags, name, 0);
        out.push(feature);
    }
}
