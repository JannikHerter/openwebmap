package org.openwebmap.app.core.api

import org.openwebmap.app.core.geo.LineIndex
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.WalkType
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

/*
 * The walks of a connection, turn by turn: the router follows the line the connection was planned
 * with, once somebody opens a walk. A port of the web app's transit/walk.ts.
 */

/** The router follows points this far apart better than the line's own, which are close together at corners. */
private const val STEP_M = 25.0

/** Further from the planned line, or longer or shorter than it, it is another way. */
private const val OFF_M = 20.0
private const val OFF_SHARE = 0.1

/** Steps and escalators, in Valhalla's maneuver types. */
private val STAIRS = setOf(40, 41)

/** What the plans walk with (km/h, apps/transit/src/valhalla.ts), unless the user has a speed of their own. */
private const val PLANNED_KMH = 4.3

/** Whether there is a way to describe: a change of platform has only its minutes. */
val TransitLeg.hasWay get() = kind == LegKind.WALK && (distanceM ?: 0.0) > 0 && shape.size > 1

/** [restM]: how long the straight bits are that were left out. */
data class MappedWay(val line: List<LngLat>, val restM: Double)

/**
 * A walk's line without its straight bits to the stop itself, where the map has no way (a
 * platform): the walk's distance leaves them out.
 */
fun mappedWay(leg: TransitLeg): MappedWay {
    val shape = leg.shape
    if (shape.size > 3) {
        val extra = lineLength(shape) - (leg.distanceM ?: 0.0)
        val first = lineLength(shape.take(2))
        val last = lineLength(shape.takeLast(2))
        fun isRest(m: Double) = m > 3 && abs(extra - m) <= 3
        if (isRest(last)) return MappedWay(shape.dropLast(1), last)
        if (isRest(first)) return MappedWay(shape.drop(1), first)
        if (isRest(first + last)) return MappedWay(shape.subList(1, shape.lastIndex), first + last)
    }
    return MappedWay(shape, 0.0)
}

/** Whether the router followed the walk that was planned, not one beside it. */
fun isPlanned(leg: TransitLeg, shape: List<LngLat>, lengthM: Double): Boolean {
    val planned = leg.distanceM ?: 0.0
    if (abs(lengthM - planned) > max(OFF_M, OFF_SHARE * planned)) return false
    val line = LineIndex(leg.shape)
    return shape.all { line.near(it, OFF_M) != null }
}

/** Options for the way on foot: the plan's walk, not a hike. */
fun walkOptions(options: RouteOptions): RouteOptions = options.copy(
    walkType = WalkType.WALK,
    speeds = options.speeds + (TravelMode.WALK to (options.speeds[TravelMode.WALK] ?: PLANNED_KMH)),
)

/** The walk with its steps; null if the router can't follow it. Throws when it isn't there. */
suspend fun Router.walkSteps(leg: TransitLeg, options: RouteOptions): Route? {
    val line = mappedWay(leg).line
    val metres = cumulative(line)
    val total = metres.last()
    val n = max(1, (total / STEP_M).roundToInt())
    val points = (0..n).map { pointAlong(line, metres, total * it / n).point }
    val route = try {
        trackRoute(points, TravelMode.WALK, walkOptions(options))
    } catch (e: RoutingException) {
        if (e.noRoute) return null
        throw e
    }
    // a plan without steps mustn't get any here, from the stairs beside a ramp
    val stairs = options.wheelchair && !leg.steps && !leg.stepsUnchecked && route.maneuvers.any { it.type in STAIRS }
    return route.takeIf { !stairs && isPlanned(leg, it.shape, it.lengthM) }
}

/** The ride a walk leads to, for somebody who is at its stop now. */
data class RideToCatch(
    val leg: TransitLeg,
    /** Whole minutes left there; negative: too late by so many. */
    val spareMin: Int,
    val why: FailureKind? = null,
    /** The way on that was found with the trip, if they can still take that. */
    val wayOn: TransitItinerary? = null,
)

/** … when they get to its stop at [at] (epoch ms); null for the last walk, or when a shared bike comes next. */
fun rideToCatch(trip: TransitItinerary, walk: Int, at: Long): RideToCatch? {
    val leg = trip.legs.getOrNull(walk + 1)?.takeIf { it.kind == LegKind.TRANSIT } ?: return null
    val why = when {
        leg.cancelled -> FailureKind.CANCELLED
        leg.from.cancelled || leg.to.cancelled -> FailureKind.SKIPPED
        leg.start < at -> FailureKind.MISSED
        else -> null
    }
    val wayOn = if (why == null) null else leg.ifMissed?.trip?.takeIf { way ->
        val first = way.legs.firstOrNull { it.kind == LegKind.TRANSIT }
        // (from another stop there is a walk first, for which `at` says nothing)
        first != null && first.start >= at && distanceM(first.from.lngLat, leg.from.lngLat) < 200 && failureOf(way) == null
    }
    return RideToCatch(leg, Math.floorDiv(leg.start - at, 60_000L).toInt(), why, wayOn)
}
