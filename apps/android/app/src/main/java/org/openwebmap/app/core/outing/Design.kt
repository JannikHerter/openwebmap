package org.openwebmap.app.core.outing

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.Serializable
import org.openwebmap.app.core.api.TransitItinerary
import org.openwebmap.app.core.api.TransitPlan
import org.openwebmap.app.core.api.TransitQuery
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import java.time.Instant
import java.time.ZoneId

/*
 * A designed Tour (GLOSSARY.md, #178): the user picks a goal (a peak, a hut, a viewpoint) and
 * the app proposes where the hike starts and ends, by the whole Outing. The transit service
 * knows the stops and hikers' car parks within a few hours' hike of the goal, with hiking
 * times (/api/transit/v1/tour-starts); here the pairs are ranked by the time door to door.
 * A port of the web app's outing/design.ts.
 */

/** Goals a Tour can be designed to (OSM main tags): summits, huts, viewpoints (web: DesignTour.tsx). */
private val GOALS = setOf("natural=peak", "natural=volcano", "tourism=alpine_hut", "tourism=wilderness_hut", "tourism=viewpoint")

fun isTourGoal(category: String?): Boolean = category != null && category in GOALS

/** A stop or car park in the transit service's answer. */
@Serializable
data class TourStartDto(val id: String, val name: String = "", val lat: Double, val lon: Double, val timeS: Double)

@Serializable
data class TourStartsDto(val stops: List<TourStartDto> = emptyList(), val carParks: List<TourStartDto> = emptyList())

/** Where a Tour can start or end, and how long the hike from there to the goal takes. */
data class TourEnd(val place: Place, val hikeS: Double)

/** A proposed Tour: up from `start`, down to `end` (by car: the same car park). */
data class TourSuggestion(
    val start: TourEnd,
    val end: TourEnd,
    /** Approach + hike up and down + Return, in seconds (waiting times left out). */
    val totalS: Double,
    /** The Approach's start, epoch ms. */
    val leave: Long,
)

/** A side of the hike shorter than this is no hike (a stop at the summit). */
private const val MIN_HIKE_S = 20 * 60
/** Starts and ends asked for an Approach / a Return (the quickest hikes). */
private const val CANDIDATES = 5
/** Suggestions offered. */
private const val SUGGESTIONS = 3
/** Without a time chosen, a Tour starts the next morning at 08:00 once it's this late. */
private const val LATE_START_HOUR = 10

/** When a Tour leaves without a time chosen: now in the morning, else 08:00 the next day. */
fun hikingDay(now: Long, zone: ZoneId = ZoneId.systemDefault()): Long {
    val t = Instant.ofEpochMilli(now).atZone(zone)
    if (t.hour < LATE_START_HOUR) return now
    return t.plusDays(1).withHour(8).withMinute(0).withSecond(0).withNano(0).toInstant().toEpochMilli()
}

/** The requests a designed Tour needs (AppViewModel: the transit service and the router). */
interface DesignDeps {
    suspend fun starts(goal: LngLat, sac: Int): TourStartsDto
    suspend fun plan(q: TransitQuery): TransitPlan
    suspend fun drive(from: LngLat, to: LngLat): Route
}

data class DesignInput(
    val goal: Place,
    val home: LngLat,
    /** TRANSIT or CAR (park and ride isn't offered here). */
    val approach: ApproachMode,
    /** Epoch ms; null: [hikingDay]. */
    val timeMs: Long?,
    val arriveBy: Boolean,
    val options: RouteOptions,
    val regionalOnly: Boolean = false,
)

private fun endOf(dto: TourStartDto, carPark: Boolean, unnamed: String) = TourEnd(
    Place(
        id = "${if (carPark) "carPark" else "stop"}:${dto.id}",
        name = dto.name.ifBlank { if (carPark) unnamed else dto.id },
        lngLat = LngLat(dto.lon, dto.lat),
        category = if (carPark) "amenity=parking" else null,
        tags = if (carPark) mapOf("hiking" to "yes") else emptyMap(),
    ),
    dto.timeS,
)

private fun duration(it: TransitItinerary?) = it?.let { (it.end - it.start) / 1000.0 }

/** A request that may fail without failing the design (a cancelled one still cancels it). */
private suspend fun <T> orNull(block: suspend () -> T): T? = try {
    block()
} catch (e: kotlinx.coroutines.CancellationException) {
    throw e
} catch (_: Exception) {
    null
}

/**
 * Up to three Tours to the goal, the quickest door to door first. By public transport a Tour
 * may end at another stop than it starts; by car it comes back to the car park.
 * `unnamed`: the name of a car park without one.
 */
suspend fun designTour(input: DesignInput, deps: DesignDeps, unnamed: String, now: Long = System.currentTimeMillis()): List<TourSuggestion> = coroutineScope {
    val found = deps.starts(input.goal.lngLat, input.options.hikeDifficulty)
    val time = input.timeMs ?: hikingDay(now)
    val arriveBy = input.arriveBy && input.timeMs != null
    // no sharing, P+R or bike on a hike's public transport; a wheelchair doesn't hike up
    fun query(from: LngLat, to: LngLat, at: Long, by: Boolean) =
        TransitQuery(from, to, at, by, regionalOnly = input.regionalOnly)

    if (input.approach == ApproachMode.CAR) {
        val parks = found.carParks.filter { it.timeS >= MIN_HIKE_S }.take(CANDIDATES).map { endOf(it, true, unnamed) }
        val drives = parks.map { p -> async { orNull { deps.drive(input.home, p.place.lngLat) } } }.awaitAll()
        return@coroutineScope parks.zip(drives).mapNotNull { (p, d) ->
            d ?: return@mapNotNull null
            // arriving by a time: at the car park then, and up the hill from there
            val leave = if (arriveBy) time - (d.timeS * 1000).toLong() else time
            TourSuggestion(p, p, 2 * (d.timeS + p.hikeS), leave)
        }.sortedBy { it.totalS }.take(SUGGESTIONS)
    }

    val stops = found.stops.filter { it.timeS >= MIN_HIKE_S }.take(CANDIDATES).map { endOf(it, false, unnamed) }
    // there: one plan per start; back: one per end, from when the quickest Tour would end
    val there = stops.map { s ->
        async { orNull { bestItinerary(deps.plan(query(input.home, s.place.lngLat, time, arriveBy)).itineraries, arriveBy) } }
    }.awaitAll()
    val atGoal = there.mapIndexedNotNull { i, it -> it?.let { it.end + (stops[i].hikeS * 1000).toLong() } }.minOrNull()
        ?: return@coroutineScope emptyList()
    val back = stops.map { s ->
        async { orNull { bestItinerary(deps.plan(query(s.place.lngLat, input.home, atGoal + (s.hikeS * 1000).toLong(), false)).itineraries, false) } }
    }.awaitAll()
    val pairs = ArrayList<TourSuggestion>()
    for ((i, start) in stops.withIndex()) for ((j, end) in stops.withIndex()) {
        val upIt = there[i] ?: continue
        val up = duration(upIt) ?: continue
        val down = duration(back[j]) ?: continue
        pairs += TourSuggestion(start, end, up + start.hikeS + end.hikeS + down, upIt.start)
    }
    pairs.sortedBy { it.totalS }.take(SUGGESTIONS)
}
