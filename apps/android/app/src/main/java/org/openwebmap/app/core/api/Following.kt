package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.encodeToJsonElement
import java.net.URLEncoder
import java.time.Instant
import kotlin.math.roundToLong

/*
 * A trip while it runs: where somebody on it is by the clock, and what to do next. Works without a
 * connection too, with the times that were known last. Port of apps/web/src/transit/following.ts;
 * docs/data-sources/transit.md, "Following a trip".
 */

/** A ride by the timetable, to ask how it does now. */
@Serializable
data class RideIds(
    val tripId: String,
    val fromStopId: String,
    val departure: String,
    val toStopId: String,
    val arrival: String,
    /** Their stations: live, it may stop at another platform. */
    val fromParentId: String? = null,
    val toParentId: String? = null,
)

/** (That the arrival is live says nothing about the platform.) */
private val TransitLeg.isDepartureLive get() = departureLive ?: realTime

/** Which departure of the timetable it is, whatever has changed since. */
private fun departureOf(leg: TransitLeg) = leg.ride?.let { it.tripId to it.departure }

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
    val fromParentId: String? = null,
    val toParentId: String? = null,
)

/** What somebody says about a ride themselves: the clock can't know who missed a train. */
@Serializable
data class Said(val ride: Int, val aboard: Boolean)

/** What is known besides the times. `warned`: they were told that they will miss this ride. */
data class Known(val said: Said? = null, val warned: Int? = null) {
    /** Whether they say that this ride took them, by what they say of one. */
    internal fun boarded(ride: Ride) = said != null && (if (said.aboard) ride.index <= said.ride else ride.index < said.ride)
}

/** Who was told that they will miss a train isn't told otherwise for a minute more or less. */
private const val STEADY_MS = 2 * 60_000L

/** What they are shown already: the service lets it hold for a minute more or less too. */
@Serializable
internal data class Told(val missed: Int? = null, val better: Boolean = false)

@Serializable
internal data class FollowQuestion(
    val query: String,
    val rides: List<FollowedRide>,
    /** When they were to leave: no way before that. */
    val start: String,
    val said: Said? = null,
    val told: Told = Told(),
    val known: JsonElement? = null,
)

/** What a plan said of a ride, as the service keeps it (apps/transit/src/strategy/underway.ts, `LastKnown`). */
@Serializable
private data class Heard(val departure: Time? = null, val arrival: Time? = null) {
    @Serializable
    data class Time(val time: String, val at: String)
}

