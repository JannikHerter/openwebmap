package org.openwebmap.app.core.nav

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.geo.angleDiff
import org.openwebmap.app.core.geo.bearingDeg
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.firstSegment
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.geo.snapToLine
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/* Where the driver is on the route. A port of the web app's nav/progress.ts. */

/** Within this of a stop counts as having reached it. */
const val STOP_REACHED_M = 40.0

/** The next position may lie this far behind the last one (GPS jitter) … */
private const val SNAP_BACK_M = 100.0

/** … or this far ahead (a gap between fixes at motorway speed). */
private const val SNAP_AHEAD_M = 2000.0

/**
 * Metres of distance from the line one metre along the route is worth: prefer the spot the
 * driver is most likely at when two parts of the route are both close.
 */
private const val ALONG_WEIGHT = 0.02

/**
 * … and one metre back along it (GPS jitter only): after turning round at a stop on the same
 * road, the way back ahead is the car's, not the way out behind it at the same distance.
 */
private const val BACK_WEIGHT = 0.1

/**
 * … and a stretch running against the direction the car moves: where the way out and the way
 * back of a stop share one road, the one the car drives along is the car's (also with no fix
 * at the turn itself).
 */
private const val AGAINST_M = 30.0

/**
 * Against: about the opposite way (the way out of a shared road is 180° from the way back; a
 * road just turned into is far less from the direction the car came in, also at a sharp turn).
 */
private const val AGAINST_DEG = 150.0

/** The first position may be this far off, also when it promises to be better. */
private const val FIRST_ERROR_M = 10.0

/** Within this of a stretch's direction the car drives along it (not across it, out of a car park). */
private const val WITH_DEG = 45.0
private const val R = 6_371_000.0
private const val RAD = PI / 180

/** Where a route is joined; `unsure`: ask again with the next position. */
data class FirstSnap(val snap: Snap, val unsure: Boolean = false)

/**
 * Where on the route the car is when nothing is known yet (navigation starts). On
 * a road the route takes out and back, GPS noise decides which of the two is nearer, and
 * `snapAhead` stays on the one chosen here. So of the parts of the route that fit about equally
 * well (within the position's error) it is the first one: a route asked from where the car is
 * begins at the car. Beyond the route's start (a trip opened again on the way back) it is the
 * first one the car drives along, and `unsure` as long as there is none (standing, or still
 * turning into the road): ask again with the next position. After a gap in the positions
 * (`snapAhead`) the same goes for the parts from `fromM` on, before those behind it.
 */
fun firstSnap(
    shape: List<LngLat>,
    p: LngLat,
    maxDistanceM: Double,
    accuracyM: Double = 0.0,
    headingDeg: Double? = null,
    fromM: Double = 0.0,
): FirstSnap? {
    val nearest = snapToLine(shape, p) ?: return null
    // off the route (also kilometres, from a cell tower): nothing to choose from
    if (nearest.distanceM > maxDistanceM) return FirstSnap(nearest)
    val within = min(nearest.distanceM + max(accuracyM, FIRST_ERROR_M), maxDistanceM)
    // the nearest spot of each stretch that is so close, up to where the route leaves again
    val passes = ArrayList<Snap>()
    var pass: Snap? = null
    var along = 0.0
    for (i in 0 until shape.lastIndex) {
        val a = shape[i]
        val b = shape[i + 1]
        val s = snapToLine(listOf(a, b), p)!!
        if (s.distanceM <= within && s.distanceM < (pass?.distanceM ?: Double.POSITIVE_INFINITY)) {
            pass = s.copy(index = i, alongM = along + s.alongM)
        }
        along += distanceM(a, b)
        if (pass != null && (distanceM(p, b) > within || i == shape.lastIndex - 1)) {
            passes += pass
            pass = null
        }
    }
    passes.sortBy { it.alongM < fromM }
    val first = passes.firstOrNull() ?: nearest
    if (passes.size < 2 || first.alongM <= maxDistanceM) return FirstSnap(first)
    val driven = passes.firstOrNull {
        headingDeg != null && angleDiff(bearingDeg(shape[it.index], shape[it.index + 1]), headingDeg) <= WITH_DEG
    }
    return FirstSnap(driven ?: first, unsure = driven == null)
}

