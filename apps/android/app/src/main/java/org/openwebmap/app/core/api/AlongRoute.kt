package org.openwebmap.app.core.api

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import org.openwebmap.app.core.geo.LineIndex
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.distanceM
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

/**
 * Points to search around: every ~4 km, at most MAX_QUERIES, start and end included. `fromM`:
 * only the route from there on (the part still ahead while driving it).
 */
fun samplePoints(shape: List<LngLat>, fromM: Double = 0.0): Pair<List<LngLat>, Double> {
    val cum = cumulative(shape)
    val end = cum.lastOrNull() ?: 0.0
    val start = fromM.coerceIn(0.0, end)
    val total = end - start
    val n = max(2, min(MAX_QUERIES, ceil(total / 4000).toInt() + 1))
    val spacing = total / (n - 1)
    val points = List(n) { i -> pointAlong(shape, cum, start + i * spacing).point }
    // circles must overlap along the line; capped so a long trip doesn't search whole regions
    val radiusKm = min(6.0, max(1.5, spacing / 1000 * 0.6))
    return points to radiusKm
}

/** Keeps places near the line, each once, in route order. */
fun alongTheLine(shape: List<LngLat>, places: List<Place>, maxOffM: Double = MAX_OFF_ROUTE_M): List<AlongPlace> {
    if (places.isEmpty()) return emptyList()
    val route = LineIndex(shape)
    val seen = HashSet<String>()
    val out = ArrayList<AlongPlace>()
    for (p in places) {
        if (!seen.add(p.id)) continue
        val snap = route.near(p.lngLat, maxOffM) ?: continue
        out += AlongPlace(p, snap.alongM, snap.distanceM)
    }
    return out.sortedBy { it.alongM }
}

/**
 * The places of these kinds along the route. A point whose search fails adds nothing (the
 * others still count); only when all of them fail is it an error. `aheadOfM`: only those
 * that come after this point of the route (Android Auto, while driving it; the web app
 * searches before a trip only).
 */
suspend fun searchAlongRoute(
    geocoder: Geocoder,
    shape: List<LngLat>,
    osmTags: List<String>,
    aheadOfM: Double? = null,
    carChargersOnly: Boolean = false,
): List<AlongPlace> {
    val (points, radiusKm) = samplePoints(shape, aheadOfM ?: 0.0)
    val places = searchPoints(points) { p ->
        geocoder.nearby(p, osmTags, radiusKm = radiusKm, limit = 30, carChargersOnly = carChargersOnly)
    }.flatten()
    if (aheadOfM == null) return alongTheLine(shape, places).take(MAX_ALONG)
    return placesAhead(shape, aheadOfM, places, MAX_OFF_ROUTE_M).take(MAX_ALONG)
}

private suspend fun searchPoints(points: List<LngLat>, search: suspend (LngLat) -> List<Place>): List<List<Place>> = coroutineScope {
    var error: Exception? = null
    val results = points.map { p ->
        async {
            try {
                search(p)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e
                null
            }
        }
    }.awaitAll()
    if (results.all { it == null }) throw ApiException("search along the route failed", error)
    results.filterNotNull()
}

/**
 * A submitted name during guidance. Bias the regular search (including chain stores) towards
 * up to three sections of the remaining drive. A named destination can be farther from the
 * road than a fuel station. Bound the more expensive live detour requests to four results.
 */
suspend fun namedStopsAhead(
    geocoder: Geocoder,
    shape: List<LngLat>,
    aheadOfM: Double,
    query: String,
    waypoints: List<Place>,
): List<AlongPlace> {
    val metres = cumulative(shape)
    val left = (metres.lastOrNull() ?: 0.0) - aheadOfM
    if (left <= 0 || query.isBlank()) return emptyList()
    val count = ceil(left / 50_000).toInt().coerceIn(1, 3)
    val centers = List(count) { i -> pointAlong(shape, metres, aheadOfM + left * (i + 0.5) / count).point }
    val sections = searchPoints(centers) { geocoder.find(query, it, zoom = 10.0, limit = 20, brands = true).places }
    // Choose by the best rank in any section first. Otherwise a store's car park, restaurant
    // and other nearby matches can crowd the store itself out just because they come earlier.
    val rank = mutableMapOf<String, Int>()
    for (section in sections) section.forEachIndexed { i, p -> rank[p.id] = minOf(rank[p.id] ?: i, i) }
    return placesAhead(shape, aheadOfM, sections.flatten(), 6_000.0)
        .filterNot { hit -> waypoints.any { it.id == hit.place.id || distanceM(it.lngLat, hit.place.lngLat) < 40 } }
        .sortedBy { rank[it.place.id] }
        .take(4)
        .sortedBy { it.alongM }
}

private fun placesAhead(shape: List<LngLat>, aheadOfM: Double, places: List<Place>, maxOffM: Double): List<AlongPlace> {
    // placed on the part ahead only: on a route that doubles back, a place ahead on the way back
    // would otherwise snap to the way out, already passed
    val ahead = partAhead(shape, aheadOfM) ?: return emptyList()
    return alongTheLine(ahead, places, maxOffM)
        // nearest to where the car is now: on the line behind it, it was passed (one behind on
        // a straight road would otherwise come at 0 m)
        .filter { it.alongM > 1.0 || (snapToLine(shape, it.place.lngLat)?.alongM ?: 0.0) >= aheadOfM }
        .map { it.copy(alongM = it.alongM + aheadOfM) }
}

/** The line from `fromM` along it on, or null past its end. */
private fun partAhead(shape: List<LngLat>, fromM: Double): List<LngLat>? {
    val cum = cumulative(shape)
    val next = cum.indexOfFirst { it > fromM }
    if (next < 0) return null
    return listOf(pointAlong(shape, cum, fromM).point) + shape.subList(next, shape.size)
}

/** Where a point lies along the line (metres from its start), placed on its part from `fromM` on; null past its end. */
fun snapAhead(shape: List<LngLat>, fromM: Double, at: LngLat): Double? =
    partAhead(shape, fromM)?.let { snapToLine(it, at) }?.let { fromM + it.alongM }

/**
 * Where a new stop goes so the trip still runs in route order: before the first waypoint
 * (start and destination included in `waypoints`) that comes later along the route. The index
 * is into `waypoints`. Each waypoint is placed on the line after the one before it (from
 * `fromM`, where the car is): the trip runs through them in order, and on a route that doubles
 * back a stop on the way back would otherwise be placed on the way out (the web app snaps each
 * to the whole line; it plans before a trip, not while it is driven).
 */
fun insertIndex(shape: List<LngLat>, waypoints: List<LngLat>, alongM: Double, fromM: Double = 0.0): Int {
    var from = fromM
    for (i in 1 until waypoints.size - 1) {
        val snap = partAhead(shape, from)?.let { snapToLine(it, waypoints[i]) } ?: continue
        val at = from + snap.alongM
        if (at > alongM) return i
        from = at
    }
    return max(1, waypoints.size - 1)
}
