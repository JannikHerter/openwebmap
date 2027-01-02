package org.openwebmap.app.map

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.geo.snapToLine
import org.openwebmap.app.core.nav.TunnelRide
import java.util.Random
import kotlin.math.abs
import kotlin.math.min

class RidePathTest {
    /** 600 m north, then 2 km east. */
    private val road = listOf(LngLat(9.0, 48.0), LngLat(9.0, 48.0054), LngLat(9.027, 48.0054))
    private val cum = cumulative(road)

    private fun on(meters: Double, takenMs: Long, speed: Double? = 20.0, northUp: Boolean = false) = pointAlong(road, cum, meters).let {
        RideView(it.point, if (it.index == 0) 0.0 else 90.0, northUp, 17.0, 50.0, Snap(it.index, it.point, 0.0, meters), takenMs, speed, null)
    }

    private val RideFrame.along get() = checkNotNull(snap).alongM

    /** Where a car that brakes and accelerates is, every 10 ms: metres and m/s. */
    private fun drive(): List<Pair<Double, Double>> {
        val car = ArrayList<Pair<Double, Double>>()
        var at = 0.0
        var speed = 0.0
        for ((goal, change, holdS) in listOf(Triple(14.0, 2.0, 12), Triple(0.0, 2.5, 8), Triple(14.0, 1.8, 15), Triple(6.0, 2.5, 3), Triple(14.0, 2.0, 10), Triple(0.0, 7.0, 6), Triple(30.0, 2.0, 20))) {
            var held = 0
            while (held < holdS * 100) {
                if (speed == goal) held++ else speed += (goal - speed).coerceIn(-change / 100, change / 100)
                at += speed / 100
                car += at to speed
            }
        }
        return car
    }

    @Test
    fun `where the car is now, not where its last position was, also when it brakes`() {
        val car = drive()
        val random = Random(1)
        val path = RidePath(on(0.0, 0, 0.0), road, 0.0)
        var next = 0L
        var fix: RideView? = null
        var error = 0.0
        var behind = 0.0
        var before = path.at(0.0)
        var latest = 0.0
        val frames = (car.size - 100) * 10L / 16
        for (frame in 1..frames) {
            val ms = frame * 16
            // each second a position, off by a metre or so, 50 to 250 ms after it was taken
            if (fix == null && ms >= next + 50 + random.nextInt(200)) {
                val (at, speed) = car[(next / 10).toInt()]
                fix = on((at + if (speed > 0) random.nextGaussian() * 1.5 else 0.0).coerceAtLeast(0.0), next, speed)
                path.fix(fix, road, ms.toDouble())
                latest = at
            }
            if (ms >= next + 1000) {
                next += 1000
                fix = null
            }
            val seen = path.at(ms.toDouble())
            assertTrue("back at $ms ms", seen.along >= before.along - 1e-6)
            before = seen
            val real = car[(ms / 10).toInt()].first
            error += abs(seen.along - real) / frames
            behind += abs(latest - real) / frames
        }
        assertTrue("$error m off, the positions $behind m", error < 2 && behind > 3 * error)
    }

    /** At 20 m/s, positions every second but [late] ones: what is seen every 16 ms after the first 5 s. */
    private fun steadily(late: Map<Int, Long> = emptyMap(), speed: Double? = 20.0): List<RideFrame> {
        val path = RidePath(on(0.0, 0, speed), road, 0.0)
        val seen = ArrayList<RideFrame>()
        var i = 1
        for (ms in 16L..45_000L step 16) {
            if (ms >= i * 1000 + (late[i] ?: 0)) path.fix(on(i * 20.0, i * 1000L, speed), road, ms.toDouble()).also { i++ }
            path.at(ms.toDouble()).let { if (ms > 10_000) seen.add(it) }
        }
        return seen
    }

    @Test
    fun `an even pace, also when a position comes late or the speed isn't known`() {
        for ((late, speed) in listOf(emptyMap<Int, Long>() to 20.0, mapOf(9 to 700L) to 20.0, emptyMap<Int, Long>() to null)) {
            for ((a, b) in steadily(late, speed).zipWithNext()) assertEquals("$late $speed ${a.along}", 20.0, (b.along - a.along) / 0.016, 0.5)
        }
    }

