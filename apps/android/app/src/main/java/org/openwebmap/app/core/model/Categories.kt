package org.openwebmap.app.core.model

/** "Nearby" categories: the same ids and search filters as the web app's ui/categories.ts. */
enum class Category(
    /** OSM key:value filters for the search index (`osm_tag`). */
    val osmTags: List<String>,
) {
    RESTAURANT(listOf("amenity:restaurant", "amenity:fast_food", "amenity:food_court")),
    CAFE(listOf("amenity:cafe", "shop:bakery", "amenity:ice_cream")),
    SUPERMARKET(listOf("shop:supermarket", "shop:convenience", "shop:greengrocer")),
    FUEL(listOf("amenity:fuel")),
    CHARGING(listOf("amenity:charging_station")),
    PARKING(listOf("amenity:parking")),
    PHARMACY(listOf("amenity:pharmacy", "shop:chemist")),
    HOTEL(listOf("tourism:hotel", "tourism:hostel", "tourism:guest_house", "tourism:motel")),
    ATM(listOf("amenity:atm")),
    TOILETS(listOf("amenity:toilets")),
}
