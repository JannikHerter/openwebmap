package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.categoryOf
import org.openwebmap.app.core.model.levelParts

/*
 * "At this place": the shops, cafés and services inside a venue, from the geocoder's /inside
 * (apps/geocoder/src/venues.rs). A port of the web app's apps/web/src/place/inside.ts.
 */

/** Kinds of places with contents worth listing (the geocoder's venues::group_of). */
private val VENUES = setOf(
    "shop=mall",
    "shop=department_store",
    "building=train_station",
    "public_transport=station",
    "railway=station",
    "aeroway=aerodrome",
    "aeroway=terminal",
    "tourism=museum",
    "tourism=zoo",
    "tourism=theme_park",
    "amenity=hospital",
    "amenity=university",
    "amenity=exhibition_centre",
    "amenity=conference_centre",
    "leisure=stadium",
)

fun isVenue(place: Place): Boolean =
    place.osmType != null && place.osmId != null && !place.isPin && place.category in VENUES

/** The venue found (the box around all its parts) and the places inside, most important first. */
data class Inside(val box: BBox, val places: List<Place>)

/** At most this many places come back (the geocoder's limit). */
const val MAX_INSIDE = 200

enum class InsideKind { FOOD, SHOPS, SIGHTS, ART, TOILETS, OTHER }

private val directoryCategories = listOf(Category.RESTAURANT, Category.CAFE, Category.BAR, Category.SIGHTS, Category.TOILETS)

/** Reuse Nearby's OSM tags, keeping artworks and memorials separate from attractions. */
fun insideKind(place: Place): InsideKind = when (categoryOf(place, directoryCategories)) {
    Category.RESTAURANT, Category.CAFE, Category.BAR -> InsideKind.FOOD
    Category.SIGHTS -> InsideKind.SIGHTS
    Category.TOILETS -> InsideKind.TOILETS
    else -> when {
        place.category?.startsWith("shop=") == true -> InsideKind.SHOPS
        place.category == "tourism=artwork" || place.category == "historic=memorial" -> InsideKind.ART
        else -> InsideKind.OTHER
    }
}

/** Filter only the loaded directory, preserving the geocoder's order within each floor. */
fun Inside.filteredFloors(query: String, kind: InsideKind?): List<FloorGroup> {
    val name = normalize(query.trim())
    return groupByFloor(places.filter {
        (kind == null || insideKind(it) == kind) && (name.isEmpty() || normalize(it.name).contains(name))
    })
}

private val LEVEL = Regex("^-?\\d+(\\.\\d+)?$")

/** The single levels of an OSM `level` value: "0;1" → ["0", "1"], "-1" → ["-1"]. */
fun levelsOfPlace(place: Place): List<String> =
    place.tags["level"]?.let(::levelParts)?.distinct()?.filter { LEVEL.matches(it) }.orEmpty()

/** One floor's places; `level` null: places without a (usable) level. */
data class FloorGroup(val level: String?, val places: List<Place>)

/**
 * The places by floor, lowest first, places without a level last. A place on several levels
 * is listed under its lowest one; within a floor the order stays (most important first).
 */
fun groupByFloor(places: List<Place>): List<FloorGroup> {
    val groups = LinkedHashMap<String?, MutableList<Place>>()
    for (p in places) {
        val level = levelsOfPlace(p).minByOrNull { it.toDouble() }
        groups.getOrPut(level) { ArrayList() } += p
    }
    return groups.map { (level, list) -> FloorGroup(level, list) }
        .sortedWith(compareBy<FloorGroup> { it.level == null }.thenBy { it.level?.toDouble() ?: 0.0 })
}

@Serializable
internal data class InsideVenue(val osm: String = "", val name: String? = null, val bbox: List<Double> = emptyList(), val parts: Int = 1)

@Serializable
internal data class InsideResponse(val features: List<PhotonFeature> = emptyList(), val venue: InsideVenue? = null)
