package org.openwebmap.app.core.outing

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withTimeoutOrNull
import org.openwebmap.app.core.api.LegKind
import org.openwebmap.app.core.api.PlannedTime
import org.openwebmap.app.core.api.TransitItinerary
import org.openwebmap.app.core.api.TransitLeg
import org.openwebmap.app.core.api.TransitStop
import org.openwebmap.app.core.api.TransitPlan
import org.openwebmap.app.core.api.TransitQuery
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import java.time.Instant
import java.time.ZoneId
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong

/*
 * An Outing (GLOSSARY.md): the Approach from home to the start of a Tour, the Tour itself on
 * foot or by bike, and the Return from its end, with one overall time. Put together here from
 * the existing APIs, not by a server endpoint (ADR 0019). A port of the web app's
 * outing/outing.ts.
 */

/**
 * How the Approach and the Return go: public transport (and walking), by car, or by car to a
 * park-and-ride car park and on by public transport (and back to it).
 */
enum class ApproachMode { TRANSIT, CAR, PARK_RIDE }

/** What the user chose for an Outing (the Tour is the trip in the directions panel). */
data class OutingSettings(
    val approach: ApproachMode,
    /** Where the Approach starts and the Return ends; null: Home, else the current location. */
    val from: Place? = null,
)

/** One way between home and the Tour: a public transport itinerary, or a drive and a walk. */
data class OutingLeg(
    /** Epoch ms. */
    val start: Long,
    val end: Long,
    val itinerary: TransitItinerary? = null,
    val drive: Route? = null,
    val walk: Route? = null,
)

data class OutingPlan(
    val approach: OutingLeg,
    val tourStart: Long,
    val tourEnd: Long,
    val tourS: Double,
    /** The Tour's time is DIN 33466 hiking time (else the router's). */
    val tourDin: Boolean,
    /** The Return from the Tour's estimated end; null when none was found that day. */
    val ret: OutingLeg? = null,
    /** By public transport: the last Return that still gets home that day. */
    val lastReturn: OutingLeg? = null,
    /** The Tour ends after the last Return leaves (or none goes at all). */
    val late: Boolean,
    /**
     * By car: the car park the app suggests near the Tour's start (none named nearby: null).
     * Park and ride: the car park the Approach drives to, where the Return goes back to.
     */
    val parking: Place? = null,
)

/**
 * Walking time by DIN 33466, the German standard for hiking signs: 4 km/h on the flat, 300 m
 * up or 500 m down an hour; the longer of the two plus half the shorter.
 */
fun din33466S(distanceM: Double, ascentM: Double, descentM: Double): Double {
    val flat = distanceM / 4000
    val vertical = ascentM / 300 + descentM / 500
    return Math.round((max(flat, vertical) + min(flat, vertical) / 2) * 3600).toDouble()
}

/**
 * Use DIN 33466 for walks with heights. A personal walking speed can lengthen the
 * Tour, but must never cut the time allowed for climbs and descents.
 */
fun tourDuration(route: Route, options: RouteOptions = RouteOptions()): Pair<Double, Boolean> {
    val elevation = route.elevation
    if (route.mode == TravelMode.WALK && !options.wheelchair && elevation != null) {
        val seconds = din33466S(route.lengthM, elevation.ascentM.toDouble(), elevation.descentM.toDouble())
        if (options.routeSpeed(route.mode) == null || seconds >= route.timeS) return seconds to true
    }
    return route.timeS to false
}

/** A Tour's end this close to the car is walked back to without asking public transport. */
private const val BACK_TO_CAR_WALK_M = 300.0
/** Car parks this far from the Tour's start are offered (straight line). */
const val PARKING_RADIUS_KM = 1.0
/** A car route ending this close to the Tour's start needs no walk from the car. */
private const val NO_WALK_M = 50.0
/** Walking back to the car this much longer than the last bus would have taken is worth a warning. */
private const val LATE_WALK_EXTRA_S = 30 * 60
/** Give fast answers (including no nearby stop) time to rule out a needless plan home. */
private const val LAST_RETURN_DELAY_MS = 400L
/** Only look ahead when the Tour and up to three hours each way still fit today. */
private const val TRAVEL_BOTH_WAYS_MS = 6 * 3_600_000L


