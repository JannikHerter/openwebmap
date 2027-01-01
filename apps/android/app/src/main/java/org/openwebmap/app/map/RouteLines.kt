package org.openwebmap.app.map

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.snapToLine
import org.openwebmap.app.core.model.Route
import kotlin.math.abs
import kotlin.math.max

/** Route metadata can change while its immutable geometry stays the same. */
internal fun sameRouteLines(previous: List<Route>, next: List<Route>): Boolean =
    previous.size == next.size && previous.indices.all { i ->
        previous[i].id == next[i].id && previous[i].shape === next[i].shape
    }

/**
 * On a road taken more than once, only the last pass can turn it grey (web: progress.ts).
 * Index later segments at both ends. A stop may cut the road at a different point.
 */
private fun lastPasses(shape: List<LngLat>): Map<Int, Pair<LngLat, LngLat>?> {
    val later = HashMap<LngLat, MutableList<LngLat>>()
    // No entry means the whole segment, null means none of it.
    val cuts = HashMap<Int, Pair<LngLat, LngLat>?>()
    fun ends(at: LngLat) = later.getOrPut(at) { ArrayList(2) }
    fun trim(a: LngLat, b: LngLat): LngLat {
        val adjacent = ends(a)
        var from = a
        // Stops can divide just one pass. Follow the later pass through them,
        // always getting closer to b, or record where it continues past b.
        var at: LngLat
        do {
            at = from
            for (c in if (at == a) adjacent else ends(at)) {
                if (c == b) return b
                // Same ray from at, within the rounding of the router's six decimal places.
                if ((b.lon - at.lon) * (c.lon - at.lon) + (b.lat - at.lat) * (c.lat - at.lat) <= 0) continue
                val shorter = distanceM(at, c) < distanceM(at, b)
                val hit = if (shorter) snapToLine(listOf(at, b), c) else snapToLine(listOf(at, c), b)
                if (hit == null || hit.distanceM > 0.15) continue
                if (!shorter) {
                    ends(b).add(c)
                    return b
                }
                if (distanceM(c, b) < distanceM(from, b)) from = c
            }
        } while (from != at)
        adjacent.add(b)
        return from
    }
    val start = shape.first()
    for (i in shape.lastIndex - 1 downTo 0) {
        val a = shape[i]
        val b = shape[i + 1]
        val from = trim(a, b)
        val to = trim(b, a)
        if (from == b || to == a) cuts[i] = null
        else if (from != a || to != b) cuts[i] = Pair(from, to)
        // A loop may pass the parked car mid-segment, sharing neither endpoint with the way out.
        if ((a.lon - start.lon) * (b.lon - start.lon) + (a.lat - start.lat) * (b.lat - start.lat) < 0 &&
            (snapToLine(listOf(a, b), start)?.distanceM ?: Double.MAX_VALUE) <= 0.15
        ) ends(start).addAll(listOf(a, b))
    }
    return cuts
}

/**
 * The driven line (core/nav/Progress.kt, traveledPart) split across two map sources. Most
 * fixes change just the short end, even after hundreds of kilometres. Each source holds
 * separate lines across gaps where the route comes back. An unchanged part keeps its reference.
 */
internal class TraveledLine {
    var prefix: List<List<LngLat>> = emptyList()
        private set
    var end: List<List<LngLat>> = emptyList()
        private set
    private var split = 0
    private var cuts: Map<Int, Pair<LngLat, LngLat>?> = emptyMap()
    private var shape: List<LngLat>? = null
    private var snap: Snap? = null

    fun update(shape: List<LngLat>?, snap: Snap?) {
        val changed = shape !== this.shape
        // Keep the last spot on this route while off it. A new route starts afresh.
        if (!changed && (snap == null || (snap.index == this.snap?.index && snap.point == this.snap?.point))) return
        val first = changed || this.snap == null
        this.shape = shape
        if (shape == null || snap == null || snap.index !in shape.indices) {
            this.snap = null
            split = 0
            cuts = emptyMap()
            prefix = emptyList()
            end = emptyList()
            return
        }
        this.snap = snap
        if (first) cuts = lastPasses(shape)
        if (first || snap.index < split || snap.index >= split + 2 * STEP) {
            // Leave room to go back as well as forward. GPS jitter near the split should
            // never make the entire line bounce between sources on successive fixes.
            split = (snap.index - STEP).coerceAtLeast(0)
            prefix = parts(shape, 0, split)
        }
        end = parts(shape, split, snap.index, snap.point)
    }

    private fun parts(shape: List<LngLat>, start: Int, stop: Int, point: LngLat? = null): List<List<LngLat>> {
        val lines = mutableListOf<List<LngLat>>()
        var line: MutableList<LngLat>? = null
        for (i in start until (if (point == null) stop else stop + 1)) {
            val a = shape[i]
            val cut = cuts[i]
            if (cut == null && cuts.containsKey(i)) {
                line = null
                continue
            }
            val from = cut?.first ?: a
            var to = if (i == stop && point != null) point else shape[i + 1]
            if (cut != null) {
                if (from != a) line = null
                if (distanceM(a, cut.second) < distanceM(a, to)) to = cut.second
                if (distanceM(a, from) >= distanceM(a, to)) {
                    line = null
                    continue
                }
            }
            if (line == null) {
                line = mutableListOf(from)
                lines.add(line)
            }
            line.add(to)
            if (to != shape.getOrNull(i + 1)) line = null
        }
        return lines
    }

    private companion object {
        const val STEP = 128
    }
}

/** The spot this many [meters] further on its line (negative: before it), at most at its end. */
internal fun Snap.moved(line: List<LngLat>, meters: Double): Snap {
    if (meters == 0.0 || index !in line.indices) return this
    var left = abs(meters)
    var from = point
    val on = if (meters > 0) index + 1..line.lastIndex else index downTo 0
    for (i in on) {
        val to = line[i]
        val length = distanceM(from, to)
        if (length >= left) {
            val f = left / length
            return copy(index = if (meters > 0) i - 1 else i, point = LngLat(from.lon + (to.lon - from.lon) * f, from.lat + (to.lat - from.lat) * f), alongM = alongM + meters)
        }
        left -= length
        from = to
    }
    return if (meters > 0) copy(index = max(index, line.lastIndex - 1), point = line.last(), alongM = alongM + meters - left)
    else copy(index = 0, point = line.first(), alongM = 0.0)
}
