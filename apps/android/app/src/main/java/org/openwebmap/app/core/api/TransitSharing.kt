package org.openwebmap.app.core.api

import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

// Trips first, those with shared bikes and scooters after them, in a list of their own (web:
// transit/motis.ts `planInSteps`, state.tsx `sharing`; docs/data-sources/transit.md, "Trips in
// two steps").

/** So long the search without shared vehicles has the server to itself. Most take 0.5 s. */
internal const val HEAD_START_MS = 700L

/** No option in a wheelchair, nor with a bike of one's own. */
val TransitQuery.asksForSharing get() = sharing && !wheelchair && !bike

val TransitItinerary.usesSharing get() = legs.any { it.kind == LegKind.RENTAL }

/**
 * [TransitApi.plan] for a list. Finding shared vehicles takes the service seconds, so the trips
 * without them are asked for too and go to [onFirst], if there are any, before the whole plan is
 * there. That plan starts a little later: both at once would wait for the same Valhalla, and the
 * first list with them. When the first answer has only the walk, that is what is left if the whole
 * plan fails or has none (it looks for shorter ones). [onFirst] is over, or never called, when this returns or throws.
 */
suspend fun TransitApi.planInSteps(q: TransitQuery, onFirst: suspend (TransitPlan) -> Unit): TransitPlan {
    if (!q.asksForSharing) return plan(q)
    return coroutineScope {
        var onFoot: TransitPlan? = null
        val first = launch {
            val trips = try {
                planOnce(q.copy(sharing = false))
            } catch (_: TransitException) {
                return@launch // (the whole plan says what is wrong)
            }
            if (trips.itineraries.isNotEmpty()) onFirst(trips) else if (trips.walk != null) onFoot = trips
        }
        withTimeoutOrNull(HEAD_START_MS) { first.join() }
        try {
            val whole = plan(q)
            first.cancelAndJoin()
            whole.copy(walk = whole.walk ?: onFoot?.walk)
        } catch (e: TransitException) {
            first.join()
            onFoot ?: throw e
        }
    }
}

enum class SharingLoad { LOADING, READY, ERROR }

/** The last request for earlier or later connections, local to one list. */
data class TransitPage(val earlier: Boolean, val status: PageStatus)

enum class PageStatus { LOADING, EMPTY, BUSY, TOO_MANY, ERROR }

/** The second list: [plan] has only trips with a shared vehicle, and pages of its own. */
data class SharedTrips(
    val load: SharingLoad = SharingLoad.LOADING,
    val plan: TransitPlan = TransitPlan(emptyList()),
    val page: TransitPage? = null,
    /** Went to this list from the line above the first one, with the panel scrolled so far (px) past that line: Back returns there. */
    val from: Int? = null,
)

/**
 * The trips with shared vehicles of the whole answer. Its others are left out: the planner drops
 * a walk to a stop when a bike gets there sooner, so they are fewer than the first list has.
 */
fun sharedTripsOf(plan: TransitPlan): TransitPlan {
    val trips = plan.itineraries.filter { it.usesSharing }
    // (without any nobody asks how sure they are)
    return TransitPlan(trips, earlierCursor = plan.earlierCursor, laterCursor = plan.laterCursor, chances = plan.chances.takeIf { trips.isNotEmpty() })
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
