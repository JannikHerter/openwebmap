package org.openwebmap.app.core.outing

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.Serializable
import org.openwebmap.app.core.api.TransitItinerary
import org.openwebmap.app.core.api.TransitPlan
import org.openwebmap.app.core.api.TransitQuery
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.WalkType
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
    /** The hike, start → goal → end: DIN 33466 with heights where the route has them (s). */
    val hikeS: Double,
    /** Door to door, waits included (s). */
    val totalS: Double,
    /** The Approach's start, epoch ms. */
    val leave: Long,
)

data class DesignResult(
    val suggestions: List<TourSuggestion>,
    /** Starts found near the goal: none, or none with a connection there and back that day. */
    val starts: Int,
)

/** A side of the hike shorter than this is no hike (a stop at the summit). */
const val MIN_HIKE_S = 20 * 60
/** Starts and ends asked for an Approach / a Return (the quickest hikes, one per place). */
private const val CANDIDATES = 4
/** Candidates closer than this are one place (a village's stops): the quickest stands for it. */
private const val SAME_PLACE_M = 1000.0
/** Suggestions offered. */
private const val SUGGESTIONS = 3
/** Pairs checked with heights and their way back at most, to find those (by public transport). */
private const val CHECKED = 5
/** Without a time chosen, a Tour starts at 08:00 (the next day once it's this late). */
private const val LATE_START_HOUR = 10
private const val EARLY_START_HOUR = 6

/** When a Tour leaves without a time chosen, on the clock at home: now in the morning, else 08:00 (the next day after 10:00). */
fun hikingDay(now: Long, zone: ZoneId): Long {
    val t = Instant.ofEpochMilli(now).atZone(zone)
    if (t.hour in EARLY_START_HOUR until LATE_START_HOUR) return now
    val day = if (t.hour >= LATE_START_HOUR) t.plusDays(1) else t
    return day.withHour(8).withMinute(0).withSecond(0).withNano(0).toInstant().toEpochMilli()
}

