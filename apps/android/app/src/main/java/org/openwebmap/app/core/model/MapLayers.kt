package org.openwebmap.app.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.add
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.openwebmap.app.core.geo.LngLat
import kotlin.math.abs

/*
 * The map layers the user switches on and off, a port of the web app's map/layers.ts (the base
 * layer, traffic and the rain radar are older settings of their own), and the indoor levels of
 * its map/indoor.ts.
 */

/** Years the Dutch aerial photo archive offers (apps/places HISTORIC_YEARS). */
val IMAGERY_YEARS = listOf(2016, 2018, 2020, 2022, 2024)

@Serializable
data class MapLayers(
    /** Hillshade. */
    val terrain: Boolean = false,
    val contours: Boolean = false,
    /** Waymarked hiking and cycling routes (OSM route relations). */
    val hiking: Boolean = false,
    val cycling: Boolean = false,
    /** Public transport lines and stations over a dimmed map (web: map/transitLayer.ts). */
    val transit: Boolean = false,
    /** Indoor maps (rooms and corridors by level) at high zoom. */
    val indoor: Boolean = false,
    /** Aerial photos of an earlier year (Netherlands only), 0 = the current ones. */
    val imageryYear: Int = 0,
    /** Where open street-level photos exist (Panoramax); a tap on one opens the nearest. */
    val streetPhotos: Boolean = false,
    /** Air quality measured at stations (Germany, Belgium): a dot per station. */
    val air: Boolean = false,
    /** Official weather warnings as areas in the colour of their severity. */
    val warnings: Boolean = false,
    /** Ski pistes and lifts (web: ski/PisteLayer.tsx). */
    val pistes: Boolean = false,
    /** The hiking map's lifts without its routes, which a region doesn't have ([offline]). */
    @Transient val lifts: Boolean = false,
    /** The cycling map's tracks and lanes without its routes, the same way. */
    @Transient val cycleways: Boolean = false,
    /** How hard paths are, huts and water of the hiking map, the same way. */
    @Transient val trails: Boolean = false,
) {
    /** A stored choice made sound (an older or garbled value). */
    fun checked(): MapLayers = if (imageryYear == 0 || imageryYear in IMAGERY_YEARS) this else copy(imageryYear = 0)

    /** What a downloaded region has of them. Relief, routes and the rest come from the server. */
    fun offline(): MapLayers = copy(terrain = false, hiking = false, cycling = false, indoor = false, transit = false, lifts = hiking, cycleways = cycling, trails = hiking)

    /** The groups of the style's optional layers that are on (`metadata["owm:layer"]`). */
    val styleGroups: Set<String>
        get() = buildSet {
            if (terrain) add("terrain")
            if (hiking) add("hiking")
            if (cycling) add("cycling")
            // (web: cycling/CyclewayLayer.tsx)
            if (cycling || cycleways) add("cycleways")
            // (web: hiking/TrailLayer.tsx)
            if (hiking || trails) add("trails")
            if (transit) add("transit")
            if (indoor) add("indoor")
            if (pistes) add("pistes")
            // (those that carry people on foot, on the hiking map too)
            if (pistes || hiking || lifts) add("lifts")
        }
}

/** OSM `level` values ("0", "-1;0", "1") → the single levels, lowest first. */
fun levelsOf(values: List<String>): List<String> {
    val all = LinkedHashSet<String>()
    for (v in values) for (part in v.split(';')) if (part.isNotBlank()) all += part.trim()
    return all.sortedWith { a, b ->
        val x = a.toDoubleOrNull() ?: Double.NaN
        val y = b.toDoubleOrNull() ?: Double.NaN
        // (JavaScript's Number(a) - Number(b) || a.localeCompare(b): NaN counts as "equal")
        val byNumber = if (x.isNaN() || y.isNaN()) 0 else x.compareTo(y)
        if (byNumber != 0) byNumber else a.compareTo(b)
    }
}

/**
 * The ground floor, or the one nearest it (-1 under a street, 1 over an arcade). Levels that
 * aren't a number ("-3-2", "UG") only when there is no other.
 */
fun nearestGround(levels: List<String>): String? =
    levels.filter { it.toDoubleOrNull()?.isFinite() == true }.minByOrNull { abs(it.toDouble()) } ?: levels.firstOrNull()

/** The level shown: the chosen one if it is here, else the one nearest the ground. */
fun shownLevel(levels: List<String>, chosen: String): String? = if (chosen in levels) chosen else nearestGround(levels)

/** Whether an OSM `level` value ("0", "-1;0") includes `level`. */
fun isOnLevel(value: String, level: String): Boolean = value.split(';').any { it.trim() == level }

/** Polygons, each its rings, each ring its points (GeoJSON's MultiPolygon coordinates). */
typealias Polygons = List<List<List<LngLat>>>

/** A feature of the indoor tiles, as `querySourceFeatures` gives it (its areas only). */
data class IndoorFeature(val level: String, val indoor: String?, val name: String?, val polygons: Polygons)

/** A room more than about 2 km from the point, by a corner of it (degrees at our latitudes). */
fun farFrom(polygons: Polygons, at: LngLat): Boolean {
    val corner = polygons.firstOrNull()?.firstOrNull()?.firstOrNull() ?: return false
    return abs(corner.lon - at.lon) > 0.03 || abs(corner.lat - at.lat) > 0.02
}

private fun expr(vararg parts: JsonElement) = JsonArray(parts.toList())

private fun text(value: String) = JsonPrimitive(value)

/**
 * Per name, `within` the rooms of that name: POIs of that name in one of them. (A `within`
 * per room: MapLibre Native's Java expressions take a Polygon only, the web a MultiPolygon.)
 */
private fun inRooms(rooms: Map<String, Polygons>): JsonArray = buildJsonArray {
    add("match")
    add(expr(text("get"), text("name")))
    for (name in rooms.keys.sorted()) {
        add(name)
        val within = rooms.getValue(name).map { polygon ->
            val rings = JsonArray(polygon.map { ring -> JsonArray(ring.map { expr(JsonPrimitive(it.lon), JsonPrimitive(it.lat)) }) })
            expr(text("within"), buildJsonObject { put("type", "Polygon"); put("coordinates", rings) })
        }
        add(within.singleOrNull() ?: JsonArray(listOf(text("any")) + within))
    }
    add(false)
}

/**
 * The basemap POIs of shops and the like mapped as rooms on another floor than `shown`
 * (the basemap has no `level`): those in a room of their name there, and not also in one of
 * their name on the shown floor. Rooms without a floor are left out. Null when nothing is to
 * be hidden. (A filter expression, as JSON.)
 */
fun otherFloorPois(features: List<IndoorFeature>, shown: String): JsonArray? {
    val here = HashMap<String, Polygons>()
    val elsewhere = HashMap<String, Polygons>()
    for (f in features) {
        val name = f.name
        // rooms only: a station's area below the street has the name of the stops above it
        if (name.isNullOrEmpty() || f.indoor != "room" || f.level.isBlank() || f.polygons.isEmpty()) continue
        val rooms = if (isOnLevel(f.level, shown)) here else elsewhere
        rooms[name] = rooms[name].orEmpty() + f.polygons
    }
    if (elsewhere.isEmpty()) return null
    val hidden = inRooms(elsewhere)
    return if (here.isEmpty()) hidden else expr(text("all"), hidden, expr(text("!"), inRooms(here)))
}