/** The itinerary that arrives first (leaving at a time) or leaves last (arriving by one). */
fun bestItinerary(itineraries: List<TransitItinerary>, arriveBy: Boolean): TransitItinerary? {
    val usable = itineraries.filter { !it.cancelled }
    return if (arriveBy) usable.maxByOrNull { it.start } else usable.minByOrNull { it.end }
}

/** The end of the day `ms` falls on in a zone (23:59): "the last connection home that day" (web: the same). */
fun endOfDay(ms: Long, zone: ZoneId): Long =
    Instant.ofEpochMilli(ms).atZone(zone).withHour(23).withMinute(59).withSecond(0).withNano(0).toInstant().toEpochMilli()

/** The requests an Outing needs (AppViewModel: the transit service, the router, the geocoder). */
interface OutingDeps {
    suspend fun plan(q: TransitQuery, beforeLongWalk: suspend () -> Unit = {}): TransitPlan
    suspend fun route(waypoints: List<LngLat>, mode: TravelMode, options: RouteOptions, planned: PlannedTime? = null): List<Route>
    /** Named car parks near a point, and those OSM marks for hikers (tag hiking=yes). */
    suspend fun parkings(near: LngLat): List<Place>
}

/** Car parks for hikers: tagged so in OSM, or named so ("Wanderparkplatz", "hikers' car park"). */
private val HIKING_NAME = Regex("wander|hiking|hiker|randonn|wandel", RegexOption.IGNORE_CASE)

/**
 * The car park for a Tour: the nearest one for hikers (tag hiking=yes, or by its name), else
 * the nearest. Hikers' car parks are where paths start and where parking is meant for the day.
 */
fun chooseParking(places: List<Place>, tourFrom: LngLat): Place? {
    val hikers = places.filter { it.tags["hiking"] == "yes" || HIKING_NAME.containsMatchIn(it.name) }
    return hikers.minByOrNull { distanceM(tourFrom, it.lngLat) } ?: places.minByOrNull { distanceM(tourFrom, it.lngLat) }
}

data class OutingInput(
    val home: LngLat,
    /** The Tour's route (the selected route of the trip); its mode is how it is travelled. */
    val tour: Route,
    val approach: ApproachMode,
    /** When the Approach leaves (`arriveBy`: when it reaches the Tour's start), epoch ms; null: now. */
    val timeMs: Long?,
    val arriveBy: Boolean,
    val options: RouteOptions,
)

/** No Approach (or Return) was found: `part` says which ("approach" or "return"). */
class OutingException(val part: String) : Exception("no $part")

/** A request that may fail without failing the Outing (a cancelled one still cancels it). */
internal suspend fun <T> optionalRequest(block: suspend () -> T): T? = try {
    block()
} catch (e: kotlinx.coroutines.CancellationException) {
    throw e
} catch (_: Exception) {
    null
}

private fun leg(it: TransitItinerary) = OutingLeg(it.start, it.end, itinerary = it)

private fun hasRide(leg: OutingLeg?) = leg?.itinerary?.legs?.any { it.kind == LegKind.TRANSIT } == true

/** `latestStart`: leaving later is no way back that day. */
private suspend fun transitLeg(deps: OutingDeps, input: OutingInput, from: LngLat, to: LngLat, time: Long, arriveBy: Boolean, latestStart: Long = Long.MAX_VALUE, parkRide: Boolean = false, beforeLongWalk: suspend () -> Unit = {}): OutingLeg? {
    val plan = deps.plan(
        // a bike Tour: the bike goes along there and back
        TransitQuery(from, to, time, arriveBy, wheelchair = input.options.wheelchair, regionalOnly = input.options.regionalOnly, filters = input.options.transitFilters, bike = input.tour.mode == TravelMode.BIKE, parkRide = parkRide),
        beforeLongWalk,
    )
    return (bestItinerary(plan.itineraries.filter { it.start <= latestStart }, arriveBy) ?: plan.walk)?.let(::leg)
}

private suspend fun firstRoute(deps: OutingDeps, waypoints: List<LngLat>, mode: TravelMode, options: RouteOptions, planned: PlannedTime? = null): Route =
    deps.route(waypoints, mode, options, planned).firstOrNull() ?: throw IllegalStateException("no route")

/**
 * Plans an Outing: the Approach for the chosen time, the Tour's estimated duration, the Return
 * from its end and, by public transport, the last Return that still gets home that day. By car
 * the Return goes back to the parked car first (walking, or by public transport when that is
 * faster), then drives home.
 */
