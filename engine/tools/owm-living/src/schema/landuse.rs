//! Ported from protomaps/basemaps (BSD-3-Clause): layers/Landuse.java.

use super::{SetAttrs, feature_id, new_feature};
use crate::feature::{Feature, Geom, Layer, Source};
use crate::model::Tags;

pub const US_FOREST_OPERATORS: [&str; 8] = [
    "United States Forest Service",
    "US Forest Service",
    "U.S. Forest Service",
    "USDA Forest Service",
    "United States Department of Agriculture",
    "US National Forest Service",
    "United State Forest Service",
    "U.S. National Forest Service",
];

pub const US_PARK_OPERATORS: [&str; 5] = [
    "United States National Park Service",
    "National Park Service",
    "US National Park Service",
    "U.S. National Park Service",
    "US National Park service",
];

/// Titles of protected areas that aren't a national park, whatever else their tags say.
pub const PROTECTION_TITLES: [&str; 23] = [
    "Conservation Area",
    "Conservation Park",
    "Environmental use",
    "Forest Reserve",
    "National Forest",
    "National Wildlife Refuge",
    "Nature Refuge",
    "Nature Reserve",
    "Protected Site",
    "Provincial Park",
    "Public Access Land",
    "Regional Reserve",
    "Resources Reserve",
    "State Forest",
    "State Game Land",
    "State Park",
    "Watershed Recreation Unit",
    "Wild Forest",
    "Wilderness Area",
    "Wilderness Study Area",
    "Wildlife Management",
    "Wildlife Management Area",
    "Wildlife Sanctuary",
];

const AMENITIES: [&str; 5] = ["hospital", "school", "kindergarten", "university", "college"];

const LANDUSES: [&str; 13] = [
    "recreation_ground",
    "industrial",
    "railway",
    "cemetery",
    "commercial",
    "grass",
    "farmland",
    "residential",
    "military",
    "village_green",
    "allotments",
    "forest",
    "meadow",
];

const LEISURES: [&str; 7] =
    ["park", "garden", "golf_course", "dog_park", "playground", "pitch", "nature_reserve"];

const NATURALS: [&str; 8] =
    ["beach", "wood", "glacier", "grassland", "scrub", "sand", "wetland", "bare_rock"];

/// A `boundary=national_park` that is one: the tag alone is also used for other protected areas.
pub fn is_national_park(tags: &Tags) -> bool {
    tags.is("boundary", &["national_park"])
        && !tags.is("operator", &US_FOREST_OPERATORS)
        && !tags.is("protection_title", &PROTECTION_TITLES)
        && (tags.is("protect_class", &["2", "3"])
            || tags.is("operator", &US_PARK_OPERATORS)
            || tags.is("operator:en", &["Parks Canada"])
            || tags.is("designation", &["national_park"])
            || tags.is("protection_title", &["National Park"]))
}

/// The rules in the Java's order: the last one that matches counts.
fn kind(tags: &Tags) -> Option<&str> {
    let one_of = |key: &str, values: &[&str]| tags.get(key).filter(|v| values.contains(v));

    let landuse = tags.get("landuse").unwrap_or("");
    let boundary = tags.get("boundary").unwrap_or("");
    let mut kind = None;
    if let Some(amenity) = one_of("amenity", &AMENITIES) {
        kind = Some(amenity);
    }
    if LANDUSES.contains(&landuse) {
        kind = Some(landuse);
    }
    if let Some(aeroway) = one_of("aeroway", &["aerodrome", "runway"]) {
        kind = Some(aeroway);
    }
    if let Some(leisure) = one_of("leisure", &LEISURES) {
        kind = Some(leisure);
    }
    if tags.is("man_made", &["pier"]) {
        kind = Some("pier");
    }
    if let Some(natural) = one_of("natural", &NATURALS) {
        kind = Some(natural);
    }
    if tags.is("highway", &["pedestrian", "footway"]) && tags.is("area", &["yes"]) {
        kind = Some("pedestrian");
    }
    if tags.is("waterway", &["dam"]) {
        kind = Some("dam");
    }
    if tags.is("railway", &["platform"]) {
        kind = Some("platform");
    }
    if tags.is("tourism", &["zoo"]) {
        kind = Some("zoo");
    }
    if landuse == "military"
        && let Some(military) = one_of("military", &["airfield", "naval_base"])
    {
        kind = Some(military);
    }
    if landuse == "brownfield" {
        kind = Some("industrial");
    }
    if landuse == "farmyard" || landuse == "orchard" {
        kind = Some("farmland");
    }
    if tags.is("man_made", &["bridge"]) {
        kind = Some("pedestrian");
    }
    if let Some(aeroway) = one_of("area:aeroway", &["taxiway", "runway"]) {
        kind = Some(aeroway);
    }
    if tags.is("place", &["neighbourhood"]) {
        kind = Some("other");
    }
    if boundary == "protected_area"
        && tags.is("protect_class", &["6"])
        && tags.is("operator", &US_FOREST_OPERATORS)
    {
        kind = Some("forest");
    }
    if boundary == "national_park" {
        kind = Some(if is_national_park(tags) { "national_park" } else { "park" });
    }
    kind
}

pub fn process(source: &Source, out: &mut Vec<Feature>) {
    if !source.can_be_polygon() {
        return;
    }
    let Some(kind) = kind(source.tags) else { return };
    let mut feature = new_feature(source, Layer::Landuse, Geom::Polygon);
    feature.id = feature_id(source);
    feature.set("kind", kind).set("sort_rank", 189);
    feature.min_zoom = 2;
    feature.min_size = 2.0;
    out.push(feature);
}
