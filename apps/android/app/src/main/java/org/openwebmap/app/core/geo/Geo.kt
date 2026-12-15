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
    if (line.size < 2) return null
    val kx = cos(p.lat * RAD) * R * RAD
    val ky = R * RAD
    var best: Snap? = null
    var along = 0.0
    for (i in 0 until line.size - 1) {
        val a = line[i]
        val b = line[i + 1]
        val ax = (a.lon - p.lon) * kx
        val ay = (a.lat - p.lat) * ky
        val dx = (b.lon - p.lon) * kx - ax
        val dy = (b.lat - p.lat) * ky - ay
        val len2 = dx * dx + dy * dy
        // along the line in the same metres as `cumulative` (the flat projection around `p` is
        // only for the nearest point and its distance: on a long line it is kilometres off)
        val segLen = distanceM(a, b)
        // only the line from `fromM` on
        if (along + segLen < fromM) {
            along += segLen
            continue
        }
        val tMin = if (segLen == 0.0) 0.0 else max(0.0, (fromM - along) / segLen)
        val t = if (len2 == 0.0) 0.0 else max(tMin, min(1.0, -(ax * dx + ay * dy) / len2))
        val px = ax + dx * t
        val py = ay + dy * t
        val d = hypot(px, py)
        if (best == null || d < best.distanceM) {
            best = Snap(i, LngLat(p.lon + px / kx, p.lat + py / ky), d, along + segLen * t)
        }
        along += segLen
    }
    return best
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

/** Point at a given distance along the line. */
fun pointAlong(line: List<LngLat>, cum: DoubleArray, meters: Double): PointOnLine {
    if (meters <= 0) return PointOnLine(line.first(), 0)
    for (i in 1 until line.size) {
        val c = cum[i]
        if (c >= meters) {
            val prev = cum[i - 1]
            val f = if (c == prev) 0.0 else (meters - prev) / (c - prev)
            val a = line[i - 1]
            val b = line[i]
            return PointOnLine(LngLat(a.lon + (b.lon - a.lon) * f, a.lat + (b.lat - a.lat) * f), i - 1)
        }
    }
    return PointOnLine(line.last(), max(0, line.size - 2))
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
 * (meili.breakage_distance, which a request can't change): it answers the first part as the
 * trip and the rest as "alternates", so a long straight motorway with few vertices went
 * missing from times, speed limits and colours. Pieces get points at most this far apart.
 */
private const val MAX_GAP_M = 1_000.0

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
    /** edge_walk needs the original vertices, with no points added for map matching. */
    exact: Boolean = false,
): List<List<LngLat>> {
    val cum = cumulative(shape)
    val chunks = ArrayList<List<LngLat>>()
    var start = 0
    while (start < shape.size - 1) {
        var end = start + 1
        val limit = cum[start] + maxM
        val stop = breaks.filter { it > start }.minOrNull()?.coerceAtMost(shape.size - 1) ?: (shape.size - 1)
        while (end < stop && cum[end + 1] <= limit) end++
        val points = shape.subList(start, end + 1)
        chunks.add(if (exact) points else densify(points, MAX_GAP_M))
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