/** The requests a designed Tour needs (AppViewModel: the transit service and the router). */
interface DesignDeps {
    suspend fun starts(goal: LngLat, sac: Int): TourStartsDto
    /** One request (no second try with long walks): a design asks for several. */
    suspend fun plan(q: TransitQuery): TransitPlan
    suspend fun drive(from: LngLat, to: LngLat): Route
    /** The hike through these points (with heights, for DIN 33466). */
    suspend fun hike(points: List<LngLat>, options: RouteOptions): Route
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

/** The quickest hikes (the list comes quickest first), one per place. */
fun spread(list: List<TourStartDto>, carPark: Boolean, unnamed: String): List<TourEnd> {
    val out = ArrayList<TourEnd>()
    for (dto in list) {
        if (dto.timeS < MIN_HIKE_S) continue
        val end = endOf(dto, carPark, unnamed)
        if (out.any { distanceM(it.place.lngLat, end.place.lngLat) < SAME_PLACE_M }) continue
        out += end
        if (out.size >= CANDIDATES) break
    }
    return out
}

/** A request that may fail without failing the design (a cancelled one still cancels it). */
private suspend fun <T> orNull(block: suspend () -> T): T? = try {
    block()
} catch (e: kotlinx.coroutines.CancellationException) {
    throw e
} catch (_: Exception) {
    null
}

/** The requests that decide failed: the caller says so, not "none found". */
class DesignFailed : Exception("no plan")

/**
 * Up to three Tours to the goal, the quickest door to door first. By public transport a Tour
 * may end at another stop than it starts; by car it comes back to the car park. Throws
 * [DesignFailed] when the requests that decide failed (every way there, or every way back).
 * `unnamed`: the name of a car park without one.
 */
suspend fun designTour(input: DesignInput, deps: DesignDeps, unnamed: String, now: Long = System.currentTimeMillis()): DesignResult = coroutineScope {
    val found = deps.starts(input.goal.lngLat, input.options.hikeDifficulty)
    val homeZone = zoneAt(input.home)
    val time = input.timeMs ?: hikingDay(now, homeZone)
    val arriveBy = input.arriveBy && input.timeMs != null
    val hikeOptions = input.options.copy(walkType = WalkType.HIKE, wheelchair = false)
    // DIN 33466 for the hike start → goal → end, else the flat estimate
    suspend fun din(a: TourEnd, b: TourEnd): Double =
        orNull { deps.hike(listOf(a.place.lngLat, input.goal.lngLat, b.place.lngLat), hikeOptions) }
            ?.let { tourDuration(it).first } ?: (a.hikeS + b.hikeS)

    if (input.approach == ApproachMode.CAR) {
        val parks = spread(found.carParks, true, unnamed)
        val drives = parks.map { p -> async { orNull { deps.drive(input.home, p.place.lngLat) } } }.awaitAll()
        if (parks.isNotEmpty() && drives.all { it == null }) throw DesignFailed()
        // every car park (four at most) with the hike's DIN time: the order is exact
        val suggestions = parks.zip(drives).mapNotNull { (p, d) -> d?.let { p to it } }.map { (p, d) ->
            async {
                val hikeS = din(p, p)
                // arriving by a time: at the car park then, and up the hill from there
                val leave = if (arriveBy) time - (d.timeS * 1000).toLong() else time
                TourSuggestion(p, p, hikeS, 2 * d.timeS + hikeS, leave)
            }
        }.awaitAll().sortedBy { it.totalS }.take(SUGGESTIONS)
        return@coroutineScope DesignResult(suggestions, parks.size)
    }

    // no sharing, P+R or bike on a hike's public transport; a wheelchair doesn't hike up
    fun query(from: LngLat, to: LngLat, at: Long, by: Boolean) =
        TransitQuery(from, to, at, by, regionalOnly = input.regionalOnly, filters = input.options.transitFilters)
    // null: failed; an empty answer: no itinerary
    suspend fun ask(q: TransitQuery): Result<TransitItinerary?> =
        orNull { Result.success(bestItinerary(deps.plan(q).itineraries, q.arriveBy)) } ?: Result.failure(DesignFailed())
    val ms = { s: Double -> (s * 1000).toLong() }

    val stops = spread(found.stops, false, unnamed)
    // there: one plan per start; back: one per end, from when the quickest Tour gets there
    val there = stops.map { s -> async { ask(query(input.home, s.place.lngLat, time, arriveBy)) } }.awaitAll()
    if (stops.isNotEmpty() && there.all { it.isFailure }) throw DesignFailed()
    val atGoal = there.mapIndexedNotNull { i, r -> r.getOrNull()?.let { it.end + ms(stops[i].hikeS) } }.minOrNull()
        ?: return@coroutineScope DesignResult(emptyList(), stops.size)
    val backed = stops.map { s -> async { ask(query(s.place.lngLat, input.home, atGoal + ms(s.hikeS), false)) } }.awaitAll()
    if (backed.all { it.isFailure }) throw DesignFailed()
    val back = backed.map { it.getOrNull() }
    // every start with every end: a pair whose end is reached before the way back priced for it
    // leaves is exact; otherwise estimated (that way back's ride after the hike), and asked
    // again below if it is among the best
    data class Candidate(val i: Int, val j: Int, val totalS: Double)
    val pairs = ArrayList<Candidate>()
    for ((i, start) in stops.withIndex()) for ((j, end) in stops.withIndex()) {
        val up = there[i].getOrNull() ?: continue
        val down = back[j] ?: continue
        val atEnd = up.end + ms(start.hikeS + end.hikeS)
        val home = if (atEnd > down.start) atEnd + (down.end - down.start) else down.end
        pairs += Candidate(i, j, (home - up.start) / 1000.0)
    }
    val failed = java.util.concurrent.atomic.AtomicInteger()
    // the best pair, with the hike's DIN time and the way back it then catches, or null
    suspend fun check(c: Candidate): TourSuggestion? {
        val start = stops[c.i]
        val end = stops[c.j]
        val up = there[c.i].getOrNull()!!
        val hikeS = din(start, end)
        // the hike (with heights) misses that way back: the next one then
        var down = back[c.j]!!
        val atEnd = up.end + ms(hikeS)
        if (atEnd > down.start) {
            val later = ask(query(end.place.lngLat, input.home, atEnd, false))
            if (later.isFailure) failed.incrementAndGet()
            down = later.getOrNull() ?: return null
        }
        // home that day: the Outing plans the Return up to midnight
        if (down.start > endOfDay(up.start, homeZone)) return null
        return TourSuggestion(start, end, hikeS, (down.end - up.start) / 1000.0, up.start)
    }
    // the best few; one that falls out makes room for the next
    val sorted = pairs.sortedBy { it.totalS }
    val suggestions = ArrayList<TourSuggestion>()
    var next = 0
    while (suggestions.size < SUGGESTIONS && next < minOf(sorted.size, CHECKED)) {
        val batch = sorted.subList(next, minOf(CHECKED, sorted.size, next + SUGGESTIONS - suggestions.size))
        next += batch.size
        suggestions += batch.map { async { check(it) } }.awaitAll().filterNotNull()
    }
    suggestions.sortBy { it.totalS }
    if (suggestions.isEmpty() && failed.get() > 0) throw DesignFailed()
    DesignResult(suggestions, stops.size)
}
