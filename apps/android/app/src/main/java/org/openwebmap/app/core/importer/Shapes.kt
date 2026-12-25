package org.openwebmap.app.core.importer

import org.openwebmap.app.core.geo.LngLat

/*
 * The lines and areas of a file, as it has them: for looking at them (core/file), not for saving. A
 * port of the web app's importer/shapes.ts.
 */

/**
 * A line without a gap: a track's segment, a route. A single point is one too. `heights`: what the
 * file says about the height of each point, in metres; NaN where it says nothing.
 */
class Line(val points: List<LngLat>, val heights: DoubleArray? = null)

/**
 * A track, a route or an area with what belongs to it, under the file's name for it ("" for none).
 * Between two of its `lines` there is a gap: nobody knows the way there, so none is drawn. `areas`:
 * each its outline and then its holes.
 */
class Shape(val name: String, val lines: List<Line>, val areas: List<List<List<LngLat>>> = emptyList())

/** So many points of all shapes together are kept: a day's recording has 86,400. */
const val MAX_POINTS = 300_000

/** So many shapes: more can't be told apart in a list, nor on the map. */
const val MAX_SHAPES = 5_000

/** The same meridian, on the side of the 180° line that is nearer to `other`. */
fun near(lon: Double, other: Double): Double = lon + 360 * Math.round((other - lon) / 360)

/** Collects a line point by point, across the 180° line without a jump around the world. */
internal class LineReader {
    private val points = ArrayList<LngLat>()
    private val heights = ArrayList<Double>()

    fun add(at: LngLat?, height: Double? = null) {
        if (at == null) return
        val last = points.lastOrNull()
        points += if (last == null) at else at.copy(lon = near(at.lon, last.lon))
        // heights beyond these are no heights ("-9999", "-32768"); planes record theirs too
        heights += height?.takeIf { it > -1000 && it < 20_000 } ?: Double.NaN
    }

    /** The line, if it has a point at all. */
    fun done(): Line? = when {
        points.isEmpty() -> null
        // (0 everywhere is what programs write that don't know the height)
        heights.any { !it.isNaN() && it != 0.0 } -> Line(points, heights.toDoubleArray())
        else -> Line(points)
    }
}

/** How much more is read; `cut` once something didn't fit. */
internal class Room(var points: Int = MAX_POINTS, var shapes: Int = MAX_SHAPES) {
    var cut = false
}

/** What fits of these shapes into the room that is left; a line is cut where it ends. */
internal fun fitting(shapes: List<Shape>, room: Room): List<Shape> {
    val kept = ArrayList<Shape>()
    for (shape in shapes) {
        if (room.points <= 0 || room.shapes <= 0) {
            room.cut = true
            break
        }
        val lines = ArrayList<Line>()
        for (line in shape.lines) {
            val n = minOf(line.points.size, room.points)
            if (n < line.points.size) room.cut = true
            if (n <= 0) break
            room.points -= n
            lines += if (n == line.points.size) line else Line(line.points.take(n), line.heights?.copyOf(n))
        }
        // (half an outline is another area: whole or not at all)
        val areas = shape.areas.filter { rings ->
            val n = rings.sumOf { it.size }
            if (n > room.points) {
                room.cut = true
                false
            } else {
                room.points -= n
                true
            }
        }
        if (lines.isEmpty() && areas.isEmpty()) continue
        room.shapes--
        kept += Shape(shape.name, lines, areas)
    }
    return kept
}
