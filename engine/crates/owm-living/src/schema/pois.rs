//! Ported from protomaps/basemaps (BSD-3-Clause): layers/Pois.java and feature/QrankDb.java. Places one
//! goes to: shops, stations, parks, peaks. Points, and polygons with a name.

use super::landuse::{US_FOREST_OPERATORS, is_national_park};
use super::names::set_names;
use super::number::{java_length, parse_double};
use super::{Context, SetAttrs, feature_id, new_feature, value, zoom};
use crate::feature::{Feature, Geom, Grid, Layer, Source};
use crate::model::Tags;

/// From which zoom a kind is shown if its Wikidata item has at least so many page views.
fn qrank_grading(kind: &str) -> &'static [(i32, u64)] {
    match kind {
        "station" => &[(10, 50_000), (12, 20_000), (13, 10_000)],
        "aerodrome" => &[(10, 50_000), (12, 20_000), (13, 5_000), (14, 2_500)],
        "park" | "peak" => &[(11, 20_000), (12, 10_000), (13, 5_000), (14, 2_500)],
        "attraction" | "university" => &[(12, 40_000), (13, 20_000), (14, 10_000)],
        _ => &[],
    }
}

/// The page views of a `wikidata` tag: of "Q1" in "Q1;Q2". `QrankDb.get`
pub fn qrank_of(wikidata: &str, context: &Context) -> u64 {
    let first = wikidata.split(';').next().unwrap_or("");
    let mut number = first.chars();
    number.next();
    number.as_str().parse().map_or(0, |id| (context.qrank)(id))
}

/// `QrankDb.assignZoom`
pub fn assign_zoom(grading: &[(i32, u64)], qrank: u64) -> Option<i32> {
    grading.iter().find(|&&(_, least)| qrank >= least).map(|&(zoom, _)| zoom)
}

/// Metres: "569", "569.5", "569 m" or "569m", rounded. No other units.
pub fn parse_elevation(text: &str) -> Option<i64> {
    let text = text.trim_matches(|c| c <= ' ');
    let number = text.strip_suffix('m').unwrap_or(text);
    let number = number.trim_end_matches([' ', '\t', '\n', '\u{b}', '\u{c}', '\r']);
    // Without the unit there is nothing to trim, so this only allows spaces before an "m"
    let digits = number.strip_prefix(['+', '-']).unwrap_or(number);
    let (whole, decimals) = match digits.split_once('.') {
        Some((whole, decimals)) => (whole, Some(decimals)),
        None => (digits, None),
    };
    let all_digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if !all_digits(whole) || !decimals.is_none_or(|d| !d.is_empty() && all_digits(d)) {
        return None;
    }
    let rounded = (parse_double(number)? + 0.5).floor();
    (f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&rounded).then_some(rounded as i64)
}

/// `osmKindsIndex`: the kind of a POI and its detail ("" for none). The last rule that matches counts.
fn kind_of(tags: &Tags) -> Option<(&str, &str)> {
    let get = |key| value(tags, key);
    let amenity = get("amenity");
    let attraction = get("attraction");
    let boundary = get("boundary");
    let craft = get("craft");
    let historic = get("historic");
    let landuse = get("landuse");
    let leisure = get("leisure");
    let natural = get("natural");
    let highway = get("highway");
    let railway = get("railway");
    let aeroway = get("aeroway");
    let shop = get("shop");
    let tourism = get("tourism");

    // An initial set of tags we like. The Java names more here, but all others also match a rule below
    let mut kind = if historic.is_some() { Some("other") } else { None };

    // Boundary is most generic, so place early else we lose out
    // on nature_reserve detail versus all the protected_area
    kind = boundary.or(kind);

    // More specific kinds
    kind = historic.filter(|&h| h != "yes").or(kind);
    kind = tourism.or(kind);
    kind = shop.or(kind);
    kind = highway.or(kind);
    kind = railway.or(kind);
    kind = natural.or(kind);
    kind = leisure.or(kind);
    kind = landuse.or(kind);
    kind = aeroway.or(kind);
    kind = craft.or(kind);
    kind = attraction.or(kind);
    kind = amenity.or(kind);
    kind?;

    // National forests. The Java also names national parks of the Forest Service here, but the next rule
    // makes parks of them again
    if landuse == Some("forest")
        || (boundary == Some("protected_area")
            && tags.is("protect_class", &["6"])
            && tags.is("operator", &US_FOREST_OPERATORS))
    {
        kind = Some("forest");
    }

    // National parks
    if boundary == Some("national_park") {
        kind = Some(if is_national_park(tags) { "national_park" } else { "park" });
    }

    // Remaining things
    kind = natural.filter(|&v| v == "peak").or(kind);
    kind = highway.filter(|&v| v == "bus_stop").or(kind);
    kind = tourism.filter(|v| ["attraction", "camp_site", "hotel"].contains(v)).or(kind);
    kind = shop.filter(|v| ["grocery", "supermarket"].contains(v)).or(kind);
    kind = leisure.filter(|v| ["golf_course", "marina", "stadium", "park"].contains(v)).or(kind);
    if landuse == Some("military") {
        let military = get("military").filter(|v| ["naval_base", "airfield"].contains(v));
        kind = military.or(landuse);
    }
    kind = landuse.filter(|&v| v == "cemetery").or(kind);

    let mut detail = None;
    if aeroway == Some("aerodrome") {
        kind = aeroway;
        detail = get("aerodrome");
    }

    // Additional details for certain classes of POI
    detail = get("cuisine").or(get("religion")).or(get("sport")).or(detail);

    Some((kind?, detail.unwrap_or("")))
}

