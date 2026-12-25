//! Ported from PoisTest.java. The names are the Java tests'.

use super::super::pois::{assign_zoom, parse_elevation, qrank_of};
use super::*;

cases! {
    simple: zoom 12, point(1.0, 1.0), ["amenity" = "school"]
        => ["kind" = "school"];
    bus_stop: zoom 15, point(1.0, 1.0), ["highway" = "bus_stop"]
        => ["kind" = "bus_stop", "min_zoom" = 18];
    allotments: zoom 15, square(1.0), ["landuse" = "allotments", "name" = "Kleingartenverein Kartoffel"]
        => ["kind" = "allotments"], ["kind" = "allotments", "min_zoom" = 16, "name" = "Kleingartenverein Kartoffel"];
    village_green: zoom 15, square(1.0), ["landuse" = "village_green", "name" = "Stadtpark Eiche"]
        => ["kind" = "village_green"], ["kind" = "village_green", "min_zoom" = 8, "name" = "Stadtpark Eiche"];
    playground: zoom 15, square(1.0), ["leisure" = "playground", "name" = "Spielwiese"]
        => ["kind" = "playground"], ["kind" = "playground", "min_zoom" = 18, "name" = "Spielwiese"];
    with_qrank: zoom 11, point(0.0, 0.0), ["aeroway" = "aerodrome", "name" = "SFO", "wikidata" = "Q8888"]
        => ["kind" = "aerodrome", "name" = "SFO", "min_zoom" = 11];
    with_qrank_poly: zoom 11, square(1.0), ["aeroway" = "aerodrome", "name" = "SFO", "wikidata" = "Q8888"]
        => ["kind" = "aerodrome"], ["kind" = "aerodrome", "name" = "SFO", "min_zoom" = 11];
    zoom_14_aerodrome_default: zoom 14, point(1.0, 1.0), ["aeroway" = "aerodrome"]
        => ["kind" = "aerodrome", "min_zoom" = 14];
    zoom_12_aerodrome_with_iata: zoom 12, point(1.0, 1.0), ["aeroway" = "aerodrome", "iata" = "LAX"]
        => ["kind" = "aerodrome", "min_zoom" = 12];
    zoom_13_hospital: zoom 13, point(1.0, 1.0), ["amenity" = "hospital"]
        => ["kind" = "hospital", "min_zoom" = 13];
    zoom_14_library: zoom 14, point(1.0, 1.0), ["amenity" = "library"]
        => ["kind" = "library", "min_zoom" = 14];
    zoom_15_university: zoom 15, point(1.0, 1.0), ["amenity" = "university"]
        => ["kind" = "university", "min_zoom" = 15];
    zoom_16_cafe: zoom 15, point(1.0, 1.0), ["amenity" = "cafe"]
        => ["kind" = "cafe", "min_zoom" = 16];
    zoom_14_peak: zoom 14, point(1.0, 1.0), ["natural" = "peak"]
        => ["kind" = "peak", "min_zoom" = 14];
    peak_elevation: zoom 14, point(1.0, 1.0), ["natural" = "peak", "ele" = "569"]
        => ["kind" = "peak", "min_zoom" = 14, "elevation" = 569];
    peak_elevation_decimal: zoom 14, point(1.0, 1.0), ["natural" = "peak", "ele" = "569.5"]
        => ["kind" = "peak", "min_zoom" = 14, "elevation" = 570];
    peak_elevation_meter_suffix: zoom 14, point(1.0, 1.0), ["natural" = "peak", "ele" = "569 m"]
        => ["kind" = "peak", "min_zoom" = 14, "elevation" = 569];
    peak_elevation_meter_suffix_without_whitespace: zoom 14, point(1.0, 1.0), ["natural" = "peak", "ele" = "569m"]
        => ["kind" = "peak", "min_zoom" = 14, "elevation" = 569];
    zoom_14_golf_course: zoom 14, point(1.0, 1.0), ["leisure" = "golf_course"]
        => ["kind" = "golf_course", "min_zoom" = 14];
    zoom_15_supermarket: zoom 15, point(1.0, 1.0), ["shop" = "supermarket"]
        => ["kind" = "supermarket", "min_zoom" = 15];
    zoom_16_attraction: zoom 15, point(1.0, 1.0), ["tourism" = "attraction"]
        => ["kind" = "attraction", "min_zoom" = 16];
    zoom_15_park_point: zoom 15, point(1.0, 1.0), ["leisure" = "park"]
        => ["kind" = "park", "min_zoom" = 15];
    zoom_15_cemetery: zoom 15, point(1.0, 1.0), ["landuse" = "cemetery"]
        => ["kind" = "cemetery", "min_zoom" = 15];
    zoom_14_stadium: zoom 14, point(1.0, 1.0), ["leisure" = "stadium"]
        => ["kind" = "stadium", "min_zoom" = 14];
    zoom_14_marina: zoom 14, point(1.0, 1.0), ["leisure" = "marina"]
        => ["kind" = "marina", "min_zoom" = 14];
    zoom_16_camp_site: zoom 15, point(1.0, 1.0), ["tourism" = "camp_site"]
        => ["kind" = "camp_site", "min_zoom" = 16];
    zoom_16_hotel: zoom 15, point(1.0, 1.0), ["tourism" = "hotel"]
        => ["kind" = "hotel", "min_zoom" = 16];
    zoom_14_post_office: zoom 14, point(1.0, 1.0), ["amenity" = "post_office"]
        => ["kind" = "post_office", "min_zoom" = 14];
    zoom_14_townhall: zoom 14, point(1.0, 1.0), ["amenity" = "townhall"]
        => ["kind" = "townhall", "min_zoom" = 14];
    zoom_15_college: zoom 15, point(1.0, 1.0), ["amenity" = "college"]
        => ["kind" = "college", "min_zoom" = 15];
    zoom_17_grocery_unnamed: zoom 15, point(1.0, 1.0), ["shop" = "grocery"]
        => ["kind" = "grocery", "min_zoom" = 17];
    zoom_7_national_park_default: zoom 7, square(0.4), ["boundary" = "national_park", "name" = "Yosemite", "protect_class" = "2"]
        => ["kind" = "national_park"], ["kind" = "national_park", "min_zoom" = 7, "name" = "Yosemite"];
    zoom_8_national_forest_usfs_operator: zoom 8, square(0.4), ["boundary" = "national_park", "name" = "Angeles National Forest", "operator" = "United States Forest Service"]
        => ["kind" = "park"], ["kind" = "park", "min_zoom" = 8, "name" = "Angeles National Forest"];
    zoom_16_naval_base: zoom 15, point(1.0, 1.0), ["landuse" = "military", "military" = "naval_base"]
        => ["kind" = "naval_base", "min_zoom" = 16];
    zoom_16_airfield: zoom 15, point(1.0, 1.0), ["landuse" = "military", "military" = "airfield"]
        => ["kind" = "airfield", "min_zoom" = 16];
    zoom_16_kind_detail_cuisine: zoom 15, point(1.0, 1.0), ["amenity" = "cafe", "cuisine" = "italian"]
        => ["kind" = "cafe", "kind_detail" = "italian", "min_zoom" = 16];
    zoom_16_kind_detail_religion: zoom 15, point(1.0, 1.0), ["amenity" = "place_of_worship", "religion" = "christian"]
        => ["kind" = "place_of_worship", "kind_detail" = "christian", "min_zoom" = 16];
    zoom_14_kind_detail_sport: zoom 15, point(1.0, 1.0), ["leisure" = "stadium", "sport" = "soccer"]
        => ["kind" = "stadium", "kind_detail" = "soccer", "min_zoom" = 14];
    zoom_14_aerodrome_detail: zoom 15, point(1.0, 1.0), ["aeroway" = "aerodrome", "aerodrome" = "international"]
        => ["kind" = "aerodrome", "kind_detail" = "international", "min_zoom" = 14];
    zoom_7_national_park_large_area: zoom 7, square(0.4), ["boundary" = "national_park", "name" = "Huge Park", "protect_class" = "2"]
        => ["kind" = "national_park"], ["kind" = "national_park", "min_zoom" = 7, "name" = "Huge Park"];
    zoom_13_aerodrome_large_polygon: zoom 13, square(0.4), ["aeroway" = "aerodrome", "name" = "Big Airport"]
        => ["kind" = "aerodrome"], ["kind" = "aerodrome", "min_zoom" = 13, "name" = "Big Airport"];
    zoom_11_aerodrome_polygon_with_iata: zoom 11, square(0.4), ["aeroway" = "aerodrome", "name" = "JFK", "iata" = "JFK"]
        => ["kind" = "aerodrome"], ["kind" = "aerodrome", "min_zoom" = 11, "name" = "JFK", "iata" = "JFK"];
    zoom_13_aerodrome_small_polygon_no_iata: zoom 13, square(0.020), ["aeroway" = "aerodrome", "name" = "Regional Airport"]
        => ["kind" = "aerodrome"], ["kind" = "aerodrome", "min_zoom" = 13, "name" = "Regional Airport"];
    zoom_8_university_large_area: zoom 8, square(0.4), ["amenity" = "university", "name" = "Large State University"]
        => ["kind" = "university"], ["kind" = "university", "min_zoom" = 8, "name" = "Large State University"];
    zoom_15_university_academy_of_art: zoom 15, square(0.4), ["amenity" = "university", "name" = "Academy of Art University"]
        => ["kind" = "university"], ["kind" = "university", "min_zoom" = 15, "name" = "Academy of Art University"];
    zoom_8_park_large_area: zoom 8, square(0.3), ["leisure" = "park", "name" = "Giant City Park"]
        => ["kind" = "park"], ["kind" = "park", "min_zoom" = 8, "name" = "Giant City Park"];
    zoom_12_park_medium_area: zoom 12, square(0.015), ["leisure" = "park", "name" = "Medium Park"]
        => ["kind" = "park"], ["kind" = "park", "min_zoom" = 12, "name" = "Medium Park"];
    zoom_13_cemetery_large_area: zoom 13, square(0.025), ["landuse" = "cemetery", "name" = "Large Cemetery"]
        => ["kind" = "cemetery"], ["kind" = "cemetery", "min_zoom" = 13, "name" = "Large Cemetery"];
    zoom_13_school_large_area: zoom 13, square(0.025), ["amenity" = "school", "name" = "Large School"]
        => ["kind" = "school"], ["kind" = "school", "min_zoom" = 13, "name" = "Large School"];
    zoom_13_nature_reserve_wilderness: zoom 13, square(0.015), ["leisure" = "nature_reserve", "name" = "Some Wilderness"]
        => ["kind" = "nature_reserve"], ["kind" = "nature_reserve", "min_zoom" = 13, "name" = "Some Wilderness"];
    zoom_8_forest_large_area: zoom 8, square(0.3), ["landuse" = "forest", "name" = "Big Forest"]
        => ["kind" = "forest"], ["kind" = "forest", "min_zoom" = 8, "name" = "Big Forest"];
    zoom_12_tall_building_100m_height: zoom 12, square(0.001), ["amenity" = "office", "name" = "Skyscraper", "height" = "100", "ele" = "100"]
        => ["kind" = "office", "min_zoom" = 12, "name" = "Skyscraper", "elevation" = 100];
    zoom_14_tall_hotel_clamped: zoom 14, square(0.001), ["tourism" = "hotel", "name" = "Tall Hotel", "height" = "50"]
        => ["kind" = "hotel", "min_zoom" = 14, "name" = "Tall Hotel"];
    zoom_15_tall_storage_rental: zoom 15, square(0.001), ["amenity" = "storage_rental", "name" = "Self Storage", "height" = "100"]
        => ["kind" = "storage_rental", "min_zoom" = 15, "name" = "Self Storage"];
    zoom_10_long_name_46chars: zoom 10, square(0.3), ["leisure" = "park", "name" = "This Is A Very Long Name For A Park That Goes On Forever"]
        => ["kind" = "park"], ["kind" = "park", "min_zoom" = 10, "name" = "This Is A Very Long Name For A Park That Goes On Forever"];
    zoom_8_medium_long_name_31chars: zoom 8, square(0.3), ["leisure" = "park", "name" = "Medium Length Park Name Here"]
        => ["kind" = "park"], ["kind" = "park", "min_zoom" = 8, "name" = "Medium Length Park Name Here"];
    zoom_17_unnamed_bench: zoom 15, point(1.0, 1.0), ["amenity" = "bench"]
        => ["kind" = "bench", "min_zoom" = 17];
    zoom_17_unnamed_atm: zoom 15, point(1.0, 1.0), ["amenity" = "atm"]
        => ["kind" = "atm", "min_zoom" = 17];
    zoom_17_unnamed_playground: zoom 15, point(1.0, 1.0), ["leisure" = "playground"]
        => ["kind" = "playground", "min_zoom" = 17];
    zoom_17_unnamed_viewpoint: zoom 15, point(1.0, 1.0), ["tourism" = "viewpoint"]
        => ["kind" = "viewpoint", "min_zoom" = 17];
    zoom_18_named_playground_polygon: zoom 15, square(0.0001), ["leisure" = "playground", "name" = "Fun Playground"]
        => ["kind" = "playground"], ["kind" = "playground", "min_zoom" = 18, "name" = "Fun Playground"];
    zoom_17_unnamed_car_repair: zoom 15, point(1.0, 1.0), ["shop" = "car_repair"]
        => ["kind" = "car_repair", "min_zoom" = 17];
    zoom_17_memorial: zoom 15, point(1.0, 1.0), ["historic" = "memorial"]
        => ["kind" = "memorial", "min_zoom" = 17];
    zoom_17_pitch: zoom 15, point(1.0, 1.0), ["leisure" = "pitch"]
        => ["kind" = "pitch", "min_zoom" = 17];
    zoom_17_bed_and_breakfast: zoom 15, point(1.0, 1.0), ["tourism" = "bed_and_breakfast"]
        => ["kind" = "bed_and_breakfast", "min_zoom" = 17];
    kind_military_no_specific_type: zoom 15, point(1.0, 1.0), ["landuse" = "military"]
        => ["kind" = "military", "min_zoom" = 16];
    kind_forest_from_landuse_forest: zoom 15, square(0.3), ["landuse" = "forest", "name" = "Test Forest"]
        => ["kind" = "forest"], ["kind" = "forest", "min_zoom" = 8, "name" = "Test Forest"];
    kind_forest_from_boundary_protected_area: zoom 15, square(0.3), ["boundary" = "protected_area", "protect_class" = "6", "operator" = "United States Forest Service", "name" = "Protected Forest"]
        => ["kind" = "forest"], ["kind" = "forest", "min_zoom" = 8, "name" = "Protected Forest"];
    kind_park_from_national_park_usfs: zoom 15, square(0.3), ["boundary" = "national_park", "operator" = "United States Forest Service", "name" = "National Forest Area"]
        => ["kind" = "park"], ["kind" = "park", "min_zoom" = 8, "name" = "National Forest Area"];
    kind_park_from_national_park_protection_title: zoom 15, square(0.3), ["boundary" = "national_park", "protect_class" = "6", "protection_title" = "National Forest", "name" = "Test National Forest"]
        => ["kind" = "park"], ["kind" = "park", "min_zoom" = 8, "name" = "Test National Forest"];
    kind_forest_from_landuse_forest_protect_class6: zoom 15, square(0.3), ["landuse" = "forest", "protect_class" = "6", "name" = "Protected Forest Area"]
        => ["kind" = "forest"], ["kind" = "forest", "min_zoom" = 8, "name" = "Protected Forest Area"];
    kind_forest_from_landuse_forest_usfs: zoom 15, square(0.3), ["landuse" = "forest", "operator" = "US Forest Service", "name" = "USFS Forest"]
        => ["kind" = "forest"], ["kind" = "forest", "min_zoom" = 8, "name" = "USFS Forest"];
    kind_park_from_national_park_boundary_conservation: zoom 15, square(0.3), ["boundary" = "national_park", "protection_title" = "Conservation Area", "name" = "Conservation Area"]
        => ["kind" = "park"], ["kind" = "park", "min_zoom" = 8, "name" = "Conservation Area"];
    kind_zoo_kind_from_leisure: zoom 15, point(1.0, 1.0), ["tourism" = "zoo"]
        => ["kind" = "zoo", "min_zoom" = 16];
    kind_pharmacy_generic: zoom 15, point(1.0, 1.0), ["amenity" = "pharmacy"]
        => ["kind" = "pharmacy", "min_zoom" = 16];
    kind_water_slide_generic: zoom 15, point(1.0, 1.0), ["attraction" = "water_slide"]
        => ["kind" = "water_slide", "min_zoom" = 16];
    kind_brewery_generic: zoom 15, point(1.0, 1.0), ["craft" = "brewery"]
        => ["kind" = "brewery", "min_zoom" = 16];
    kind_quarry_generic: zoom 15, point(1.0, 1.0), ["landuse" = "quarry"]
        => ["kind" = "quarry", "min_zoom" = 16];
    kind_garden_generic: zoom 15, point(1.0, 1.0), ["leisure" = "garden"]
        => ["kind" = "garden", "min_zoom" = 16];
    kind_beach_generic: zoom 15, point(1.0, 1.0), ["natural" = "beach"]
        => ["kind" = "beach", "min_zoom" = 16];
    kind_station_generic: zoom 15, point(1.0, 1.0), ["railway" = "station"]
        => ["kind" = "station", "min_zoom" = 16];
    kind_bakery_generic: zoom 15, point(1.0, 1.0), ["shop" = "bakery"]
        => ["kind" = "bakery", "min_zoom" = 17];
    kind_museum_generic: zoom 15, point(1.0, 1.0), ["tourism" = "museum"]
        => ["kind" = "museum", "min_zoom" = 16];
    kind_castle_generic: zoom 15, point(1.0, 1.0), ["historic" = "castle"]
        => ["kind" = "castle", "min_zoom" = 16];
    kind_protected_area_yes_value_skip_to_other: zoom 15, point(1.0, 1.0), ["historic" = "yes", "boundary" = "protected_area"]
        => ["kind" = "protected_area", "min_zoom" = 16];
    kind_protected_area_generic: zoom 15, point(1.0, 1.0), ["boundary" = "protected_area"]
        => ["kind" = "protected_area", "min_zoom" = 16];
    kind_protected_area_from_boundary: zoom 15, square(0.3), ["boundary" = "protected_area", "name" = "Protected Area"]
        => ["kind" = "protected_area", "min_zoom" = 8, "name" = "Protected Area"];
    kind_nature_reserve_from_leisure: zoom 15, square(0.3), ["leisure" = "nature_reserve", "name" = "Nature Reserve"]
        => ["kind" = "nature_reserve"], ["kind" = "nature_reserve", "min_zoom" = 8, "name" = "Nature Reserve"];
    kind_recreation_ground_from_landuse: zoom 15, point(1.0, 1.0), ["landuse" = "recreation_ground"]
        => ["kind" = "recreation_ground", "min_zoom" = 16];
    kind_winter_sports_from_landuse: zoom 15, point(1.0, 1.0), ["landuse" = "winter_sports"]
        => ["kind" = "winter_sports", "min_zoom" = 16];
}

