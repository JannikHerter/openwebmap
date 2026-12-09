package org.openwebmap.app.location

import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Fix
import kotlin.math.cos

/** The position dot holds still while the device stands, and follows it when it moves. */
class SteadyPositionTest {
    private val here = LngLat(13.4050, 52.5200)

    /** A position `north` metres north and `east` metres east of `here`. */
    private fun at(north: Double, east: Double = 0.0) =
        LngLat(here.lon + east / (111_320 * cos(Math.toRadians(here.lat))), here.lat + north / 111_320)

    @Test
    fun `standing, fixes inside their accuracy leave the dot where it is`() {
        val steady = SteadyPosition()
        assertEquals(here, steady.add(Fix(here, speedMps = 0.0, accuracyM = 8.0)).lngLat)
        for ((n, e) in listOf(3.0 to -2.0, -5.0 to 4.0, 1.0 to 6.0)) {
            val fix = steady.add(Fix(at(n, e), speedMps = 0.2, accuracyM = 8.0, elapsedMs = 5_000))
            assertEquals(here, fix.lngLat)
            // the rest is the new fix's
            assertEquals(5_000L, fix.elapsedMs)
        }
    }

    @Test
    fun `a fix whose accuracy doesn't take in the dot moves it`() {
        val steady = SteadyPosition()
        steady.add(Fix(here, accuracyM = 30.0))
        // the GPS comes in: much more precise, and the dot is outside its circle
        val precise = Fix(at(12.0), accuracyM = 5.0)
        assertEquals(precise.lngLat, steady.add(precise).lngLat)
    }

    @Test
    fun `moving, every fix is shown where it is`() {
        val steady = SteadyPosition()
        steady.add(Fix(here, speedMps = 1.4, accuracyM = 10.0))
        val next = Fix(at(1.4), speedMps = 1.4, accuracyM = 10.0)
        assertEquals(next.lngLat, steady.add(next).lngLat)
    }

    @Test
    fun `a walk without speeds still moves the dot, a circle at a time`() {
        val steady = SteadyPosition()
        val shown = (0..20).map { steady.add(Fix(at(it * 1.5), accuracyM = 6.0)).lngLat }
        // held for a few fixes, then on again: never far behind
        assertEquals(here, shown[3])
        assertEquals(here, shown[4])
        assertEquals(at(5 * 1.5), shown[5])
        for ((i, p) in shown.withIndex()) {
            val behind = distanceM(p, at(i * 1.5))
            assertTrue("fix $i: $behind m behind", behind <= 6.0 + 1e-6)
        }
    }

    @Test
    fun `a coarse fix holds the dot no further than 50 m`() {
        val steady = SteadyPosition()
        steady.add(Fix(here, accuracyM = 500.0))
        val far = Fix(at(80.0), accuracyM = 500.0)
        assertEquals(far.lngLat, steady.add(far).lngLat)
    }

    @Test
    fun `the flow hands on the fixes as the dot shows them`() = runBlocking {
        val fixes = flowOf(Fix(here, accuracyM = 8.0), Fix(at(3.0), accuracyM = 8.0), Fix(at(20.0), accuracyM = 8.0))
        assertEquals(listOf(here, here, at(20.0)), fixes.steadied().toList().map { it.lngLat })
    }
}
