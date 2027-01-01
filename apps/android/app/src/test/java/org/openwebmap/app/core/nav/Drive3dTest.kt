package org.openwebmap.app.core.nav

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode

class Drive3dTest {
    // The left-turn lane starts 90 m before the bend. The next street is only 20 m away.
    private val shape = listOf(
        LngLat(7.0, 51.0), LngLat(7.0, 51.001), LngLat(7.0, 51.0018),
        LngLat(6.9997, 51.0018), LngLat(6.9997, 51.003),
    )
    private val turn = Maneuver(15, "left", lengthM = 110.0, timeS = 9.0, beginShapeIndex = 1, endShapeIndex = 3)
    private val next = turn.copy(type = 10, beginShapeIndex = 3, endShapeIndex = 4)
    private val end = turn.copy(type = 4, beginShapeIndex = 4, endShapeIndex = 4)
    private val steps = listOf(turn.copy(type = 1, beginShapeIndex = 0), turn, next, end)
    private val route = Route("road", TravelMode.CAR, shape = shape, maneuvers = steps, lengthM = 355.0, timeS = 31.0)
    private val cum = cumulative(shape)
    private val guide = TurnGuide()

    private fun state(at: Double, index: Int): NavState {
        val p = pointAlong(shape, cum, at)
        val snap = Snap(p.index, p.point, 0.0, at)
        val progress = Progress(snap, steps[index], index, steps.getOrNull(index + 1), cum[steps[index].beginShapeIndex] - at, 355 - at, 10.0, 0.0)
        return NavState(route, emptyList(), RouteOptions(), progress = progress)
    }

    @Test
    fun `ease in and out through a turn, leave north up flat and preserve the wider view at speed`() {
        val near = state(65.0, 1)
        val far = near.copy(progress = near.progress!!.copy(distanceToNextM = 350.0))
        val close = near.driveCamera(true)
        assertEquals(DriveCamera(18.1, 58.0), close)
        assertEquals(DriveCamera(17.0, 0.0), near.driveCamera(false))
        assertEquals(DriveCamera(17.0, 50.0), far.driveCamera(true))
        assertEquals(close, far.copy(progress = far.progress!!.copy(sinceTurnM = 12.0)).driveCamera(true))
        val leaving = far.copy(progress = far.progress.copy(sinceTurnM = 65.0)).driveCamera(true)
        assertEquals(17.55, leaving.zoom, 0.001)
        val fast = near.copy(fix = org.openwebmap.app.core.model.Fix(shape.first(), speedMps = 28.0))
        assertEquals(16.6, fast.driveCamera(true).zoom, 0.001)
        assertEquals(17.0, near.copy(arrived = true).driveCamera(true).zoom, 0.001)
    }

    @Test
    fun `arrow follows the bend, ends before the next junction and persists through the lane`() {
        val ring = guide.arrow(state(55.0, 1))
        assertEquals(ring.first(), ring.last())
        val tip = ring[ring.size / 2 - 1]
        assertTrue(tip.lon > 6.9997 && tip.lon < 6.9999)
        assertEquals(51.0018, tip.lat, 1e-6)
        assertSame(ring, guide.arrow(state(70.0, 1)))
        assertSame(ring, guide.arrow(state(160.0, 2)))
        assertNotSame(ring, guide.arrow(state(219.0, 2)))
        assertTrue(guide.arrow(state(260.0, 3)).isEmpty())
    }

    @Test
    fun `do not keep a direction through a reroute, missed fix, arrival or change to walking`() {
        val before = state(55.0, 1)
        for (invalid in listOf(
            null, before.copy(status = RouteStatus.REROUTING), before.copy(gps = GpsProblem.WAITING),
            before.copy(arrived = true), before.copy(route = route.copy(mode = TravelMode.WALK)),
            before.copy(progress = before.progress!!.copy(snap = before.progress.snap.copy(distanceM = 100.0))),
        )) {
            assertTrue(guide.arrow(before).isNotEmpty())
            assertTrue(guide.arrow(invalid).isEmpty())
        }
        assertNotSame(guide.arrow(before), guide.arrow(before.copy(route = route.copy(shape = shape.toList()))))
    }

    @Test
    fun `no arrow over another step or a degenerate shape`() {
        assertNull(turnArrow(shape, turn, 1))
        assertNull(turnArrow(shape, turn, 15))
        assertNull(turnArrow(shape, turn.copy(beginShapeIndex = -1), null))
        assertNull(turnArrow(List(5) { shape.first() }, turn, 3))
    }

    @Test
    fun `work depends on the bend and not on the length of the trip`() {
        var reads = 0
        val long = object : AbstractList<LngLat>() {
            override val size = 1_000_000
            override fun get(index: Int): LngLat {
                reads++
                return LngLat(7.0, 51.0 + (index - 500000) * .00001)
            }
        }
        val points = checkNotNull(turnArrow(long, turn.copy(beginShapeIndex = 500000), null)).points
        assertTrue(points.size < 160)
        assertTrue(reads < 1200)
    }
}
