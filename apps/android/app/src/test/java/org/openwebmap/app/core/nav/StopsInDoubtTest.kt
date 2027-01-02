// Port of apps/web/src/nav/stopsInDoubt.test.ts
package org.openwebmap.app.core.nav

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.pointAlong

class StopsInDoubtTest {
    /** Metres east and north of a place in Cologne. */
    private fun at(east: Int, north: Int = 0) = LngLat(6.95 + east / 70_120.0, 50.943 + north / 111_195.0)

    /** A route with stops at these distances along it. */
    private class Trip(val shape: List<LngLat>, vararg val stops: Double) {
        val cum = cumulative(shape)
    }

    /** The count when the car is next seen `to` metres along, the route having these stops behind it. */
    private fun seen(trip: Trip, from: Double?, to: Double, before: StopCount = StopCount(), close: Int = before.n): StopCount {
        val found = maxOf(before.n, trip.stops.count { it <= to + 40 })
        val spot = pointAlong(trip.shape, trip.cum, to)
        return countStops(before, found, close, trip.shape, trip.cum, trip.stops.toList(), from, Snap(spot.index, spot.point, 0.0, to))
    }

    private val outAndBack = Trip(listOf(at(0), at(10_000), at(0)), 10_000.0)

    @Test
    fun `seen again on the way back, the car may have turned round before the stop`() {
        assertEquals(StopCount(0, 1), seen(outAndBack, 4000.0, 13_000.0))
        // also far beyond its last spot, where the two ways share the road
        assertEquals(StopCount(0, 1), seen(outAndBack, 40.0, 10_900.0))
    }

    @Test
    fun `a loop back on another street leaves the same doubt`() {
        val loop = Trip(listOf(at(0), at(5000), at(5000, 1000), at(0, 1000)), 5500.0)
        assertEquals(StopCount(0, 1), seen(loop, 2000.0, 9000.0))
    }

    @Test
    fun `no doubt when the route leads on past the stop, straight or round a bend`() {
        assertEquals(StopCount(1), seen(Trip(listOf(at(0), at(20_000)), 10_000.0), 4000.0, 13_000.0))
        assertEquals(StopCount(1), seen(Trip(listOf(at(0), at(10_000), at(10_000, 10_000)), 10_000.0), 4000.0, 16_000.0))
    }

    @Test
    fun `no doubt close to the stop, nor for a trip opened on the way back`() {
        assertEquals(StopCount(1), seen(outAndBack, 4000.0, 10_060.0))
        assertEquals(StopCount(1), seen(outAndBack, 9950.0, 13_000.0))
        assertEquals(StopCount(1), seen(outAndBack, null, 13_000.0))
        // at the stop itself, in a car park nearer to another part of the route
        assertEquals(StopCount(1), seen(outAndBack, 4000.0, 13_000.0, close = 1))
    }

    @Test
    fun `several stops missed in one gap are asked about one by one`() {
        // (the first is 50 m from the last spot)
        assertEquals(StopCount(1, 2), seen(Trip(outAndBack.shape, 4050.0, 8000.0, 10_000.0), 4000.0, 15_000.0))
        // the car drove on past the first one, but not for sure to the second
        assertEquals(StopCount(1, 1), seen(Trip(listOf(at(0), at(12_000), at(0)), 3000.0, 12_000.0), 40.0, 15_000.0))
    }

    @Test
    fun `a stop the car is really at counts, also with a later one in doubt`() {
        val trip = Trip(listOf(at(0), at(12_000), at(0)), 9000.0, 12_000.0)
        assertEquals(StopCount(1, 1), seen(trip, 40.0, 15_000.0, close = 1))
    }

    @Test
    fun `the doubt stays until the car is at the stop, or at a later one`() {
        val trip = Trip(outAndBack.shape, 10_000.0, 17_000.0)
        val held = StopCount(0, 1)
        assertEquals(held, seen(trip, 13_000.0, 13_020.0, held))
        assertEquals(StopCount(1), seen(trip, 13_000.0, 13_020.0, held, close = 1))
        assertEquals(StopCount(2), seen(trip, 16_940.0, 16_980.0, held))
    }

    @Test
    fun `only a gap of a minute, and only near where it ended, counts`() {
        val from = signalAt(null, at(0), 0)
        assertNull(signalAt(from, at(500), 59_000).gap)
        val back = signalAt(from, at(500), 300_000)
        assertEquals(Gap(at(0), at(500), 300_000), back.gap)
        val on = signalAt(back, at(900), 301_000)
        assertEquals(back.gap, on.gap)
        assertNull(signalAt(on, at(1100), 302_000).gap)
    }

    @Test
    fun `the stops the car had the time to be at, in their order`() {
        fun gap(ms: Long) = Gap(at(0), at(1000), ms)
        val stops = listOf(at(5000), at(8000))
        assertEquals(0, visitable(gap(100_000), stops))
        assertEquals(1, visitable(gap(200_000), stops))
        assertEquals(2, visitable(gap(310_000), stops))
    }
}
