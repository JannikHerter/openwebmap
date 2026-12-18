package org.openwebmap.app.core.geo

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToLong

/*
 * Google-style encoded polylines (lat/lon order on the wire). Valhalla uses 6 decimals, the
 * traffic service 5 (packages/shared/src/polyline.ts).
 */

fun decodePolyline(encoded: String, precision: Int, limit: Int = Int.MAX_VALUE): List<LngLat> {
    val factor = 10.0.pow(precision)
    val coords = ArrayList<LngLat>(min(encoded.length / 4, limit))
    var index = 0
    var lat = 0L
    var lon = 0L
    fun next(): Long {
        var result = 0L
        var shift = 0
        var byte: Int
        do {
            byte = encoded[index++].code - 63
            result = result or ((byte and 0x1f).toLong() shl shift)
            shift += 5
        } while (byte >= 0x20 && index < encoded.length)
        return if (result and 1L != 0L) (result shr 1).inv() else result shr 1
    }
    while (index < encoded.length && coords.size < limit) {
        lat += next()
        // a truncated string ends between the two numbers of a pair: drop the half pair
        if (index >= encoded.length) break
        lon += next()
        coords.add(LngLat(lon / factor, lat / factor))
    }
    return coords
}

fun encodePolyline(coords: List<LngLat>, precision: Int): String {
    val factor = 10.0.pow(precision)
    val out = StringBuilder(coords.size * 6)
    var prevLat = 0L
    var prevLon = 0L
    fun put(delta: Long) {
        var v = if (delta < 0) (delta shl 1).inv() else delta shl 1
        while (v >= 0x20) {
            out.append(((0x20L or (v and 0x1f)) + 63).toInt().toChar())
            v = v shr 5
        }
        out.append((v + 63).toInt().toChar())
    }
    for (p in coords) {
        val iLat = (p.lat * factor).roundToLong()
        val iLon = (p.lon * factor).roundToLong()
        put(iLat - prevLat)
        put(iLon - prevLon)
        prevLat = iLat
        prevLon = iLon
    }
    return out.toString()
}

/**
 * Douglas–Peucker: the fewest points that keep the line within `toleranceM` of the original
 * (a 600 km motorway route of ~10,000 points becomes a few hundred). Iterative, so long
 * routes don't overflow the stack.
 */
fun simplifyLine(coords: List<LngLat>, toleranceM: Double): List<LngLat> {
    if (coords.size <= 2) return coords
    val kx = 111_320 * cos(coords[0].lat * PI / 180)
    val ky = 110_540.0
    val keep = BooleanArray(coords.size)
    keep[0] = true
    keep[coords.size - 1] = true
    val stack = ArrayDeque<Pair<Int, Int>>()
    stack.addLast(0 to coords.size - 1)
    while (stack.isNotEmpty()) {
        val (a, b) = stack.removeLast()
        val pa = coords[a]
        val pb = coords[b]
        val dx = (pb.lon - pa.lon) * kx
        val dy = (pb.lat - pa.lat) * ky
        val len = dx * dx + dy * dy
        var worst = -1
        var worstD = toleranceM
        for (i in a + 1 until b) {
            val px = (coords[i].lon - pa.lon) * kx
            val py = (coords[i].lat - pa.lat) * ky
            val t = if (len > 0) max(0.0, min(1.0, (px * dx + py * dy) / len)) else 0.0
            val d = hypot(px - t * dx, py - t * dy)
            if (d > worstD) {
                worstD = d
                worst = i
            }
        }
        if (worst > 0) {
            keep[worst] = true
            stack.addLast(a to worst)
            stack.addLast(worst to b)
        }
    }
    return coords.filterIndexed { i, _ -> keep[i] }
}
