package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.openwebmap.app.core.api.SourceStatus
import org.openwebmap.app.core.api.SourcesResponse
import org.openwebmap.app.core.geo.LngLat

/** The traffic line under a car route (web: DirectionsPanel.tsx `TrafficSummary`). */
class TrafficSummaryTest {
    private val koeln = LngLat(6.96, 50.94)
    private val aachen = LngLat(6.08, 50.78)
    private val liege = LngLat(5.58, 50.63)

    private fun route(timeS: Double, baseline: Double?, vararg shape: LngLat) =
        Route(id = "r", mode = TravelMode.CAR, shape = shape.toList(), maneuvers = emptyList(), lengthM = 1000.0, timeS = timeS, baselineTimeS = baseline)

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
        assertEquals(TrafficSummary.Delay(5), trafficSummary(route(1300.0, 1000.0, koeln, aachen), de))
        // rounded as the web app rounds: 1.5 min is 2
        assertEquals(TrafficSummary.Delay(2), trafficSummary(route(1090.0, 1000.0, koeln), de))
        assertEquals(TrafficSummary.NoDelay, trafficSummary(route(1010.0, 1000.0, koeln, aachen), de))
        assertEquals(TrafficSummary.PartlyUnknown, trafficSummary(route(1010.0, 1000.0, koeln, aachen, liege), de))
    }

    @Test
    fun `coverage checks the same vertices as filtering every point by index`() {
        val route = route(1000.0, 1000.0)
        for (size in listOf(0, 1, 39, 40, 79, 80, 81, 120, 10_001)) {
            val step = maxOf(1, size / 40)
            for (abroad in setOf(0, 1, step, size - 2, size - 1)) {
                val shape = List(size) { if (it == abroad) liege else koeln }
                val uncovered = shape.withIndex().any { (i, p) -> i % step == 0 && p == liege }
                val expected = if (uncovered) TrafficSummary.PartlyUnknown else TrafficSummary.NoDelay
                assertEquals("size=$size, abroad=$abroad", expected, trafficSummary(route.copy(shape = shape), setOf("de")))
            }
        }
    }

    @Test
    fun `nothing without live traffic, and no 'no delays' before the feeds are known`() {
        assertNull(trafficSummary(route(1000.0, null, koeln), setOf("de")))
        assertNull(trafficSummary(route(1010.0, 1000.0, koeln), null))
        // a delay is a delay, known feeds or not
        assertEquals(TrafficSummary.Delay(10), trafficSummary(route(1600.0, 1000.0, koeln), null))
    }
}
