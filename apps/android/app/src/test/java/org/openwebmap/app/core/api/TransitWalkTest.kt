package org.openwebmap.app.core.api

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.testing.fixture
import java.time.Instant

/**
 * Ports apps/web/src/transit/walk.test.ts: RB 48 Köln Hbf 17:52 – Köln Messe/Deutz 17:54, a change of
 * platform of 2 minutes, ICE 17:58 – Düsseldorf 18:24, 113 m on foot. If the RB is missed: an ICE
 * from Köln Hbf, 18:11 – 18:32.
 */
class TransitWalkTest {
    private val plan = lenientJson.decodeFromString<MotisPlanResponse>(fixture("transit/plan-koeln-duesseldorf.json")).itineraries
    private val found = parseItinerary(plan[0])
    private val way = parseItinerary(plan[1]).let { it.copy(legs = it.legs.drop(1)) }

    private fun at(time: String) = Instant.parse("2026-11-20T${time}Z").toEpochMilli()

    /** The trip with one leg changed. */
    private fun trip(leg: Int, change: (TransitLeg) -> TransitLeg) =
        found.copy(legs = found.legs.mapIndexed { i, it -> if (i == leg) change(it) else it })

    private fun walk(shape: List<LngLat>, distanceM: Double) = found.legs[0].copy(shape = shape, distanceM = distanceM)

    @Test
    fun `minutes to spare at the ride after a walk`() {
        val ride = rideToCatch(found, 0, at("17:48:30"))
        assertEquals("RB 48", ride?.leg?.line)
        assertEquals(3, ride?.spareMin)
        assertNull(ride?.why)
        assertEquals(0, rideToCatch(found, 0, at("17:51:20"))?.spareMin)
        // the change of platform leads to the ICE
        assertEquals(2, rideToCatch(found, 2, at("17:56:00"))?.spareMin)
        // the last walk leads to no ride
        assertNull(rideToCatch(found, 4, at("18:26:00")))
    }

    @Test
    fun `too late - by how much, and the way on that can still be taken`() {
        fun missed(way: TransitItinerary) = trip(1) { it.copy(ifMissed = IfMissed(risky = false, trip = way)) }
        val ride = rideToCatch(missed(way), 0, at("17:53:30"))
        assertEquals(FailureKind.MISSED, ride?.why)
        assertEquals(-2, ride?.spareMin)
        assertEquals(at("18:11:00"), ride?.wayOn?.legs?.first()?.start)
        // that one has left too
        assertNull(rideToCatch(missed(way), 0, at("18:12:00"))?.wayOn)
        // or it goes from a stop further away: how long the way there takes isn't known
        val first = way.legs.first()
        val far = way.copy(legs = listOf(first.copy(from = first.from.copy(lngLat = LngLat(6.975831, 50.940661)))) + way.legs.drop(1))
        assertNull(rideToCatch(missed(far), 0, at("17:53:30"))?.wayOn)
    }

    @Test
    fun `a ride that is cancelled or leaves out the stop can't be caught, however early one is`() {
        val early = at("17:40:00")
        assertEquals(FailureKind.CANCELLED, rideToCatch(trip(1) { it.copy(cancelled = true) }, 0, early)?.why)
        assertEquals(FailureKind.SKIPPED, rideToCatch(trip(1) { it.copy(from = it.from.copy(cancelled = true)) }, 0, early)?.why)
    }

    @Test
    fun `a change of platform has no way to describe, a walk has`() {
        assertEquals(listOf(true, false, false, false, true), found.legs.map { it.hasWay })
    }

    /** About 100 m east, then the straight bit to a platform, 71 m north. */
    private val line = listOf(LngLat(7.0, 50.0), LngLat(7.0007, 50.0), LngLat(7.0014, 50.0), LngLat(7.0014, 50.00064))

    @Test
    fun `the straight bit to a platform isn't part of the way`() {
        val there = mappedWay(walk(line, 100.0))
        assertEquals(line.take(3), there.line)
        assertEquals(71.0, there.restM, 0.5)
        // from a platform to the street
        assertEquals(line.take(3).reversed(), mappedWay(walk(line.reversed(), 100.0)).line)
        // a walk that is on the map all the way
        assertEquals(MappedWay(line, 0.0), mappedWay(walk(line, 171.0)))
    }

    @Test
    fun `only the way that was planned counts, not one beside it or half of it`() {
        val leg = walk(line, 100.0)
        val way = line.take(3)
        assertTrue(isPlanned(leg, way, 104.0))
        assertFalse(isPlanned(leg, line.take(2), 50.0))
        // round the block
        assertFalse(isPlanned(leg, way.take(2) + LngLat(7.0007, 49.9997) + LngLat(7.0014, 49.9997), 110.0))
    }
}
