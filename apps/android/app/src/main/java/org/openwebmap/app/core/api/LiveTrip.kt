package org.openwebmap.app.core.api

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import kotlin.math.abs

/*
 * How an open connection goes now: its runs are asked for again (`/v6/trip`, one small answer
 * each) and their times, platforms and cancellations put into the trip that was found. The rides
 * stay the ones of the search. A port of the web app's transit/live.ts.
 */

private const val MIN = 60_000L

private val TransitLeg.isRide get() = kind == LegKind.TRANSIT

/** A changed platform is another stop of the station: near is enough, the planned time is equal. */
private fun MotisPlace.isAt(stop: TransitStop) =
    (stopId != null && stopId == stop.stopId) || distanceM(LngLat(lon, lat), stop.lngLat) < 500

/** The ride as its run goes now; null if the run doesn't have it (its id is another's now). */
private fun rideNow(leg: TransitLeg, trip: MotisItinerary): TransitLeg? {
    val run = trip.legs.firstOrNull() ?: return null
    val planned = leg.run ?: return null
    val places = listOf(run.from) + run.intermediateStops.orEmpty() + run.to
    val on = places.indexOfFirst { parseTime(it.scheduledDeparture) == planned.start && it.isAt(leg.from) }
    if (on < 0) return null
    val off = places.withIndex().firstOrNull { (i, p) -> i > on && parseTime(p.scheduledArrival) == planned.end && p.isAt(leg.to) }?.index ?: return null
    val (from, to) = places[on] to places[off]
    val now = parseLeg(
        run.copy(
            from = from, to = to,
            startTime = from.departure ?: from.scheduledDeparture.orEmpty(),
            endTime = to.arrival ?: to.scheduledArrival.orEmpty(),
            scheduledStartTime = from.scheduledDeparture.orEmpty(),
            scheduledEndTime = to.scheduledArrival.orEmpty(),
            intermediateStops = places.subList(on + 1, off),
        ),
    )
    return leg.copy(
        from = stopNow(leg.from, now.from),
        to = stopNow(leg.to, now.to),
        intermediateStops = now.intermediateStops,
        start = now.start,
        end = now.end,
        durationS = (now.end - now.start) / 1000.0,
        realTime = now.realTime,
        cancelled = now.cancelled,
        departureDelayMin = now.departureDelayMin,
        arrivalDelayMin = now.arrivalDelayMin,
        secondClassDepartureForecast = leg.secondClassDepartureForecast.takeUnless { now.cancelled || now.from.cancelled },
    )
}

/** Its place on the map stays: the walks still lead there. */
private fun stopNow(found: TransitStop, now: TransitStop) =
    found.copy(track = now.track, trackChanged = now.trackChanged, cancelled = now.cancelled, time = now.time ?: found.time)

/** The legs of a trip (of one section), and the ways on after a missed change, as those runs (by trip id) go now. */
private fun legsNow(found: List<TransitLeg>, runs: Map<String, MotisItinerary>): List<TransitLeg> {
    val rides = found.map { leg -> leg.run?.let { runs[it.id] }?.let { rideNow(leg, it) } ?: leg }
    val next = found.indexOfFirst { it.isRide }
    return rides.mapIndexed { i, leg ->
        if (leg.isRide) {
            return@mapIndexed leg.copy(ifMissed = leg.ifMissed?.let { it.copy(trip = it.trip?.let { way -> withRuns(way, runs) }) })
        }
        // As in a new search: one walks to the first stop when its train comes, and on from every
        // other when one gets there
        val before = found.subList(0, i).indexOfLast { it.isRide }
        val later = when {
            before >= 0 -> rides[before].end - found[before].end
            next >= 0 -> rides[next].start - found[next].start
            else -> 0
        }
        leg.movedBy(later)
    }
}

private fun TransitLeg.movedBy(ms: Long) = copy(start = start + ms, end = end + ms)

