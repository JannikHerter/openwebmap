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
 * stay the ones of the search. The ids change with every import of new timetables: a ride whose id
 * is no longer its own is looked for on the board of its stop. A port of the web app's transit/live.ts.
 */

private const val MIN = 60_000L

private val TransitLeg.isRide get() = kind == LegKind.TRANSIT

private val MotisLeg.places get() = listOf(from) + intermediateStops.orEmpty() + to

/** A changed platform is another stop of the station: near is enough, the planned time is equal. */
private fun MotisPlace.isAt(stop: TransitStop) =
    (stopId != null && stopId == stop.stopId) || distanceM(LngLat(lon, lat), stop.lngLat) < 500

/** The ride as its run goes now; null if the run doesn't have it (its id is another's now). */
private fun rideNow(leg: TransitLeg, trip: MotisItinerary): TransitLeg? {
    val run = trip.legs.firstOrNull() ?: return null
    val planned = leg.run ?: return null
    // (a train that changes its line on the way has the first one's name here: the board knows)
    if (planned.old && lineLabel(run.displayName, run.routeShortName, run.tripShortName, run.mode) != leg.line.orEmpty()) return null
    val places = run.places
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
        run = planned.copy(old = false),
        gone = false,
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

/** The trip with its rides, and the ways on after a missed change, as those runs (by trip id) go now. */
internal fun withRuns(trip: TransitItinerary, runs: Map<String, MotisItinerary>): TransitItinerary {
    val rides = trip.legs.map { leg -> leg.run?.let { runs[it.id] }?.let { rideNow(leg, it) } ?: leg }
    val next = trip.legs.indexOfFirst { it.isRide }
    val legs = rides.mapIndexed { i, leg ->
        if (leg.isRide) {
            return@mapIndexed leg.copy(ifMissed = leg.ifMissed?.let { it.copy(trip = it.trip?.let { way -> withRuns(way, runs) }) })
        }
        // As in a new search: one walks to the first stop when its train comes, and on from every
        // other when one gets there
        val before = trip.legs.subList(0, i).indexOfLast { it.isRide }
        val later = when {
            before >= 0 -> rides[before].end - trip.legs[before].end
            next >= 0 -> rides[next].start - trip.legs[next].start
            else -> 0
        }
        leg.copy(start = leg.start + later, end = leg.end + later)
    }
    if (legs.isEmpty()) return trip
    val start = trip.start + legs.first().start - trip.legs.first().start
    val end = trip.end + legs.last().end - trip.legs.last().end
    return trip.copy(
        start = start, end = end, durationS = (end - start) / 1000.0, legs = legs,
        realTime = legs.any { it.realTime }, cancelled = legs.any { it.cancelled },
    )
}

// ---- Whether it still works --------------------------------------------------------------

/** Not in the timetable any more ([GONE]); its stop is left out ([SKIPPED]); the ride before gets there too late ([MISSED]). */
enum class FailureKind { GONE, CANCELLED, SKIPPED, MISSED }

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
    trip.legs.forEachIndexed { index, leg ->
        val there = ready
        if (!leg.isRide) {
            ready = there?.let { it + (leg.durationS * 1000).toLong() }
            return@forEachIndexed
        }
        val why = when {
            leg.gone -> FailureKind.GONE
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

/** What the service said; no [Answer] at all is none. [value] is null for what it doesn't know (any more). */
internal class Answer<out T>(val value: T?)

/** The trip as it goes now, asked with `ask` and `board`. `failed`: not all of it is known, the rest is as it was. */
internal suspend fun refreshTrip(
    live: LiveTrip,
    now: Long,
    board: suspend (at: LngLat, BoardQuery) -> Answer<List<Departure>>?,
    ask: suspend (id: String) -> Answer<MotisItinerary>?,
): LiveTrip {
    val runs = mutableMapOf<String, MotisItinerary>()
    val asked = mutableSetOf<String>()
    // no answer about these: nothing is known, not even that the id is gone
    val unknown = mutableSetOf<String>()
    var failed = false
    var known = live.trip
    var latest = live.trip
    // (a second round only when the first shows that a change fails: the trains of the way on)
    while (true) {
        val ids = runsToAsk(latest, now, live.at).filter(asked::add)
        if (ids.isEmpty()) break
        coroutineScope { ids.map { async { it to ask(it) } }.awaitAll() }.forEach { (id, answer) ->
            if (answer == null) unknown += id else answer.value?.let { runs[id] = it }
        }
        val legs = known.legs.map { leg ->
            val id = leg.run?.id
            if (id == null || id !in ids || id in unknown || runs[id]?.let { rideNow(leg, it) } != null) return@map leg
            findAgain(leg, now, runs, board, ask) ?: leg.also { failed = true }
        }
        legs.mapNotNullTo(asked) { it.run?.id }
        known = known.copy(legs = legs)
        latest = withRuns(known, runs)
    }
    failed = failed || unknown.isNotEmpty()
    return LiveTrip(latest, if (failed) live.at else now, now, failed)
}

// ---- Finding a ride again ----------------------------------------------------------------

/** How far a new timetable may move a train that has a number … */
private const val SAME_NUMBER_MS = 60 * MIN

/** … and the only one of a line around then. Any further, and it is another one. */
private const val SAME_LINE_MS = 10 * MIN

/** With more trains of the line than this around then, nobody can say which one it is. */
private const val MAX_ALIKE = 6

/**
 * The ride under the id it has now: a train with its number, or of its line, that leaves its stop
 * at the planned time and goes to where one gets off, or the only one that does at about that time
 * (then with the new times). Two countries' files can call one train "ICE" and "ICE 121", hence
 * the number. [TransitLeg.gone] when there is none, or several: rather none than a wrong one. Null:
 * the service didn't say. What it asks for is kept in `runs`.
 */
private suspend fun findAgain(
    leg: TransitLeg,
    now: Long,
    runs: MutableMap<String, MotisItinerary>,
    board: suspend (at: LngLat, BoardQuery) -> Answer<List<Departure>>?,
    ask: suspend (id: String) -> Answer<MotisItinerary>?,
): TransitLeg? {
    val run = leg.run ?: return leg
    val range = if (leg.vehicle == VehicleKind.TRAIN) SAME_NUMBER_MS else SAME_LINE_MS
    // a late train is on the board at the time it leaves now
    val late = now.coerceIn(run.start, run.start + GIVE_UP_MS) - run.start
    val rows = board(leg.from.lngLat, BoardQuery(time = run.start - range, windowS = (late + 2 * range) / 1000, n = 20, kind = leg.vehicle))?.value ?: return null
    fun off(d: Departure) = abs(d.scheduled - run.start)
    fun numbered(d: Departure) = run.number != null && d.number == run.number
    val line = leg.line.orEmpty()
    val alike = rows.filter { d ->
        off(d) <= range && (numbered(d) || (d.line == line && (line.isNotEmpty() || d.headsign == leg.headsign.orEmpty()) && off(d) <= SAME_LINE_MS))
    }.distinctBy { it.tripId to it.scheduled }
    val exact = alike.filter { off(it) == 0L }
    val choices = listOf(exact.filter(::numbered), exact, alike.filter(::numbered)).firstOrNull { it.isNotEmpty() } ?: alike
    val gone = leg.copy(gone = true, realTime = false)
    if (choices.size > MAX_ALIKE) return gone
    val planned = run.end - run.start
    val rides = choices.mapNotNull { d ->
        // (it is on the board: that it can't be asked for says nothing about it)
        val whole = runs[d.tripId] ?: ask(d.tripId)?.value ?: return null
        val places = (whole.legs.firstOrNull() ?: return null).places
        runs[d.tripId] = whole
        val on = places.indexOfFirst { parseTime(it.scheduledDeparture) == d.scheduled && it.isAt(leg.from) }
        if (on < 0) return@mapNotNull null
        // (a line that comes by twice: where one got off at the time it took)
        places.drop(on + 1).filter { it.isAt(leg.to) }.mapNotNull { parseTime(it.scheduledArrival) }
            .minByOrNull { abs(it - d.scheduled - planned) }?.let { d to it }
    }
    // two at the planned time: the one that gets there as planned, or goes where it says
    val there = if (exact.isNotEmpty()) rides.filter { (_, end) -> end == run.end } else emptyList()
    val (ride, end) = listOf(rides, there, there.filter { (d, _) -> d.headsign == leg.headsign.orEmpty() })
        .firstNotNullOfOrNull { it.singleOrNull() } ?: return gone
    return leg.copy(run = Run(ride.tripId, ride.scheduled, end, run.number))
}
