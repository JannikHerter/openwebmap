package org.openwebmap.app.core.model

import kotlinx.serialization.Serializable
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
    /** Temperature or wind of the next five days, one of them at a time. */
    val temperature: Boolean = false,
    val wind: Boolean = false,
) {
    /** The forecast that is on the map, if any. */
    val forecast: ForecastField? get() = if (temperature) ForecastField.TEMPERATURE else if (wind) ForecastField.WIND else null

    /** A stored choice made sound (an older or garbled value). */
    fun checked(): MapLayers = if (imageryYear == 0 || imageryYear in IMAGERY_YEARS) this else copy(imageryYear = 0)

    /** The groups of the style's optional layers that are on (`metadata["owm:layer"]`). */
    val styleGroups: Set<String>
        get() = buildSet {
            if (terrain) add("terrain")
            if (hiking) add("hiking")
            if (cycling) add("cycling")
            if (transit) add("transit")
            if (indoor) add("indoor")
        }
}

// Simple Indoor Tagging: -2-1 spans four floors, -2--1 only two. Keep names and
// implausible ranges literal. Bound expansion even for a malformed tag in a tile.
private val LEVEL_RANGE = Regex("""(-?\d{1,3}(?:\.\d+)?)-(-?\d{1,3}(?:\.\d+)?)""")

private fun expandLevel(part: String): List<String> {
    val (start, end) = LEVEL_RANGE.matchEntire(part)?.destructured ?: return listOf(part)
    val from = start.toDouble()
    val to = end.toDouble()
    if (from >= to || to - from > 250) return listOf(part)
    // Include explicit landings, without guessing a spacing for intermediate ones.
    return buildList {
        add(start)
        var i = kotlin.math.floor(from).toInt() + 1
        while (i < to) add((i++).toString())
        add(end)
    }
}

fun levelParts(value: String) = value.split(';').flatMap { expandLevel(it.trim()) }

/** The single levels in view, lowest first. */
fun levelsOf(values: Collection<String>): List<String> {
    val all = values.flatMapTo(LinkedHashSet(), ::levelParts)
    all.remove("")
    return all.sortedWith { a, b ->
        val x = a.toDoubleOrNull() ?: Double.NaN
        val y = b.toDoubleOrNull() ?: Double.NaN
        // (JavaScript's Number(a) - Number(b) || a.localeCompare(b): NaN counts as "equal")
        val byNumber = if (x.isNaN() || y.isNaN()) 0 else x.compareTo(y)
        if (byNumber != 0) byNumber else a.compareTo(b)
    }
}

/**
 * The ground floor, or the one nearest it (-1 under a street, 1 over an arcade). Named
 * levels ("UG") only when there is no other.
 */
fun nearestGround(levels: List<String>): String? =
    levels.filter { it.toDoubleOrNull()?.isFinite() == true }.minByOrNull { abs(it.toDouble()) } ?: levels.firstOrNull()

/** The level shown: the chosen one if it is here, else the one nearest the ground. */
fun shownLevel(levels: List<String>, chosen: String): String? = if (chosen in levels) chosen else nearestGround(levels)

/** Whether an OSM `level` value ("0", "-1;0") includes `level`. */
fun isOnLevel(value: String, level: String): Boolean = level in levelParts(value)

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

/** Match the original tags in the tile. The same floor can occur in several lists and ranges. */
fun onLevel(level: String, values: Set<String>): JsonArray {
    val tags = values.filter { it != level && isOnLevel(it, level) }.sorted()
    val property = expr(text("to-string"), expr(text("get"), text("level")))
    return expr(text("in"), property, expr(text("literal"), JsonArray((listOf(level) + tags).map(::text))))
}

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

// Expression.raw rounds numeric literals to Float, and Native's to-string narrows
// integers to Int. Split in the expression (Double arithmetic) before stringifying.
private const val ID_PART = 1_000_000_000

/** Prefer the directory's exact OSM object to a room of the same name (web: indoor.ts). */
fun directoryPois(places: List<Place>, shown: String, extra: Boolean, rooms: JsonArray?): JsonArray? {
    val floor = shown.toDoubleOrNull() ?: return rooms
    val hidden = linkedMapOf<Long, Boolean>()
    for (place in places) {
        val osm = place.osmId ?: continue
        val level = place.tags["level"] ?: continue
        val levels = levelsOf(listOf(level)).map { it.toDoubleOrNull() }
        if (levels.isEmpty() || null in levels) continue
        // Protomaps FeatureId.create uses the high bits. scripts/data/extra-pois.ts uses the last digit.
        val type = when (place.osmType) {
            "node" -> 1L
            "way" -> 2L
            "relation" -> 3L
            else -> continue
        }
        val id = if (extra) osm * 10 + type else (type shl 44) + osm
        // Several categories of the same object: keep it if any row includes this floor.
        hidden[id] = hidden[id] != false && floor !in levels
    }
    if (hidden.isEmpty()) return rooms
    return buildJsonArray {
        add("match")
        val idValue = expr(text("number"), expr(text("id")), JsonPrimitive(0))
        val high = expr(text("floor"), expr(text("/"), idValue, JsonPrimitive(ID_PART)))
        val low = expr(text("%"), idValue, JsonPrimitive(ID_PART))
        add(expr(text("concat"), high, text(":"), low))
        for ((id, hide) in hidden) {
            add("${id / ID_PART}:${id % ID_PART}")
            add(hide)
        }
        add(rooms ?: JsonPrimitive(false))
    }
}
