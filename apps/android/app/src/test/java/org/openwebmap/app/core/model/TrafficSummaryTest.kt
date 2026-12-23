package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.api.SourceStatus
import org.openwebmap.app.core.api.SourcesResponse

/** The traffic line under a car route (web: DirectionsPanel.tsx `TrafficSummary`). */
class TrafficSummaryTest {
    private fun route(timeS: Double, baseline: Double?, vararg countries: String) =
        Route(id = "r", mode = TravelMode.CAR, shape = emptyList(), countries = countries.toSet(), maneuvers = emptyList(), lengthM = 1000.0, timeS = timeS, baselineTimeS = baseline)

    @Test
    fun `only working feeds count, by country`() {
        val sources = SourcesResponse(
            listOf(
                SourceStatus(id = "autobahn", country = "DE", lastSuccessAt = "2026-12-04T08:00:00Z"),
                SourceStatus(id = "ndw", country = "NL", lastSuccessAt = "2026-12-04T08:00:00Z", lastError = "timeout"),
                SourceStatus(id = "be", country = "BE"),
            ),
        )
        assertEquals(setOf("de"), trafficCountries(sources))
    }

    @Test
    fun `a delay, no delay known, or part of the route not covered`() {
        val de = setOf("de")
        assertEquals(TrafficSummary.Delay(5), trafficSummary(route(1300.0, 1000.0, "de"), de))
        // rounded as the web app rounds: 1.5 min is 2
        assertEquals(TrafficSummary.Delay(2), trafficSummary(route(1090.0, 1000.0, "de"), de))
        assertEquals(TrafficSummary.NoDelay, trafficSummary(route(1010.0, 1000.0, "de"), de))
        assertEquals(TrafficSummary.PartlyUnknown, trafficSummary(route(1010.0, 1000.0, "de", "be"), de))
    }

    @Test
    fun `nothing without live traffic, and no 'no delays' before the feeds are known`() {
        assertNull(trafficSummary(route(1000.0, null, "de"), setOf("de")))
        assertNull(trafficSummary(route(1010.0, 1000.0, "de"), null))
        // nor when the router doesn't say where the route is
        assertNull(trafficSummary(route(1010.0, 1000.0), setOf("de")))
        // a delay is a delay, known feeds or not
        assertEquals(TrafficSummary.Delay(10), trafficSummary(route(1600.0, 1000.0, "de"), null))
    }
}
