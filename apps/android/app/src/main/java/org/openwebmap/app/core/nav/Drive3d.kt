package org.openwebmap.app.core.nav

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.bearingDeg
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.model.Maneuver
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

internal data class DriveCamera(val zoom: Double, val tilt: Double)

/** Approach a turn gradually and keep the close view through it (web: driveCamera).
 * Native's pitch stops at 60°. Leave more of the road visible on a small car display.
 * RidePath already smooths the heading, zoom and tilt between fixes. */
internal fun NavState.driveCamera(tilted: Boolean): DriveCamera {
    val fast = (fix?.speedMps ?: 0.0) > 22
    val zoom = if (fast) 15.5 else 17.0
    if (!tilted) return DriveCamera(zoom, 0.0)
    val p = progress
    if (!route.mode.motorised || p == null || turnShown != TurnShown.LIVE) return DriveCamera(zoom, 50.0)
    val approach = if (p.next?.isArrival == false && p.next.stop == null) (210 - p.distanceToNextM) / 150 else 0.0
    val close = maxOf(approach, (115 - p.sinceTurnM) / 100).coerceIn(0.0, 1.0)
    return DriveCamera(zoom + 1.1 * close, 50.0 + 8.0 * close)
}

/** The white ribbon on the route in the phone and car's driving view (web: nav/drive3d.ts). */
internal class TurnGuide {
    private var line: List<LngLat>? = null
    private var instruction: Maneuver? = null
    private var after: Int? = null
    private var until = 0.0
    private var ring: List<LngLat> = emptyList()

    /** Called with each fix. Build and send the geometry once per turn, even
     * when a long turning lane starts well before the road turns. */
    fun arrow(nav: NavState?): List<LngLat> {
        val progress = nav?.progress
        if (progress == null || !nav.route.mode.motorised || nav.turnShown != TurnShown.LIVE) {
            line = null
            return emptyList()
        }
        val shape = nav.route.shape
        val turn = progress.next
        if (shape === line && progress.snap.alongM < until &&
            instruction == nav.maneuvers.getOrNull(progress.nextIndex - 1) && after == turn?.beginShapeIndex
        ) return ring
        if (turn == null || turn.isArrival || turn.stop != null || progress.distanceToNextM >= 300.0) return emptyList()
        val end = progress.after?.beginShapeIndex
        if (shape !== line || turn != instruction || after != end) {
            val arrow = turnArrow(shape, turn, end)
            line = shape
            instruction = turn
            after = end
            until = progress.snap.alongM + progress.distanceToNextM + (arrow?.pastM ?: 0.0)
            ring = arrow?.points.orEmpty()
        }
        return ring
    }
}

internal class TurnArrow(val points: List<LngLat>, val pastM: Double)

/** Measure only the local bend, even on a trip with tens of thousands of vertices. */
internal fun turnArrow(shape: List<LngLat>, turn: Maneuver, after: Int?): TurnArrow? {
    val index = turn.beginShapeIndex
    val last = after ?: shape.lastIndex
    if (index !in 0 until last || last !in shape.indices) return null
    var first = index
    var end = index
    var before = 0.0
    var beyond = 0.0
    while (first > 0 && before < 9.0) {
        before += distanceM(shape[first], shape[first - 1])
        first--
    }
    while (end < last && beyond < 146.0) {
        beyond += distanceM(shape[end], shape[end + 1])
        end++
    }
    if (beyond < 9.0) return null
    val line = shape.subList(first, end + 1)
    val cum = cumulative(line)
    val at = cum[index - first]
    fun road(d: Double) = pointAlong(line, cum, at + d).point
    val start = -min(at, 9.0)
    var tip = min(26.0, beyond - 1.0)
    if (turn.type in 10..15 && start < 0.0) {
        val incoming = bearingDeg(road(start), road(0.0))
        var d = tip
        while (d <= min(beyond - 1.0, 145.0)) {
            val delta = (bearingDeg(road(d - 10), road(d)) - incoming + 540) % 360 - 180
            val turned = when (turn.type) {
                12, 13 -> abs(delta) >= 145
                10, 11 -> delta >= 40
                else -> delta <= -40
            }
            if (turned) { tip = d; break }
            d += 8
        }
    }

    val neck = tip - 8
    if (neck <= start) return null
    val steps = ceil((neck - start) / 2).toInt()
    val left = ArrayList<LngLat>(steps + 2)
    val right = ArrayList<LngLat>(steps + 2)
    for (i in 0..steps) {
        val d = start + (neck - start) * i / steps
        val a = road(maxOf(start, d - 4))
        val b = road(if (i == steps) tip else d + 4)
        val p = road(d)
        val x = (a.lon + 2 * p.lon + b.lon) / 4
        val y = (a.lat + 2 * p.lat + b.lat) / 4
        val angle = Math.toRadians(bearingDeg(a, b))
        val dx = cos(angle) / (111320 * cos(Math.toRadians(y)))
        val dy = -sin(angle) / 111320
        fun pair(w: Double) {
            left.add(LngLat(x - dx * w, y - dy * w))
            right.add(LngLat(x + dx * w, y + dy * w))
        }
        pair(0.85)
        if (i == steps) pair(2.65)
    }
    return TurnArrow(left + road(tip) + right.asReversed() + left.first(), tip)
}