/** The trip as those runs go now. With stops on the way each section by itself. */
internal fun withRuns(trip: TransitItinerary, runs: Map<String, MotisItinerary>): TransitItinerary {
    if (trip.legs.isEmpty()) return trip
    val parts = trip.parts.map { legsNow(it, runs) }.toMutableList()
    val sections = trip.sections?.let { found ->
        val now = mutableListOf<TransitSection>()
        found.forEachIndexed { k, section ->
            val part = parts[k]
            val old = trip.parts[k]
            var start = section.start + if (part.isEmpty()) 0 else part.first().start - old.first().start
            var end = section.end + if (part.isEmpty()) 0 else part.last().end - old.last().end
            // one leaves the stop before when the stay there is over, however late one came
            val late = now.lastOrNull()?.let { it.end + it.stayMin * MIN - start } ?: 0
            if (late > 0) {
                val ride = part.indexOfFirst { it.isRide }
                parts[k] = part.mapIndexed { i, leg -> if (ride < 0 || i < ride) leg.movedBy(late) else leg }
                start += late
                if (ride < 0) end += late
            }
            now += section.copy(start = start, end = end)
        }
        now
    }
    val legs = parts.flatten()
    val start = trip.start + legs.first().start - trip.legs.first().start
    val end = trip.end + legs.last().end - trip.legs.last().end
    return trip.copy(
        start = start, end = end, durationS = (end - start) / 1000.0, legs = legs,
        realTime = legs.any { it.realTime }, cancelled = legs.any { it.cancelled }, sections = sections,
    )
}

// ---- Whether it still works --------------------------------------------------------------

/** Its stop is left out ([SKIPPED]), or the ride before gets there too late ([MISSED]). */
enum class FailureKind { CANCELLED, SKIPPED, MISSED }

data class TripFailure(
    /** Of the ride one can't take, in the trip's legs. */
    val index: Int,
    val leg: TransitLeg,
    val why: FailureKind,
    /** When one can be at its stop, epoch ms; none for the first ride. */
    val ready: Long? = null,
    /** The way on that was found with the trip ([IfMissed]), if one can still take that. */
    val wayOn: TransitItinerary? = null,
)

/** The first thing that goes wrong. What comes after it doesn't matter any more. */
fun failureOf(trip: TransitItinerary): TripFailure? {
    var ready: Long? = null
    var section = 0
    val sections = trip.sections.orEmpty()
    trip.legs.forEachIndexed { index, leg ->
        // on from a stop on the way: after the stay there (and the way there, if that has no legs)
        while (section + 1 < sections.size && sections[section + 1].from <= index) {
            val over = sections[section++]
            ready = ready?.let { it + over.stayMin * MIN + if (over.missing) over.end - over.start else 0 }
        }
        val there = ready
        if (!leg.isRide) {
            ready = there?.let { it + (leg.durationS * 1000).toLong() }
            return@forEachIndexed
        }
        val why = when {
            leg.cancelled -> FailureKind.CANCELLED
            leg.from.cancelled || leg.to.cancelled -> FailureKind.SKIPPED
            there != null && !leg.stayOn && leg.start < there -> FailureKind.MISSED
            else -> null
        }
        if (why != null) {
            val wayOn = leg.ifMissed?.trip?.takeIf { way ->
                val first = way.legs.firstOrNull { it.isRide }
                first != null && first.start >= (there ?: 0) && failureOf(way) == null
            }
            return TripFailure(index, leg, why, there, wayOn)
        }
        ready = leg.end
    }
    return null
}

// ---- What changed ------------------------------------------------------------------------

/** Smaller ones come and go with every update. */
private const val WORTH_SAYING = 2 * MIN

fun isOtherTime(now: Long, found: Long): Boolean = abs(now - found) >= WORTH_SAYING

/** `was`: as it was found. */
sealed interface TripChange {
    val leg: TransitLeg

