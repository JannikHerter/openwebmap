package org.openwebmap.app.map

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.geo.angleDiff
import org.openwebmap.app.core.geo.bearingDeg
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.nav.TunnelRide
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/** A position of the vehicle, and how the camera looks at it. */
data class RideView(
    val at: LngLat,
    /** Which way the vehicle points; along a route the road says it better. */
    val heading: Double?,
    val northUp: Boolean,
    val zoom: Double,
    val tilt: Double,
    /** The spot on the route, null off it. */
    val snap: Snap?,
    /** When the vehicle was there (`SystemClock.uptimeMillis`). */
    val takenMs: Long,
    /** Null: not known, the way from the position before tells it. */
    val speedMps: Double?,
    /** Which way it moves, as the device says: off the route it goes on there. */
    val course: Double?,
    val tunnel: TunnelRide? = null,
)

/**
 * Whether a vehicle has gone past a turn of the route. The route counts as left only 50 m from it,
 * and until then the nearest spot on it stays at the corner. One for each route.
 */
internal class MissedTurn {
    private var missed = false

    /** The position [at], and the nearest spot on the route. */
    fun at(at: LngLat, snap: Snap, shape: List<LngLat>, course: Double?): Boolean {
        val ahead = snap.moved(shape, 5.0).point
        when {
            // as near as positions on the route are
            distanceM(at, snap.point) < 8 -> missed = false
            // (standing after the corner doesn't bring it back)
            course != null && distanceM(snap.point, ahead) > 1 -> missed = angleDiff(bearingDeg(snap.point, ahead), course) > 45
        }
        return missed
    }
}

/** What the camera shows at one refresh of the screen. [snap]: the spot on the route, null off it. */
internal data class RideFrame(val at: LngLat, val heading: Double?, val bearing: Double?, val zoom: Double, val tilt: Double, val snap: Snap?)

/** A number that follows a goal without a jerk: its speed never jumps (a critically damped spring). */
private class Follower(var x: Double) {
    var v = 0.0

    /** [ms] later, while the goal went from [from] to [to]. */
    fun step(from: Double, to: Double, ms: Double, pull: Double = PULL) {
        val s = ms / 1000
        val goalV = (to - from) / s
        val off = x - from
        val k = (v - goalV + pull * off) * s
        val left = exp(-pull * s)
        x = to + (off + k) * left
        v = goalV + (v - goalV - pull * k) * left
    }

    companion object {
        /** Higher: sooner at the goal, but errors of the positions show more (docs/android.md). */
        const val PULL = 1.5
    }
}

/**
 * Where a vehicle is between its positions, which come about once a second and tell where it
 * was a moment ago. From the last one it goes on along the route, as fast as it was, getting
 * faster or slower as before. When the next one says otherwise, the difference goes away
 * gradually. Off the route it goes straight on.
 */
internal class RidePath(start: RideView, shape: List<LngLat>, private var nowMs: Double) {
    private var fix = start
    /** The route, or straight on from a position off it. */
    var line = lineOf(start, shape)
        private set
    private var base = start.snap ?: Snap(0, start.at, 0.0, 0.0)
    /** Metres and seconds, along [line]. */
    private var speed = known(start, nowMs) ?: 0.0
    private var gain = 0.0
    /** How far the last positions went back along the route: more than their usual error is the wrong way. */
    private var back = 0.0

    private val along = Follower(base.alongM)
    /** Beside (or behind) the line, in metres: after a change of the line, on the way to it. */
    private val east = Follower(0.0)
    private val north = Follower(0.0)
    private val turn = Follower(start.heading ?: 0.0)
    private val zoom = Follower(start.zoom)
    private val tilt = Follower(start.tilt)
    private var shown = frame()

    /** Whether the next refresh of the screen shows something else, also without a new position. */
    var moving = true
        private set

