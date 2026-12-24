//! Ported from protomaps/basemaps (BSD-3-Clause): layers/Roads.java. Roads and paths, and the other lines
//! one travels on: railways, ferries, cable cars, runways, piers.

use super::locale::{Locale, MAX_SHIELDS};
use super::names::set_names;
use super::{SetAttrs, feature_id, new_feature, set_bridge_or_tunnel, value, zoom};
use crate::feature::{Feature, Geom, Layer, Source};
use crate::model::Tags;

/// The attributes of a road's number signs, the most important sign first.
const SHIELD_KEYS: [(&str, &str); MAX_SHIELDS] = [
    ("network_1", "shield_text_1"),
    ("network_2", "shield_text_2"),
    ("network_3", "shield_text_3"),
    ("network_4", "shield_text_4"),
    ("network_5", "shield_text_5"),
    ("network_6", "shield_text_6"),
];

pub fn process(source: &Source, out: &mut Vec<Feature>) {
    if source.can_be_line() {
        process_highways(source, out);
        process_non_highways(source, out);
    }
}

/// Kind and kind detail. `osmKindsIndex`
fn highway_kind<'a>(tags: &'a Tags, highway: &'a str) -> (&'static str, &'a str) {
    let mut detail = value(tags, "service").unwrap_or(highway);
    let kind = match highway {
        "motorway" | "motorway_link" => "highway",
        "trunk" | "trunk_link" | "primary" | "primary_link" | "secondary" | "secondary_link" | "tertiary"
        | "tertiary_link" => "major_road",
        "residential" | "unclassified" | "road" | "raceway" => "minor_road",
        "service" => {
            detail = "service";
            "minor_road"
        }
        "pedestrian" | "track" | "path" | "cycleway" | "bridleway" | "steps" => "path",
        "footway" => {
            if let Some(footway) = tags.get("footway").filter(|v| ["sidewalk", "crossing"].contains(v)) {
                detail = footway;
            }
            "path"
        }
        "corridor" => {
            detail = "corridor";
            "path"
        }
        _ => "other",
    };
    (kind, detail)
}

/// The zooms from which a road, its name and its number sign are shown.
struct Zooms {
    road: i32,
    name: i32,
    shield: i32,
}

/// `highwayZoomsIndex`, without its rules for other sources than OSM's highways.
fn highway_zooms(kind: &str, detail: &str, highway: &str, country: Option<&str>, networks: &[&str]) -> Zooms {
    let (mut road, name, shield) = match (kind, highway) {
        // Freeways show up earliest
        ("highway", "motorway_link") => (3, 11, 12),
        ("highway", _) => (3, 11, 7),

        // Major roads show up early also
        ("major_road", "trunk") => (6, 12, 8),
        ("major_road", "trunk_link") => (6, 12, 12),
        ("major_road", "primary") => (7, 12, 10),
        ("major_road", "primary_link") => (7, 13, 11),
        ("major_road", "secondary") => (9, 12, 11),
        ("major_road", "secondary_link") => (9, 14, 13),
        ("major_road", "tertiary") => (9, 13, 12),
        ("major_road", "tertiary_link") => (9, 14, 13),

        // Minor roads and paths show up a little early
        ("minor_road", _) => (if detail == "service" { 13 } else { 12 }, 14, 12),
        ("path", _) => {
            let road = match detail {
                "path" | "cycleway" | "bridleway" | "footway" | "steps" => 13,
                "sidewalk" | "crossing" | "corridor" => 14,
                _ => 12,
            };
            (road, 14, 12)
        }

        _ => (14, 14, 12),
    };

    // Freeways in the US are special
    if country == Some("US") {
        if matches!(highway, "motorway" | "motorway_link" | "trunk" | "trunk_link") {
            road = 7;
        }
        if networks.contains(&"US:US") {
            road = 6;
        }
        if networks.contains(&"US:I") {
            road = 3;
        }
    }
    Zooms { road, name, shield }
}