/// `pointZoomsIndex`
fn point_zoom(kind: &str, tags: &Tags) -> i32 {
    // The last rule that matches counts in the Java, so its order is turned round here.

    // Demote some unnamed point categories to very late zooms
    let is_late_without_name = matches!(
        kind,
        "atm"
            | "bbq"
            | "bench"
            | "bicycle_parking"
            | "bicycle_rental"
            | "bicycle_repair_station"
            | "boat_storage"
            | "bureau_de_change"
            | "car_rental"
            | "car_sharing"
            | "car_wash"
            | "charging_station"
            | "customs"
            | "drinking_water"
            | "fuel"
            | "harbourmaster"
            | "hunting_stand"
            | "karaoke_box"
            | "life_ring"
            | "money_transfer"
            | "motorcycle_parking"
            | "parking"
            | "picnic_table"
            | "post_box"
            | "ranger_station"
            | "recycling"
            | "sanitary_dump_station"
            | "shelter"
            | "shower"
            | "taxi"
            | "telephone"
            | "toilets"
            | "waste_basket"
            | "waste_disposal"
            | "water_point"
            | "watering_place"
            | "landmark"
            | "wayside_cross"
            | "dog_park"
            | "firepit"
            | "fishing"
            | "pitch"
            | "playground"
            | "slipway"
            | "swimming_area"
            | "alpine_hut"
            | "information"
            | "picnic_site"
            | "viewpoint"
            | "wilderness_hut"
    );
    if is_late_without_name && value(tags, "name").is_none() {
        return 16;
    }

    match kind {
        // Demote some unimportant point categories to very late zooms
        "clinic"
        | "dentist"
        | "doctors"
        | "social_facility"
        | "baby_hatch"
        | "childcare"
        | "car_sharing"
        | "bureau_de_change"
        | "emergency_phone"
        | "karaoke"
        | "karaoke_box"
        | "money_transfer"
        | "car_wash"
        | "hunting_stand"
        | "studio"
        | "boat_storage"
        | "gambling"
        | "adult_gaming_centre"
        | "sanitary_dump_station"
        | "animal"
        | "roller_coaster"
        | "summer_toboggan"
        | "carousel"
        | "amusement_ride"
        | "maze" => 16,
        "memorial" | "district" => 16,
        "pitch" | "playground" | "slipway" => 16,
        "scuba_diving" | "atv" | "motorcycle" | "snowmobile" | "art" | "bakery" | "beauty" | "bookmaker"
        | "books" | "butcher" | "car" | "car_parts" | "car_repair" | "clothes" | "computer"
        | "convenience" | "fashion" | "florist" | "garden_centre" | "gift" | "golf" | "greengrocer"
        | "grocery" | "hairdresser" | "hifi" | "jewelry" | "lottery" | "mobile_phone" | "newsagent"
        | "optician" | "perfumery" | "ship_chandler" | "stationery" | "tobacco" | "travel_agency" => 16,
        "artwork"
        | "hanami"
        | "trail_riding_station"
        | "bed_and_breakfast"
        | "chalet"
        | "guest_house"
        | "hostel" => 16,
        "bus_stop" => 17,

        // Promote important point categories to earlier zooms.
        // Emphasize large international airports earlier
        "aerodrome" if value(tags, "iata").is_some() => 11,
        "national_park" => 11,
        "hospital" => 12,
        "aerodrome" | "library" | "post_office" | "townhall" | "golf_course" | "marina" | "stadium"
        | "peak" => 13,
        // One would think University should be earlier, but there are lots of dinky node only places, so if the
        // university has a large area, it'll naturally improve its zoom in another section...
        "university" | "college" => 14,
        // Lots of pocket parks and NODE parks, show those later than rest of leisure
        "cemetery" | "park" | "supermarket" => 14,

        // Every point is zoom=15 at first
        _ => 15,
    }
}

