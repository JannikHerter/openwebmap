//! Ported from PlacesTest.java. The names are the Java tests'.

use super::*;

cases! {
    simple: zoom 12, point(1.0, 1.0), ["place" = "suburb", "name" = "Whoville"]
        => ["kind" = "neighbourhood"];
    test_min_max_label_country: zoom 12, point(1.0, 1.0), ["place" = "country", "wikidata" = "Q30", "name" = "US"]
        => ["_minzoom" = 1, "_maxzoom" = 5, "kind" = "country"];
    test_min_max_label_country_not_found: zoom 12, point(1.0, 1.0), ["place" = "country", "wikidata" = "Q-some-wikidata", "name" = "some-name"]
        => ["_minzoom" = 5, "_maxzoom" = 8, "kind" = "country"];
    test_min_max_label_country_no_match: zoom 12, point(1.0, 1.0), ["place" = "country", "wikidata" = "Q999", "name" = "XX"]
        => ["_minzoom" = 5, "_maxzoom" = 8, "kind" = "country"];
    test_min_max_label_region: zoom 12, point(-119.9583, 37.2221), ["place" = "state", "wikidata" = "Q99", "name" = "CA"]
        => ["_minzoom" = 3, "_maxzoom" = 7, "kind" = "region"];
    test_min_max_label_region_no_match: zoom 12, point(-119.9583, 37.2221), ["place" = "state", "wikidata" = "Q999", "name" = "XX"]
        => ["_minzoom" = 8, "_maxzoom" = 11, "kind" = "region"];
    test_min_max_label_populated_place: zoom 12, point(1.0, 1.0), ["place" = "city", "wikidata" = "Q72", "name" = "Zürich"]
        => ["_minzoom" = 4, "kind" = "locality", "population_rank" = 12];
    test_min_max_label_populated_place_no_match: zoom 12, point(1.0, 1.0), ["place" = "city", "wikidata" = "Q999", "name" = "XX"]
        => ["_minzoom" = 8, "kind" = "locality"];
    test_locality_population_osm: zoom 13, point(1.0, 1.0), ["place" = "locality", "name" = "Localityville", "population" = "1111"]
        => ["kind" = "locality", "kind_detail" = "locality", "population" = 1111];
    test_locality_no_population_osm: zoom 14, point(1.0, 1.0), ["place" = "locality", "name" = "Localityville"]
        => ["kind" = "locality", "kind_detail" = "locality", "population" = 1000];
    test_hamlet_osm: zoom 14, point(1.0, 1.0), ["place" = "hamlet", "name" = "Hamletville"]
        => ["kind" = "locality", "kind_detail" = "hamlet", "population" = 200];
    test_isolated_dwelling_osm: zoom 14, point(1.0, 1.0), ["place" = "isolated_dwelling", "name" = "Isolatedville"]
        => ["kind" = "locality", "kind_detail" = "isolated_dwelling", "population" = 100];
    test_farm_osm: zoom 14, point(1.0, 1.0), ["place" = "farm", "name" = "Farmville"]
        => ["kind" = "locality", "kind_detail" = "farm", "population" = 50];
    test_allotments_osm: zoom 14, point(1.0, 1.0), ["place" = "allotments", "name" = "Allotmentville"]
        => ["kind" = "locality", "kind_detail" = "allotments", "population" = 1000];
    test_locality_no_population_has_correct_min_zoom: zoom 7, point(2.5892, 7.3321), ["place" = "locality", "name" = "Place Mahiouindo"]
        => ["_minzoom" = 12, "_maxzoom" = 15, "kind" = "locality", "kind_detail" = "locality"];
    test_locality_no_population_min_zoom: zoom 12, point(2.5892, 7.3321), ["place" = "locality", "name" = "Place Mahiouindo"]
        => ["kind" = "locality", "kind_detail" = "locality", "min_zoom" = 13, "population" = 1000];
    test_city_with_population_visible_at_zoom7: zoom 7, point(2.5892, 7.3632), ["place" = "city", "name" = "Kétou", "population" = "160000"]
        => ["kind" = "locality", "kind_detail" = "city", "min_zoom" = 8, "population" = 160000];
    test_city_without_population_has_correct_min_zoom: zoom 8, point(2.5892, 7.3632), ["place" = "city", "name" = "Some City"]
        => ["_minzoom" = 8, "kind" = "locality", "kind_detail" = "city", "population" = 5000];
    test_ouidah_with_wikidata_visible_at_zoom6: zoom 6, point(2.0854, 6.3616), ["place" = "city", "name" = "Ouidah", "population" = "160000", "wikidata" = "Q850031"]
        => ["kind" = "locality", "kind_detail" = "city", "population" = 160000];
}

// Not in the Java's tests: there it has a last zoom before its first
cases! {
    country_with_a_towns_wikidata: zoom 6, point(1.0, 1.0),
        ["place" = "country", "name" = "A", "wikidata" = "Q850031"] => ;
}
