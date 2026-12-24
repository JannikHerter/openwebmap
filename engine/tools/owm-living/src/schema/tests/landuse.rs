//! Ported from LanduseTest.java. The names are the Java tests'.

use super::*;

cases! {
    test_from_tag_aeroway_1: zoom 15, triangle(), ["aeroway" = "aerodrome"] => ["kind" = "aerodrome"];
    test_from_tag_aeroway_2: zoom 15, triangle(), ["aeroway" = "runway"] => ["kind" = "runway"];
    test_from_tag_aeroway_3: zoom 15, triangle(), ["area:aeroway" = "runway"] => ["kind" = "runway"];
    test_from_tag_aeroway_4: zoom 15, triangle(), ["area:aeroway" = "taxiway"] => ["kind" = "taxiway"];
    test_aerodrome_over_industrial: zoom 15, triangle(), ["aeroway" = "aerodrome", "landuse" = "industrial"]
        => ["kind" = "aerodrome"];
    test_from_tag_amenity_1: zoom 15, triangle(), ["amenity" = "hospital"] => ["kind" = "hospital"];
    test_from_tag_amenity_2: zoom 15, triangle(), ["amenity" = "school"] => ["kind" = "school"];
    test_from_tag_amenity_3: zoom 15, triangle(), ["amenity" = "kindergarten"] => ["kind" = "kindergarten"];
    test_from_tag_amenity_4: zoom 15, triangle(), ["amenity" = "university"] => ["kind" = "university"];
    test_from_tag_amenity_5: zoom 15, triangle(), ["amenity" = "college"] => ["kind" = "college"];
    test_from_tag_landuse_1: zoom 15, triangle(), ["landuse" = "recreation_ground"] => ["kind" = "recreation_ground"];
    test_from_tag_landuse_2: zoom 15, triangle(), ["landuse" = "industrial"] => ["kind" = "industrial"];
    test_from_tag_landuse_3: zoom 15, triangle(), ["landuse" = "railway"] => ["kind" = "railway"];
    test_from_tag_landuse_4: zoom 15, triangle(), ["landuse" = "cemetery"] => ["kind" = "cemetery"];
    test_from_tag_landuse_5: zoom 15, triangle(), ["landuse" = "commercial"] => ["kind" = "commercial"];
    test_from_tag_landuse_6: zoom 15, triangle(), ["landuse" = "grass"] => ["kind" = "grass"];
    test_from_tag_landuse_7: zoom 15, triangle(), ["landuse" = "farmland"] => ["kind" = "farmland"];
    test_from_tag_landuse_8: zoom 15, triangle(), ["landuse" = "residential"] => ["kind" = "residential"];
    test_from_tag_landuse_9: zoom 15, triangle(), ["landuse" = "military"] => ["kind" = "military"];
    test_from_tag_landuse_10: zoom 15, triangle(), ["landuse" = "village_green"] => ["kind" = "village_green"];
    test_from_tag_landuse_11: zoom 15, triangle(), ["landuse" = "allotments"] => ["kind" = "allotments"];
    test_from_tag_landuse_12: zoom 15, triangle(), ["landuse" = "forest"] => ["kind" = "forest"];
    test_from_tag_landuse_13: zoom 15, triangle(), ["landuse" = "meadow"] => ["kind" = "meadow"];
    test_from_tag_landuse_14: zoom 15, triangle(), ["landuse" = "grass"] => ["kind" = "grass"];
    test_from_tag_leisure_1: zoom 15, triangle(), ["leisure" = "park"] => ["kind" = "park"];
    test_from_tag_leisure_2: zoom 15, triangle(), ["leisure" = "garden"] => ["kind" = "garden"];
    test_from_tag_leisure_3: zoom 15, triangle(), ["leisure" = "golf_course"] => ["kind" = "golf_course"];
    test_from_tag_leisure_4: zoom 15, triangle(), ["leisure" = "dog_park"] => ["kind" = "dog_park"];
    test_from_tag_leisure_5: zoom 15, triangle(), ["leisure" = "playground"] => ["kind" = "playground"];
    test_from_tag_leisure_6: zoom 15, triangle(), ["leisure" = "pitch"] => ["kind" = "pitch"];
    test_from_tag_leisure_7: zoom 15, triangle(), ["leisure" = "nature_reserve"] => ["kind" = "nature_reserve"];
    test_from_tag_man_made: zoom 15, triangle(), ["man_made" = "pier"]
        => ["kind" = "pier"];
    test_from_tag_natural_1: zoom 15, triangle(), ["natural" = "beach"] => ["kind" = "beach"];
    test_from_tag_natural_2: zoom 15, triangle(), ["natural" = "wood"] => ["kind" = "wood"];
    test_from_tag_natural_3: zoom 15, triangle(), ["natural" = "glacier"] => ["kind" = "glacier"];
    test_from_tag_natural_4: zoom 15, triangle(), ["natural" = "grassland"] => ["kind" = "grassland"];
    test_from_tag_natural_5: zoom 15, triangle(), ["waterway" = "dam"] => ["kind" = "dam"];
    test_from_tag_natural_6: zoom 15, triangle(), ["natural" = "scrub"] => ["kind" = "scrub"];
    test_from_tag_natural_7: zoom 15, triangle(), ["natural" = "sand"] => ["kind" = "sand"];
    test_from_tag_natural_8: zoom 15, triangle(), ["natural" = "wetland"] => ["kind" = "wetland"];
    test_from_tag_natural_9: zoom 15, triangle(), ["natural" = "bare_rock"] => ["kind" = "bare_rock"];
    test_from_tag_highway: zoom 15, triangle(), ["area" = "yes", "highway" = "pedestrian"]
        => ["kind" = "pedestrian"];
    test_from_tag_railway: zoom 15, triangle(), ["railway" = "platform"]
        => ["kind" = "platform"];
    test_from_tag_tourism: zoom 15, triangle(), ["tourism" = "zoo"]
        => ["kind" = "zoo"];
    test_from_tag_military_1: zoom 15, triangle(), ["landuse" = "military", "military" = "naval_base"] => ["kind" = "naval_base"];
    test_from_tag_military_2: zoom 15, triangle(), ["landuse" = "military", "military" = "airfield"] => ["kind" = "airfield"];
    test_remapping_to_industrial: zoom 15, triangle(), ["landuse" = "brownfield"]
        => ["kind" = "industrial"];
    test_remapping_to_farmland_1: zoom 15, triangle(), ["landuse" = "orchard"] => ["kind" = "farmland"];
    test_remapping_to_farmland_2: zoom 15, triangle(), ["landuse" = "farmyard"] => ["kind" = "farmland"];
    test_remapping_to_pedestrian_1: zoom 15, triangle(), ["man_made" = "bridge"] => ["kind" = "pedestrian"];
    test_remapping_to_pedestrian_2: zoom 15, triangle(), ["area" = "yes", "highway" = "footway"] => ["kind" = "pedestrian"];
    test_remapping_to_other: zoom 15, triangle(), ["place" = "neighbourhood"]
        => ["kind" = "other"];
    test_remapping_to_park_1: zoom 15, triangle(), ["boundary" = "national_park"] => ["kind" = "park"];
    test_remapping_to_park_2: zoom 15, triangle(), ["boundary" = "national_park", "operator" = "United States Forest Service", "protect_class" = "2"] => ["kind" = "park"];
    test_remapping_to_park_3: zoom 15, triangle(), ["boundary" = "national_park", "operator" = "United States Forest Service", "operator:en" = "Parks Canada"] => ["kind" = "park"];
    test_remapping_to_park_4: zoom 15, triangle(), ["boundary" = "national_park", "operator" = "United States Forest Service", "designation" = "national_park"] => ["kind" = "park"];
    test_remapping_to_park_5: zoom 15, triangle(), ["boundary" = "national_park", "operator" = "United States Forest Service", "protection_title" = "National Park"] => ["kind" = "park"];
    test_remapping_to_park_6: zoom 15, triangle(), ["boundary" = "national_park", "protection_title" = "Conservation Area", "protect_class" = "2"] => ["kind" = "park"];
    test_remapping_to_park_7: zoom 15, triangle(), ["boundary" = "national_park", "protection_title" = "Conservation Area", "operator:en" = "Parks Canada"] => ["kind" = "park"];
    test_remapping_to_park_8: zoom 15, triangle(), ["boundary" = "national_park", "protection_title" = "Conservation Area", "designation" = "national_park"] => ["kind" = "park"];
    test_remapping_to_park_9: zoom 15, triangle(), ["boundary" = "national_park", "protection_title" = "Conservation Area", "operator" = "United States National Park Service"] => ["kind" = "park"];
    test_remapping_to_forest_1: zoom 15, triangle(), ["boundary" = "protected_area", "protect_class" = "6", "operator" = "United States Forest Service"] => ["kind" = "forest"];
    test_remapping_to_forest_2: zoom 15, triangle(), ["boundary" = "protected_area", "protect_class" = "6", "operator" = "US Forest Service"] => ["kind" = "forest"];
    test_remapping_to_forest_3: zoom 15, triangle(), ["boundary" = "protected_area", "protect_class" = "6", "operator" = "U.S. Forest Service"] => ["kind" = "forest"];
    test_remapping_to_forest_4: zoom 15, triangle(), ["boundary" = "protected_area", "protect_class" = "6", "operator" = "USDA Forest Service"] => ["kind" = "forest"];
    test_remapping_to_forest_5: zoom 15, triangle(), ["boundary" = "protected_area", "protect_class" = "6", "operator" = "United States Department of Agriculture"] => ["kind" = "forest"];
    test_remapping_to_forest_6: zoom 15, triangle(), ["boundary" = "protected_area", "protect_class" = "6", "operator" = "US National Forest Service"] => ["kind" = "forest"];
    test_remapping_to_forest_7: zoom 15, triangle(), ["boundary" = "protected_area", "protect_class" = "6", "operator" = "United State Forest Service"] => ["kind" = "forest"];
    test_remapping_to_forest_8: zoom 15, triangle(), ["boundary" = "protected_area", "protect_class" = "6", "operator" = "U.S. National Forest Service"] => ["kind" = "forest"];
    test_national_park_1: zoom 15, triangle(), ["boundary" = "national_park", "protect_class" = "2"] => ["kind" = "national_park"];
    test_national_park_2: zoom 15, triangle(), ["boundary" = "national_park", "protect_class" = "3"] => ["kind" = "national_park"];
    test_national_park_3: zoom 15, triangle(), ["boundary" = "national_park", "operator" = "United States National Park Service"] => ["kind" = "national_park"];
    test_national_park_4: zoom 15, triangle(), ["boundary" = "national_park", "operator" = "National Park Service"] => ["kind" = "national_park"];
    test_national_park_5: zoom 15, triangle(), ["boundary" = "national_park", "operator" = "U.S. National Park Service"] => ["kind" = "national_park"];
    test_national_park_6: zoom 15, triangle(), ["boundary" = "national_park", "operator" = "US National Park service"] => ["kind" = "national_park"];
    test_national_park_7: zoom 15, triangle(), ["boundary" = "national_park", "operator:en" = "Parks Canada"] => ["kind" = "national_park"];
    test_national_park_8: zoom 15, triangle(), ["boundary" = "national_park", "designation" = "national_park"] => ["kind" = "national_park"];
    test_national_park_9: zoom 15, triangle(), ["boundary" = "national_park", "protection_title" = "National Park"] => ["kind" = "national_park"];
}
