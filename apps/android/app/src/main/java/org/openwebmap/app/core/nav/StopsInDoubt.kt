// Stops the car may or may not have been at without a position (port of apps/web/src/nav/stopsInDoubt.ts)
package org.openwebmap.app.core.nav

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.geo.snapToLine
import org.openwebmap.app.core.model.Place
import kotlin.math.max
import kotlin.math.min

/** So far from a stop, before it and after it, no position shows that the car was there. */
private const val UNSEEN_M = 100.0

/** The way by the stop is this much longer than the direct one: the car may have taken that. */
private const val DETOUR = 1.5

/** The way there passes the car's spot (also on the other carriageway). */
private const val SAME_ROAD_M = 40.0

/** A longer time without a position: meanwhile the car may have been at a stop. */
private const val GAP_MS = 60_000L

/** So far from where the positions came back, a new route still has to do with the gap. */
private const val GAP_NEAR_M = 500.0

/** Nobody drives faster (180 km/h), in a straight line. */
private const val MAX_MPS = 50.0

/**
 * The trip's stops on the current route, in order: `n` are reached, and the route says that the
 * `held` ones after them are behind too, but the car may not have been there. The driver is
 * asked, and until the answer a new route still goes to them.
 */
data class StopCount(val n: Int = 0, val held: Int = 0)

/**
 * The count with a new position. `found`: the stops reached by it (`stopsReached`, from
 * `before.n`); `close`: only those the car is really at, not by where it is along the route.
 */
fun countStops(
    before: StopCount,
    found: Int,
    close: Int,
    shape: List<LngLat>,
    cum: DoubleArray,
    stops: List<Double?>,
    /** Along the route: the last spot before this position, and the one of this position. */
    lastAlongM: Double?,
    to: Snap,
): StopCount {
    val counted = before.n + before.held
    val there = min(found, close)
    if (found <= counted || there == found) return StopCount(there, max(0, counted - there))
    val sure = surelyReached(shape, cum, stops, counted, found, lastAlongM, to)
    // (really at a later stop: the ones before it need no answer any more)
    val upTo = if (sure > counted) sure else before.n
    return StopCount(upTo, found - upTo)
}

/** How many stops are reached for sure, from `from` (none of the new ones) to `found` (all). */
private fun surelyReached(
    shape: List<LngLat>,
    cum: DoubleArray,
    stops: List<Double?>,
    from: Int,
    found: Int,
    lastAlongM: Double?,
    to: Snap,
): Int {
    val latest = stops.getOrNull(found - 1)
    // (near the latest one: the car got there)
    if (lastAlongM == null || latest == null || to.alongM - latest <= UNSEEN_M) return found
    var sure = from
    while (sure < found && (stops[sure] ?: 0.0) - lastAlongM <= UNSEEN_M) sure++
    val stopM = stops.getOrNull(sure)
    if (sure == found || stopM == null) return found
    val last = pointAlong(shape, cum, lastAlongM).point
    val stop = pointAlong(shape, cum, stopM)
    val byStop = distanceM(last, stop.point) + distanceM(stop.point, to.point)
    if (byStop >= DETOUR * distanceM(last, to.point)) return sure
    val passed = snapToLine(shape.subList(0, stop.index + 1) + stop.point, to.point, lastAlongM)
    return if (passed != null && passed.distanceM <= SAME_ROAD_M) sure else found
}

/** A time without a position: where the car was before and after it. */
data class Gap(val from: LngLat, val to: LngLat, val ms: Long)

/** The last position, and the gap in the positions that ended shortly before it, if any. */
data class Signal(val at: LngLat, val ms: Long, val gap: Gap? = null)

/** With a new (precise) position. */
fun signalAt(before: Signal?, at: LngLat, ms: Long): Signal {
    val gap = if (before != null && ms - before.ms >= GAP_MS) Gap(before.at, at, ms - before.ms) else before?.gap
    return Signal(at, ms, gap?.takeIf { distanceM(it.to, at) <= GAP_NEAR_M })
}

/** How many of these next stops the car may have been at, one after the other, in the gap. */
fun visitable(gap: Gap?, stops: List<Place>): Int {
    if (gap == null) return 0
    val reachM = gap.ms / 1000.0 * MAX_MPS
    var at = gap.from
    var m = 0.0
    var n = 0
    for (stop in stops) {
        m += distanceM(at, stop.lngLat)
        if (m + distanceM(stop.lngLat, gap.to) > reachM) break
        at = stop.lngLat
        n++
    }
    return n
}
