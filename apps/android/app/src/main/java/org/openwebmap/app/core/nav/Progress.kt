package org.openwebmap.app.core.nav

import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route

/** Within this of a stop counts as having reached it (owm-core's nav/mod.rs has the same). */
const val STOP_REACHED_M = 40.0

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

/** The trip from here when `reached` of its stops are behind: those still ahead and the destination. */
fun tripFrom(here: Place, waypoints: List<Place>, reached: Int): List<Place> =
    if (waypoints.size < 2) listOf(here) + waypoints.takeLast(1)
    else listOf(here) + waypoints.subList(1, waypoints.size - 1).drop(reached) + waypoints.last()
