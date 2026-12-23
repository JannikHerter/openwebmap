package org.openwebmap.app.map

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Route

/** Route metadata can change while its immutable geometry stays the same. */
internal fun sameRouteLines(previous: List<Route>, next: List<Route>): Boolean =
    previous.size == next.size && previous.indices.all { i ->
        previous[i].id == next[i].id && previous[i].shape === next[i].shape
    }

/**
 * The driven line (core/nav/Progress.kt, traveledPart) split across two map sources. Most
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

/** The spot [meters] before this one on its line. */
internal fun Snap.back(line: List<LngLat>, meters: Double): Snap {
    if (meters <= 0 || index !in line.indices) return this
    var left = meters
    var to = point
    for (i in index downTo 0) {
        val from = line[i]
        val length = distanceM(from, to)
        if (length >= left) {
            val f = left / length
            return copy(index = i, point = LngLat(to.lon + (from.lon - to.lon) * f, to.lat + (from.lat - to.lat) * f), alongM = alongM - meters)
        }
        left -= length
        to = from
    }
    return copy(index = 0, point = line.first(), alongM = 0.0)
}
