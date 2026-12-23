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
                path.fix(fix, road)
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
            if (ms >= i * 1000 + (late[i] ?: 0)) path.fix(on(i * 20.0, i * 1000L, speed), road).also { i++ }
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
            path.fix(on(100.0 + i % 3 * 2, i * 1000L, 0.0), road)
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
        for (i in 1..3) path.fix(on(i * 20.0, i * 1000L), road).also { go(i * 1000L + 1000) }
        // off to the east at 20 m/s
        for (i in 4..9) {
            path.fix(RideView(LngLat(9.0 + (i - 3) * 20 / 74_400.0, 48.00054), 90.0, false, 17.0, 50.0, null, i * 1000L, 20.0, 90.0), road)
            assertNull(go(i * 1000L + 1000).snap)
        }
        // (120 m east of the road a second ago)
        assertEquals(140.0, distanceM(LngLat(9.0, 48.00054), before.at), 3.0)
        // a new route from there
        val other = listOf(LngLat(9.0016, 48.00054), LngLat(9.0116, 48.00054))
        for (i in 10..14) {
            val at = LngLat(9.0 + (i - 3) * 20 / 74_400.0, 48.00054)
            path.fix(RideView(at, 90.0, false, 17.0, 50.0, checkNotNull(snapToLine(other, at)), i * 1000L, 20.0, 90.0), other)
            assertEquals(0.0, checkNotNull(snapToLine(other, go(i * 1000L + 1000).at)).distanceM, 1.0)
        }
    }

    @Test
    fun `a jump along the route is a glide, and the wrong way goes back`() {
        val path = RidePath(on(0.0, 0, 0.0), road, 0.0)
        path.at(1000.0)
        path.fix(on(500.0, 1000, 0.0), road)
        assertTrue(path.at(1100.0).let { distanceM(it.at, road[0]) } < 50)
        assertEquals(500.0, (1116..12_000 step 16).map { path.at(it.toDouble()) }.last().let { distanceM(it.at, road[0]) }, 0.5)
        for (i in 13..20) {
            path.fix(on(500.0 - (i - 12) * 10, i * 1000L, 10.0), road)
            for (t in 0 until 1000 step 16) path.at(i * 1000.0 + t)
        }
        assertEquals(411.0, path.at(20_990.0).along, 6.0)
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