    /** The next position, or the same one looked at in another way. */
    fun fix(next: RideView, shape: List<LngLat>, atMs: Double) {
        val before = fix
        if (next.takenMs < before.takenMs) return
        // it rested until now, and sets off from there
        if (!moving) nowMs = max(nowMs, atMs)
        val nextLine = if (next.snap == null && next.at == before.at && next.takenMs == before.takenMs) line else lineOf(next, shape)
        val spot = next.snap ?: Snap(0, next.at, 0.0, 0.0)
        val same = nextLine === line
        val seconds = (next.takenMs - before.takenMs) / 1000.0
        fix = next
        moving = true
        if (same && seconds == 0.0) return
        val went = if (same) spot.alongM - base.alongM else distanceM(before.at, next.at)
        val was = speed
        back = if (same && went < 0) back - went else 0.0
        val told = known(next, atMs)
        if (seconds > 0) {
            speed = when {
                told == null -> if (seconds in 0.3..5.0) (went / seconds).coerceIn(-MAX_MPS, MAX_MPS) else 0.0
                wrongWay(next, spot, nextLine) -> -told
                else -> told
            }
            gain = if (told != null && speed != 0.0 && seconds in 0.3..2.5 && speed * was >= 0) ((speed - was) / seconds).coerceIn(-8.0, 4.0) else 0.0
        }
        // standing, its positions still differ by a few metres
        if (same && speed == 0.0 && was == 0.0 && abs(went) < 10) return
        val from = shown
        val vx = this.vx
        val vy = this.vy
        line = nextLine
        base = spot
        if (same && abs(goal(nowMs) - along.x) < MAX_ALONG_M) return
        // another line, or far along it: straight there, at first the way it went
        along.x = goal(nowMs)
        along.v = (goal(nowMs + 1) - along.x) * 1000
        val there = base.moved(line, along.x - base.alongM).point
        val soon = base.moved(line, along.x + along.v / 10 - base.alongM).point
        val lat = cos(there.lat * PI / 180) * M_PER_DEG
        east.x = (from.at.lon - there.lon) * lat
        north.x = (from.at.lat - there.lat) * M_PER_DEG
        east.v = vx - (soon.lon - there.lon) * lat * 10
        north.v = vy - (soon.lat - there.lat) * M_PER_DEG * 10
    }

    private var vx = 0.0
    private var vy = 0.0

    /** At this time (never before the one asked for last). */
    fun at(ms: Double): RideFrame {
        val passed = ms - nowMs
        if (passed <= 0) return shown
        val from = goal(nowMs)
        val to = goal(ms)
        nowMs = ms
        if (passed > 3000) {
            // the screen was off
            along.x = to
            for (f in arrayOf(along, east, north, turn, zoom, tilt)) f.v = 0.0
            east.x = 0.0
            north.x = 0.0
            zoom.x = fix.zoom
            tilt.x = fix.tilt
        } else {
            val before = along.x
            along.step(from, to, passed)
            // it braked harder than expected: rather a few metres too far than backwards
            if (along.x < before && to >= from && before - to < MAX_AHEAD_M) {
                along.x = before
                along.v = 0.0
            }
            east.step(0.0, 0.0, passed)
            north.step(0.0, 0.0, passed)
            zoom.step(fix.zoom, fix.zoom, passed, LOOK_PULL)
            tilt.step(fix.tilt, fix.tilt, passed, LOOK_PULL)
        }
        // The spring can coast a few metres past its goal.
        val exit = fix.tunnel?.exitM
        if (exit != null && to == exit && ms - fix.takenMs > AHEAD_S * 1000 && along.x > exit) {
            along.x = exit
            along.v = 0.0
        }
        val last = shown
        val way = if (fix.snap != null) roadAhead() ?: fix.heading else fix.course
        if (way != null) {
            val goal = turn.x + (way - turn.x + 180).mod(360.0) - 180
            if (passed > 3000) turn.x = goal else turn.step(goal, goal, passed, LOOK_PULL)
        }
        shown = frame()
        vx = (shown.at.lon - last.at.lon) * cos(last.at.lat * PI / 180) * M_PER_DEG / passed * 1000
        vy = (shown.at.lat - last.at.lat) * M_PER_DEG / passed * 1000
        // With no measured speed the first motion can be the tunnel estimate.
        moving = (exit != null && ms - fix.takenMs <= AHEAD_S * 1000) ||
            to != from || hypot(vx, vy) > 0.05 || abs(turn.v) > 0.1 || abs(zoom.v) > 0.002 || abs(tilt.v) > 0.05
        return shown
    }