/**
 * Where the position is on the route, looking only near the last known spot along it, so a
 * route that passes near itself (out and back, a loop) doesn't make the position jump to the
 * other part. Falls back to the whole route when nothing near fits (e.g. after a long gap): to
 * the first part ahead, or the one the car drives along. `unsure` as in `firstSnap`: ask again
 * from the same last spot with the next position.
 */
fun snapAhead(
    shape: List<LngLat>,
    p: LngLat,
    lastAlongM: Double?,
    maxDistanceM: Double,
    headingDeg: Double? = null,
    /**
     * Where along the route the trip's stops are: only within a stop's reach (`STOP_REACHED_M`,
     * see `behind`: where the route may turn back, and the stop counts as reached anyway) does
     * the direction change the score, and positions are matched only up to where the next stop's reach
     * begins.
     * A car that turns round long before its stop stays on the way out (and gets a new route
     * to the stop), not on the way back beyond the stop.
     */
    turnsAlongM: List<Double?> = emptyList(),
    /** Cumulative distances already measured when this route was started. */
    metres: DoubleArray? = null,
    /** How many of these stops are reached: the way back from them may be the car's. */
    reached: Int = 0,
    accuracyM: Double = 0.0,
    /** Set by `snapAhead` itself: not beyond here (see `comesBack`). */
    limitM: Double = Double.POSITIVE_INFINITY,
): Snap? {
    if (lastAlongM == null) return firstSnap(shape, p, maxDistanceM, headingDeg = headingDeg)?.snap
    // (from as far before a stop as it counts as reached: 40 m, but not from before the middle
    // between it and the stop before it, or the start; see `behind`)
    var prev = 0.0
    val known = if (turnsAlongM.isEmpty()) emptyList() else turnsAlongM.filterNotNull()
    // Of two stops close together, the later one whose reach the car is in.
    var at = -1
    known.forEachIndexed { index, t ->
        val before = min(STOP_REACHED_M, max(0.0, (t - prev) / 2))
        prev = t
        if (lastAlongM >= t - before && lastAlongM <= t + STOP_REACHED_M) at = index
    }
    val near = at >= 0
    // … and then only up to the next stop ahead: the way back beyond a later stop on the same
    // road is no turn at this one (that stop would be passed unvisited)
    // (to where that stop's reach begins: the way back from it counts once the car got there)
    val nextStop = if (near) known.drop(at + 1).firstOrNull { it > lastAlongM } else null
    val untilM = nextStop?.let { it - min(STOP_REACHED_M, max(0.0, (it - known[at]) / 2)) } ?: limitM
    val heading = headingDeg?.takeIf { near }
    // a step back costs more only there too: elsewhere a car that turns round 45 m short of a
    // stop is behind on the way out, not beyond the stop on the way back
    val backWeight = if (near) BACK_WEIGHT else ALONG_WEIGHT
    val kx = cos(p.lat * RAD) * R * RAD
    val ky = R * RAD
    var best: Snap? = null
    var bestScore = Double.POSITIVE_INFINITY
    val cum = metres ?: cumulative(shape)
    // not back before a stop it has reached (which may lie a little ahead: reached from 40 m before)
    val reachedM = turnsAlongM.take(reached).lastOrNull { it != null } ?: 0.0
    val fromM = max(lastAlongM - SNAP_BACK_M, min(reachedM, lastAlongM))
    val toM = min(lastAlongM + SNAP_AHEAD_M, untilM)
    // Skip the route outside the window. Include one extra metre at its start because a
    // duplicate vertex uses a divisor of 1 m below. Ties still go to the first segment.
    for (i in firstSegment(cum, fromM - 1) until shape.lastIndex) {
        val along = cum[i]
        if (along > toM) break
        val a = shape[i]
        val b = shape[i + 1]
        val ax = (a.lon - p.lon) * kx
        val ay = (a.lat - p.lat) * ky
        val bx = (b.lon - p.lon) * kx
        val by = (b.lat - p.lat) * ky
        // All the penalties below are positive. Even without them a segment this
        // far from the fix cannot beat the current best.
        val radius = bestScore + 1e-6
        if ((ax > radius && bx > radius) || (ax < -radius && bx < -radius) ||
            (ay > radius && by > radius) || (ay < -radius && by < -radius)
        ) continue
        val dx = bx - ax
        val dy = by - ay
        val len2 = dx * dx + dy * dy
        // along the route in the same metres as the stops and turns (`cumulative`): the flat
        // projection around the fix is only for the nearest point and its distance (on a long
        // route it would put a stop kilometres off)
        val segM = distanceM(a, b)
        val div = if (segM == 0.0) 1.0 else segM
        // only the part of the segment inside the window along the route
        val lo = max(0.0, (fromM - along) / div)
        val hi = min(1.0, (toM - along) / div)
        // (not one that only ends where the window begins: the next one begins there)
        if (lo <= hi && (lo < 1 - 1e-9 || segM == 0.0)) {
            val t = if (len2 == 0.0) lo else max(lo, min(hi, -(ax * dx + ay * dy) / len2))
            val px = ax + dx * t
            val py = ay + dy * t
            val d = hypot(px, py)
            val alongM = along + segM * t
            val against = heading != null && len2 > 0 && angleDiff(heading, (atan2(dx, dy) / RAD + 360) % 360) > AGAINST_DEG
            val score = d + (if (alongM >= lastAlongM) (alongM - lastAlongM) * ALONG_WEIGHT else (lastAlongM - alongM) * backWeight) +
                (if (against) AGAINST_M else 0.0)
            if (score < bestScore) {
                bestScore = score
                best = Snap(i, LngLat(p.lon + px / kx, p.lat + py / ky), d, alongM)
            }
        }
    }
    if (best == null || best.distanceM > maxDistanceM) {
        // nothing near in the window: the whole line, but near a stop not beyond the next one when
        // the route comes back from it (a car turned round early, after a gap, is off the route
        // then, not past a stop it never got to); nor before a stop it has reached: on a street the
        // route used on the way there, the car is off the route
        val anywhere = firstSnap(shape, p, maxDistanceM, accuracyM, headingDeg, fromM)?.let { it.snap.copy(unsure = it.unsure) }
        if (anywhere == null || best == null || (anywhere.alongM >= reachedM && (anywhere.alongM <= untilM ||
                (nextStop != null && !comesBack(shape, cum, lastAlongM, nextStop, anywhere, headingDeg))))
        ) best = anywhere
    }
    if (best == null || near || limitM.isFinite()) return best
    val stop = turnsAlongM.drop(reached).firstOrNull { it != null && it > lastAlongM }
    if (stop == null || !comesBack(shape, cum, lastAlongM, stop, best, headingDeg)) return best
    return snapAhead(
        shape, p, lastAlongM, maxDistanceM, headingDeg, turnsAlongM, cum, reached, accuracyM,
        limitM = max(lastAlongM, stop - STOP_REACHED_M),
    )
}