/** The delays of a trip as a plan of `at` had them. */
private fun heardOf(trip: TransitItinerary, at: Long): JsonElement {
    fun iso(ms: Long) = Instant.ofEpochMilli(ms).toString()
    fun late(time: Long, planned: String?) = if (planned == null || Instant.parse(planned).toEpochMilli() == time) null else Heard.Time(iso(time), iso(at))
    return lenientJson.encodeToJsonElement(trip.legs.filter { it.kind == LegKind.TRANSIT }.map { Heard(late(it.start, it.ride?.departure), late(it.end, it.ride?.arrival)) })
}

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
    /** When the chances were worked out, epoch ms; none: they are of an answer before. */
    val knownAt: Long? = null,
    /** They sit in a vehicle: all of the ways start in it. */
    val aboard: Boolean = false,
    /** What they said when it was asked for: what it suggests is only about that. */
    val said: Said? = null,
    /** The ride they will miss by it. */
    val warned: Int? = null,
    /** What is wrong: the same as before, or something else. */
    val problem: String? = null,
    /** Their trip doesn't work: what was suggested was a way out, not a better one. */
    val broken: Boolean = false,
    /** Something else is wrong than before, and which way is best then is being worked out. */
    val pending: Boolean = false,
    /** What the service said of each ride: it holds that while there is no live data, so it is sent back. */
    val heard: JsonArray? = null,
    /** Some of the times are what was known then, epoch ms. */
    val since: Long? = null,
) {
    /** With the times known before, when the service doesn't know them (the timetable is another one). */
    internal fun withTimesOf(before: FollowAnswer?) =
        if (rides != null || before?.rides == null) this else copy(rides = before.rides, heard = before.heard, since = before.since ?: before.at)

    /** The ways next to their trip, or instead of what is left of it. */
    private val ways: List<TransitItinerary> get() = plan?.itineraries.orEmpty().drop(if (own) 1 else 0)

    /**
     * To walk to the destination, when they are stranded near it. Next to the vehicles, however soon they are: it is
     * later with each minute that one waits, so the best of the two would change on the way there.
     */
    internal val walk: TransitItinerary? get() = plan?.walk?.takeIf { !own }

    /**
     * Which vehicle is best may still be being worked out: when one leaves soon the walk waits for that, or they
     * would set off on foot and then see it.
     */
    internal fun walkAt(now: Long): TransitItinerary? = walk?.takeIf { !pending || ways.none { isOpen(it, stranded = true, now) && leavesAt(it) - now <= HOUR_MS } }
    internal val suggests: Boolean get() = ways.any { known[it.id]?.recommended == true }

    /** Tells whether an answer says something else than another one. */
    internal fun digest(): List<Any?> = listOf(
        rides?.map { listOf(it.start, it.end, it.cancelled, it.to.cancelled) },
        plan?.itineraries?.map { listOf(it.id, it.end, timesOf(it)) },
        own, aboard, warned,
    )

    /**
     * With what was known of the ways of the answer `before`, unless it was about something else. How sure an arrival is
     * goes with its times. A suggestion stays until its way loses against their trip, since it was made: it must not
     * come and go with each minute.
     */
    internal fun keeping(before: FollowAnswer?): FollowAnswer {
        if (before == null || before.said != said || (!before.aboard && aboard)) return this
        // (its ways began in a vehicle that they have left since)
        val gotOff = before.aboard && !aboard
        if (!gotOff && before.own != own) return this
        val from = if (gotOff) 1 else 0
        val old = before.plan?.itineraries.orEmpty().filter { it.id in before.known }.associateBy { vehiclesOf(it).drop(from) }
        // (their trip works again: whether another way is better than it has to be worked out)
        val again = before.broken && !broken
        fun ownEnd(of: FollowAnswer) = if (of.own) of.plan?.itineraries?.firstOrNull()?.end else null
        val trip = ownEnd(this)
        val now = plan?.itineraries.orEmpty().mapNotNull { way ->
            val was = old[vehiclesOf(way)] ?: return@mapNotNull null
            val its = before.known[was.id] ?: return@mapNotNull null
            val rated = its.rated ?: Rated(was.end, ownEnd(before))
            // (how much their trip lost meanwhile, if it is still one)
            val lost = if (trip == null || rated.own == null) 0 else trip - rated.own
            val holds = way.end - rated.end - lost <= STEADY_MS
            // (how sure an arrival is when nobody says how late the trains are, nobody knows)
            val same = since == null && was.end == way.end && timesOf(was).drop(from) == timesOf(way)
            way.id to TripChances(its.chances?.takeIf { same }, its.recommended && holds && !again, rated)
        }.toMap()
        return copy(known = now, knownAt = before.knownAt.takeIf { since == null })
    }

    /**
     * Live data can be missing for a while, and then the timetable's platform is only what was planned: who was sent
     * to another one (by what `asked` shows) stays there, on each way with that train, until something else is said.
     */
    internal fun holding(asked: FollowedTrip): FollowAnswer {
        val shown = asked.shown.legs.filter { it.kind == LegKind.TRANSIT }
        val moved = (asked.answer?.plan?.itineraries.orEmpty().flatMap { it.legs } + shown)
            .filter { it.from.trackChanged }.associate { departureOf(it) to it.from.track }
            // (what is known of their own train goes before what an older plan said)
            .minus(shown.filter { it.isDepartureLive && !it.from.trackChanged }.map(::departureOf).toSet())
        fun held(leg: TransitLeg, departure: Pair<String, String>? = departureOf(leg)): TransitLeg {
            val track = if (departure == null || leg.isDepartureLive || leg.from.trackChanged) null else moved[departure]
            return if (track == null) leg else leg.copy(from = leg.from.copy(track = track, trackChanged = true))
        }
        return copy(
            rides = rides?.mapIndexed { i, leg -> held(leg, shown.getOrNull(i)?.let(::departureOf)) },
            plan = plan?.copy(itineraries = plan.itineraries.map { way -> way.copy(legs = way.legs.map { held(it) }) }),
        )
    }

    /** No other way was found. (Ways that have all gone since say nothing, when there is no connection.) */
    internal val none: Boolean get() = plan != null && !pending && ways.isEmpty() && walk == null

    val ownChances: Chances? get() = if (own) plan?.itineraries?.firstOrNull()?.let { known[it.id]?.chances } else null

    /** The way to show next to the trip: a clearly better one, or how to go on when it breaks (`needed`). */
    fun otherWay(needed: Boolean, now: Long): TransitItinerary? {
        // (what has left meanwhile is no way any more, however old the answer is)
        val open = ways.filter { isOpen(it, stranded = needed, now) }
        val way = open.firstOrNull { known[it.id]?.recommended == true } ?: if (needed && !pending) open.minByOrNull { it.end } else null
        return way?.copy(chances = known[way.id]?.chances, chancesAsked = null)
    }

    /** (A minute for the clocks.) `stranded`: they got off the vehicle for it, as their own trip doesn't work. */
    private fun isOpen(way: TransitItinerary, stranded: Boolean, now: Long): Boolean {
        val (first, second) = ridesOf(way).let { it.firstOrNull() to it.getOrNull(1) }
        // (without a connection the last answer may be from before they got off)
        val off = if (stranded) second?.on?.start ?: way.end else first?.off?.end
        // (the walk to its first vehicle takes its time: one has to set off)
        val until = (if (aboard) off else first?.let { way.start }) ?: return true
        return until > now - 60_000
    }
}

