package org.openwebmap.app.ui

import org.openwebmap.app.core.model.Place

/** The points of a trip in order: the start (null: my location), the stops, the destination. */
data class Waypoints(val from: Place?, val via: List<Place>, val to: Place?)

/**
 * The trip with point `index` moved to `target` (0: the start, last: the destination), or null
 * when nothing changes or it can't be done (no destination yet). "My location" (a null start)
 * stays the start: a stop or a destination has to be a place (one of where the device was would
 * go wrong later, and a shared link leaves the user's position out). For the same reason the
 * device's position of a swapped trip (a place flagged `isMyLocation`) never becomes a stop.
 */
fun reorderWaypoints(from: Place?, via: List<Place>, to: Place?, index: Int, target: Int): Waypoints? {
    to ?: return null
    val points: MutableList<Place?> = (listOf(from) + via + listOf(to)).toMutableList()
    if (index !in points.indices || target !in points.indices || index == target) return null
    if (from == null && (index == 0 || target == 0)) return null
    points.add(target, points.removeAt(index))
    if (points.subList(1, points.lastIndex).any { it?.isMyLocation == true }) return null
    val rest = points.drop(1).map { it!! }
    return Waypoints(points.first(), rest.dropLast(1), rest.last())
}