    /** Where along [line] the vehicle should be. */
    private fun goal(ms: Double): Double {
        val elapsed = (ms - fix.takenMs) / 1000
        var s = elapsed.coerceIn(-1.0, AHEAD_S)
        // (once it stands it doesn't go backwards)
        if (gain * speed < 0) s = min(s, -speed / gain)
        val normal = base.alongM + speed * s + gain * s * s / 2
        // Regular fixes must carry on through short underpasses. Only extend
        // the usual prediction when it would stop inside the tunnel.
        val tunnel = fix.tunnel ?: return normal
        if (elapsed <= AHEAD_S || speed < 0 || normal >= tunnel.exitM) return normal
        return min(tunnel.exitM, normal + tunnel.speedMps * (elapsed - AHEAD_S))
    }

    private fun frame(): RideFrame {
        val spot = base.moved(line, along.x - base.alongM)
        val at = if (abs(east.x) + abs(north.x) < 0.01) spot.point else LngLat(
            spot.point.lon + east.x / (cos(spot.point.lat * PI / 180) * M_PER_DEG),
            spot.point.lat + north.x / M_PER_DEG,
        )
        val heading = turn.x.mod(360.0).takeIf { fix.heading != null }
        return RideFrame(at, heading, if (fix.northUp) 0.0 else heading, zoom.x, tilt.x, spot.takeIf { fix.snap != null })
    }

    /** The way of the road, a little ahead: the map turns with the bend, not after it. */
    private fun roadAhead(): Double? {
        if (fix.snap == null) return null
        val here = along.x - base.alongM
        val from = base.moved(line, here - 4).point
        val to = base.moved(line, here + 4 + abs(along.v)).point
        return if (distanceM(from, to) < 2) null else bearingDeg(from, to)
    }

    /** A position that was long under way says nothing about now. */
    private fun known(view: RideView, atMs: Double): Double? =
        view.speedMps?.let { if (it < 0.5 || atMs - view.takenMs > AHEAD_S * 1000) 0.0 else it }

    /** Back along the route by more than positions are off, or by less if the device says so too. */
    private fun wrongWay(view: RideView, spot: Snap, line: List<LngLat>): Boolean {
        val course = view.course ?: return back > 10
        val ahead = spot.moved(line, 5.0).point
        return back > 5 && distanceM(spot.point, ahead) > 1 && angleDiff(bearingDeg(spot.point, ahead), course) > 90
    }

    private fun lineOf(view: RideView, shape: List<LngLat>): List<LngLat> {
        if (view.snap != null) return shape
        val way = (view.course ?: return listOf(view.at, view.at)) * PI / 180
        val far = 1000 / M_PER_DEG
        return listOf(view.at, LngLat(view.at.lon + sin(way) * far / cos(view.at.lat * PI / 180), view.at.lat + cos(way) * far))
    }

    private companion object {
        /** Without a new position it goes on for this long. */
        const val AHEAD_S = 2.0
        /** This far off along the route is a jump, not a drive. */
        const val MAX_ALONG_M = 100.0
        const val MAX_AHEAD_M = 15.0
        const val MAX_MPS = 100.0
        const val LOOK_PULL = 4.0
        const val M_PER_DEG = 111_195.0
    }
}