#[test]
fn peak_elevation_non_meter_unit_omitted() {
    let features = process(&point(1.0, 1.0), &[("natural", "peak"), ("ele", "569 ft")]);
    assert_features(14, &features, &[&[("kind", &"peak"), ("elevation", &"<null>")]]);
}

/// QrankDbTest.java
#[test]
fn qrank_of_a_wikidata_tag() {
    let context = Context { qrank: &|id| id * 10 };
    assert_eq!(qrank_of("Q1", &context), 10);
    assert_eq!(qrank_of("Q1;Q2", &context), 10);
    for odd in ["", ";", "Q", "Q-1", "Q1 ", "Qq", "ü", "Q99999999999999999999"] {
        assert_eq!(qrank_of(odd, &context), 0, "{odd}");
    }
}

/// QrankDbTest.java
#[test]
fn qrank_grading_gives_zooms() {
    let grading = [(10, 50_000), (12, 20_000), (13, 10_000)];
    assert_eq!(assign_zoom(&grading, 50_000), Some(10));
    assert_eq!(assign_zoom(&grading, 49_999), Some(12));
    assert_eq!(assign_zoom(&grading, 10_000), Some(13));
    assert_eq!(assign_zoom(&grading, 9_999), None);
}

#[test]
fn elevations() {
    for (text, metres) in
        [("569", 569), ("569.5", 570), ("569 m", 569), ("569m", 569), ("-3.5", -3), ("+7", 7)]
    {
        assert_eq!(parse_elevation(text), Some(metres), "{text}");
    }
    for text in ["", "m", "569 ft", "1,5", "5.", "1e3", "--5", "99999999999", "ü"] {
        assert_eq!(parse_elevation(text), None, "{text}");
    }
}
