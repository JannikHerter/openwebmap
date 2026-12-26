package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlin.math.roundToLong

/*
 * A trip while it runs: where somebody on it is by the clock, and what to do next. Works without a
 * connection too, with the times that were known last. Port of apps/web/src/transit/following.ts;
 * docs/data-sources/transit.md, "Following a trip".
 */

/** A ride by the timetable, to ask how it does now. */
@Serializable
data class RideIds(val tripId: String, val fromStopId: String, val departure: String, val toStopId: String, val arrival: String)

/** A ride as the service wants it. */
@Serializable
internal data class FollowedRide(
    val tripId: String,
    val fromStopId: String,
    val departure: String,
    val toStopId: String,
    val arrival: String,
    /** Seconds on foot after it. */
    val walk: Long,
    /** One stays in the vehicle of the ride before. */
    val stay: Boolean = false,
)

/** What somebody says about a ride themselves: the clock can't know who missed a train. */
@Serializable
data class Said(val ride: Int, val aboard: Boolean)

@Serializable
internal data class FollowQuestion(val query: String, val rides: List<FollowedRide>, val said: Said? = null)

/** How a followed trip does (`POST /v6/follow`). */
data class FollowAnswer(
    /** None: the timetable is another one by now. */
    val rides: List<TransitLeg>?,
    /** The ways from here. None: there. */
    val plan: TransitPlan?,
    /** The first of them is what is left of the trip. */
    val own: Boolean,
    /** When it was asked for, epoch ms. */
    val at: Long,
    val known: Map<String, TripChances> = emptyMap(),
) {
    val ownChances: Chances? get() = if (own) plan?.itineraries?.firstOrNull()?.let { known[it.id]?.chances } else null

    /** The way to show next to the trip: a clearly better one, or how to go on when it breaks (`needed`). */
    fun otherWay(needed: Boolean): TransitItinerary? {
        val ways = plan?.itineraries.orEmpty().drop(if (own) 1 else 0)
        val way = ways.firstOrNull { known[it.id]?.recommended == true } ?: if (needed) ways.minByOrNull { it.end } else null
        return way?.copy(chances = known[way.id]?.chances, chancesAsked = null)
    }
}

/** From getting on to getting off: a vehicle that goes on under another number is one ride. */
data class Ride(
    /** Of its first part, among the trip's rides. */
    val index: Int,
    val on: TransitLeg,
    val off: TransitLeg,
    /** Seconds on foot after it. */
    val walkS: Double = 0.0,
) {
    val name: String get() = on.line ?: on.headsign ?: on.to.name
}

sealed interface TripStep {
    data class Board(val ride: Ride) : TripStep
    data class Alight(val ride: Ride, val next: Ride?) : TripStep

    /** Out of the last vehicle. */
    data object Walk : TripStep
}

/** A ride that one can't take any more, as foreseen. */
data class BrokenRide(val ride: Ride, val cancelled: Boolean)

/** The trip's rides for the service. None: the timetable doesn't say which vehicles they are. */
internal fun followedRides(trip: TransitItinerary): List<FollowedRide>? {
    val rides = mutableListOf<FollowedRide>()
    for (leg in trip.legs) {
        if (leg.kind != LegKind.TRANSIT) {
            rides.removeLastOrNull()?.let { rides += it.copy(walk = it.walk + leg.durationS.roundToLong()) }
        } else {
            val r = leg.ride ?: return null
            rides += FollowedRide(r.tripId, r.fromStopId, r.departure, r.toStopId, r.arrival, walk = 0, stay = leg.stayOn)
        }
    }
    return rides.takeIf { it.isNotEmpty() }
}

fun canFollow(trip: TransitItinerary) = followedRides(trip) != null

/** The trip with the times of now: `live` has its rides, without their way on the map. */
fun withLive(trip: TransitItinerary, live: List<TransitLeg>): TransitItinerary {
    var ride = 0
    // when one is out of the vehicle before
    var out: Long? = null
    val legs = trip.legs.map { leg ->
        if (leg.kind != LegKind.TRANSIT) {
            val start = out ?: return@map leg
            val end = start + (leg.durationS * 1000).roundToLong()
            out = end
            return@map leg.copy(start = start, end = end)
        }
        val now = live.getOrNull(ride++) ?: return@map leg
        out = now.end
        leg.copy(
            from = now.from.copy(notices = leg.from.notices),
            to = now.to.copy(notices = leg.to.notices),
            start = now.start,
            end = now.end,
            durationS = now.durationS,
            realTime = now.realTime,
            cancelled = now.cancelled,
            intermediateStops = now.intermediateStops,
            departureDelayMin = now.departureDelayMin,
            arrivalDelayMin = now.arrivalDelayMin,
        )
    }
    val end = legs.lastOrNull()?.end ?: trip.end
    return trip.copy(
        legs = legs,
        end = end,
        durationS = (end - trip.start) / 1000.0,
        realTime = legs.any { it.realTime },
        cancelled = legs.any { it.cancelled },
    )
}

fun ridesOf(trip: TransitItinerary): List<Ride> {
    val rides = mutableListOf<Ride>()
    var index = 0
    for (leg in trip.legs) {
        val last = rides.lastOrNull()
        if (leg.kind != LegKind.TRANSIT) {
            if (last != null) rides[rides.lastIndex] = last.copy(walkS = last.walkS + leg.durationS)
            continue
        }
        if (last != null && leg.stayOn) rides[rides.lastIndex] = last.copy(off = leg) else rides += Ride(index, leg, leg)
        index++
    }
    return rides
}

fun brokenAt(rides: List<Ride>): BrokenRide? {
    rides.forEachIndexed { i, ride ->
        if (ride.on.cancelled || ride.off.cancelled) return BrokenRide(ride, cancelled = true)
        val before = rides.getOrNull(i - 1)
        if (before != null && before.off.end + before.walkS * 1000 > ride.on.start) return BrokenRide(ride, cancelled = false)
    }
    return null
}

fun stepAt(rides: List<Ride>, now: Long, said: Said? = null): TripStep {
    val heard = rides.firstOrNull { it.index == said?.ride }
    if (heard != null && said?.aboard == false) return TripStep.Board(heard)
    // (what was cancelled or gone before one got there didn't take anybody)
    val gone = brokenAt(rides)?.ride
    val open = if (gone == null) rides else rides.subList(0, rides.indexOf(gone))
    val last = open.indexOfLast { it.on.start <= now }
    val ride = rides.getOrNull(last)
    val next = rides.getOrNull(last + 1)
    if (ride != null && ride.off.end > now) return TripStep.Alight(ride, next)
    return if (next != null) TripStep.Board(next) else TripStep.Walk
}

@Serializable
internal data class MotisFollowing(
    val rides: List<MotisLeg>? = null,
    val plan: MotisPlanResponse? = null,
    val own: Boolean = false,
)

internal fun followQuestion(query: String, trip: TransitItinerary, said: Said?): String? =
    followedRides(trip)?.let { lenientJson.encodeToString(FollowQuestion(query, it, said)) }