fn process_highways(source: &Source, out: &mut Vec<Feature>) {
    let tags = source.tags;
    let Some(highway) = tags.get("highway") else { return };
    if matches!(
        highway,
        "proposed" | "abandoned" | "razed" | "demolished" | "removed" | "construction" | "elevator"
    ) {
        return;
    }

    // The road routes the way is part of: number and network
    let locale = Locale::of(source.country);
    let routes: Vec<(Option<&str>, &str)> = source
        .parents
        .iter()
        .filter(|parent| parent.tags.is("type", &["route"]) && parent.tags.is("route", &["road"]))
        .filter_map(|parent| {
            let network = locale.normalize_network(parent.tags.get("network")?);
            Some((parent.tags.get("ref"), network))
        })
        .collect();
    let networks: Vec<&str> = routes.iter().map(|&(_, network)| network).collect();

    // Shields come only from route relations. The way's own ref tag is ignored, since it produces
    // networkless, often low-quality shields.
    let shields = locale.order_shields(routes.iter().copied());

    let (kind, detail) = highway_kind(tags, highway);
    let zooms = highway_zooms(kind, detail, highway, source.country, &networks);
    let is_private = tags.is("access", &["private", "no"]);
    let min_zoom = if is_private { zooms.road.max(15) } else { zooms.road };

    let mut feature = new_feature(source, Layer::Roads, Geom::Line);
    feature.id = feature_id(source);
    feature
        .set("kind", kind)
        .set_text("kind_detail", Some(if detail.is_empty() { highway } else { detail }))
        // To power better client label collisions
        .set("min_zoom", i64::from(min_zoom) + 1)
        .set_text_from(zooms.shield, "ref", tags.get("ref"))
        .set_text_from(14, "oneway", tags.get("oneway"))
        .set_text_from(15, "access", tags.get("access"))
        // Only for the steps per tile, which remove it (`post`)
        .set_text("pm:highway", Some(highway))
        .set("sort_rank", 400);
    feature.min_size = 0.0;
    feature.tolerance = 0.0;
    feature.min_zoom = zoom(min_zoom);

    for (shield, (network_key, text_key)) in shields.iter().zip(SHIELD_KEYS) {
        feature.set_text_from(zooms.shield, network_key, Some(&shield.network));
        feature.set_text_from(zooms.shield, text_key, Some(&shield.text));
    }
    // The first sign again, under the names older styles read
    if let Some(shield) = shields.first() {
        feature.set_text_from(zooms.shield, "network", Some(&shield.network));
        feature.set_text_from(zooms.shield, "shield_text", Some(&shield.text));
    }

    if kind == "other" {
        feature.set_text("service", tags.get("service"));
    }
    if matches!(highway, "motorway_link" | "trunk_link" | "primary_link" | "secondary_link" | "tertiary_link")
    {
        feature.set("is_link", true);
    }
    set_bridge_or_tunnel(&mut feature, tags);

    // Server sort features so client label collisions are pre-sorted
    feature.sort_key = min_zoom;
    set_names(&mut feature, tags, zooms.name);
    out.push(feature);
}

struct NonHighway<'a> {
    kind: &'static str,
    detail: &'a str,
    min_zoom: i32,
}

/// `indexNonHighways`. Unlike the other rules, these are in a `MultiExpression.of`, which joins rules with
/// the same result into one at the place of the first. So "zoom 13" for sidings comes before "zoom 14", and
/// a tram's siding is shown from 14 on.
fn non_highway(tags: &Tags) -> Option<NonHighway<'_>> {
    let mut found = None;
    if let Some(railway) = value(tags, "railway") {
        let service = value(tags, "service");
        let mut min_zoom = 11;
        if railway == "service" || matches!(service, Some("yard" | "siding" | "crossover")) {
            min_zoom = 13;
        }
        let is_light = matches!(
            railway,
            "funicular"
                | "light_rail"
                | "miniature"
                | "monorail"
                | "narrow_gauge"
                | "preserved"
                | "subway"
                | "tram"
        );
        if (railway == "service" && service.is_some()) || is_light {
            min_zoom = 14;
        }
        if railway == "disused" {
            min_zoom = 15;
        }
        found = Some(NonHighway { kind: "rail", detail: railway, min_zoom });
    }
    if tags.is("aerialway", &["cable_car"]) {
        found = Some(NonHighway { kind: "aerialway", detail: "cable_car", min_zoom: 11 });
    }
    if tags.is("man_made", &["pier"]) {
        found = Some(NonHighway { kind: "path", detail: "pier", min_zoom: 13 });
    }
    if tags.is("route", &["ferry"]) {
        // The rule says nothing about the detail, so an earlier one stays
        let detail = found.map_or("", |f| f.detail);
        found = Some(NonHighway { kind: "ferry", detail, min_zoom: 11 });
    }
    if tags.is("aeroway", &["taxiway"]) {
        found = Some(NonHighway { kind: "aeroway", detail: "taxiway", min_zoom: 10 });
    }
    if tags.is("aeroway", &["runway"]) {
        found = Some(NonHighway { kind: "aeroway", detail: "runway", min_zoom: 9 });
    }
    found
}

fn process_non_highways(source: &Source, out: &mut Vec<Feature>) {
    let tags = source.tags;
    let Some(NonHighway { kind, detail, min_zoom }) = non_highway(tags) else { return };
    // see https://github.com/protomaps/basemaps/issues/249
    if tags.has("building") {
        return;
    }
    if tags.is(
        "railway",
        &[
            "abandoned",
            "razed",
            "demolished",
            "removed",
            "construction",
            "platform",
            "platform_edge",
            "proposed",
        ],
    ) {
        return;
    }

    let mut feature = new_feature(source, Layer::Roads, Geom::Line);
    feature.id = feature_id(source);
    feature
        .set("kind", kind)
        .set_text("kind_detail", Some(detail))
        // Used for client-side label collisions
        .set("min_zoom", i64::from(min_zoom) + 1)
        .set_text("network", tags.get("network"))
        .set_text("ref", tags.get("ref"))
        .set_text("route", tags.get("route"))
        .set_text("service", tags.get("service"))
        .set("sort_rank", 400);
    // Too many small pier lines otherwise
    feature.min_size = if detail == "pier" { 2.0 } else { 0.0 };
    feature.tolerance = 0.0;
    feature.min_zoom = zoom(min_zoom);
    set_bridge_or_tunnel(&mut feature, tags);

    // Server sort features so client label collisions are pre-sorted
    feature.sort_key = min_zoom;
    set_names(&mut feature, tags, 12);
    out.push(feature);
}