/**
 * Whether the route comes back to the last spot or close to it after the stop. A car there
 * got there from the last spot, not by way of the stop: it turned back before it, or drives
 * away from it behind the start of a new route.
 */
private fun comesBack(
    shape: List<LngLat>, cum: DoubleArray, lastAlongM: Double, stopM: Double, to: Snap, headingDeg: Double?,
): Boolean {
    if (to.alongM <= stopM) return false
    val last = pointAlong(shape, cum, lastAlongM).point
    val halfway = distanceM(last, pointAlong(shape, cum, stopM).point) / 2
    // A loop may come back on another street. A short move even in the right direction
    // can just be a corrected wrong start. Further out, require a heading along that street.
    val awayM = distanceM(last, to.point)
    if (awayM < halfway) {
        if (awayM <= SNAP_BACK_M || headingDeg == null) return true
        if (angleDiff(bearingDeg(shape[to.index], shape[to.index + 1]), headingDeg) > WITH_DEG) return true
    }
    // (also on the other carriageway; and less than to the stop, so that a road straight on
    // past the stop doesn't count)
    val nearM = min(STOP_REACHED_M, halfway)
    val back = snapToLine(shape.subList(0, min(to.index + 2, shape.size)), last, stopM) ?: return false
    return back.distanceM <= nearM && to.alongM >= back.alongM - nearM
}

/**
 * The stops (1-based) behind `alongM`, of their positions along the route: each counts as
 * reached from `toleranceM` before it, but never from before the middle between it and the
 * stop before it (stops a few metres apart are reached one after the other).
 */
