package org.openwebmap.app.core.api

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import org.openwebmap.app.core.geo.LineIndex
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.chunkShape
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.densify
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.geo.simplifyLine
import org.openwebmap.app.core.geo.snapToLine
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.extraParams
import org.openwebmap.app.core.model.isCarCharger
import org.openwebmap.app.core.model.kindWords
import org.openwebmap.app.core.model.parseQuery
import java.net.URLEncoder
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/*
 * "Search along the route" (fuel, charging, food, a chain …). A port of the web app's
 * directions/alongRoute.ts: one question to the geocoder for the whole route (`/along`), and the
 * places it answers in the order they come. Public feeds add charging stations and toilets.
 */

/** What to look for along a route. */
data class AlongQuery(
    val osmTags: List<String> = emptyList(),
    /** Filters on extra tags (`osm_extra`): "cuisine:pizza". */
    val extra: List<String> = emptyList(),
    /** A chain, or words of a name. */
    val name: String? = null,
)

/** "Tankstelle" and "pizza" are kinds of place, anything else a chain or a name (web: AlongRoute.tsx). */
fun alongQuery(text: String, language: String): AlongQuery {
    val (intent, searchText) = parseQuery(text, kindWords(language))
    if (intent == null) return AlongQuery(name = searchText)
    if (intent.location != null) return AlongQuery(name = text.trim())
    return AlongQuery(intent.categories.flatMap { it.osmTags }, extraParams(intent.cuisine, intent.filters))
}

/** What was found; of `total` places the ones listed are spread over the whole route. */
data class AlongAnswer(
    val places: List<AlongPlace>,
    val total: Int,
    /** False: parts of the route weren't searched, or not for all of their places. */
    val complete: Boolean,
)

/** A place found along a route: how far along it comes, and how far off the line it is. */
data class AlongPlace(
    val place: Place,
    val alongM: Double,
    val offRouteM: Double,
    /** For the credit: city feeds can share a national site's id. */
    val charging: ChargeLocation? = null,
)

/** Available for charging searches when the server is in use. */
data class AlongCharging(val api: ChargingApi, val fallbackName: String, val limit: Int = MAX_ALONG)

private const val MAX_QUERIES = 14
private const val MAX_OFF_ROUTE_M = 1500.0

/** At most this many places are listed (the web app's `limit`). */
const val MAX_ALONG = 40

/** The geocoder's most, before matching registers or filtering out bike chargers. */
private const val MAX_INDEX = 100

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

/** Longest line to put into the request's address: the geocoder reads at most 8 KB of it. */
private const val MAX_LINE_CHARS = 5500

/** The line for the request, as exact as fits, and how far off the real one it may be. */
internal data class SearchLine(val line: String, val offM: Double, val points: List<LngLat>)

internal fun lineToSend(shape: List<LngLat>): SearchLine {
    var offM = 50.0
    while (true) {
        val points = simplifyLine(shape, offM)
        val line = encodePolyline(points, 5)
        if (points.size <= 2000 && URLEncoder.encode(line, "UTF-8").length <= MAX_LINE_CHARS) return SearchLine(line, offM, points)
        offM *= 2
    }
}

/**
 * The places along the route: one question to the geocoder for all of it (`/along`), or, where
 * the search server doesn't answer that (an older one, or the phone itself without a connection),
 * its places around points of the route. `aheadOfM`: only those that come after this point of
 * the route (Android Auto, while driving it; the web app searches before a trip only).
 */