/// Zooms by area: each step holds from its area on, up to the next one's.
type AreaSteps = &'static [(i64, i32)];

const ANY_AREA: AreaSteps = &[(10, 14), (500, 13), (2_000, 12), (10_000, 11)];
const SCHOOL_AREA: AreaSteps = &[(1, 16), (10, 15), (100, 14), (1_000, 13), (5_000, 12)];
const NATIONAL_PARK_AREA: AreaSteps = &[
    (1, 17),
    (250, 14),
    (1_000, 13),
    (5_000, 12),
    (20_000, 11),
    (100_000, 10),
    (250_000, 9),
    (2_000_000, 8),
    (10_000_000, 7),
    (25_000_000, 6),
    (300_000_000, 5),
];
const UNIVERSITY_AREA: AreaSteps = &[
    (1, 15),
    (5_000, 14),
    (20_000, 13),
    (50_000, 12),
    (100_000, 11),
    (150_000, 10),
    (250_000, 9),
    (5_000_000, 8),
    (20_000_000, 7),
];
const GREEN_AREA: AreaSteps = &[
    (1, 16),
    (10, 15),
    (250, 14),
    (1_000, 13),
    (5_000, 12),
    (15_000, 11),
    (250_000, 10),
    (1_000_000, 9),
    (4_000_000, 8),
    (10_000_000, 7),
];
const OTHER_LARGE_AREA: AreaSteps = &[
    (250, 14),
    (1_000, 13),
    (5_000, 12),
    (20_000, 11),
    (100_000, 10),
    (250_000, 9),
    (5_000_000, 8),
    (20_000_000, 7),
];

/// `namedPolygonZoomsIndex`. `area` is in units of 70 m² at the equator, `height` in metres, both cut to
/// whole numbers.
///
/// The Java's rules for areas from 0 on don't match an area below 1: its number test takes a 0 for "not a
/// number". So the steps above start at 1, and something tiny keeps the zoom of the rule before.
fn named_polygon_zoom(kind: &str, name: &str, area: i64, height: i64) -> i32 {
    let step =
        |steps: AreaSteps| steps.iter().rev().find(|&&(least, _)| area >= least).map(|&(_, zoom)| zoom);

    // Every named polygon is zoom=15 at first, larger ones earlier
    let mut zoom = step(ANY_AREA).unwrap_or(15);
    if kind == "playground" {
        zoom = 17;
    }
    if kind == "allotments" {
        zoom = match area {
            0 => zoom,
            1..=9 => 16,
            _ => 15,
        };
    }

    // Small but tall features should show up early as they have regional prominence.
    if (10..2_000).contains(&area) {
        zoom = match height {
            100.. => 11,
            20..100 => 12,
            10..20 => 13,
            _ => zoom,
        };
        // Clamp certain kind values so medium tall buildings don't crowd downtown areas
        let is_clamped = matches!(
            kind,
            "hotel"
                | "hostel"
                | "parking"
                | "bank"
                | "place_of_worship"
                | "jewelry"
                | "yes"
                | "restaurant"
                | "coworking_space"
                | "clothes"
                | "art"
                | "school"
        );
        if is_clamped && (20..100).contains(&height) {
            zoom = 13;
        }
        // Discount tall self storage buildings
        if kind == "storage_rental" {
            zoom = 14;
        }
        // Discount tall university buildings, require a related university landuse AOI
        if kind == "university" {
            zoom = 13;
        }
    }

    let steps = match kind {
        "cemetery" | "school" => SCHOOL_AREA,
        "national_park" => NATIONAL_PARK_AREA,
        "college" | "university" => UNIVERSITY_AREA,
        "forest" | "park" | "protected_area" | "nature_reserve" | "village_green" => GREEN_AREA,
        "aerodrome" | "golf_course" | "military" | "naval_base" | "stadium" | "zoo" => OTHER_LARGE_AREA,
        _ => &[],
    };
    zoom = step(steps).unwrap_or(zoom);

    // Hack for weird San Francisco university
    if matches!(kind, "college" | "university") && name == "Academy of Art University" {
        zoom = 14;
    }
    zoom
}

