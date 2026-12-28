package org.openwebmap.app.core.geo

import kotlinx.serialization.Serializable
import kotlin.math.PI
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/*
 * Geometry on WGS84 coordinates. Same formulas and constants as the web app
 * (apps/web/src/lib/geo.ts), so both snap a position to a route the same way.
 */

@Serializable
data class LngLat(val lon: Double, val lat: Double) {
    val isValid: Boolean
        get() = lon.isFinite() && lat.isFinite() && lat in -90.0..90.0 && lon in -180.0..180.0
}

/** west, south, east, north */
data class BBox(val west: Double, val south: Double, val east: Double, val north: Double) {
    fun contains(p: LngLat) = p.lon in west..east && p.lat in south..north
    fun contains(other: BBox) =
        other.west >= west && other.east <= east && other.south >= south && other.north <= north
}

/**
 * Where a search looks when no place is open (the rule CoMaps uses): the device's position
 * while it is on the visible map, else the middle of the map. Someone who moved the map to
 * another city means that city. The web app has the same rule (apps/web/src/search/pivot.ts).
 * `position`: a recent one only (see `PIVOT_POSITION_MAX_AGE_MS`).
 */
fun searchPivot(center: LngLat?, view: BBox?, position: LngLat?): LngLat? =
    position?.takeIf { view?.contains(it) == true } ?: center

/** A position older than this says nothing about where the user is now. */
const val PIVOT_POSITION_MAX_AGE_MS = 5 * 60_000L

private const val R = 6_371_008.8
private const val RAD = PI / 180

fun distanceM(a: LngLat, b: LngLat): Double {
    val dLat = (b.lat - a.lat) * RAD
    val dLon = (b.lon - a.lon) * RAD
    val h = sin(dLat / 2).pow(2) + cos(a.lat * RAD) * cos(b.lat * RAD) * sin(dLon / 2).pow(2)
    return 2 * R * asin(min(1.0, sqrt(h)))
}

fun bearingDeg(a: LngLat, b: LngLat): Double {
    val y = sin((b.lon - a.lon) * RAD) * cos(b.lat * RAD)
    val x = cos(a.lat * RAD) * sin(b.lat * RAD) -
        sin(a.lat * RAD) * cos(b.lat * RAD) * cos((b.lon - a.lon) * RAD)
    return (atan2(y, x) / RAD + 360) % 360
}

/** Smallest angle between two bearings, 0–180. */
fun angleDiff(a: Double, b: Double): Double {
    val d = kotlin.math.abs(a - b) % 360
    return if (d > 180) 360 - d else d
}

data class Snap(
    /** Index of the segment start in the line. */
    val index: Int,
    val point: LngLat,
    /** Distance from the input point to the line in metres. */
    val distanceM: Double,
    /** Distance along the line from its start to the snapped point. */
    val alongM: Double,
)

/**
 * Snaps a point to a polyline: the nearest point and its distance in an equirectangular
 * projection around the point (fine near it), and how far along the line in great-circle
 * metres per stretch, as `cumulative` counts them.
 */
fun snapToLine(line: List<LngLat>, p: LngLat, fromM: Double = 0.0): Snap? {
    if (fromM <= 0) return nearest(line, p, 0, line.lastIndex, null)
    val metres = cumulative(line)
    val first = firstSegment(metres, fromM)
    if (first >= line.lastIndex) return null
    // Only the first segment can be clipped by the lower bound.
    val length = distanceM(line[first], line[first + 1])
    val start = if (length == 0.0) 0.0 else max(0.0, (fromM - metres[first]) / length)
    return nearest(line, p, first, line.lastIndex, metres, start)
}