suspend fun searchAlongRoute(
    geocoder: Geocoder,
    shape: List<LngLat>,
    query: AlongQuery,
    aheadOfM: Double? = null,
    carChargersOnly: Boolean = false,
    charging: AlongCharging? = null,
    facilitiesHttp: Http? = null,
): AlongAnswer {
    val part = if (aheadOfM == null) shape else partAhead(shape, aheadOfM) ?: return AlongAnswer(emptyList(), 0, true)
    val whole = lineToSend(part)
    fun near(places: List<Place>, maxM: Double) =
        if (aheadOfM == null) alongTheLine(shape, places, maxM) else placesAhead(shape, aheadOfM, places, maxM)
    suspend fun fromIndex(limit: Int = if (carChargersOnly) MAX_INDEX else MAX_ALONG): AlongAnswer {
        val withinM = MAX_OFF_ROUTE_M + whole.offM
        val found = geocoder.placesAlong(whole.line, withinM, query, limit)
            ?: return searchAroundPoints(geocoder, shape, query, aheadOfM, carChargersOnly)
        val places = if (carChargersOnly) found.places.filter { isCarCharger(it.tags) } else found.places
        // The line sent may be off to one side of the route, and the place to the other.
        return AlongAnswer(near(places, withinM + whole.offM), found.total, found.complete)
    }
    // Trip planning only. One circle covers the whole corridor up to the service's 25 km limit.
    if (facilitiesHttp != null && aheadOfM == null && query == AlongQuery(Category.TOILETS.osmTags)) {
        val metres = cumulative(shape)
        val length = metres.last()
        val km = (length / 2 + MAX_OFF_ROUTE_M) / 1000
        if (km > 25) return fromIndex()
        val center = pointAlong(shape, metres, length / 2).point
        return coroutineScope {
            val rows = async { facilitiesHttp.facilities(center, km).filter { it.kind == "toilets" } }
            // Match against up to 100 OSM hits before choosing the 40 to show.
            val known = fromIndex(MAX_INDEX)
            val toilets = rows.await()
            val merged = withFacilities(known.places.map { it.place }, toilets, query.osmTags, center, km)
            val mapped = known.places.mapIndexed { i, p -> p.copy(place = merged[i]) }
            val added = alongTheLine(shape, merged.drop(mapped.size))
            val complete = known.complete && toilets.size < 100 && (added.isEmpty() || known.total <= mapped.size)
            AlongAnswer(spreadPlaces(mapped + added, length, null, MAX_ALONG), known.total + added.size, complete)
        }
    }
    // The feed doesn't know names or OSM filters. A chip and a typed kind ask the same question.
    if (charging == null || query != AlongQuery(Category.CHARGING.osmTags)) return fromIndex()

    return coroutineScope {
        // Cities can fill the 300-site reply before the stations between them get a chance.
        // Start with 25 km. On long trips allow 17 pieces plus one for rounding at vertices,
        // staying below the service's 300 km per request even on a 5,000 km route.
        val length = lineLength(part)
        val pieceM = (length / 17).coerceIn(25_000.0, 290_000.0)
        val parts = if (length <= pieceM) listOf(whole) else chunkShape(densify(part, 1000.0), pieceM).map(::lineToSend)
        val requests = parts.take(18).map { piece ->
            async {
                try {
                    charging.api.along(piece.points, withinM = MAX_OFF_ROUTE_M + piece.offM)
                } catch (_: ApiException) {
                    null
                }
            }
        }
        var failure: ApiException? = null
        val known = try {
            fromIndex()
        } catch (e: ApiException) {
            failure = e
            AlongAnswer(emptyList(), 0, false)
        }
        // As in Nearby, keep the mapped station when the feed describes the same site.
        fun mapped(loc: ChargeLocation) = known.places.any { p ->
            val d = distanceM(p.place.lngLat, loc.at)
            d < 40 || (d < 200 && namesOperator(p.place.name, loc))
        }
        var complete = known.complete && requests.size == parts.size
        val sites = HashMap<String, ChargeLocation>()
        val added = ArrayList<Place>()
        for (reply in requests.awaitAll()) {
            // The service only returns the 300 nearest to the line.
            if (reply == null || reply.locations.size >= 300) complete = false
            for (loc in reply?.locations.orEmpty()) {
                if (mapped(loc)) continue
                val place = placeFromLocation(loc, charging.fallbackName)
                if (sites.putIfAbsent(place.id, loc) == null) added += place
            }
        }
        val extra = near(added, MAX_OFF_ROUTE_M)
        if (extra.isEmpty()) {
            failure?.let { throw it }
            return@coroutineScope known.copy(complete = complete)
        }
        val all = known.places + extra
        val shown = spreadPlaces(all, length, aheadOfM, charging.limit)
        // Count distinct candidates. Unlisted geocoder hits can include the same sites.
        AlongAnswer(shown.map { it.copy(charging = sites[it.place.id]) }, all.size, complete)
    }
}

