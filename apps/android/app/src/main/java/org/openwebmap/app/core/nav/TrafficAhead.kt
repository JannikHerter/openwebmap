package org.openwebmap.app.core.nav

import org.openwebmap.app.core.api.closedStretches
import org.openwebmap.app.core.api.eventOnRoute
import org.openwebmap.app.core.geo.LineIndex
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.snapToLine
import org.openwebmap.app.core.model.EventGeometry
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TrafficEventKind
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max

/*
 * Live traffic while navigating: the next traffic report ahead on the route, and whether a
 * route the router picks now (with the traffic of now) is worth switching to. A port of the
 * web app's nav/traffic.ts; the reasons for each threshold are documented there.
 */

/** Reports further ahead than this aren't shown yet. */
const val AHEAD_MAX_M = 30_000.0

/** A report this close ahead is announced (once). */
const val ANNOUNCE_M = 2_000.0

data class EventAhead(
    val event: TrafficEvent,
    /** Distance from the current position to where the report starts on the route. */
    val aheadM: Double,
)

/** Fixed between traffic updates, even when the driver passes an event or turns back. */
internal class PlacedEvent(val event: TrafficEvent, val startM: Double, val endM: Double)

internal fun placeEvents(events: List<TrafficEvent>, line: LineIndex): List<PlacedEvent> {
    if (events.isEmpty()) return emptyList()
    return events.flatMap { event ->
        // The closed road, where it is known: the publisher's line may be farther off, or run against
        // the drive. A route can come over it more than once.
        if (event.closedRoads.isNotEmpty()) {
            return@flatMap closedStretches(line.shape, event.closedRoads).map { PlacedEvent(event, it.start, it.endInclusive) }
        }
        // The first point on the route and, only when on it, the last point of the report.
        val start = event.geometry.points.firstNotNullOfOrNull { line.near(it, 40.0) } ?: return@flatMap emptyList()
        val last = (event.geometry as? EventGeometry.Line)?.coordinates?.lastOrNull()
        val end = last?.let { line.near(it, 40.0) }
        listOf(PlacedEvent(event, start.alongM, max(start.alongM, end?.alongM ?: start.alongM)))
    }
}

/**
 * The reports on the route that start ahead of the position, nearest first. A report that has
 * begun behind the position (we are in the jam) counts as 0 m ahead until we have passed its
 * end.
 */
fun eventsAhead(events: List<TrafficEvent>, shape: List<LngLat>, alongM: Double): List<EventAhead> =
    eventsAhead(placeEvents(events, LineIndex(shape)), alongM)

internal fun eventsAhead(events: List<PlacedEvent>, alongM: Double): List<EventAhead> {
    if (events.isEmpty()) return emptyList()
    val out = ArrayList<EventAhead>()
    for (placed in events) {
        if (placed.endM < alongM) continue
        val aheadM = max(0.0, placed.startM - alongM)
        if (aheadM <= AHEAD_MAX_M) out += EventAhead(placed.event, aheadM)
    }
    return out.sortedBy { it.aheadM }
}

/** A point every `stepM` metres along a line (and its end), for comparing long routes. */
private fun sample(line: List<LngLat>, stepM: Double): List<LngLat> {
    val first = line.firstOrNull() ?: return emptyList()
    val out = arrayListOf(first)
    var carry = 0.0 // metres since the last sample
    for (i in 1 until line.size) {
        val a = line[i - 1]
        val b = line[i]
        val kx = 111_320 * cos(a.lat * PI / 180)
        val len = hypot((b.lon - a.lon) * kx, (b.lat - a.lat) * 110_540)
        var at = stepM - carry
        while (at <= len) {
            val f = at / len
            out += LngLat(a.lon + (b.lon - a.lon) * f, a.lat + (b.lat - a.lat) * f)
            at += stepM
        }
        carry = len - (at - stepM)
    }
    val last = line.last()
    if (out.last() != last) out += last
    return out
}

/** Share (0–1) of the candidate route that runs along the other one (within 30 m). */
fun overlapShare(candidate: List<LngLat>, other: List<LngLat>): Double {
    if (candidate.size < 2 || other.size < 2) return 0.0
    val points = sample(candidate, 200.0)
    val line = LineIndex(other)
    val near = points.count { p -> line.near(p, 30.0) != null }
    return near.toDouble() / points.size
}

