package org.openwebmap.app.ui

import org.openwebmap.app.core.model.Place

/** The points of a trip in order: the start (null: my location), the stops, the destination. */
data class Waypoints(val from: Place?, val via: List<Place>, val to: Place?)

/**
 * The trip with point `index` moved to `target` (0: the start, last: the destination), or null
 * when nothing changes or it can't be done (no destination yet). "My location" (a null start)
 * moved away from the start becomes `here`, the device's position now; without one the start
 * stays where it is.
 */
fun reorderWaypoints(from: Place?, via: List<Place>, to: Place?, index: Int, target: Int, here: Place?): Waypoints? {
    to ?: return null
    val points: MutableList<Place?> = (listOf(from) + via + listOf(to)).toMutableList()
    if (index !in points.indices || target !in points.indices || index == target) return null
    if (from == null && (index == 0 || target == 0) && here == null) return null
    points.add(target, points.removeAt(index))
    val start = points.first()
    val rest = points.drop(1).map { it ?: here!! }
    return Waypoints(start, rest.dropLast(1), rest.last())
}
