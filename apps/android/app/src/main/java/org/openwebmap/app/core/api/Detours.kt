package org.openwebmap.app.core.api

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.trip.MAX_MATRIX_PAIRS
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/*
 * How much longer the trip gets with a stop (the web app's directions/detours.ts): the way from
 * a point of the route before the place to it and on to a point after it, minus the way between
 * the two points. One matrix answers for several places near each other.
 */

/**
 * How far before and after the places their part of the route begins and ends: by car room for
 * an exit or two of a motorway. And the longest part between them.
 */
private class Reach(val leadM: Double, val spanM: Double)

private fun reachOf(mode: TravelMode) = when (mode) {
    TravelMode.CAR -> Reach(15_000.0, 50_000.0)
    TravelMode.BIKE -> Reach(3_000.0, 10_000.0)
    TravelMode.WALK -> Reach(1_500.0, 5_000.0)
}

/** Each place is a source and a target, beside the part's two ends. */
private val MAX_PLACES = sqrt(MAX_MATRIX_PAIRS.toDouble()).toInt() - 1
private const val AT_ONCE = 2

/** The chosen route is a slower one than the router's between the same points, not only timed a little differently. */
private const val SLOWER_S = 180

/**
 * Places in route order, together while they are near each other and no stop is between them:
 * the trip goes to the stop anyway, so a part must not leave its detour out.
 */
internal fun groupAlong(places: List<AlongPlace>, spanM: Double, stopsM: List<Double>): List<List<AlongPlace>> {
    val groups = mutableListOf<MutableList<AlongPlace>>()
    for (p in places) {
        val group = groups.lastOrNull()
        val from = group?.first()?.alongM ?: Double.NEGATIVE_INFINITY
        val apart = stopsM.any { it > from && it <= p.alongM }
        if (group != null && group.size < MAX_PLACES && p.alongM - from <= spanM && !apart) group += p else groups += mutableListOf(p)
    }
    return groups
}

/** Seconds from the start of the route to a point of it. */
private fun timeTo(route: Route, cum: DoubleArray, alongM: Double): Double {
    var time = 0.0
    for (m in route.maneuvers) {
        val from = cum.getOrElse(m.beginShapeIndex) { 0.0 }
        val to = cum.getOrElse(m.endShapeIndex) { 0.0 }
        if (alongM < to) return time + m.timeS * max(0.0, alongM - from) / (to - from)
        time += m.timeS
    }
    return time
}

/** Tells the seconds each stop (by its place's id) adds as it becomes known, null when the router has no way there. */
suspend fun findDetours(router: Router, route: Route, places: List<AlongPlace>, options: RouteOptions, alternative: Boolean, tell: (String, Double?) -> Unit) = coroutineScope {
    val reach = reachOf(route.mode)
    val cum = cumulative(route.shape)
    val lengthM = cum.lastOrNull() ?: 0.0
    // On a short walk a stop can change the street all the way to the destination.
    // Use the real ends (or intervening stops) when the walk fits in one group span.
    val shortWalk = route.mode == TravelMode.WALK && lengthM <= reach.spanM
    val marginM = if (shortWalk) lengthM else reach.leadM
    val stopsM = route.maneuvers.filter { it.stop != null }.map { cum.getOrElse(it.beginShapeIndex) { 0.0 } }
    // The matrix doesn't know a speed of one's own on motorways, the route's times do: all without it.
    val own = route.mode == TravelMode.CAR && options.routeSpeed(route.mode) != null
    val usual = if (own) options.copy(speeds = emptyMap()) else options
    val slots = Semaphore(AT_ONCE)
    groupAlong(places, reach.spanM, stopsM).map { group ->
        async {
            val first = group.first().alongM
            val last = group.last().alongM
            val from = max(max(first - marginM, 0.0), stopsM.filter { it <= first }.maxOrNull() ?: 0.0)
            val to = min(min(last + marginM, lengthM), stopsM.filter { it > last }.minOrNull() ?: lengthM)
            val (before, after) = listOf(from, to).map { pointAlong(route.shape, cum, it).point }
            val stops = group.map { it.place.lngLat }
            val live = route.departAt == null
            slots.withPermit {
                val times = try {
                    // (nobody waits for these: they leave a part of what this connection may ask to its routes, ADR 0030)
                    withContext(BackgroundSearch.LONG) { router.travelTimes(listOf(before) + stops, stops + after, route.mode, options, live) }
                } catch (_: ApiException) {
                    emptyList()
                }
                val quickest = times.firstOrNull()?.getOrNull(stops.size)
                val chosen = timeTo(route, cum, to) - timeTo(route, cum, from)
                val slower = quickest == null || chosen > quickest + SLOWER_S
                // The matrix ignores route selection. On a short walk we know the full time
                // of a selected alternative, so its extra minutes don't count against the stop.
                val straight = if ((shortWalk && alternative) || (slower && !own)) chosen else quickest
                group.forEachIndexed { i, p ->
                    val there = times.firstOrNull()?.getOrNull(i)
                    val on = times.getOrNull(i + 1)?.getOrNull(stops.size)
                    val through = if (there != null && on != null) there + on
                    // (no answer at all: the router is down or busy, no reason to ask it more)
                    else if (times.isEmpty()) null
                    else router.tripTime(listOf(before, p.place.lngLat, after), route.mode, usual, live)
                    tell(p.place.id, if (through == null || straight == null) null else max(0.0, through - straight))
                }
            }
        }
    }.awaitAll()
    Unit
}