private fun nearest(
    line: List<LngLat>,
    p: LngLat,
    first: Int,
    end: Int,
    metres: DoubleArray?,
    start: Double = 0.0,
): Snap? {
    val kx = cos(p.lat * RAD) * R * RAD
    val ky = R * RAD
    var best = -1
    var distance = Double.POSITIVE_INFINITY
    var x = 0.0
    var y = 0.0
    var fraction = 0.0
    for (i in first until end) {
        val a = line[i]
        val b = line[i + 1]
        val ax = (a.lon - p.lon) * kx
        val ay = (a.lat - p.lat) * ky
        val dx = (b.lon - p.lon) * kx - ax
        val dy = (b.lat - p.lat) * ky - ay
        val len2 = dx * dx + dy * dy
        val tMin = if (i == first) start else 0.0
        val t = if (len2 == 0.0) 0.0 else max(tMin, min(1.0, -(ax * dx + ay * dy) / len2))
        val px = ax + dx * t
        val py = ay + dy * t
        val d = hypot(px, py)
        if (best < 0 || d < distance) {
            best = i
            distance = d
            x = px
            y = py
            fraction = t
            if (d == 0.0) break
        }
    }
    if (best < 0) return null
    // Only the winning projection needs its distance along the line. Use the same
    // great-circle metres as cumulative, never the projected length.
    val before = metres?.get(best) ?: lineLength(line.subList(0, best + 1))
    val along = before + distanceM(line[best], line[best + 1]) * fraction
    return Snap(best, LngLat(p.lon + x / kx, p.lat + y / ky), distance, along)
}

/**
 * Repeated lookups near a route (traffic checks, places along it). Rule out whole groups
 * of segments by their bounds, then snap in route order with exactly the same projection,
 * cumulative metres and tie-breaking as [snapToLine]. Neighbouring groups share a vertex.
 */
internal class LineIndex(val shape: List<LngLat>, private val metres: DoubleArray = cumulative(shape)) {
    private val bounds = (0 until shape.lastIndex step BLOCK).map { first ->
        bboxOf(shape.subList(first, min(shape.size, first + BLOCK + 1)))
    }

    fun near(p: LngLat, maxM: Double): Snap? {
        val kx = cos(p.lat * RAD) * R * RAD
        val ky = R * RAD
        var best: Snap? = null
        for (i in bounds.indices) {
            val box = bounds[i]
            // Only a coarse test. Leave a little room for rounding at a box edge.
            val radius = (best?.distanceM ?: maxM) + 1e-6
            if ((box.south - p.lat) * ky > radius || (p.lat - box.north) * ky > radius ||
                (box.west - p.lon) * kx > radius || (p.lon - box.east) * kx > radius
            ) continue
            val first = i * BLOCK
            val at = nearest(shape, p, first, min(shape.lastIndex, first + BLOCK), metres) ?: continue
            if (at.distanceM <= maxM && (best == null || at.distanceM < best.distanceM)) best = at
        }
        return best
    }

    private companion object {
        const val BLOCK = 24
    }
}

/** Cumulative distance at each vertex. */
fun cumulative(line: List<LngLat>): DoubleArray {
    val out = DoubleArray(line.size)
    for (i in 1 until line.size) out[i] = out[i - 1] + distanceM(line[i - 1], line[i])
    return out
}

fun lineLength(line: List<LngLat>): Double {
    var total = 0.0
    for (i in 1 until line.size) total += distanceM(line[i - 1], line[i])
    return total
}

data class PointOnLine(val point: LngLat, val index: Int)

/** First segment whose end reaches [meters], or the last vertex if the line ends sooner. */
internal fun firstSegment(cum: DoubleArray, meters: Double): Int {
    var lo = 0
    var hi = cum.lastIndex
    while (lo < hi) {
        val mid = (lo + hi) ushr 1
        if (cum[mid + 1] >= meters) hi = mid else lo = mid + 1
    }
    return lo
}

/** Point at a given distance. Ordered samples can continue from their last segment. */
fun pointAlong(
    line: List<LngLat>,
    cum: DoubleArray,
    meters: Double,
    fromIndex: Int = firstSegment(cum, meters),
): PointOnLine {
    if (meters <= 0) return PointOnLine(line.first(), 0)
    var i = fromIndex
    while (i < line.lastIndex && cum[i + 1] < meters) i++
    if (i >= line.lastIndex) return PointOnLine(line.last(), max(0, line.size - 2))
    val len = cum[i + 1] - cum[i]
    val f = if (len == 0.0) 0.0 else (meters - cum[i]) / len
    val a = line[i]
    val b = line[i + 1]
    return PointOnLine(LngLat(a.lon + (b.lon - a.lon) * f, a.lat + (b.lat - a.lat) * f), i)
}

/**
 * Places for a duration on each route, best first. Midpoints can all be on the same road.
 * Prefer stretches far from the other lines, breaking ties towards the middle. Sample by
 * distance so a long straight road gets as much weight as a bend with many vertices.
 */
