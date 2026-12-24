package org.openwebmap.app.map

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Route
import kotlin.math.abs
import kotlin.math.max

/** Route metadata can change while its immutable geometry stays the same. */
internal fun sameRouteLines(previous: List<Route>, next: List<Route>): Boolean =
    previous.size == next.size && previous.indices.all { i ->
        previous[i].id == next[i].id && previous[i].shape === next[i].shape
    }

/**
 * The part of the route already driven, drawn over it in another colour, split across two map sources. Most
 * fixes change just the short end, even after hundreds of kilometres. Both parts include the
 * point where they meet. An unchanged part keeps its reference across updates.
 */
internal class TraveledLine {
    var prefix: List<LngLat> = emptyList()
        private set
    var end: List<LngLat> = emptyList()
        private set
    private var shape: List<LngLat>? = null
    private var snap: Snap? = null

    fun update(shape: List<LngLat>?, snap: Snap?) {
        val changed = shape !== this.shape
        // Keep the last spot on this route while off it. A new route starts afresh.
        if (!changed && (snap == null || (snap.index == this.snap?.index && snap.point == this.snap?.point))) return
        this.shape = shape
        this.snap = snap
        if (shape == null || snap == null || snap.index !in shape.indices) {
            prefix = emptyList()
            end = emptyList()
            return
        }
        var split = prefix.lastIndex.coerceAtLeast(0)
        if (changed || snap.index < split || snap.index >= split + 2 * STEP) {
            // Leave room to go back as well as forward. GPS jitter near the split should
            // never make the entire line bounce between sources on successive fixes.
            split = (snap.index - STEP).coerceAtLeast(0)
            prefix = if (split > 0) shape.subList(0, split + 1) else emptyList()
        }
        end = shape.subList(split, snap.index + 1) + snap.point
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