/** Below this a different route isn't worth the surprise of switching. */
fun minSavingS(remainingS: Double): Double = max(180.0, remainingS * 0.1)

/**
 * Seconds a fresh route saves over the one being driven, if it is another way and saves enough
 * to switch; null otherwise. `chosenGapS`: how much slower the driver's own choice was than
 * the fastest route when they started (an alternative they picked on purpose isn't replaced by
 * the fastest one at the first check).
 */
fun worthSwitching(
    remainingS: Double,
    remainingShape: List<LngLat>,
    candidateTimeS: Double,
    candidateShape: List<LngLat>,
    chosenGapS: Double,
): Double? {
    val saving = remainingS - candidateTimeS
    if (saving < minSavingS(remainingS) + chosenGapS) return null
    // the same roads, only with other times: nothing to switch to
    if (overlapShare(candidateShape, remainingShape) >= 0.9) return null
    return saving
}

/**
 * Two routes this close run on the same road: their shapes there come from the same edges and
 * lie on each other. A lane behind a barrier 8 m beside the motorway is another road.
 */
private const val SAME_ROAD_M = 3.0

/** "Onwards along the driven route" allows this much the other way (where a shape begins). */
private const val ONWARDS_SLACK_M = 10.0

/** A long straight piece of a route is checked every so far, not only at its ends. */
private const val SAME_ROAD_STEP_M = 20.0

/**
 * Whether a car at `at`, on the route being driven, can still follow a fresh route: it is on
 * it, and for `leadM` more the fresh route runs along the driven one, onwards from the car.
 * Not enough: being near it. A ramp runs 30 m beside the motorway long after its exit, a way
 * that starts by going back the way the car came lies on the driven route too, and a way
 * whose turn-off is closer than its instruction is told is one the driver has missed already.
 */
fun canStillFollow(candidate: List<LngLat>, current: List<LngLat>, at: LngLat, leadM: Double): Boolean {
    val here = snapToLine(candidate, at) ?: return false
    if (here.distanceM > SAME_ROAD_M) return false
    // how far along the driven route the shared stretch has got: it may only go on
    var reached = (snapToLine(current, at) ?: return false).alongM
    val driven = LineIndex(current)
    val until = here.alongM + leadM
    var along = 0.0
    for (i in 1 until candidate.size) {
        val a = candidate[i - 1]
        val b = candidate[i]
        val length = distanceM(a, b)
        // Along the piece, not only at its end: two routes that part at a fork and meet
        // again 800 m on may both be one straight piece with nothing in between.
        val steps = max(1, ceil(length / SAME_ROAD_STEP_M).toInt())
        for (k in 1..steps) {
            val t = k.toDouble() / steps
            val pointAlong = along + length * t
            if (pointAlong <= here.alongM) continue
            val p = LngLat(a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t)
            val onCurrent = driven.near(p, SAME_ROAD_M) ?: return false
            if (onCurrent.alongM < reached - ONWARDS_SLACK_M) return false
            reached = max(reached, onCurrent.alongM)
            if (pointAlong >= until) return true
        }
        along += length
    }
    // the fresh route ends before that (the destination is near): nothing to miss
    return true
}

/** A fresh route passing this close to where the current route meets an open bridge uses it. */
private const val SAME_SPOT_M = 5.0

/**
 * An open bridge is on our road within a few metres; one 15–40 m away may be another road's:
 * it isn't shown or announced as ahead.
 */
private const val POINT_SHOWN_M = 12.0

/** An open bridge reported 12–40 m from the route: our road's or another road's. */
private fun uncertainPoint(c: TrafficEvent, shape: List<LngLat>): Boolean {
    val g = c.geometry as? EventGeometry.Point ?: return false
    val snap = snapToLine(shape, g.at)
    return snap == null || snap.distanceM > POINT_SHOWN_M
}

