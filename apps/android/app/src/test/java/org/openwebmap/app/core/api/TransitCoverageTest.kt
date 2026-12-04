package org.openwebmap.app.core.api

import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat

/** Port of apps/web/src/transit/coverage.test.ts. */
class TransitCoverageTest {
    @Test
    fun `knows Belgian cities and not the neighbours`() {
        val belgian = listOf(LngLat(4.3517, 50.8503), LngLat(4.4025, 51.2194), LngLat(5.5797, 50.6326), LngLat(2.9186, 51.2154), LngLat(5.8167, 49.6833))
        for (p in belgian) assertEquals("$p", true, outsideTransitCoverage(listOf(p)))
        // Aachen, Maastricht, Luxembourg, Lille, Breda
        val others = listOf(LngLat(6.0839, 50.7753), LngLat(5.6913, 50.8514), LngLat(6.1296, 49.6116), LngLat(3.0573, 50.6292), LngLat(4.7762, 51.5719))
        for (p in others) assertEquals("$p", false, outsideTransitCoverage(listOf(p)))
        // a trip from Aachen to Brussels starts outside, ends inside
        assertEquals(true, outsideTransitCoverage(listOf(others[0], belgian[0])))
    }
}
