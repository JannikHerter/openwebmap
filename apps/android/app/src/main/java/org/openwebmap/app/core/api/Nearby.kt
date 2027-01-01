package org.openwebmap.app.core.api

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.Cuisine
import org.openwebmap.app.core.model.Filter
import org.openwebmap.app.core.model.ListedKind
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.extraParams
import org.openwebmap.app.core.model.matchesIntent
import org.openwebmap.app.core.model.widenUntil

private const val LIMIT = 50
private const val ENOUGH = 3

/** The nearby list and, when live feeds can add to it, the radius searched (web: CategoryPanel). */
internal suspend fun Geocoder.nearbyPlaces(
    categories: List<ListedKind>, center: LngLat, radiusKm: Double,
    cuisine: Cuisine?, filters: List<Filter>, hasIndex: Boolean, open: ((Place) -> Boolean)?,
): Pair<Found, Double?> = coroutineScope {
    val tags = categories.flatMap { it.osmTags }.distinct()
    val extra = extraParams(cuisine, filters)
    fun matches(p: Place) = matchesIntent(p.name, p.tags, cuisine, filters)

    // A Pizzeria Roma without the cuisine tag can still be found by name. These
    // queries don't need the final radius until we merge, in vocabulary order.
    val names = cuisine?.names.orEmpty()
    suspend fun named(word: String) = try {
        namedNearby(center, word, tags).places
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        emptyList()
    }

    // Leave two of the five foreground slots free. Reserve one for all the radius
    // steps. With a downloaded index, even a failed name query can put the next
    // step on the phone for a minute: keep the original order and batches then.
    val slots = if (names.isNotEmpty() && !hasIndex && tags.size <= MAX_OSM_TAGS) Semaphore(3, acquiredPermits = 1) else null
    val pending = slots?.let { names.map { word -> async { slots.withPermit { named(word) } } } }

    val (tagged, usedKm) = widenUntil(
        listOf(radiusKm, radiusKm * 5, 25.0).map { it.coerceAtMost(25.0) }.distinct(),
        { km, further ->
            val (found, used) = nearbyStep(center, tags, km, LIMIT, extra, further, ENOUGH)
            // Check even when the server ignores osm_extra.
            val answer = if (extra.isEmpty()) found else Found(
                found.places.filter(::matches), found.fromPhone, nearbyLimitReached = found.nearbyLimitReached,
            )
            answer to used
        },
        // A full answer is already the nearest 50. Otherwise count only open places when asked.
        { a -> when {
            open == null -> a.places.size
            a.nearbyLimitReached -> LIMIT
            else -> a.places.count(open)
        } },
        ENOUGH,
    )
    // Widening returns the same nearest 50. Ask once for up to 100 at the same
    // radius, and still try less common kinds (takeaways among closed restaurants).
    var kinds = tagged
    if (open != null && tagged.nearbyLimitReached && tagged.places.count(open) < ENOUGH) {
        val common = tagged.places.groupingBy { it.category?.replace('=', ':') }.eachCount().maxByOrNull { it.value }?.key
        suspend fun more(query: List<String>, limit: Int) = try {
            findNearby(center, query, usedKm, limit, extra)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
        val expanded = more(tags, 2 * LIMIT)
        val other = if (tags.size > 1 && common != null && common in tags) more(tags - common, LIMIT) else null
        val replies = listOfNotNull(expanded, other)
        if (replies.isNotEmpty()) {
            val places = (tagged.places + replies.flatMap { it.places }.filter(::matches)).distinctBy { it.id }.filter(open)
            kinds = Found(places.sortedBy { distanceM(center, it.lngLat) }.take(LIMIT), tagged.fromPhone || replies.any { it.fromPhone })
        }
    }
    slots?.release()
    val answer = if (names.isEmpty()) kinds else {
        val replies = pending?.awaitAll() ?: names.chunked(3).flatMap { batch ->
            batch.map { word -> async { named(word) } }.awaitAll()
        }
        val ids = kinds.places.map { it.id }.toSet()
        val near = replies.flatten().distinctBy { it.id }.filter {
            it.id !in ids && matches(it) && distanceM(center, it.lngLat) <= usedKm * 1000
        }
        Found((kinds.places + near).sortedBy { distanceM(center, it.lngLat) }, kinds.fromPhone)
    }
    // No live feeds offline, and their places have no OSM tags to pass a filter.
    val feeds = !answer.fromPhone && extra.isEmpty() &&
        (Category.CHARGING in categories || Category.PARKING in categories || Category.FUEL in categories || tags.any(::facilityTag))
    answer to usedKm.takeIf { feeds }
}
