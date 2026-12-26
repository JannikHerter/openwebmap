package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import java.net.URLEncoder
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

enum class Lost { MISSED, WILL_MISS, CANCELLED }

/** What to tell somebody on a trip at one moment. */
data class TripMoment(
    val step: TripStep,
    /** The ride they can't take, and why. */
    val lost: Ride?,
    val why: Lost?,
    /** A way to take instead: only when they need one or it is clearly better. */
    val way: TransitItinerary?,
) {
    /** The next vehicle is the one they can't take: there is no next step but the other way. */
    val stuck: Boolean get() = lost != null && (step as? TripStep.Board)?.ride == lost

    /** What is worth a sound at `now`, the most pressing first. */
    fun news(now: Long): List<TripNews> = buildList {
        if (step is TripStep.Alight && step.ride.off.end - now <= GET_OFF_SOON_MS) add(TripNews(News.GET_OFF, "${step.ride.index}"))
        // (who says themselves that they missed it needs no alarm)
        if (lost != null) {
            if (why != Lost.MISSED) add(TripNews(News.LOST, "${lost.index} $why"))
        } else if (way != null) {
            add(TripNews(News.BETTER_WAY, way.legs.firstNotNullOfOrNull { it.ride }?.tripId.orEmpty()))
        }
        val from = (step as? TripStep.Board)?.ride?.on?.from
        if (from?.trackChanged == true) add(TripNews(News.PLATFORM, "${from.name} ${from.track}"))
    }
}

enum class News { GET_OFF, LOST, BETTER_WAY, PLATFORM }

/** Said once: `about` tells two of a kind apart. */
data class TripNews(val what: News, val about: String)

/** Time to pack one's things. */
private const val GET_OFF_SOON_MS = 3 * 60_000L

/** A trip that somebody is on (web: transit/Following.tsx). */
data class FollowedTrip(
    val trip: TransitItinerary,
    /** The plan's parameters ([TransitApi.paramsOf]). */
    val query: String,
    val server: String,
    val said: Said? = null,
    val answer: FollowAnswer? = null,
    /** The last question had no answer: the times are older. */
    val failed: Boolean = false,
) {
    /** With the times known last. */
    val shown: TransitItinerary = answer?.rides?.let { withLive(trip, it) } ?: trip
    val rides: List<Ride> = ridesOf(shown)

    fun at(now: Long): TripMoment {
        val step = stepAt(rides, now, said)
        val missed = (step as? TripStep.Board)?.ride?.takeIf { said?.aboard == false }
        val broken = brokenAt(rides)
        val why = when {
            missed != null -> Lost.MISSED
            broken == null -> null
            broken.cancelled -> Lost.CANCELLED
            else -> Lost.WILL_MISS
        }
        val lost = missed ?: broken?.ride
        return TripMoment(step, lost, why, if (step == TripStep.Walk) null else answer?.otherWay(needed = lost != null))
    }

    /** On another way from now on, which starts where it says. */
    fun taking(way: TransitItinerary): FollowedTrip {
        val from = way.legs.first().from.lngLat
        val start = URLEncoder.encode("${from.lat},${from.lon}", "UTF-8")
        return FollowedTrip(way, query.replace(FROM_PLACE, "fromPlace=$start"), server)
    }

    /** Until when it is worth asking about, epoch ms: people arrive late. */
    val over: Long get() = shown.end + 30 * 60_000

    /** When something else is to be shown or said next by the clock, epoch ms. */
    fun nextChange(now: Long): Long =
        (rides.flatMap { listOf(it.on.start, it.off.end - GET_OFF_SOON_MS, it.off.end) } + shown.start).filter { it > now }.minOrNull() ?: over

    /** How long until the next question: often near a change, else it would only cost battery. */
    fun nextAskMs(now: Long): Long {
        val soon = rides.any { ride -> listOf(ride.on.start, ride.off.end).any { it - now in -2 * 60_000L..20 * 60_000L } }
        return if (soon || said != null) 60_000 else 180_000
    }
}

private val FROM_PLACE = Regex("fromPlace=[^&]*")

@Serializable
internal data class MotisFollowing(
    val rides: List<MotisLeg>? = null,
    val plan: MotisPlanResponse? = null,
    val own: Boolean = false,
)

internal fun followQuestion(query: String, trip: TransitItinerary, said: Said?): String? =
    followedRides(trip)?.let { lenientJson.encodeToString(FollowQuestion(query, it, said)) }
