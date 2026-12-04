package org.openwebmap.app.core.api

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode

/*
 * Port of apps/web/src/reach/isochrone.ts: the area reachable from a point within some minutes
 * (Valhalla /isochrone), with the same profile (vehicle, bike type, wheelchair …) as the router
 * and, for cars, live traffic.
 */

/** The minutes the reachable area offers (web: state.tsx `REACH_MINUTES`). */
val REACH_MINUTES = listOf(10, 15, 30, 60)
const val REACH_DEFAULT_MINUTES = 15

/** One polygon: its outline, then its holes. */
typealias Rings = List<List<LngLat>>

internal fun isochroneBody(at: LngLat, minutes: Int, mode: TravelMode, options: RouteOptions): JsonObject = buildJsonObject {
    putJsonArray("locations") {
        add(
            buildJsonObject {
                put("lon", at.lon)
                put("lat", at.lat)
            },
        )
    }
    put("costing", costingFor(mode, options))
    put("costing_options", costingOptions(mode, options, true))
    putJsonArray("contours") { add(buildJsonObject { put("time", minutes) }) }
    put("polygons", true)
    // smoother outline, fewer vertices to draw
    put("denoise", 0.3)
    put("generalize", 30)
    if (mode == TravelMode.CAR) putJsonObject("date_time") { put("type", 0) }
}

/** The polygons of an isochrone answer (Polygon or MultiPolygon features); null when it has none. */
internal fun parseIsochrone(body: String): List<Rings>? {
    val root = runCatching { lenientJson.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
    val features = root["features"] as? JsonArray ?: return null
    fun ring(e: kotlinx.serialization.json.JsonElement): List<LngLat> = (e as? JsonArray).orEmpty().mapNotNull { p ->
        val c = p as? JsonArray ?: return@mapNotNull null
        val lon = (c.getOrNull(0) as? JsonPrimitive)?.doubleOrNull
        val lat = (c.getOrNull(1) as? JsonPrimitive)?.doubleOrNull
        if (lon == null || lat == null) null else LngLat(lon, lat)
    }
    fun polygon(e: kotlinx.serialization.json.JsonElement): Rings = (e as? JsonArray).orEmpty().map(::ring).filter { it.size >= 4 }
    val polygons = features.flatMap { f ->
        val geometry = (f as? JsonObject)?.get("geometry") as? JsonObject ?: return@flatMap emptyList()
        val coordinates = geometry["coordinates"] ?: return@flatMap emptyList()
        when ((geometry["type"] as? JsonPrimitive)?.content) {
            "Polygon" -> listOf(polygon(coordinates))
            "MultiPolygon" -> coordinates.jsonArray.map(::polygon)
            else -> emptyList()
        }
    }.filter { it.isNotEmpty() }
    return polygons.takeIf { it.isNotEmpty() }
}