    data class Departure(override val leg: TransitLeg, val at: Long, val was: Long) : TripChange

    data class Platform(override val leg: TransitLeg, val track: String, val was: String?) : TripChange

    /** The trip's, at the destination. */
    data class Arrival(override val leg: TransitLeg, val at: Long, val was: Long) : TripChange
}

/**
 * What is different from the trip as it was found, for the rides still to come. That a ride can't
 * be taken is a [TripFailure], and nothing after it is said.
 */
fun changesSince(found: TransitItinerary, trip: TransitItinerary, now: Long): List<TripChange> = buildList {
    val failure = failureOf(trip)
    trip.legs.take(failure?.index ?: trip.legs.size).forEachIndexed { i, leg ->
        val old = found.legs.getOrNull(i) ?: return@forEachIndexed
        if (!leg.isRide || leg.start < now) return@forEachIndexed
        if (isOtherTime(leg.start, old.start)) add(TripChange.Departure(leg, leg.start, old.start))
        val track = leg.from.track
        if (track != null && track != old.from.track) add(TripChange.Platform(leg, track, old.from.track))
    }
    val last = trip.legs.lastOrNull { it.isRide }
    if (last != null && failure == null && trip.end >= now && isOtherTime(trip.end, found.end)) add(TripChange.Arrival(last, trip.end, found.end))
}

// ---- Asking ------------------------------------------------------------------------------

/** The live data are up to two minutes old themselves: more often shows nothing new. */
private const val REFRESH_MS = MIN

/** Long before it starts there is little live about a trip. */
private const val REFRESH_EARLY_MS = 10 * MIN
private const val SOON_MS = 3 * 60 * MIN

/** A ride that should be over may still be late. */
private const val OVER_MS = 5 * MIN

/** … but not about a run that never answers, all day long. */
private const val GIVE_UP_MS = 3 * 60 * MIN

fun refreshMs(trip: TransitItinerary, now: Long): Long = if (trip.start - now > SOON_MS) REFRESH_EARLY_MS else REFRESH_MS

/**
 * The runs worth asking about: those not over when the times were last known ([at]), and of the
 * way on if a change fails. Not those over by now: after an hour in the pocket a train that got
 * late since then would keep its old times.
 */
fun runsToAsk(trip: TransitItinerary, now: Long, at: Long): List<String> =
    (trip.legs + failureOf(trip)?.leg?.ifMissed?.trip?.legs.orEmpty())
        .filter { at < it.end + OVER_MS && now < it.end + GIVE_UP_MS }.mapNotNull { it.run?.id }.distinct()

/** What is known of a connection since it was found. */
data class LiveTrip(
    val trip: TransitItinerary,
    /** When its times were last known, epoch ms. */
    val at: Long,
    /** The last try, also one that failed. */
    val askedAt: Long = at,
    val failed: Boolean = false,
)

/** The trip as it goes now, asked with `ask` (null: no answer). `failed`: not all of it is known, the rest is as it was. */
internal suspend fun refreshTrip(live: LiveTrip, now: Long, ask: suspend (id: String) -> MotisItinerary?): LiveTrip {
    val runs = mutableMapOf<String, MotisItinerary>()
    val asked = mutableSetOf<String>()
    var latest = live.trip
    // (a second round only when the first shows that a change fails: the trains of the way on)
    while (true) {
        val ids = runsToAsk(latest, now, live.at).filter(asked::add)
        if (ids.isEmpty()) break
        coroutineScope { ids.map { async { it to ask(it) } }.awaitAll() }.forEach { (id, run) -> if (run != null) runs[id] = run }
        latest = withRuns(live.trip, runs)
    }
    val failed = asked.size > runs.size || live.trip.legs.any { leg -> leg.run?.let { runs[it.id] }?.let { rideNow(leg, it) == null } == true }
    return LiveTrip(latest, if (failed) live.at else now, now, failed)
}