/** As in the geocoder's along.rs: the nearest per stretch, then the next nearest, in route order. */
private fun spreadPlaces(places: List<AlongPlace>, length: Double, startM: Double?, limit: Int): List<AlongPlace> {
    if (places.size <= limit) return places.sortedBy { it.alongM }
    // While driving, keep the next stop even when a later one is closer to the road.
    val next = startM?.let { places.minBy { it.alongM } }
    val taken = IntArray(limit)
    return places.sortedBy { if (it === next) -1.0 else it.offRouteM }.map { place ->
        val stretch = min(limit - 1, ((place.alongM - (startM ?: 0.0)) / max(1.0, length) * limit).toInt())
        place to taken[stretch]++
    }.sortedBy { it.second }.take(limit).map { it.first }.sortedBy { it.alongM }
}

/** How far ahead a driver looks first. */
private const val NEXT_M = 100_000.0

/**
 * For a driver, who sees only the first few: what comes in the next 100 km, and when that is fewer
 * than `enough` also what comes after it. (Spread over a long route, the next one could be missing.)
 */
suspend fun searchNextAlongRoute(
    geocoder: Geocoder, shape: List<LngLat>, query: AlongQuery, aheadOfM: Double, enough: Int, carChargersOnly: Boolean = false,
    charging: AlongCharging? = null,
): AlongAnswer {
    val cum = cumulative(shape)
    val toM = aheadOfM + NEXT_M
    // Several sites beside the current position could otherwise fill every row in the car.
    val nextChargers = charging?.copy(limit = enough.coerceIn(1, MAX_ALONG))
    if (toM >= cum.last()) return searchAlongRoute(geocoder, shape, query, aheadOfM, carChargersOnly, nextChargers)
    val next = shape.take(cum.indexOfFirst { it >= toM }) + pointAlong(shape, cum, toM).point
    val found = searchAlongRoute(geocoder, next, query, aheadOfM, carChargersOnly, nextChargers)
    if (found.places.size >= enough) return found
    val rest = searchAlongRoute(geocoder, shape, query, toM, carChargersOnly, charging)
    val seen = found.places.mapTo(HashSet()) { it.place.id }
    return AlongAnswer(found.places + rest.places.filter { it.place.id !in seen }, found.total + rest.total, found.complete && rest.complete)
}

/**
 * On a long route the circles leave gaps, and each only has the places nearest to its middle. A
 * point whose search fails adds nothing (the others still count); only when all of them fail is
 * it an error.
 */
private suspend fun searchAroundPoints(
    geocoder: Geocoder, shape: List<LngLat>, query: AlongQuery, aheadOfM: Double?, carChargersOnly: Boolean,
): AlongAnswer {
    if (query.name != null) {
        val places = namedStopsAhead(geocoder, shape, aheadOfM ?: 0.0, query.name, emptyList())
        return AlongAnswer(places, places.size, complete = false)
    }
    val (points, radiusKm) = samplePoints(shape, aheadOfM ?: 0.0)
    val answers = searchPoints(points) { p ->
        // (of the index's maximum: bike chargers may be most of them)
        geocoder.findNearby(p, query.osmTags, radiusKm, if (carChargersOnly) 50 else 30, query.extra)
    }
    val places = answers.flatMap { it.places }.filter { !carChargersOnly || isCarCharger(it.tags) }
    val near = if (aheadOfM == null) alongTheLine(shape, places) else placesAhead(shape, aheadOfM, places, MAX_OFF_ROUTE_M)
    val gaps = (lineLength(shape) - (aheadOfM ?: 0.0)) / (points.size - 1) > 2000 * radiusKm
    // (the first ones are answered: of more, the end of the route is missing)
    val complete = near.size <= MAX_ALONG && !gaps && answers.size == points.size && answers.none { it.nearbyLimitReached }
    return AlongAnswer(near.take(MAX_ALONG), near.size, complete)
}

private suspend fun <T : Any> searchPoints(points: List<LngLat>, search: suspend (LngLat) -> T): List<T> = coroutineScope {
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
