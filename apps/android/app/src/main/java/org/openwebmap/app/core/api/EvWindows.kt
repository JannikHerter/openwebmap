package org.openwebmap.app.core.api

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.REGION_BOUNDS
import org.openwebmap.app.core.geo.bboxOf
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.geo.simplifyLine
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.min

/** The ordinary /charging/along query for one stop (web: directions/evWindows.ts). */
internal const val ALONG_M = 2000.0
internal const val POINT_EVERY_M = 500.0
/** Shorter than the service allows to stay below 300 sites in dense areas. */
private const val STRETCH_M = 180_000.0
internal const val STRETCH_RADIUS_M = 2900.0

internal data class ChargingStretch(val from: Double, val to: Double, val line: List<LngLat>)

/**
 * Up to four parallel lookups, overlapping by a whole search window. Never join
 * answers with different live states. Only the outer search is simplified. In our
 * region over 180 km (at most 1.62° of latitude) longitude scale changes by <7%.
 * A sample skips <500 m, so its chord stays within 535 m of the road. Add 200 m
 * simplification, 2 m for rounding and 1.07 × 2000 m for the window. All
 * candidates fit within the 2900 m search.
 */
internal fun chargingStretches(shape: List<LngLat>, cum: DoubleArray, start: Double, reach: Double): List<ChargingStretch> {
    val width = 0.4 * reach
    // At least two windows must fit, even if the car uses its whole range.
    if (reach + width > STRETCH_M) return emptyList()
    val stretches = ArrayList<ChargingStretch>()
    // Keep the destination out of the extra GETs.
    val last = cum.getOrNull(cum.lastIndex - 1) ?: return emptyList()
    var from = start
    var first = 0
    var end = 0
    while (from < last && stretches.size < 4) {
        val to = min(from + STRETCH_M, last)
        while (first < cum.size && cum[first] < from) first++
        while (end < cum.lastIndex && cum[end] <= to) end++
        val part = shape.subList(first, end)
        if (part.size < 2 || !part.all(REGION_BOUNDS::contains)) break
        val line = simplifyLine(part, 200.0)
        // Bound the upload and the service's distance checks on winding roads.
        if (line.size > 100) break
        stretches.add(ChargingStretch(from, to, line))
        if (to + width >= last) break
        from = to - width
    }
    return stretches
}

/**
 * Reproduce ChargingStore.along on the original precision-5 query, including
 * nearest-first order. Ask the service itself on truncation or where rounding
 * or grid order can decide a tie.
 */
internal fun chargersInWindow(locations: List<ChargeLocation>, window: List<LngLat>): List<ChargeLocation>? {
    if (locations.size >= 300) return null
    val line = decodePolyline(encodePolyline(window, 5), 5)
    val kx = 111_320 * cos(line.first().lat * PI / 180)
    val ky = 110_540.0
    val box = bboxOf(line)
    val padX = (ALONG_M + 1) / kx
    val padY = (ALONG_M + 1) / ky
    val found = ArrayList<Pair<ChargeLocation, Double>>()
    for (loc in locations) {
        val (lon, lat) = loc.at
        if (lon < box.west - padX || lon > box.east + padX || lat < box.south - padY || lat > box.north + padY) continue
        var d = Double.POSITIVE_INFINITY
        for (i in line.indices) {
            val a = line[i]
            val b = line.getOrNull(i + 1) ?: a
            val ax = (a.lon - lon) * kx
            val ay = (a.lat - lat) * ky
            val dx = (b.lon - a.lon) * kx
            val dy = (b.lat - a.lat) * ky
            val len = dx * dx + dy * dy
            val t = if (len > 0) (-(ax * dx + ay * dy) / len).coerceIn(0.0, 1.0) else 0.0
            d = min(d, hypot(ax + t * dx, ay + t * dy))
        }
        if (abs(d - ALONG_M) < 1e-6) return null
        if (d <= ALONG_M) found.add(loc to d)
    }
    found.sortBy { it.second }
    for (i in 1 until found.size) {
        val a = found[i - 1]
        val b = found[i]
        // Identical coordinates always visit the same grid cell in feed order.
        if (b.second - a.second < 1e-6 && a.first.at != b.first.at) return null
    }
    return found.map { it.first }
}