suspend fun planOuting(input: OutingInput, deps: OutingDeps, now: Long = System.currentTimeMillis()): OutingPlan = coroutineScope {
    val tourFrom = input.tour.shape.firstOrNull() ?: throw IllegalStateException("empty tour")
    val tourTo = input.tour.shape.last()
    val (tourS, tourDin) = tourDuration(input.tour, input.options)
    val tourMs = (tourS * 1000).roundToLong()
    val time = input.timeMs ?: now
    val homeZone = zoneAt(input.home)
    val arriveBy = input.arriveBy && input.timeMs != null
    val walking = RouteOptions(wheelchair = input.options.wheelchair)
    // between the car and a bike Tour it is ridden
    val bike = input.tour.mode == TravelMode.BIKE
    val backMode = if (bike) TravelMode.BIKE else TravelMode.WALK
    val backOptions = if (bike) input.options else walking

    if (input.approach != ApproachMode.CAR) {
        val parkRide = input.approach == ApproachMode.PARK_RIDE
        val expectedEnd = endOfDay(time, homeZone)
        val firstTry = CompletableDeferred<Unit>()
        val outward = async {
            try {
                transitLeg(deps, input, input.home, tourFrom, time, arriveBy, parkRide = parkRide) { firstTry.complete(Unit) }
            } finally {
                firstTry.complete(Unit)
            }
        }
        // On a slow first search the last train can take just as long. Only start its
        // first request early. The two Returns can share the expensive longer walks
        // on the server only if they retry together.
        val firstReturn = CompletableDeferred<Unit>()
        val pending = if (!parkRide && !arriveBy && expectedEnd - time >= tourMs + TRAVEL_BOTH_WAYS_MS &&
            withTimeoutOrNull(LAST_RETURN_DELAY_MS) { firstTry.await() } == null
        ) async {
            // The Approach can still fail or leave another day.
            try {
                Result.success(transitLeg(deps, input, tourTo, input.home, expectedEnd, true) { firstReturn.await() })
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                Result.failure(e)
            }
        } else null
        val approach = outward.await() ?: throw OutingException("approach")
        val tourStart = approach.end
        val tourEnd = tourStart + tourMs
        // park and ride: back to the car park (when the Approach did drive to one), then home
        val parking = approach.itinerary?.legs?.firstOrNull { it.kind == LegKind.CAR }?.to?.let {
            Place(id = "pr:${it.lngLat.lon},${it.lngLat.lat}", name = it.name, lngLat = it.lngLat)
        }
        val backTo = parking?.lngLat ?: input.home
        // the day of the Outing is the day it starts: a connection the next morning is no way back
        val dayEnd = endOfDay(approach.start, homeZone)
        // If this already failed when the Approach arrives, do the ordinary lookup.
        val failedEarly = pending?.isCompleted == true && pending.await().isFailure
        val usePending = parking == null && dayEnd == expectedEnd && !failedEarly
        if (!usePending) pending?.cancel()
        val ret = async {
            val leg = transitLeg(deps, input, tourTo, backTo, tourEnd, false, dayEnd) { firstReturn.complete(Unit) }
            // If the timed Return needs no retry, its first answer is already the final one.
            firstReturn.complete(Unit)
            leg
        }
        val lastReturn = async {
            if (pending != null && usePending) pending.await().getOrThrow()
            else transitLeg(deps, input, tourTo, backTo, dayEnd, true)
        }
        val toCar = ret.await()
        val back = if (toCar != null && parking != null) {
            val home = firstRoute(deps, listOf(parking.lngLat, input.home), TravelMode.CAR, input.options, PlannedTime(toCar.end))
            toCar.copy(end = toCar.end + (home.timeS * 1000).roundToLong(), drive = home)
        } else toCar
        // the last one that day: a walk home (no connection at all) is no "last connection"
        val last = lastReturn.await().takeIf(::hasRide)
        return@coroutineScope OutingPlan(
            approach = approach,
            tourStart = tourStart,
            tourEnd = tourEnd,
            tourS = tourS,
            tourDin = tourDin,
            ret = back,
            lastReturn = last,
            late = back == null || (last != null && last.start < tourEnd),
            parking = parking,
        )
    }

    // by car: to a named car park near the start, else as close as the roads go
    val parking = optionalRequest { deps.parkings(tourFrom) }?.let { chooseParking(it, tourFrom) }
    val driveTo = parking?.lngLat ?: tourFrom
    var drive = firstRoute(deps, listOf(input.home, driveTo), TravelMode.CAR, input.options, PlannedTime(time))
    val car = drive.shape.lastOrNull() ?: driveTo
    val walkIn = if (distanceM(car, tourFrom) > NO_WALK_M) firstRoute(deps, listOf(car, tourFrom), backMode, backOptions) else null
    var start = time
    if (arriveBy) {
        // arriving by a time: leave as much earlier as the drive and the walk take
        start = time - ((drive.timeS + (walkIn?.timeS ?: 0.0)) * 1000).roundToLong()
        drive = firstRoute(deps, listOf(input.home, driveTo), TravelMode.CAR, input.options, PlannedTime(start))
        // the drive at that time may take longer or less long: still there by the time asked for
        start = time - ((drive.timeS + (walkIn?.timeS ?: 0.0)) * 1000).roundToLong()
    }
    val tourStart = start + ((drive.timeS + (walkIn?.timeS ?: 0.0)) * 1000).roundToLong()
    val approach = OutingLeg(start, tourStart, drive = drive, walk = walkIn)
    val tourEnd = tourStart + tourMs

    // back to the car: walk when it is close or quicker, else public transport
    val dayEnd = endOfDay(start, homeZone)
    val toCar = distanceM(tourTo, car)
    var lastBack: OutingLeg? = null
    val back: OutingLeg? = when {
        toCar > BACK_TO_CAR_WALK_M -> {
            val walkBack = async { optionalRequest { firstRoute(deps, listOf(tourTo, car), backMode, backOptions) } }
            val transit = async { optionalRequest { transitLeg(deps, input, tourTo, car, tourEnd, false, dayEnd) } }
            val last = async { optionalRequest { transitLeg(deps, input, tourTo, car, dayEnd, true) } }
            val walked = walkBack.await()?.let { OutingLeg(tourEnd, tourEnd + (it.timeS * 1000).roundToLong(), walk = it) }
            val ride = transit.await()
            val chosen = if (walked != null && (ride == null || walked.end <= ride.end)) walked else ride ?: walked
            // also when the walk was chosen: after the last bus it may be a long one
            lastBack = last.await().takeIf(::hasRide)
            chosen
        }
        toCar > NO_WALK_M -> {
            val walkBack = firstRoute(deps, listOf(tourTo, car), backMode, backOptions)
            OutingLeg(tourEnd, tourEnd + (walkBack.timeS * 1000).roundToLong(), walk = walkBack)
        }
        else -> OutingLeg(tourEnd, tourEnd)
    }
    if (back == null) throw OutingException("return")
    val home = firstRoute(deps, listOf(car, input.home), TravelMode.CAR, input.options, PlannedTime(back.end))
    val ret = OutingLeg(back.start, back.end + (home.timeS * 1000).roundToLong(), itinerary = back.itinerary, drive = home, walk = back.walk)
    OutingPlan(
        approach = approach,
        tourStart = tourStart,
        tourEnd = tourEnd,
        tourS = tourS,
        tourDin = tourDin,
        ret = ret,
        lastReturn = lastBack,
        // late only when missing the last bus costs a long walk, not one a little slower than the bus
        late = lastBack != null && lastBack.start < tourEnd && back.walk != null &&
            back.walk.timeS > (lastBack.end - lastBack.start) / 1000.0 + LATE_WALK_EXTRA_S,
        parking = parking,
    )
}

/** The Approach and the Return as legs of a connection, for the map's public transport lines (drives and walks included). */
fun outingLegs(plan: OutingPlan): List<TransitLeg> = listOfNotNull(plan.approach, plan.ret).flatMap { leg ->
    fun street(route: Route?, kind: LegKind) = route?.takeIf { it.shape.size >= 2 }?.let {
        TransitLeg(
            kind, TransitStop("", it.shape.first()), TransitStop("", it.shape.last()),
            leg.start, leg.end, realTime = false, durationS = it.timeS, shape = it.shape,
        )
    }
    listOfNotNull(street(leg.drive, LegKind.CAR), street(leg.walk, LegKind.WALK)) + leg.itinerary?.legs.orEmpty()
}