internal fun routeLabelPoints(lines: List<List<LngLat>>): List<List<LngLat>> {
    val metres = lines.map(::cumulative)
    val indices = lines.mapIndexed { i, line -> LineIndex(line, metres[i]) }
    return lines.mapIndexed { i, line ->
        val length = metres[i].lastOrNull() ?: 0.0
        if (length <= 0.0) return@mapIndexed emptyList()
        val others = indices.filterIndexed { j, _ -> i != j }
        val enough = length / 10
        (2..38).sortedBy { kotlin.math.abs(it - 20) }.map { step ->
            val point = pointAlong(line, metres[i], length * step / 40).point
            val clearance = others.fold(enough) { best, other -> other.near(point, best)?.distanceM ?: best }
            point to clearance
        }.sortedByDescending { it.second }.map { it.first }
    }
}

fun bboxOf(line: List<LngLat>): BBox {
    var w = 180.0
    var s = 90.0
    var e = -180.0
    var n = -90.0
    for (p in line) {
        w = min(w, p.lon)
        e = max(e, p.lon)
        s = min(s, p.lat)
        n = max(n, p.lat)
    }
    return BBox(w, s, e, n)
}

/**
 * Valhalla's map matching breaks a trace where two points are more than 2 km apart
 * (meili.breakage_distance, which the gateway lets no app change): it answers the first part as the
 * trip and the rest as "alternates", so a long straight motorway with few vertices went
 * missing from times, speed limits and colours. Pieces get points at most this far apart.
 */
private const val MAX_GAP_M = 1_000.0

private const val MAX_TRACK_POINTS = 1500

/**
 * Taking every nth point can turn a straight motorway into a gap over 2 km. Keep the last
 * point before each kilometre would be exceeded, then sample the rest evenly. An imported
 * track can have real gaps, so never invent points between them. (Web: track.ts.)
 */
fun trackShape(track: List<LngLat>): List<LngLat> {
    if (track.size <= MAX_TRACK_POINTS) return track
    val keep = hashSetOf(0, track.lastIndex)
    val metres = cumulative(track)
    var start = 0
    for (i in metres.indices) {
        if (metres[i] - metres[start] > MAX_GAP_M) {
            start = i - 1
            keep.add(start)
        }
    }
    // Every two stretches span over a kilometre: at most 390 on a 195 km track.
    val spare = maxOf(1, MAX_TRACK_POINTS - keep.size)
    val step = (track.size + spare - 1) / spare
    return track.filterIndexed { i, _ -> i % step == 0 || i in keep }
}

/**
 * Splits a shape into pieces of at most `maxM` that share their end/start vertex: Valhalla's
 * trace_* requests are limited to 200 km (service_limits.trace). Points are added where the
 * shape's are more than [MAX_GAP_M] apart (on the line, so a piece's length stays the same).
 * (Web: routeDetails.ts, chunkShape.)
 */
fun chunkShape(
    shape: List<LngLat>,
    maxM: Double = 150_000.0,
    /** Shape indices a chunk must end at (the stops: a turnaround matched as one confuses the match). */
    breaks: List<Int> = emptyList(),
): List<List<LngLat>> {
    val cum = cumulative(shape)
    val chunks = ArrayList<List<LngLat>>()
    var start = 0
    while (start < shape.size - 1) {
        var end = start + 1
        val limit = cum[start] + maxM
        val stop = breaks.filter { it > start }.minOrNull()?.coerceAtMost(shape.size - 1) ?: (shape.size - 1)
        while (end < stop && cum[end + 1] <= limit) end++
        chunks.add(densify(shape.subList(start, end + 1), MAX_GAP_M))
        start = end
    }
    return chunks
}

/**
 * The line with points added on it wherever two neighbours are more than `maxGapM` apart
 * (evenly between them; the points it had stay as they are). (Web: lib/geo.ts.)
 */
fun densify(line: List<LngLat>, maxGapM: Double): List<LngLat> {
    val out = ArrayList<LngLat>(line.size)
    line.forEachIndexed { i, b ->
        if (i > 0) {
            val a = line[i - 1]
            val parts = ceil(distanceM(a, b) / maxGapM).toInt()
            for (k in 1 until parts) {
                out.add(LngLat(a.lon + (b.lon - a.lon) * k / parts, a.lat + (b.lat - a.lat) * k / parts))
            }
        }
        out.add(b)
    }
    return out
}