    @Test
    fun `round the corner on the road, and the map turns evenly with it`() {
        val seen = steadily()
        for (frame in seen) assertEquals(0.0, checkNotNull(snapToLine(road, frame.at)).distanceM, 0.2)
        assertEquals(0.0, checkNotNull(seen.first().bearing).let { (it + 180).mod(360.0) - 180 }, 0.1)
        assertEquals(90.0, checkNotNull(seen.last().bearing), 0.1)
        for ((a, b) in seen.zipWithNext()) assertTrue(((checkNotNull(b.bearing) - checkNotNull(a.bearing) + 180).mod(360.0) - 180) in -0.1..2.0)
        // half of the turn is done at the corner
        assertEquals(45.0, checkNotNull(seen.minBy { distanceM(it.at, road[1]) }.bearing), 15.0)
    }

    @Test
    fun `in a tunnel the map follows the bend at the estimated speed until GPS or the exit`() {
        // With regular fixes, even a portal half a second ahead must not stop the car.
        val live = RidePath(on(0.0, 0), road, 0.0)
        for (i in 1..10) {
            live.at(i * 1000.0)
            live.fix(on(i * 20.0, i * 1000L).copy(tunnel = TunnelRide(210.0, 10.0)), road, i * 1000.0)
        }
        assertEquals(220.0, live.at(11_000.0).along, 0.5)

        val start = on(500.0, 0, 10.0).copy(tunnel = TunnelRide(900.0, 10.0))
        val path = RidePath(start, road, 0.0)
        for (ms in 16..20_000 step 16) path.at(ms.toDouble())
        val inside = path.at(20_000.0)
        assertEquals(700.0, inside.along, 0.5)
        assertEquals(90.0, inside.bearing!!, 0.5)
        // The driver stopped sooner than expected.
        path.fix(on(660.0, 20_000, 0.0), road, 20_000.0)
        assertEquals(660.0, path.at(30_000.0).along, 0.5)

        val gap = RidePath(start, road, 0.0)
        for (ms in 16..50_000 step 16) assertTrue(gap.at(ms.toDouble()).along <= 900.0)
        assertEquals(900.0, gap.at(50_000.0).along, 0.1)
        assertFalse(gap.moving)
    }

    @Test
    fun `without a new position it stops after two seconds, and then rests`() {
        val path = RidePath(on(0.0, 0), road, 0.0)
        var ms = 0.0
        while (path.moving && ms < 20_000) path.at(ms).also { ms += 16 }
        assertTrue("$ms", ms in 2000.0..9000.0)
        assertEquals(42.5, path.at(ms).along, 3.0)
        // a position from long ago says nothing about now
        val old = RidePath(on(100.0, 0), road, 60_000.0)
        assertEquals(100.0, old.at(61_000.0).along, 0.1)
    }

    @Test
    fun `standing, positions that differ a little don't move it`() {
        val path = RidePath(on(100.0, 0, 0.0), road, 0.0)
        for (i in 1..20) {
            path.fix(on(100.0 + i % 3 * 2, i * 1000L, 0.0), road, i * 1000.0)
            for (t in 0 until 1000 step 16) assertEquals(100.0, path.at(i * 1000.0 + t).along, 1e-6)
            assertFalse(path.moving)
        }
    }

    @Test
    fun `leaves the route and comes back without a jump`() {
        val path = RidePath(on(0.0, 0), road, 0.0)
        var before = path.at(16.0)
        var ms = 16.0
        fun go(untilMs: Long): RideFrame {
            while (ms < untilMs) {
                ms += 16
                val seen = path.at(ms)
                assertTrue("${distanceM(before.at, seen.at)} m at $ms", distanceM(before.at, seen.at) < 0.9)
                before = seen
            }
            return before
        }
        for (i in 1..3) path.fix(on(i * 20.0, i * 1000L), road, i * 1000.0).also { go(i * 1000L + 1000) }
        // off to the east at 20 m/s
        for (i in 4..9) {
            path.fix(RideView(LngLat(9.0 + (i - 3) * 20 / 74_400.0, 48.00054), 90.0, false, 17.0, 50.0, null, i * 1000L, 20.0, 90.0), road, i * 1000.0)
            assertNull(go(i * 1000L + 1000).snap)
        }
        // (120 m east of the road a second ago)
        assertEquals(140.0, distanceM(LngLat(9.0, 48.00054), before.at), 3.0)
        // a new route from there
        val other = listOf(LngLat(9.0016, 48.00054), LngLat(9.0116, 48.00054))
        for (i in 10..14) {
            val at = LngLat(9.0 + (i - 3) * 20 / 74_400.0, 48.00054)
            path.fix(RideView(at, 90.0, false, 17.0, 50.0, checkNotNull(snapToLine(other, at)), i * 1000L, 20.0, 90.0), other, i * 1000.0)
            assertEquals(0.0, checkNotNull(snapToLine(other, go(i * 1000L + 1000).at)).distanceM, 1.0)
        }
    }

