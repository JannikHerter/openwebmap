package org.openwebmap.app.core.geo

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.asinh
import kotlin.math.atan
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round
import kotlin.math.sign
import kotlin.math.sinh
import kotlin.math.tan
import kotlin.math.tanh

/* Measuring lines and areas: a port of the web app's measure/outline.ts, with the same tests. */

/** What is measured: a line, or with `closed` the outline it makes. */
data class Shape(val points: List<LngLat>, val closed: Boolean = false) {
    /** Without point `i`. The last one stays, and two points are a line again. */
    fun without(i: Int): Shape {
        val left = if (points.size > 1) points.filterIndexed { at, _ -> at != i } else points
        return Shape(left, closed && left.size > 2)
    }

    /** Point `i` somewhere else, or with `added` a new one there. */
    fun with(i: Int, at: LngLat, added: Boolean = false): Shape =
        copy(points = points.take(i) + at + points.drop(if (added) i else i + 1))

    /** The line as it is drawn: a closed one comes back to its start. */
    val drawn: List<LngLat> by lazy {
        val line = unwrap(points)
        if (closed) line + line.first() else line
    }

    val lengthM: Double by lazy { lineLength(drawn) }

    /** Null for a line, and for an outline without a number (see [areaM2]). */
    val areaM2: Double? by lazy { if (closed) areaM2(points) else null }
}

data class ShapeHistory(val now: Shape, val past: List<Shape> = emptyList(), val undone: List<Shape> = emptyList()) {
    fun change(next: Shape) = ShapeHistory(next, past + now)

    fun undo() = past.lastOrNull()?.let { ShapeHistory(it, past.dropLast(1), undone + now) } ?: this

    fun redo() = undone.lastOrNull()?.let { ShapeHistory(it, past + now, undone.dropLast(1)) } ?: this
}

private const val EARTH_RADIUS_M = 6_371_008.8
private const val RAD = PI / 180

private fun northing(lat: Double) = asinh(tan(lat * RAD))

/**
 * The points with their longitudes counted on across the date line: each piece goes the short
 * way round, as its length does (179° and -179° are 2° apart, not 358°).
 */
fun unwrap(points: List<LngLat>): List<LngLat> {
    var last = points.firstOrNull()?.lon ?: 0.0
    return points.map { p ->
        last = p.lon - 360 * round((p.lon - last) / 360)
        LngLat(last, p.lat)
    }
}

/** The middle of a piece as the map draws it. */
fun middle(a: LngLat, b: LngLat) =
    LngLat((a.lon + b.lon) / 2, atan(sinh((northing(a.lat) + northing(b.lat)) / 2)) / RAD)

private class Spot(val x: Double, val y: Double)

/** Which side of the line through a and b the point c is on: -1, 0 or 1. */
private fun side(a: Spot, b: Spot, c: Spot) = sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x))

/** Whether two pieces share a point, their ends included. */
private fun meet(a: Spot, b: Spot, c: Spot, d: Spot): Boolean =
    max(a.x, b.x) >= min(c.x, d.x) && max(c.x, d.x) >= min(a.x, b.x) &&
        max(a.y, b.y) >= min(c.y, d.y) && max(c.y, d.y) >= min(a.y, b.y) &&
        side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0

/**
 * The area inside the outline as the map draws it, in square metres. Null if the outline crosses
 * or touches itself: parts would count twice or cancel out. The web app's `areaM2` says why the
 * sphere, and how the sum works.
 */
fun areaM2(points: List<LngLat>): Double? {
    val spots = unwrap(points).map { Spot(it.lon * RAD, northing(it.lat)) }
    // the same spot tapped twice isn't a piece
    val ring = spots.filterIndexed { i, p -> spots[(i + 1) % spots.size].let { it.x != p.x || it.y != p.y } }
    val from = tanh(ring.firstOrNull()?.y ?: 0.0)
    var sum = 0.0
    for ((i, a) in ring.withIndex()) {
        val b = ring[(i + 1) % ring.size]
        // the pieces next to it share an end with it
        for (j in i + 2 until ring.size - (if (i == 0) 1 else 0)) {
            if (meet(a, b, ring[j], ring[(j + 1) % ring.size])) return null
        }
        // counted from the first point, not the equator: that keeps a garden's digits
        sum += (b.x - a.x) * ((tanh(a.y) + 4 * tanh((a.y + b.y) / 2) + tanh(b.y)) / 6 - from)
    }
    return abs(sum) * EARTH_RADIUS_M * EARTH_RADIUS_M
}