/**
 * Whether a fresh route gets round the closures ahead on the route being driven. A line
 * closure: it doesn't lie on the fresh route (in its direction). A point closure (an open
 * bridge): the fresh route doesn't pass the spot where the current route comes closest to it.
 * `uncertainOk`: whether an uncertain report (an open bridge 12–40 m away, maybe another
 * road's) may make the switch: not when the driver is on an alternative they chose.
 */
fun avoidsClosures(
    closures: List<TrafficEvent>,
    candidateShape: List<LngLat>,
    currentShape: List<LngLat>,
    uncertainOk: Boolean = true,
): Boolean {
    val candidate by lazy(LazyThreadSafetyMode.NONE) { LineIndex(candidateShape) }
    fun passes(c: TrafficEvent): Boolean {
        val g = c.geometry as? EventGeometry.Point ?: return eventOnRoute(c, candidate)
        val spot = snapToLine(currentShape, g.at)?.point ?: return false
        return candidate.near(spot, SAME_SPOT_M) != null
    }
    val certain = closures.filterNot { uncertainPoint(it, currentShape) }
    // the closures surely on our road must all be gone round; an uncertain one beside it must
    // not stop that
    if (certain.isNotEmpty()) return certain.none(::passes)
    // only uncertain ones: going round one of them is the router saying it was on our road
    return uncertainOk && closures.any { !passes(it) }
}

/**
 * The closures still to come on the route being driven. Not one we are in already: there is no
 * way round it from inside.
 */
fun closuresAhead(ahead: List<EventAhead>): List<TrafficEvent> =
    ahead.filter { it.event.blocking && it.aheadM > 0 }.map { it.event }

/** The reports ahead to show and announce. */
fun shownAhead(ahead: List<EventAhead>, shape: List<LngLat>): List<EventAhead> = ahead.filter { a ->
    val g = a.event.geometry as? EventGeometry.Point
    if (g == null || !a.event.blocking) true
    else snapToLine(shape, g.at)?.let { it.distanceM <= POINT_SHOWN_M } ?: false
}

/**
 * Whether the voice may say that the road is closed: the whole carriageway, now, for everyone,
 * and the service named the road (`closedRoads`), so that `eventOnRoute` has checked that the
 * route drives along it. Not a closed slip road, an open bridge or a ferry that isn't
 * running: those keep their title.
 */
fun isClosedRoad(event: TrafficEvent): Boolean =
    event.blocking && event.closedRoads.isNotEmpty() && !event.rampOnly && !event.ferry && !event.advisory

/** Two reports that start this close to each other are records of the same closure. */
private const val SAME_CLOSURE_M = 100.0

/**
 * Whether the driver knows of closure `a` from `told`. Nobody gets to what lies behind a closed
 * road, so another report there (a second record, the next section) is news only once the first
 * is passed. A lesser closure (a slip road) covers only its own second record.
 */
private fun covers(told: EventAhead, a: EventAhead): Boolean {
    if (told.event.kind != TrafficEventKind.CLOSURE || a.event.kind != TrafficEventKind.CLOSURE) return false
    val behindM = a.aheadM - told.aheadM
    if (behindM < -SAME_CLOSURE_M) return false
    return isClosedRoad(told.event) || (!isClosedRoad(a.event) && behindM <= SAME_CLOSURE_M)
}

/**
 * The ids that are announced with `said`: its own and those of its other records, which a later
 * answer may have without it.
 */
fun recordsOf(said: EventAhead, shown: List<EventAhead>): List<String> =
    listOf(said.event.id) +
        shown.filter { covers(said, it) && abs(it.aheadM - said.aheadM) <= SAME_CLOSURE_M }.map { it.event.id }

/** The report to announce next: close enough, still in force, and news (`announced`: the ids). */
fun reportToSay(shown: List<EventAhead>, announced: Set<String>, nowMs: Long): EventAhead? {
    // (reports are up to two minutes old, or more without a connection)
    val inForce = shown.filter { holds(it.event, heardAtMs = nowMs, nowMs = nowMs) }
    val told = inForce.filter { it.event.id in announced }
    return inForce.firstOrNull { a ->
        a.event.id !in announced && a.aheadM >= 100 && a.aheadM <= ANNOUNCE_M &&
            told.none { covers(it, a) }
    }
}