/// The zoom of a named polygon, with what the Java corrects after its rules.
fn polygon_zoom(source: &Source, kind: &str, name: &str) -> i32 {
    // 70 square metres at the equator, as a share of the world: about 4.4e-14
    const EQUATOR_METRES: f64 = 2.0 * std::f64::consts::PI * 6_378_137.0;
    let area = source.envelope_area / (70.0 / (EQUATOR_METRES * EQUATOR_METRES));
    let height = source.tags.get("height").and_then(parse_double).unwrap_or(0.0);
    let mut zoom = named_polygon_zoom(kind, name, area as i64, height as i64);

    if kind == "aerodrome" {
        zoom = if source.tags.has("iata") {
            // prioritize international airports over regional airports, but not tooooo early
            (zoom - 2).max(10)
        } else {
            // and show other airports only once their polygon begins to be visible
            zoom.max(12)
        };
    }

    // Discount wilderness areas within US national forests and parks
    if kind == "nature_reserve" && name.contains("Wilderness") {
        zoom += 1;
    }

    // very long text names should only be shown at later zooms
    if zoom < 14 {
        zoom += match java_length(name) {
            46.. => 2,
            31..46 => 1,
            _ => 0,
        };
    }
    zoom
}

pub fn process(source: &Source, context: &Context, out: &mut Vec<Feature>) {
    let tags = source.tags;
    // We only do POI display for points and named polygons
    let polygon_name = if source.can_be_polygon() { tags.get("name") } else { None };
    if !source.is_point() && polygon_name.is_none() {
        return;
    }
    let Some((kind, detail)) = kind_of(tags) else { return };

    // QRank may override minZoom entirely
    let grading = qrank_grading(kind);
    let qrank = match tags.get("wikidata") {
        Some(wikidata) if !grading.is_empty() => qrank_of(wikidata, context),
        _ => 0,
    };
    let min_zoom = assign_zoom(grading, qrank).unwrap_or_else(|| match polygon_name {
        Some(name) => polygon_zoom(source, kind, name),
        None => point_zoom(kind, tags),
    });

    let geom = if polygon_name.is_some() { Geom::PointOnSurface } else { Geom::Point };
    let mut feature = new_feature(source, Layer::Pois, geom);
    // all POIs should receive their IDs at all zooms
    // (there is no merging of POIs like with lines and polygons in other layers)
    feature.id = feature_id(source);
    feature
        .set("kind", kind)
        .set_text("kind_detail", Some(detail))
        // While other layers don't need min_zoom, POIs do for more predictable client-side label collisions
        // 512 px zooms versus 256 px logical zooms
        .set("min_zoom", i64::from(min_zoom) + 1)
        // Special airport only tag (to indicate if it's an airport with regular commercial flights)
        .set_text("iata", tags.get("iata"));
    if let Some(elevation) = tags.get("ele").and_then(parse_elevation) {
        feature.set("elevation", elevation);
    }
    feature.buffer = 8.0;
    feature.min_zoom = zoom(min_zoom);
    set_names(&mut feature, tags, 0);

    // Server sort features so client label collisions are pre-sorted
    feature.sort_key = min_zoom * 1000;

    // Even with the categorical zoom bucketing above, we end up with too dense a point feature spread in downtown
    // areas, so cull the labels which wouldn't label at earlier zooms than the max_zoom of 15
    feature.grid = Some(|zoom| (zoom <= 14).then_some(Grid { size: 8.0, limit: 1 }));
    out.push(feature);
}
