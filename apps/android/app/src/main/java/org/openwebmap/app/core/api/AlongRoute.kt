package org.openwebmap.app.core.api

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.geo.snapToLine
import org.openwebmap.app.core.model.Place
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/*
 * "Search along the route" (fuel, charging, food …). A port of the web app's
 * directions/alongRoute.ts: the search index's tag-filtered reverse search around evenly spaced
 * points of the route, then only places close to the line itself, in the order they come along
 * the route.
 */

/** A place found along a route: how far along it comes, and how far off the line it is. */
data class AlongPlace(val place: Place, val alongM: Double, val offRouteM: Double)

private const val MAX_QUERIES = 14
private const val MAX_OFF_ROUTE_M = 1500.0

/** At most this many places are listed (the web app's `slice(0, 40)`). */
const val MAX_ALONG = 40

/** Points to search around: every ~4 km, at most MAX_QUERIES, start and end included. */
fun samplePoints(shape: List<LngLat>): Pair<List<LngLat>, Double> {
    val cum = cumulative(shape)
    val total = cum.lastOrNull() ?: 0.0
    val n = max(2, min(MAX_QUERIES, ceil(total / 4000).toInt() + 1))
    val spacing = total / (n - 1)
    val points = List(n) { i -> pointAlong(shape, cum, i * spacing).point }
    // circles must overlap along the line; capped so a long trip doesn't search whole regions
    val radiusKm = min(6.0, max(1.5, spacing / 1000 * 0.6))
    return points to radiusKm
}

/** Keeps places near the line, each once, in route order. */
fun alongTheLine(shape: List<LngLat>, places: List<Place>, maxOffM: Double = MAX_OFF_ROUTE_M): List<AlongPlace> {
    val seen = HashSet<String>()
    val out = ArrayList<AlongPlace>()
    for (p in places) {
        if (!seen.add(p.id)) continue
        val snap = snapToLine(shape, p.lngLat) ?: continue
        if (snap.distanceM > maxOffM) continue
        out += AlongPlace(p, snap.alongM, snap.distanceM)
    }
    return out.sortedBy { it.alongM }
}

/**
 * The places of these kinds along the route. A point whose search fails adds nothing (the
 * others still count); only when all of them fail is it an error.
 */
suspend fun searchAlongRoute(geocoder: Geocoder, shape: List<LngLat>, osmTags: List<String>): List<AlongPlace> = coroutineScope {
    val (points, radiusKm) = samplePoints(shape)
    val results = points.map { p ->
        async {
            try {
                geocoder.nearby(p, osmTags, radiusKm = radiusKm, limit = 30)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
        }
    }.awaitAll()
    if (results.all { it == null }) throw ApiException("search along the route failed")
    alongTheLine(shape, results.filterNotNull().flatten()).take(MAX_ALONG)
}

/**
 * Where a new stop goes so the trip still runs in route order: before the first waypoint
 * (start and destination included in `waypoints`) that comes later along the route. The index
 * is into `waypoints`.
 */
fun insertIndex(shape: List<LngLat>, waypoints: List<LngLat>, alongM: Double): Int {
    for (i in 1 until waypoints.size - 1) {
        val snap = snapToLine(shape, waypoints[i]) ?: continue
        if (snap.alongM > alongM) return i
    }
    return max(1, waypoints.size - 1)
}
