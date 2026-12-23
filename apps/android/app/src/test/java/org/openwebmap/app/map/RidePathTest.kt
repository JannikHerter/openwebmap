package org.openwebmap.app.map

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.geo.snapToLine

class RidePathTest {
    /** 200 m north, then 200 m east. */
    private val road = listOf(LngLat(9.0, 48.0), LngLat(9.0, 48.0018), LngLat(9.0027, 48.0018))
    private val cum = cumulative(road)

    private fun on(meters: Double, bearing: Double = 0.0) = pointAlong(road, cum, meters).let {
        RideView(it.point, bearing, 17.0, 50.0, Snap(it.index, it.point, 0.0, meters))
    }

    /** Fixes every second at 20 m/s, and the camera's place every 100 ms from each on, with its time. */
    private fun drive(late: Map<Int, Long> = emptyMap()): List<Pair<Long, RideView>> {
        val path = RidePath(on(0.0), road)
        val seen = ArrayList<Pair<Long, RideView>>()
        var last = 0L
        for (i in 1..18) {
            val now = i * 1000L + (late[i] ?: 0)
            path.step(on(i * 20.0), road, now, now - last)
            last = now
            val next = (i + 1) * 1000L + (late[i + 1] ?: 0)
            for (t in now until next step 100) seen.add(t to path.at(t))
        }
        return seen
    }

    @Test
    fun `an even pace, also when a position comes late`() {
        for (late in listOf(emptyMap(), mapOf(9 to 80L))) {
            for ((a, b) in drive(late).drop(30).zipWithNext()) {
                val speed = (checkNotNull(b.second.snap).alongM - checkNotNull(a.second.snap).alongM) / (b.first - a.first) * 1000
                assertTrue("$speed m/s at ${a.first} ms", speed in 17.0..23.0)
            }
        }
    }

    @Test
    fun `round the corner on the road, not across it`() {
        for ((_, seen) in drive()) assertEquals(0.0, checkNotNull(snapToLine(road, seen.at)).distanceM, 0.2)
    }

    @Test
    fun `about a second behind the latest position, and there when no other comes`() {
        val path = RidePath(on(0.0), road)
        for (i in 1..6) path.step(on(i * 20.0), road, i * 1000L, 1000)
        assertEquals(22.0, 120 - checkNotNull(path.at(6000).snap).alongM, 1.0)
        assertEquals(on(120.0), path.at(path.endMs))
        assertEquals(7100L, path.endMs)
    }

    @Test
    fun `turns the short way round`() {
        val path = RidePath(on(0.0, 350.0), road)
        path.step(on(20.0, 10.0), road, 1000, 1000)
        assertEquals(0.0, (checkNotNull(path.at(1550).bearing) + 180).mod(360.0) - 180, 0.1)
    }

    @Test
    fun `straight there off the route, on a new one and after a jump`() {
        val off = RideView(LngLat(9.001, 48.0), 90.0, 17.0, 50.0, null)
        val path = RidePath(on(0.0), road)
        path.step(off, road, 1000, 1000)
        assertNull(path.at(1550).snap)
        assertEquals(9.0005, path.at(1550).at.lon, 1e-6)
        // back on the route it leads onto it, without a jump, and then along it again
        for (i in 2..4) {
            val before = path.at(i * 1000L).at
            path.step(on(i * 20.0), road, i * 1000L, 1000)
            assertEquals(0.0, distanceM(before, path.at(i * 1000L).at), 0.1)
        }
        assertEquals(68.0, checkNotNull(path.at(4500).snap).alongM, 3.0)
        val jump = RidePath(on(0.0), road)
        jump.step(on(300.0), road, 1000, 1000)
        assertNull(jump.at(1550).snap)
        val other = RidePath(on(0.0), road)
        other.step(on(20.0), road.toList(), 1000, 1000)
        assertNull(other.at(1550).snap)
    }

    @Test
    fun `stays on the route when a position jumps back a little`() {
        val path = RidePath(on(100.0), road)
        path.step(on(99.5), road, 1000, 1000)
        path.step(on(120.0), road, 2000, 1000)
        assertEquals(110.0, checkNotNull(path.at(2550).snap).alongM, 1.0)
    }

    @Test
    fun `back along the line over its corners`() {
        val snap = checkNotNull(on(210.0).snap)
        val back = snap.back(road, 30.0)
        assertEquals(180.0, back.alongM, 1e-6)
        assertEquals(0, back.index)
        assertEquals(0.0, distanceM(pointAlong(road, cum, 180.0).point, back.point), 0.1)
        assertEquals(road.first(), snap.back(road, 500.0).point)
    }
}