    @Test
    fun `a jump along the route is a glide, and the wrong way goes back`() {
        val path = RidePath(on(0.0, 0, 0.0), road, 0.0)
        path.at(1000.0)
        path.fix(on(500.0, 1000, 0.0), road, 1000.0)
        assertTrue(path.at(1100.0).let { distanceM(it.at, road[0]) } < 50)
        assertEquals(500.0, (1116..12_000 step 16).map { path.at(it.toDouble()) }.last().let { distanceM(it.at, road[0]) }, 0.5)
        for (i in 13..20) {
            path.fix(on(500.0 - (i - 12) * 10, i * 1000L, 10.0), road, i * 1000.0)
            for (t in 0 until 1000 step 16) path.at(i * 1000.0 + t)
        }
        assertEquals(411.0, path.at(20_990.0).along, 6.0)
    }

    @Test
    fun `after a tunnel it glides to the next position`() {
        for ((away, speed) in listOf(40.0 to 5.0, 190.0 to 20.0)) {
            val path = RidePath(on(0.0, 0), road, 0.0)
            var before = path.at(16.0)
            for (ms in 32..30_000 step 16) {
                if (ms == 20_000) path.fix(on(away, 19_900, speed), road, 20_000.0)
                val seen = path.at(ms.toDouble())
                assertTrue("${distanceM(before.at, seen.at)} m at $ms", distanceM(before.at, seen.at) < away / 60 + 0.5)
                before = seen
            }
            assertEquals(away + 2 * speed, before.along, 12.0)
        }
        // one from long ago says nothing about now, also after a rest
        val path = RidePath(on(0.0, 0, 0.0), road, 0.0)
        for (ms in 16..5000 step 16) path.at(ms.toDouble())
        path.fix(on(50.0, 1000), road, 30_000.0)
        for (ms in 30_000..40_000 step 16) path.at(ms.toDouble())
        assertEquals(50.0, path.at(40_100.0).along, 0.5)
        // and one older than the last is none
        path.fix(on(20.0, 900), road, 41_000.0)
        assertEquals(50.0, path.at(45_000.0).along, 0.5)
    }

    /**
     * Straight on past the corner (cum[1]), from 60 m and [startM] before it, at the speed [speedAt] gives for a
     * place, positions [lateMs] late: what is seen every 16 ms, with the vehicle's real way to the north.
     */
    private fun straightOn(startM: Double, lateMs: Long, seconds: Int, speedAt: (Double) -> Double): List<Pair<RideFrame, Double>> {
        val north = ArrayList<Pair<Double, Double>>()
        var y = cum[1] - 60 - startM
        repeat(seconds * 1000 + 1) {
            val speed = speedAt(y - cum[1])
            north += y to speed
            y += speed / 1000
        }
        val turn = MissedTurn()
        var path: RidePath? = null
        var i = 0
        return (lateMs..seconds * 1000L step 16).map { ms ->
            if (ms - lateMs >= i * 1000L) {
                val (meters, speed) = north[i * 1000]
                val at = LngLat(9.0, 48.0 + meters / 111_195)
                val course = if (speed >= 3) 0.0 else null
                val snap = checkNotNull(snapToLine(road, at)).takeUnless { it.distanceM > 50 || turn.at(at, it, road, course) }
                val view = RideView(snap?.point ?: at, 0.0, false, 17.0, 50.0, snap, i * 1000L, speed, course)
                path?.fix(view, road, ms.toDouble()) ?: run { path = RidePath(view, road, ms.toDouble()) }
                i++
            }
            checkNotNull(path).at(ms.toDouble()) to north[ms.toInt()].first
        }
    }

