package org.openwebmap.app.core.geo

import java.time.Instant
import java.time.ZoneId
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.pow

/*
 * The time zone of a point: a port of packages/shared/src/zone.ts and zone-at.ts, on the same
 * generated borders (ZoneData.kt, scripts/data/time-zones.ts).
 *
 * The data are only the lines where one zone meets another, so countries on one clock share one
 * name: Lisbon answers "Europe/London", Rome "Europe/Berlin". It's for reckoning, never for
 * showing. The offsets and the summer time come from the phone's time zone database.
 */

/** The zone where nothing better is known: Germany's and its neighbours' (packages/shared week.ts). */
val REGION_ZONE: ZoneId = ZoneId.of("Europe/Berlin")

/** How many steps a degree has in the borders: about 55 m. */
private const val BORDER_STEPS = 2000.0
/** Segments of a border looked at together. */
private const val PIECE = 32

/** A piece of a border, and which zones lie left and right of it (null at sea, off the territorial waters). */
private class Border(val left: ZoneId?, val right: ZoneId?, val lons: DoubleArray, val lats: DoubleArray) {
    val west = lons.min()
    val east = lons.max()
    val north = lats.max()
}

private val borders: List<Border> by lazy {
    val rows = ZONE_BORDERS.flatMap { it.split("\n") }
    val zones = rows[0].split(" ").map(::zoneNamed)
    rows.drop(1).flatMap { row ->
        val (left, right) = List(2) { zones.getOrNull(row[it] - 'A') }
        val (lons, lats) = decodeBorder(row)
        // short pieces: a lookup then only walks the few that pass north of its point
        (0 until lons.size - 1 step PIECE).map { from ->
            val to = minOf(from + PIECE + 1, lons.size)
            Border(left, right, lons.copyOfRange(from, to), lats.copyOfRange(from, to))
        }
    }
}

/** The encoded line after the two letters, as degrees: [decodePolyline] only knows whole decimals. */
private fun decodeBorder(row: String): Pair<DoubleArray, DoubleArray> {
    val scale = 10.0.pow(6) / BORDER_STEPS
    val points = decodePolyline(row.substring(2), 6)
    return DoubleArray(points.size) { points[it].lon * scale } to DoubleArray(points.size) { points[it].lat * scale }
}

/**
 * The zone of a point: the grid's where the whole square degree keeps one clock, else which side
 * of the border it is on. At sea the nearest coast's, outside Europe [REGION_ZONE].
 */
fun zoneAt(p: LngLat): ZoneId {
    if (!p.isValid) return REGION_ZONE
    val letter = squareOf(p) ?: return REGION_ZONE
    // capital: all of the square
    return if (letter in 'A'..'Z') gridZones[letter - 'A'] else zoneByBorders(p)
}

private fun squareOf(p: LngLat): Char? =
    GRID_ROWS.getOrNull(floor(p.lat).toInt() - GRID_SOUTH)?.getOrNull(floor(p.lon).toInt() - GRID_WEST)

/** Whether [zoneAt] knows this point's zone. Outside Europe it guesses: good enough to reckon with, not to show. */
fun isZoneKnown(p: LngLat): Boolean = p.isValid && squareOf(p) != null

private val gridZones by lazy { GRID_ZONES.map(::zoneNamed) }

/** An old Android doesn't know the newest names (America/Nuuk is from 2020): the others must still work. */
internal fun zoneNamed(name: String): ZoneId = runCatching { ZoneId.of(name) }.getOrDefault(REGION_ZONE)

/**
 * Straight north of the point is a first border, and the point is on that border's south side.
 */
internal fun zoneByBorders(p: LngLat): ZoneId {
    var first = Double.POSITIVE_INFINITY
    var zone: ZoneId? = null
    for (b in borders) {
        if (p.lon < b.west || p.lon > b.east || p.lat > b.north) continue
        for (i in 1 until b.lons.size) {
            val x1 = b.lons[i - 1]
            val x2 = b.lons[i]
            if ((x1 > p.lon) == (x2 > p.lon)) continue
            val y = b.lats[i - 1] + (p.lon - x1) * (b.lats[i] - b.lats[i - 1]) / (x2 - x1)
            if (y < p.lat || y >= first) continue
            first = y
            // eastwards the south side is on the right
            zone = if (x2 > x1) b.right else b.left
        }
    }
    return zone ?: nearestCoast(p)
}

/** The zone whose waters (12 nautical miles off its coast) are nearest. */
private fun nearestCoast(p: LngLat): ZoneId {
    val k = cos(p.lat * PI / 180)
    var nearest = Double.POSITIVE_INFINITY
    var zone = REGION_ZONE
    for (b in borders) {
        if (b.left != null && b.right != null) continue
        for (i in 1 until b.lons.size) {
            val dx = (b.lons[i] - b.lons[i - 1]) * k
            val dy = b.lats[i] - b.lats[i - 1]
            val px = (p.lon - b.lons[i - 1]) * k
            val py = p.lat - b.lats[i - 1]
            val t = ((px * dx + py * dy) / (dx * dx + dy * dy)).coerceIn(0.0, 1.0)
            val d = (px - t * dx).pow(2) + (py - t * dy).pow(2)
            // (not a number where two points fell on each other)
            if (!(d < nearest)) continue
            nearest = d
            zone = b.left ?: b.right ?: zone
        }
    }
    return zone
}

/** How many minutes a zone's clocks are ahead of the phone's at that moment; negative: behind (web: format.ts). */
fun minutesAhead(atMs: Long, zone: ZoneId, device: ZoneId = ZoneId.systemDefault()): Int {
    val at = Instant.ofEpochMilli(atMs)
    return (zone.rules.getOffset(at).totalSeconds - device.rules.getOffset(at).totalSeconds) / 60
}

/** Whether the clocks of a zone show another time than the phone's at that moment (web: format.ts). */
fun isElsewhere(atMs: Long, zone: ZoneId, device: ZoneId = ZoneId.systemDefault()): Boolean {
    val at = Instant.ofEpochMilli(atMs)
    return zone.rules.getOffset(at) != device.rules.getOffset(at)
}
