//! Ported from WaterTest.java.

use super::*;

cases! {
    simple: zoom 15, triangle(), ["leisure" = "swimming_pool"] => ["kind" = "swimming_pool"];
    kind_fountain: zoom 15, triangle(), ["amenity" = "fountain"] => ["kind" = "fountain"];
    kind_river: zoom 9, a_line(), ["waterway" = "river"] => ["kind" = "river"];
    kind_dam: zoom 15, a_line(), ["waterway" = "dam"] => ;
    ocean_label: zoom 12, point(1.0, 1.0), ["place" = "ocean", "name" = "a"] => ["kind" = "ocean"];
}

// Not in the Java's tests. A named area with natural=* is a POI too, whatever its value
cases! {
    lake_with_name: zoom 15, triangle(), ["natural" = "water", "water" = "pond", "name" = "See"]
        => ["kind" = "water", "min_zoom" = 12, "name" = "See"],
           ["kind" = "water", "kind_detail" = "lake", "_minzoom" = 6, "name" = "<null>"],
           ["kind" = "water", "kind_detail" = "lake", "_minzoom" = 7, "min_zoom" = 8, "name" = "See"];
    bay_has_only_a_label: zoom 15, triangle(), ["natural" = "bay", "name" = "Bucht"]
        => ["kind" = "bay", "min_zoom" = 12], ["kind" = "bay", "min_zoom" = 8, "name" = "Bucht"];
    covered_water: zoom 15, triangle(), ["natural" = "water", "covered" = "yes"] => ;
    boats_make_a_canal_important: zoom 15, a_line(), ["waterway" = "canal", "boat" = "yes", "layer" = "-1"]
        => ["kind" = "canal", "_minzoom" = 9, "layer" = -1];
}