private fun behind(along: List<Double?>, alongM: Double, toleranceM: Double): List<Int> {
    val passed = ArrayList<Int>()
    var prev = 0.0
    along.forEachIndexed { k, m ->
        if (m == null) return@forEachIndexed
        val tolerance = min(toleranceM, max(0.0, (m - prev) / 2))
        if (m <= alongM + tolerance) passed += k + 1
        prev = m
    }
    return passed
}

/** Where each intermediate stop lies along the line, each after the one before it. */
private fun stopsOnLine(shape: List<LngLat>, waypoints: List<Place>): List<Double?> {
    var from = 0.0
    return (1 until waypoints.size - 1).map { i ->
        val at = snapToLine(shape, waypoints[i].lngLat, from) ?: snapToLine(shape, waypoints[i].lngLat)
        // the next stop comes after this one (a little after: not this visit again)
        at?.alongM?.also { from = it + STOP_REACHED_M }
    }
}

/**
 * Indices of the intermediate stops that lie behind `alongM` on the route. Each stop is
 * looked for on the route after the one before it: a stop visited twice (A, B, C, B, D) is
 * passed once at the first visit, and its second visit is still ahead.
 */
fun passedStops(shape: List<LngLat>, waypoints: List<Place>, alongM: Double, toleranceM: Double = STOP_REACHED_M): List<Int> {
    if (waypoints.size < 3) return emptyList()
    return behind(stopsOnLine(shape, waypoints), alongM, toleranceM)
}

/**
 * Where on the route its intermediate stops are, from the router's own answer: the end of
 * each leg but the last (its arrival step). Null when the route is not one of these stops (a
 * route of a reroute, asked with fewer of them).
 */
fun stopsAlong(route: Route, stops: Int): List<Double>? {
    val ends = route.maneuvers.filter { it.stop != null }.sortedBy { it.stop }
    if (ends.size != stops || ends.map { it.stop } != (1..stops).toList()) return null
    val cum = cumulative(route.shape)
    return ends.map { m -> cum.getOrNull(m.beginShapeIndex) ?: return null }
}

/**
 * The stops behind `alongM` on a route: by the router's leg ends when the route was asked
 * with these stops (exact, also for a stop visited twice a few metres apart), else by where
 * each stop lies on the line (`passedStops` of the shape).
 */
fun passedStops(route: Route, waypoints: List<Place>, alongM: Double, toleranceM: Double = STOP_REACHED_M): List<Int> {
    if (waypoints.size < 3) return emptyList()
    val along = stopsAlong(route, waypoints.size - 2) ?: return passedStops(route.shape, waypoints, alongM, toleranceM)
    return behind(along, alongM, toleranceM)
}

/**
 * Within this straight-line distance of the next stop it counts as reached: a car park's or a
 * driveway's entrance often lies short of where the router put the stop on the road.
 */
const val STOP_NEAR_M = 40.0

/**
 * On the route, the next stop counts as reached by being close to it in a straight line only
 * this far before it along the route: not from a road the route takes earlier past it (the
 * other carriageway, before the turning loop back to it).
 */
const val STOP_APPROACH_M = 150.0

/** How many stops lead the list 1, 2, … of these (1-based) indices. */
private fun leadingRun(indices: Collection<Int>): Int {
    val set = indices.toSet()
    var k = 0
    while ((k + 1) in set) k++
    return k
}

/** Where along the route each intermediate stop is: by the router's leg ends, else on the line. */
fun stopPositions(route: Route, waypoints: List<Place>): List<Double?> =
    stopsAlong(route, waypoints.size - 2) ?: stopsOnLine(route.shape, waypoints)

/**
 * How many of the trip's intermediate stops are reached, in order, with this position:
 * - the ones the car got to on the route (`onRouteAlongM`: how far along it; only while the
 *   car follows the route, a position beside it projected onto it says nothing);
 * - the next one when the car came close to it in a straight line (`at`): off the route (a
 *   car park, a driveway), or on it shortly before the stop.
 * Reached stays reached. Close is at most half the way from the stop before (stops a few
 * metres apart are reached one after the other).
 */
