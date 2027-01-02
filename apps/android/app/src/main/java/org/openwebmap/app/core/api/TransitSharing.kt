package org.openwebmap.app.core.api

import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withTimeoutOrNull

// Two searches, the first usable answer stays above the other (web:
// transit/motis.ts `planInSteps`, state.tsx `sharing`; docs/data-sources/transit.md, "Trips in
// two steps").

/** So long the search without shared vehicles has the server to itself. Most take 0.5 s. */
internal const val HEAD_START_MS = 700L

/** No option in a wheelchair, nor with a bike of one's own. */
val TransitQuery.asksForSharing get() = sharing && !wheelchair && !bike

val TransitItinerary.usesSharing get() = legs.any { it.kind == LegKind.RENTAL }

/**
 * [TransitApi.plan] for a list. The first trips go to [onEarly] while the service still looks for better
 * ones (docs/data-sources/transit.md, "First trips at once").
 *
 * The ordinary plan gets a head start. If the plan with rentals still wins, show it at once
 * and keep the ordinary search running: MOTIS can replace every walk to a train with a ride.
 * After [onFirst] this returns the other answer. Without it this returns the only list.
 */
suspend fun TransitApi.planInSteps(q: TransitQuery, onEarly: suspend (TransitPlan) -> Unit = {}, onFirst: suspend (TransitPlan) -> Unit): TransitPlan {
    if (!q.asksForSharing) return plan(q, onEarly)
    return coroutineScope {
        // Whose trips are on the screen: the other answer doesn't take their place.
        var ordinaryShown = false
        var wholeShown = false
        // A failed search must leave the other running. Cancellation still ends both.
        fun request(ask: suspend () -> TransitPlan) = async {
            try {
                Result.success(ask())
            } catch (e: TransitException) {
                Result.failure(e)
            }
        }
        val ordinary = request {
            planOnce(q.copy(sharing = false), onEarly = {
                if (!wholeShown) {
                    ordinaryShown = true
                    onEarly(it)
                }
            })
        }
        withTimeoutOrNull(HEAD_START_MS) { ordinary.join() }
        val whole = request { plan(q) }
        val ahead = select<TransitPlan?> {
            ordinary.onJoin { null }
            whole.onAwait { it.getOrNull() }
        }
        if (ahead != null && !ordinaryShown) {
            wholeShown = true
            if (ahead.itineraries.none { it.usesSharing }) {
                ordinary.cancel()
                return@coroutineScope ahead
            }
            onFirst(ahead)
            return@coroutineScope ordinary.await().getOrThrow()
        }
        val trips = ordinary.await().getOrNull()
        if (trips != null && trips.itineraries.isNotEmpty()) onFirst(trips)
        // The whole plan looks for shorter walks. Keep a walk found first as a fallback.
        val onFoot = trips?.takeIf { it.itineraries.isEmpty() && it.walk != null }
        val result = whole.await().getOrElse { return@coroutineScope onFoot ?: throw it }
        result.copy(walk = result.walk ?: onFoot?.walk)
    }
}

/**
 * The plan after its first trips, with the one somebody has opened of those: as it is now, or as it was
 * if the plan hasn't got it (web: state.tsx `withChosen`).
 */
fun TransitPlan.keeping(opened: TransitItinerary): Pair<TransitPlan, TransitItinerary> {
    // (its walks may be others by now)
    fun ridesOf(trip: TransitItinerary) = trip.legs.mapNotNull { it.run }.map { it.id to it.start }
    val rides = ridesOf(opened)
    if (rides.isEmpty()) return this to opened
    itineraries.find { ridesOf(it) == rides }?.let { return this to it }
    val trip = opened.copy(recommended = false)
    val at = itineraries.indexOfFirst { it.start > trip.start }.let { if (it < 0) itineraries.size else it }
    return copy(itineraries = itineraries.take(at) + trip + itineraries.drop(at)) to trip
}

enum class SharingLoad { LOADING, READY, ERROR }

/** The last request for earlier or later connections, local to one list. */
data class TransitPage(val earlier: Boolean, val status: PageStatus)

