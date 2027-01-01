package org.openwebmap.app.core.nav

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TravelMode
import kotlin.math.roundToInt

/** Port of the web app's nav/oldRoute.test.ts. */
class OldRouteTest {
    /** Metres east along the equator, and north of it. */
    private fun at(east: Double, north: Double = 0.0) = LngLat(east / 111_195, north / 111_195)

    private fun maneuver(from: Int, to: Int, type: Int = 10, stop: Int? = null) = Maneuver(
        type = type, instruction = stop?.let { "Stop $it" } ?: "at vertex $from", stop = stop, lengthM = (to - from) * 1000.0, timeS = (to - from) * 100.0,
        beginShapeIndex = from, endShapeIndex = to,
    )

    /** East for 5 km, a vertex per kilometre, with stops at 2 and 4 km. */
    private val old = Route(
        id = "old", mode = TravelMode.CAR,
        shape = (0..5).map { at(it * 1000.0) },
        maneuvers = listOf(
            maneuver(0, 1, type = 1), maneuver(1, 2), maneuver(2, 2, type = 4, stop = 1),
            maneuver(2, 4, type = 1), maneuver(4, 4, type = 4, stop = 2), maneuver(4, 5, type = 1), maneuver(5, 5, type = 4),
        ),
        lengthM = 5000.0, timeS = 500.0, legTimesS = listOf(200.0, 200.0, 100.0), mph = listOf(0..0, 2..3),
    )

    @Test
    fun `the rest of a route begins where the car is`() {
        val rest = restOfRoute(old, 1500.0, 0, 700.0)!!
        assertEquals(5, rest.shape.size)
        assertEquals(at(1500.0).lon, rest.shape.first().lon, 1e-6)
        assertEquals(3500.0, rest.lengthM, 0.1)
        assertEquals(700.0, rest.timeS, 0.0)
        // half of the piece the car is on, all times twice as long as planned
        assertEquals(
            listOf(
                listOf(0, 1, null, 500, 100), listOf(1, 1, 1, 0, 0), listOf(1, 3, null, 2000, 400), listOf(3, 3, 2, 0, 0),
                listOf(3, 4, null, 1000, 200), listOf(4, 4, null, 0, 0),
            ),
            rest.maneuvers.map { listOf(it.beginShapeIndex, it.endShapeIndex, it.stop, it.lengthM.roundToInt(), it.timeS.roundToInt()) },
        )
        assertEquals(listOf(100, 400, 200), rest.legTimesS.map { it!!.roundToInt() })
        assertEquals(listOf(1..2), rest.mph)
    }

    @Test
    fun `a stop that is behind is gone from the rest, and the others are counted anew`() {
        val rest = restOfRoute(old, 2500.0, 1, 250.0)!!
        assertEquals(listOf(null, 1, null, null), rest.maneuvers.map { it.stop })
        assertEquals("Stop 1", rest.maneuvers[1].instruction)
        assertEquals(listOf(150, 100), rest.legTimesS.map { it!!.roundToInt() })
        // told as reached a little before it
        assertEquals(listOf(1), restOfRoute(old, 1980.0, 1, 302.0)!!.maneuvers.mapNotNull { it.stop })
        assertNull(restOfRoute(old, 5001.0, 1, 0.0))
    }

    @Test
    fun `the way back is there until the two routes part`() {
        // from 1500 m on, off the old road at 3000 m
        val faster = old.copy(id = "faster", shape = listOf(at(1500.0), at(2000.0), at(3000.0), at(3000.0, 800.0), at(5000.0)))
        val before = OldRoute(old, emptyList(), reached = 0, alongM = 1500.0, savingS = 120.0)
        fun back(alongM: Double, reached: Int = 0) = wayBack(before, faster, alongM, remainingS = 300.0, reached, speedMps = 20.0)
        // as much slower as the switch had saved
        assertEquals(420.0, back(100.0)!!.timeS, 0.0)
        // the turn-off is 10 s away
        assertNotNull(back(1290.0, reached = 1))
        assertNull(back(1320.0, reached = 1))
        // the car is on a ramp beside the old road
        val ramp = faster.copy(shape = faster.shape.map { LngLat(it.lon, it.lat + 8.0 / 111_195) })
        assertNull(wayBack(before, ramp, 100.0, remainingS = 300.0, reached = 0, speedMps = 20.0))
    }
}
