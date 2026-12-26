package org.openwebmap.app.core.nav

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.geo.snapToLine
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import kotlin.math.max

/** The route a faster one took the place of (web: nav/oldRoute.ts). */
class OldRoute(
    val route: Route,
    val waypoints: List<Place>,
    /** How many of its stops were behind, and where along it the car was: there the new one begins. */
    val reached: Int,
    val alongM: Double,
    /** How much faster the new one was. */
    val savingS: Double,
)

/** Its turn-off must be further ahead than this, or this long: time to see that it holds again. */
private const val LEAD_M = 150.0
private const val LEAD_S = 10.0

/** Both go over the same road while they are this close: a ramp runs a few metres beside the motorway. */
private const val SAME_ROAD_M = 3.0
private const val SAME_ROAD_STEP_M = 25.0

/** The router draws a road it begins on a little shorter or longer than the route before did. */
private const val SLACK_M = 50.0

/** Where along the old line the car is (about `expectedM`), if both run together for `leadM` from there. */
private fun placeOnOld(old: List<LngLat>, expectedM: Double, now: List<LngLat>, alongM: Double, leadM: Double): Double? {
    val cumOld = cumulative(old)
    val cumNow = cumulative(now)
    // only the part around the car: elsewhere a route can come by on the same road again
    val fromM = max(0.0, expectedM - SLACK_M)
    val from = pointAlong(old, cumOld, fromM)
    val to = pointAlong(old, cumOld, expectedM + leadM + SLACK_M)
    val part = listOf(from.point) + old.subList(from.index + 1, max(from.index, to.index) + 1) + to.point
    val places = generateSequence(0.0) { it + SAME_ROAD_STEP_M }.takeWhile { it <= leadM }.toList().map { d ->
        snapToLine(part, pointAlong(now, cumNow, alongM + d).point)?.takeIf { it.distanceM <= SAME_ROAD_M }?.alongM ?: return null
    }
    // (and onwards: the faster way may turn round and come back on this road)
    if (places.zipWithNext().any { (a, b) -> b < a }) return null
    return fromM + places.first()
}

/**
 * What is left of a route from `alongM` on, as a route of its own that begins there and takes
 * `timeS`: the rules of a drive take any other route as one asked from where the car is.
 * `reached`: how many of its stops are behind.
 */
fun restOfRoute(route: Route, alongM: Double, reached: Int, timeS: Double): Route? {
    val cum = cumulative(route.shape)
    val totalM = cum.lastOrNull() ?: return null
    if (alongM >= totalM) return null
    val (point, index) = pointAlong(route.shape, cum, alongM)
    // a stop counts as reached a little before it: the route still goes by, but doesn't stop there
    val ahead = route.maneuvers.filter { m -> m.endShapeIndex > index && m.stop.let { it == null || it > reached } }
    val maneuvers = ahead.map { m ->
        val from = cum.getOrNull(m.beginShapeIndex) ?: return null
        val to = cum.getOrNull(m.endShapeIndex) ?: return null
        val stop = m.stop?.minus(reached)
        val share = if (to > from) (to - max(alongM, from)) / (to - from) else 1.0
        m.copy(
            stop = stop,
            // counted anew, also in its text ("Arrive at stop 1")
            instruction = (if (stop == null) null else route.maneuvers.find { it.stop == stop }?.instruction) ?: m.instruction,
            lengthM = m.lengthM * share,
            timeS = m.timeS * share,
            beginShapeIndex = max(0, m.beginShapeIndex - index),
            endShapeIndex = m.endShapeIndex - index,
        )
    }
    // the planned times say nothing about the traffic of now: only their proportions hold
    val plannedS = maneuvers.sumOf { it.timeS }
    val pace = if (plannedS > 0) timeS / plannedS else 1.0
    val laterS = route.legTimesS.drop(reached + 1).map { s -> s?.times(pace) }
    return route.copy(
        id = "rest-${route.id}",
        shape = listOf(point) + route.shape.drop(index + 1),
        maneuvers = maneuvers.map { it.copy(timeS = it.timeS * pace) },
        lengthM = route.lengthM * (1 - alongM / totalM),
        timeS = timeS,
        legTimesS = if (route.legTimesS.isEmpty()) emptyList() else listOf(max(0.0, timeS - laterS.sumOf { it ?: 0.0 })) + laterS,
        mph = route.mph.filter { it.last >= index }.map { max(0, it.first - index)..(it.last - index) },
        // these are of the whole route
        baselineTimeS = null,
        avoidedClosure = null,
        nearbyStops = emptyList(),
        elevation = null,
    )
}

/**
 * The rest of the route driven before the faster one, while the car is on the road both share.
 * `now`, `alongM`: the route driven instead and where along it the car is, `reached`: its stops behind.
 */
fun wayBack(old: OldRoute, now: Route, alongM: Double, remainingS: Double, reached: Int, speedMps: Double?): Route? {
    val lead = max(LEAD_M, (speedMps ?: 0.0) * LEAD_S)
    val place = placeOnOld(old.route.shape, old.alongM + alongM, now.shape, alongM, lead) ?: return null
    return restOfRoute(old.route, place, old.reached + reached, remainingS + old.savingS)
}