fun stopsReached(
    route: Route,
    waypoints: List<Place>,
    reached: Int,
    onRouteAlongM: Double?,
    at: LngLat?,
    /** The trip starts where the car was when a new route was asked: no stop lies before it. */
    fromHere: Boolean = false,
    /**
     * How far along the route the car is, when it is on it, whether or not that counts as
     * progress: being close to a stop counts only from shortly before it.
     */
    onRouteM: Double? = onRouteAlongM,
    /** Stop positions on the original trip stay fixed until a new route is taken. */
    positions: List<Double?> = if (waypoints.size > 2) stopPositions(route, waypoints) else emptyList(),
): Int {
    val stops = waypoints.size - 2
    if (stops <= 0) return 0
    var n = reached
    if (onRouteAlongM != null) n = max(n, leadingRun(behind(positions, onRouteAlongM, STOP_REACHED_M)))
    while (n < stops && at != null) {
        val ahead = positions.getOrNull(n)
        if (onRouteM != null && ahead != null && ahead - onRouteM > STOP_APPROACH_M) break
        val next = waypoints[n + 1].lngLat
        // (from the trip's start too: a shop 35 m from it is not reached before the car moves;
        // after a reroute that start is only where the car was, and the full radius holds)
        val radius = if (n == 0 && fromHere) STOP_NEAR_M else min(STOP_NEAR_M, distanceM(waypoints[n].lngLat, next) / 2)
        if (distanceM(at, next) > radius) break
        n++
    }
    return min(n, stops)
}

/** The furthest stop (1-based; 0 for none) that lies behind `alongM` on the route. */
fun lastStopBehind(route: Route, waypoints: List<Place>, alongM: Double): Int =
    if (waypoints.size < 3) 0 else behind(stopPositions(route, waypoints), alongM, 0.0).maxOrNull() ?: 0

/** The trip from here when `reached` of its stops are behind: those still ahead and the destination. */
fun tripFrom(here: Place, waypoints: List<Place>, reached: Int): List<Place> =
    if (waypoints.size < 2) listOf(here) + waypoints.takeLast(1)
    else listOf(here) + waypoints.subList(1, waypoints.size - 1).drop(reached) + waypoints.last()

/**
 * The trip from `alongM` on the route: the stops still ahead and the destination. The same
 * rule as "stop reached" (a stop told as reached is not driven back to); navigation itself
 * counts the stops reached as it goes (`stopsReached`, `tripFrom`).
 */
fun rerouteWaypoints(here: Place, route: Route, waypoints: List<Place>, alongM: Double): List<Place> =
    rerouteWaypoints(here, waypoints, passedStops(route, waypoints, alongM).toSet())

/** As above, for a line without the router's legs. */
fun rerouteWaypoints(here: Place, shape: List<LngLat>, waypoints: List<Place>, alongM: Double): List<Place> =
    rerouteWaypoints(here, waypoints, passedStops(shape, waypoints, alongM).toSet())

private fun rerouteWaypoints(here: Place, waypoints: List<Place>, passed: Set<Int>): List<Place> {
    if (waypoints.size < 2) return listOf(here) + waypoints.takeLast(1)
    val ahead = waypoints.subList(1, waypoints.size - 1).filterIndexed { i, _ -> (i + 1) !in passed }
    return listOf(here) + ahead + waypoints.last()
}

/**
 * The part of the route already driven: from its start to the position on it. Drawn over the
 * route in another colour, so the way ahead stands out (web: progress.ts `traveledPart`).
 */
fun traveledPart(shape: List<LngLat>, snap: Snap): List<LngLat> =
    shape.take(snap.index + 1) + snap.point

/**
 * Time left from Valhalla's time per maneuver (motorway and town stretches differ), not from
 * the distance: what is left of the current maneuver plus all later ones.
 */
fun remainingTime(route: Route, nextIndex: Int, distanceToNextM: Double, remainingM: Double, totalM: Double): Double {
    val byDistance = route.timeS * (remainingM / max(1.0, totalM))
    if (nextIndex < 1) return byDistance
    val current = route.maneuvers.getOrNull(nextIndex - 1)
    if (current == null || current.lengthM <= 0) return byDistance
    val share = min(1.0, distanceToNextM / current.lengthM)
    var seconds = current.timeS * share
    for (i in nextIndex until route.maneuvers.size) seconds += route.maneuvers[i].timeS
    return seconds
}
