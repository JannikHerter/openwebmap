package org.openwebmap.app.core.api

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Vehicle
import java.time.LocalDate

/*
 * Low-emission zones on a car's route ("This route passes through Umweltzone Köln — green sticker
 * required"): a port of the web app's lez/lez.ts with `lezActive` of packages/shared/src/lez.ts.
 * The zones are the server's /tiles/lez.geojson (scripts/data/build-lez.ts).
 */

data class LezZone(
    val name: String,
    /** "environmental" or "zero_emission" */
    val kind: String,
    /** "all" or "goods" */
    val vehicles: String,
    /** Germany: "green" (a green emission sticker is required). */
    val sticker: String? = null,
    val validFrom: String? = null,
    val validTo: String? = null,
    val url: String? = null,
    /** What passenger cars need to enter without a permit, where the source has rules. */
    val car: LezCarRules? = null,
    /** Polygons, each a list of rings (the first the outline, the others holes). */
    val polygons: List<List<List<LngLat>>> = emptyList(),
)

/** The lowest Euro class per fuel, and the day the zone was last edited in OpenStreetMap. */
data class LezCarRules(val diesel: Int, val petrol: Int, val edited: LocalDate)

/** Whether a zone is in force on a day (YYYY-MM-DD). */
fun lezActive(z: LezZone, day: String): Boolean =
    (z.validFrom == null || z.validFrom <= day) && (z.validTo == null || day < z.validTo)

/** Whether a zone matters for this vehicle (rules per country, see packages/shared/src/lez.ts). */
fun relevantFor(z: LezZone, vehicle: Vehicle): Boolean {
    if (vehicle == Vehicle.TRUCK) return true
    if (z.vehicles == "goods") return false
    // motorcycles and mopeds are exempt from German Umweltzonen
    if ((vehicle == Vehicle.MOTORCYCLE || vehicle == Vehicle.SCOOTER) && z.sticker == "green") return false
    return true
}

/** Even-odd rule over all rings (web: geo.ts `inPolygon`). */
fun inPolygon(p: LngLat, rings: List<List<LngLat>>): Boolean =
    inPolygon(p, rings, LngLat::lon, LngLat::lat)

/** Read MapLibre points directly too, without copying each vertex into a LngLat. */
internal inline fun <P> inPolygon(p: LngLat, rings: List<List<P>>, lon: (P) -> Double, lat: (P) -> Double): Boolean {
    var inside = false
    for (ring in rings) {
        var j = ring.size - 1
        for (i in ring.indices) {
            val a = ring[i]
            val b = ring[j]
            val ay = lat(a)
            val by = lat(b)
            if ((ay > p.lat) != (by > p.lat) && p.lon < (lon(b) - lon(a)) * (p.lat - ay) / (by - ay) + lon(a)) inside = !inside
            j = i
        }
    }
    return inside
}

/**
 * Zones the route passes through (in route order, one entry per zone name). German Umweltzonen
 * don't apply on motorways (Bundesautobahnen are exempt): with the route's maneuvers, motorway
 * stretches don't count for sticker zones.
 */
fun zonesOnRoute(shape: List<LngLat>, all: List<LezZone>, vehicle: Vehicle, day: String, maneuvers: List<Maneuver> = emptyList()): List<LezZone> {
    val motorway = BooleanArray(shape.size)
    for (m in maneuvers) {
        if (!m.highway) continue
        // the ends are where the route joins and leaves the motorway: those count
        for (i in m.beginShapeIndex + 1 until minOf(m.endShapeIndex, shape.size)) motorway[i] = true
    }
    val hits = ArrayList<Pair<Int, LezZone>>()
    for (z in all) {
        if (!lezActive(z, day) || !relevantFor(z, vehicle)) continue
        val outline = z.polygons.flatMap { it.firstOrNull().orEmpty() }
        if (outline.isEmpty()) continue
        val w = outline.minOf { it.lon }
        val e = outline.maxOf { it.lon }
        val s = outline.minOf { it.lat }
        val n = outline.maxOf { it.lat }
        val sticker = z.sticker != null
        val index = shape.indices.firstOrNull { i ->
            val p = shape[i]
            !(sticker && motorway[i]) && p.lon in w..e && p.lat in s..n && z.polygons.any { inPolygon(p, it) }
        }
        if (index != null) hits += index to z
    }
    val seen = HashSet<String>()
    return hits.sortedBy { it.first }.map { it.second }.filter { seen.add(it.name) }
}

private fun JsonElement?.str(): String? = ((this as? JsonPrimitive)?.takeIf { it.isString }?.content)?.trim()?.takeIf { it.isNotEmpty() }

private fun ring(e: JsonElement): List<LngLat> =
    (e as? JsonArray).orEmpty().mapNotNull { c ->
        val xy = c as? JsonArray ?: return@mapNotNull null
        val x = (xy.getOrNull(0) as? JsonPrimitive)?.doubleOrNull
        val y = (xy.getOrNull(1) as? JsonPrimitive)?.doubleOrNull
        if (x != null && y != null) LngLat(x, y) else null
    }

private fun carRules(o: JsonObject): LezCarRules? {
    val diesel = (o["diesel"] as? JsonPrimitive)?.intOrNull ?: return null
    val petrol = (o["petrol"] as? JsonPrimitive)?.intOrNull ?: return null
    val edited = runCatching { LocalDate.parse(o["edited"].str()) }.getOrNull() ?: return null
    return LezCarRules(diesel, petrol, edited)
}

/** The zones of /tiles/lez.geojson; null if the file could not be read, so a later route can try again. */
fun parseLez(text: String): List<LezZone>? = runCatching {
    val root = Json.parseToJsonElement(text) as JsonObject
    val features = root["features"] as? JsonArray ?: return null
    features.mapNotNull { f ->
        val o = f as? JsonObject ?: return@mapNotNull null
        val p = o["properties"] as? JsonObject ?: return@mapNotNull null
        val g = o["geometry"] as? JsonObject ?: return@mapNotNull null
        val coords = g["coordinates"] as? JsonArray ?: return@mapNotNull null
        val polygons = when (g["type"].str()) {
            "Polygon" -> listOf(coords.map(::ring))
            "MultiPolygon" -> coords.map { poly -> (poly as? JsonArray).orEmpty().map(::ring) }
            else -> return@mapNotNull null
        }
        LezZone(
            name = p["name"].str() ?: return@mapNotNull null,
            kind = p["kind"].str() ?: "environmental",
            vehicles = p["vehicles"].str() ?: "all",
            sticker = p["sticker"].str(),
            validFrom = p["validFrom"].str(),
            validTo = p["validTo"].str(),
            url = p["url"].str()?.takeIf { it.startsWith("https://") },
            car = (p["car"] as? JsonObject)?.let(::carRules),
            polygons = polygons,
        )
    }
}.getOrNull()

/** The current gateway's zones, loaded once when a car route first needs them (web: `loadZones`). */
class LezZones(private val http: Http, private val serverOf: () -> String) {
    private class Cached(val server: String, val zones: List<LezZone>)

    private val lock = Mutex()
    private var cached: Cached? = null

    suspend fun all(): List<LezZone> = lock.withLock {
        val server = serverOf()
        cached?.takeIf { it.server == server }?.zones ?: run {
            val res = try {
                http.send("GET", "/tiles/lez.geojson", server = server)
            } catch (_: ApiException) {
                null
            }
            // Try again on failure. A reply from the previous gateway mustn't warn on this route.
            if (res?.ok != true || server != serverOf()) return@withLock emptyList()
            parseLez(res.body)?.also { cached = Cached(server, it) }.orEmpty()
        }
    }
}