/** A way without the times it is at now: its vehicles, and where one gets off them. */
private fun vehiclesOf(way: TransitItinerary): List<String> = way.legs.mapNotNull { leg -> leg.ride?.let { "${it.tripId} ${it.toParentId ?: it.toStopId}" } }

/** The times at which one changes on it. */
private fun timesOf(way: TransitItinerary) = way.legs.filter { it.ride != null }.map { it.start to it.end }

/** With ids that tell apart to get off a train and to stay in it for longer. */
internal fun TransitPlan.apart(): TransitPlan {
    val ways = itineraries.map { it.copy(id = (listOf(it.id) + vehiclesOf(it)).joinToString("|")) }
    return copy(itineraries = ways, chances = chances?.copy(trips = ways.map { it.id }))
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
    val ride: Ride?

    data class Board(override val ride: Ride) : TripStep
    data class Alight(override val ride: Ride, val next: Ride?) : TripStep

    /** Out of the last vehicle. */
    data object Walk : TripStep {
        override val ride: Ride? = null
    }
}

enum class Lost {
    MISSED,
    WILL_MISS,
    CANCELLED,

    /** It runs, but not to the stop where they get off. */
    SKIPS,
}

/** A ride that doesn't work any more, as foreseen. */
data class BrokenRide(val ride: Ride, val why: Lost)

