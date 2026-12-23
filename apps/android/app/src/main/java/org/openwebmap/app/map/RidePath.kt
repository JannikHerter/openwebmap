package org.openwebmap.app.map

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap

/** What the camera looks at while it rides along with a vehicle. [snap]: the spot on the route, null off it. */
internal data class RideView(val at: LngLat, val bearing: Double?, val zoom: Double, val tilt: Double, val snap: Snap?)

/**
 * The way of a vehicle between its positions, which come about once a second: along the route at an
 * even pace, or straight there off the route. Each step takes a little longer than the next
 * position needs to come, so one that is late doesn't stop the vehicle. That shows it about a
 * second behind its latest position.
 */
internal class RidePath(start: RideView, private var shape: List<LngLat>) {
    private var from = start
    var to = start
        private set
    /** How far [to] was ahead along the route when its step began, null: straight there. */
    private var aheadM: Double? = null
    /** How often positions come: a running mean, or one that is late would change the pace of the next steps. */
    private var everyMs = 1000.0
    private var startMs = 0L
    private var lengthMs = 0L
    val endMs: Long get() = startMs + lengthMs

    /** The next position, [sinceLastMs] after the one before. */
    fun step(next: RideView, shape: List<LngLat>, nowMs: Long, sinceLastMs: Long) {
        val here = at(nowMs)
        val ahead = if (shape === this.shape && here.snap != null && next.snap != null) next.snap.alongM - here.snap.alongM else null
        aheadM = ahead?.takeIf { it in 0.0..MAX_AHEAD_M }
        from = here
        to = next
        this.shape = shape
        startMs = nowMs
        // (after a longer stop they come as often as before)
        if (sinceLastMs in 300..2500) everyMs += (sinceLastMs - everyMs) / 4
        lengthMs = (everyMs * 1.1).toLong()
    }

    fun at(ms: Long): RideView {
        val left = if (lengthMs == 0L) 0.0 else ((endMs - ms).toDouble() / lengthMs).coerceIn(0.0, 1.0)
        if (left == 0.0) return to
        val snap = aheadM?.let { to.snap?.back(shape, it * left) }
        val back = from.bearing
        val bearing = to.bearing?.let { if (back == null) it else (it + ((back - it + 180).mod(360.0) - 180) * left).mod(360.0) }
        return RideView(
            snap?.point ?: LngLat(between(to.at.lon, from.at.lon, left), between(to.at.lat, from.at.lat, left)),
            bearing,
            between(to.zoom, from.zoom, left),
            between(to.tilt, from.tilt, left),
            snap,
        )
    }

    private fun between(a: Double, b: Double, share: Double) = a + (b - a) * share

    private companion object {
        /** Farther than this in one step is a jump, not a drive. */
        const val MAX_AHEAD_M = 250.0
    }
}