enum class PageStatus { LOADING, EMPTY, BUSY, TOO_MANY, ERROR }

/** The second list, with pages of its own. */
data class SharedTrips(
    val load: SharingLoad = SharingLoad.LOADING,
    val plan: TransitPlan = TransitPlan(emptyList()),
    val page: TransitPage? = null,
    /** Went to this list from the line above the first one, with the panel scrolled so far (px) past that line: Back returns there. */
    val from: Int? = null,
    /** The first list is the mixed plan. This one adds trips without rentals. */
    val rentalsFirst: Boolean = false,
)

/**
 * Usually the second list adds only rentals. In the other order the mixed list may already
 * include some ordinary trips. Leave each in the list where it first appeared, also on paging.
 */
fun TransitSearch.forList(answer: TransitPlan, second: Boolean): TransitPlan {
    val other = sharing ?: return answer
    val trips = if (other.rentalsFirst) {
        val shown = if (second) plan else other.plan
        val known = shown.itineraries.map { it.id }.toSet()
        answer.itineraries.filterNot { it.id in known }
    } else if (second) answer.itineraries.filter { it.usesSharing } else return answer
    // The service needs the original trip order for the chances, but no request for an empty list.
    return answer.copy(itineraries = trips, walk = null, chances = answer.chances.takeIf { trips.isNotEmpty() })
}

fun TransitPlan.cursor(earlier: Boolean) = if (earlier) earlierCursor else laterCursor

/** This plan with the connections before or after it. */
fun TransitPlan.withPage(page: TransitPlan, earlier: Boolean): TransitPlan {
    val known = itineraries.map { it.id }.toSet()
    val added = page.itineraries.filterNot { it.id in known }
    return copy(
        itineraries = if (earlier) added + itineraries else itineraries + added,
        earlierCursor = if (earlier) page.earlierCursor else earlierCursor,
        laterCursor = if (earlier) laterCursor else page.laterCursor,
    )
}

/** What the line above the connections says about the second list (web: TransitPanel.tsx `SharingLine`). */
data class SharingSummary(
    /** Those that still work; 0: the second list has only others. */
    val trips: Int,
    val shortestS: Double,
    /** So much sooner one is there than with any trip of the first list; 0 when not, or for "arrive by". */
    val soonerMin: Long,
)

private fun minute(ms: Long) = ms / 60_000

private fun TransitSearch.working(trips: List<TransitItinerary>) = trips.map { live(it).trip }.filter { failureOf(it) == null }

/** The minute one is there at the earliest ("Earlier" also has some that left before). */
private fun TransitSearch.soonest(trips: List<TransitItinerary>) =
    working(trips).filter { minute(it.start) >= minute(time) }.minOfOrNull { minute(it.end) }

/** With the delays known by now; null while there is no second list, or nothing in it. */
fun TransitSearch.sharingSummary(): SharingSummary? {
    val found = sharing?.plan?.itineraries?.takeIf { it.isNotEmpty() } ?: return null
    val first = soonest(plan.itineraries)
    val shared = soonest(found)
    val sooner = if (arriveBy || first == null || shared == null) 0 else first - shared
    val usable = working(found)
    return SharingSummary(usable.size, usable.minOfOrNull { it.durationS } ?: 0.0, sooner.coerceAtLeast(0))
}

/**
 * The longest summaries this search can get, known with the first list: without "sooner", and
 * with it. A trip that is there sooner takes no longer than from the time asked for until the
 * first one of the others is there.
 */
fun TransitSearch.sharingRoom(): List<SharingSummary> {
    // (as many digits as minutes can have, and the hours with them)
    fun roomy(minutes: Long) = minutes - minutes % 60 + 58
    val shortest = plan.itineraries.minOfOrNull { it.durationS } ?: 0.0
    val wait = soonest(plan.itineraries)?.takeIf { !arriveBy }?.let { roomy(it - minute(time)) }
    return listOfNotNull(
        SharingSummary(20, roomy((shortest / 60).toLong() + 60) * 60.0, 0),
        wait?.let { SharingSummary(20, it * 60.0, it) },
    )
}