    private val RideFrame.northM get() = (at.lat - 48.0) * 111_195
    private val RideFrame.eastM get() = (at.lon - 9.0) * 74_400

    @Test
    fun `goes straight on past a missed turn`() {
        for (speed in listOf(14.0, 8.3, 4.0)) for (part in 0 until 10) for (lateMs in listOf(0L, 250L)) {
            val seen = straightOn(part * speed / 10, lateMs, 30) { speed }
            // more than a car's length into the side road
            val wrongS = seen.count { it.first.eastM > 4 } * 0.016
            assertTrue("$speed m/s: $wrongS s", wrongS < 4)
            assertEquals(seen.last().second, seen.last().first.northM, 1.0)
            assertEquals(0.0, seen.last().first.eastM, 0.5)
        }
    }

    @Test
    fun `slow or standing after a missed turn it doesn't go back to the corner`() {
        // it brakes to a stop 30 m past the corner, or crawls on from there
        val stops = { past: Double -> if (past < 10) 10.0 else kotlin.math.sqrt((2 * 2.5 * (30 - past)).coerceAtLeast(0.0)) }
        val crawls = { past: Double -> if (past < 10) 8.0 else 3.0 + 1.2 * kotlin.math.sin(past / 2) }
        for (way in listOf(stops, crawls)) for (part in 0 until 5) {
            val seen = straightOn(part * 2.0, 150, 30, way).dropWhile { it.second < cum[1] + 25 }
            for ((frame, real) in seen) assertEquals(real, frame.northM, 8.0)
            val back = seen.zipWithNext { a, b -> (a.first.northM - b.first.northM).coerceAtLeast(0.0) }.sum()
            assertTrue("$back m back", back < 3)
        }
    }

    @Test
    fun `who takes the turn doesn't miss it`() {
        val turn = MissedTurn()
        // a wide bend, 10 m beside the corner of the line, then on the side road
        val wide = LngLat(9.0 + 10 / 74_400.0, 48.0054 + 10 / 111_195.0)
        assertFalse(turn.at(wide, checkNotNull(snapToLine(road, wide)), road, 60.0))
        // straight on, and back to the side road
        val past = LngLat(9.0, 48.0054 + 12 / 111_195.0)
        assertTrue(turn.at(past, checkNotNull(snapToLine(road, past)), road, 0.0))
        assertTrue(turn.at(past, checkNotNull(snapToLine(road, past)), road, null))
        assertFalse(turn.at(past, checkNotNull(snapToLine(road, past)), road, 90.0))
    }

    @Test
    fun `another route from the same position keeps the speed`() {
        val path = RidePath(on(0.0, 0, null), road, 0.0)
        for (i in 1..5) {
            path.fix(on(i * 20.0, i * 1000L, null), road, i * 1000.0)
            for (t in 0 until 1000 step 16) path.at(i * 1000.0 + t)
        }
        val before = path.at(5992.0).along
        val other = road.toList().map { it.copy() }
        path.fix(on(100.0, 5000, null), other, 5992.0)
        assertTrue(path.line === other)
        assertEquals(20.0, (path.at(6008.0).along - before) / 0.016, 1.0)
    }

    @Test
    fun `the map keeps north up and the vehicle turns`() {
        val path = RidePath(on(620.0, 0, 20.0, northUp = true), road, 0.0)
        assertEquals(0.0, checkNotNull(path.at(500.0).bearing), 0.0)
        assertEquals(90.0, checkNotNull(path.at(516.0).heading), 1.0)
    }

    @Test
    fun `along the line over its corners, up to its ends`() {
        val snap = checkNotNull(on(610.0, 0).snap)
        for (meters in listOf(-30.0, 30.0, -5.0, 0.0)) {
            val moved = snap.moved(road, meters)
            assertEquals(610 + meters, moved.alongM, 1e-6)
            assertEquals(0.0, distanceM(pointAlong(road, cum, 610 + meters).point, moved.point), 0.1)
            assertEquals(if (610 + meters < cum[1]) 0 else 1, moved.index)
        }
        assertEquals(road.first(), snap.moved(road, -5000.0).point)
        assertEquals(road.last(), snap.moved(road, 5000.0).point)
        assertEquals(cum.last(), snap.moved(road, 5000.0).alongM, 0.1)
        assertEquals(min(1, road.lastIndex), snap.moved(road, 5000.0).index)
    }
}