/** The trip's rides for the service. None: the timetable doesn't say which vehicles they are. */
internal fun followedRides(trip: TransitItinerary): List<FollowedRide>? {
    val rides = mutableListOf<FollowedRide>()
    for (leg in trip.legs) {
        if (leg.kind != LegKind.TRANSIT) {
            rides.removeLastOrNull()?.let { rides += it.copy(walk = it.walk + leg.durationS.roundToLong()) }
        } else {
            val r = leg.ride ?: return null
            rides += FollowedRide(r.tripId, r.fromStopId, r.departure, r.toStopId, r.arrival, walk = 0, stay = leg.stayOn, r.fromParentId, r.toParentId)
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
            departureLive = now.departureLive,
            arrivalLive = now.arrivalLive,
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

fun brokenAt(rides: List<Ride>, known: Known = Known()): BrokenRide? {
    val said = known.said
    rides.forEachIndexed { i, ride ->
        val took = known.boarded(ride)
        if (!took && ride.on.cancelled) return BrokenRide(ride, Lost.CANCELLED)
        val before = rides.getOrNull(i - 1)
        // (who says that they aren't in it is where it leaves)
        if (before != null && !took && ride.index != said?.ride) {
            val there = before.off.end + before.walkS * 1000
            if (there + (if (known.warned == ride.index) STEADY_MS else 0) > ride.on.start) return BrokenRide(ride, Lost.WILL_MISS)
        }
        // (or it doesn't go on under its other number; and of one that runs all the same, against the
        // reports, they aren't true for its stops either)
        val skips = ride.off.cancelled || ride.off.to.cancelled
        if (skips && !ride.on.cancelled && !(said != null && ride.index < said.ride)) return BrokenRide(ride, Lost.SKIPS)
    }
    return null
}

fun stepAt(rides: List<Ride>, now: Long, known: Known = Known()): TripStep {
    val heard = rides.firstOrNull { it.index == known.said?.ride }
    if (heard != null && known.said?.aboard == false) return TripStep.Board(heard)
    // (what was cancelled or gone before one got there didn't take anybody; what only leaves out their
    // stop did, and they can't have got off there)
    val broken = brokenAt(rides, known)
    val skips = broken?.ride?.takeIf { broken.why == Lost.SKIPS }
    val open = if (broken == null) rides.size else rides.indexOf(broken.ride) + (if (skips != null) 1 else 0)
    val last = rides.withIndex().indexOfLast { (i, it) -> known.boarded(it) || (i < open && it.on.start <= now) }
    val ride = rides.getOrNull(last)
    val next = rides.getOrNull(last + 1)
    if (ride != null && (ride.off.end > now || ride == skips)) return TripStep.Alight(ride, next)
    return if (next != null) TripStep.Board(next) else TripStep.Walk
}

/** What to tell somebody on a trip at one moment. */
data class TripMoment(
    val step: TripStep,
    /** The ride they can't take, and why. */
    val lost: Ride?,
    val why: Lost?,
    /** A way to take instead: only when they need one or it is clearly better. */
    val way: TransitItinerary?,
    /** It starts in the vehicle they sit in. */
    val aboard: Boolean = false,
    /** To walk there instead: only when they are stranded near it. */
    val walk: TransitItinerary? = null,
    /** The walk is what to do now: tomorrow's first train isn't. */
    val walkFirst: Boolean = false,
    /** They were asked for, and there is no other one. */
    val none: Boolean = false,
    /** The ride that they may be in all the same: it waited, they ran, or what is reported isn't true. */
    val maybeOn: Ride? = null,
    /** They sit in it for all that is known. By the clock alone, a train that is late has left. */
    val inIt: Boolean = true,
) {
    /** The vehicle they wait for or sit in is the one that doesn't work: there is no next step but the other way. */
    val stuck: Boolean get() = lost != null && step.ride == lost

    /** The ride they get off next: of the other way, when their own trip doesn't work and that starts in it. */
    val offNext: Ride? get() {
        val own = (step as? TripStep.Alight)?.ride ?: return null
        val other = way?.takeIf { aboard && lost != null }?.let { ridesOf(it).firstOrNull() }
        return other ?: own.takeIf { !stuck }
    }

    /** What is worth a sound at `now`, the most pressing first. `said`: what they were told already. */
    fun news(now: Long, said: Set<TripNews> = emptySet()): List<TripNews> = buildList {
        offNext?.takeIf { inIt }?.let { if (it.off.end - now in 1..GET_OFF_SOON_MS) add(getOff(it)) }
        // (who says themselves that they missed it needs no alarm)
        if (lost != null) {
            if (why != Lost.MISSED) add(TripNews(News.LOST, "${lost.index} $why"))
        } else if (way != null) {
            add(TripNews(News.BETTER_WAY, way.legs.firstNotNullOfOrNull { it.ride }?.tripId.orEmpty()))
        }
        // (nobody should go to the platform of a train that doesn't take them, or only to where nothing goes on)
        val next = (step as? TripStep.Board)?.ride?.takeIf { !stuck && (lost == null || way == null || ridesOf(way).firstOrNull()?.on?.ride?.tripId == it.on.ride?.tripId) }
        val from = next?.on?.from
        // (also back to the timetable's, for who was sent to another one; without live data that is only what was planned)
        if (from?.track != null && (from.trackChanged || (next.on.isDepartureLive && said.any { it.what == News.PLATFORM && it.about.startsWith("${next.index} ") }))) {
            add(TripNews(News.PLATFORM, "${next.index} ${from.track}"))
        }
    }
}

enum class News { GET_OFF, LOST, BETTER_WAY, PLATFORM }

/** (Two rides in a row may end at a "Bahnhof".) */
private fun getOff(ride: Ride) = TripNews(News.GET_OFF, "${ride.on.ride?.tripId} ${ride.off.to.name}")

/** Said once: `about` tells two of a kind apart. */
data class TripNews(val what: News, val about: String)

/** When its first vehicle leaves: the walk there before that is no waiting. */
private fun leavesAt(way: TransitItinerary) = ridesOf(way).firstOrNull()?.on?.start ?: way.start

/** What leaves later than that isn't soon. */
private const val HOUR_MS = 60 * 60_000L

/** Long before they leave nothing is urgent, and a phone awake all night would be flat in the morning. */
private const val AHEAD_MS = 90 * 60_000L
private const val SELDOM_MS = 30 * 60_000L

/** So long after they should be there it still asks: also longer for who is on another way, up to so long. */
private const val LATE_MS = 30 * 60_000L
private const val LOST_MS = 3 * 60 * 60_000L

/** A clock counts down the last hour. */
const val COUNTDOWN_MS = 60 * 60_000L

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
    /** From when the times of `trip` are, epoch ms. */
    val heardAt: Long = 0,
) {
    /** With the times known last. */
    val shown: TransitItinerary = answer?.rides?.let { withLive(trip, it) } ?: trip
    val rides: List<Ride> = ridesOf(shown)

    /** The answer to what they say now: another one suggests nothing. */
    private val current: FollowAnswer? get() = answer?.takeIf { it.said == said }

    /** To get off, when that is later than they may have been told: the train is held, or they aren't in it yet. */
    fun offLater(now: Long): TripNews? {
        val moment = at(now)
        val next = moment.offNext
        // (not for a minute more or less)
        if (next != null) return getOff(next).takeIf { next.off.end - now > 2 * GET_OFF_SOON_MS }
        return (moment.step as? TripStep.Board)?.ride?.let(::getOff)
    }

    fun at(now: Long): TripMoment {
        val known = Known(said, answer?.warned)
        val step = stepAt(rides, now, known)
        // (one that is only late has not left without them)
        val missed = (step as? TripStep.Board)?.ride?.takeIf { said?.aboard == false && it.on.start <= now }
        val broken = brokenAt(rides, known)
        val lost = missed ?: broken?.ride
        val why = if (missed != null) Lost.MISSED else broken?.why
        val early = if (broken?.why == Lost.WILL_MISS) 2 * 60_000 else 0
        val maybeOn = (step as? TripStep.Board)?.ride?.takeIf {
            said?.aboard == false || (it == broken?.ride && broken.why != Lost.SKIPS && it.on.start - early <= now)
        }
        val way = if (step == TripStep.Walk) null else current?.otherWay(needed = lost != null, now)
        // (without a connection the answer is from a while ago, and they may still be where they were)
        val walk = current?.walkAt(now)?.takeIf { lost != null && step != TripStep.Walk }?.let { it.copy(end = maxOf(it.end, now + (it.durationS * 1000).toLong())) }
        val walkFirst = walk != null && way != null && leavesAt(way) - now > HOUR_MS
        val on = (step as? TripStep.Alight)?.ride?.on
        val inIt = on == null || failed || known.boarded(step.ride) || (answer != null && answer.at >= on.start)
        return TripMoment(step, lost, why, way, current?.aboard == true, walk, walkFirst, none = current?.none == true, maybeOn, inIt)
    }

    /** They said that they aren't in a train that is only late: the clock knows again when it leaves. */
    internal fun waitsForLate(now: Long) = said?.aboard == false && (rides.firstOrNull { it.index == said.ride }?.on?.start ?: 0) > now

    /** On another way from now on, which starts where it says. */
    fun taking(way: TransitItinerary): FollowedTrip {
        val from = way.legs.first().from.lngLat
        val start = URLEncoder.encode("${from.lat},${from.lon}", "UTF-8")
        // (it starts in the vehicle they sit in, whatever is reported about that)
        val inIt = if (current?.aboard == true) Said(0, aboard = true) else null
        return FollowedTrip(way, query.replace(FROM_PLACE, "fromPlace=$start"), server, inIt, heardAt = answer?.let { it.since ?: it.at } ?: heardAt)
    }

    /**
     * Until when it is worth asking about, epoch ms: people arrive late. The train that they sit in may be there after one
     * that they miss was to be, and then they go on another way (which there always is: not for ever).
     */
    fun over(now: Long): Long {
        val last = maxOf(shown.end, shown.legs.maxOf { it.end })
        val way = at(now).takeIf { it.lost != null }?.way?.end ?: last
        return way.coerceIn(last, last + LOST_MS) + LATE_MS
    }

    /** Long before they leave: no sounds yet, and the phone may sleep. */
    fun isFar(now: Long) = shown.start - now > AHEAD_MS

    /** When something else is to be shown or said next by the clock, epoch ms. */
    fun nextChange(now: Long): Long {
        val steps = rides.flatMap { listOf(it.on.start, it.off.end) } + shown.end
        val off = (rides + listOfNotNull(at(now).offNext)).flatMap { listOf(it.off.end - GET_OFF_SOON_MS, it.off.end) }
        return (steps + steps.map { it - COUNTDOWN_MS } + off + shown.start).filter { it > now }.minOrNull() ?: over(now)
    }

    /** How long until the next question: often near a change, else it would only cost battery. */
    fun nextAskMs(now: Long): Long {
        if (isFar(now)) return minOf(SELDOM_MS, shown.start - AHEAD_MS - now).coerceAtLeast(60_000)
        // (their train was to leave while the last question was under way: whether it did)
        if (answer != null && !at(now).inIt) return 1_000
        val soon = rides.any { ride -> listOf(ride.on.start, ride.off.end).any { it - now in -2 * 60_000L..20 * 60_000L } }
        val wait = if (soon || said?.aboard == false) 60_000L else 180_000L
        // (and when a train is to leave: whether it did)
        return rides.map { it.on.start - now }.filter { it in 1..wait }.minOrNull() ?: wait
    }
}

private val FROM_PLACE = Regex("fromPlace=[^&]*")

@Serializable
internal data class MotisFollowing(
    val rides: List<MotisLeg>? = null,
    val plan: MotisPlanResponse? = null,
    val own: Boolean = false,
    val at: MotisWhereabouts? = null,
    val known: JsonArray? = null,
    val since: String? = null,
)

/** None: there. */
@Serializable
internal data class MotisWhereabouts(val aboard: Boolean = false)

internal fun followQuestion(followed: FollowedTrip): String? = followedRides(followed.trip)?.let { rides ->
    val told = Told(followed.answer?.warned, better = followed.answer?.let { it.suggests && !it.broken } == true)
    lenientJson.encodeToString(FollowQuestion(followed.query, rides, Instant.ofEpochMilli(followed.trip.start).toString(), followed.said, told, followed.answer?.heard ?: heardOf(followed.trip, followed.heardAt)))
}
