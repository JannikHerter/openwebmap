package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok
import java.time.Instant

/** Where public transport gets one in time (web: reach/reach.app.test.ts, lib/url.test.ts). */
class TransitAreaTest {
    private val dom = LngLat(6.9583, 50.9413)
    private val path = "/api/transit/v1/reach"
    private val nine = Instant.parse("2027-01-13T08:00:00Z").toEpochMilli()

    @Test
    fun `the time chosen stays for another way to travel, as near as it is offered`() {
        assertEquals(listOf(30, 45, 60, 90) to 30, reachChoice(true, 15))
        assertEquals(45, reachChoice(true, 45).second)
        assertEquals(60, reachChoice(false, 45).second)
        assertEquals(60, reachChoice(false, 90).second)
        assertEquals(listOf(30, 60, 90), reachSteps(90))
        assertEquals(listOf(10, 20, 30), reachSteps(30))
    }

    @Test
    fun `leaving now is in steps of five minutes, a time chosen is that time`() {
        assertEquals(nine, leavingFrom(null, nine - 1))
        assertEquals(nine, leavingFrom(null, nine))
        assertEquals(nine + 1, leavingFrom(nine + 1, 0))
    }

    @Test
    fun `asks for three steps and reads each area with its label`() = runTest {
        val http = FakeHttp()
        http.on(path) {
            ok(
                """{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"contour":60,"label":[7,51.3]},"geometry":{"type":"MultiPolygon",
                "coordinates":[[[[6.7,50.7],[7.3,50.7],[7,51.3],[6.7,50.7]]],[[[8,50],[8.1,50],[8,50.1],[8,50]]]]}}],"credits":{"timetables":[{"name":"SNCF","licence":"ODbL"}]}}""",
            )
        }
        val api = TransitApi(http) { "en" }
        val area = api.area(dom, 60, nine, regionalOnly = true)
        val asked = http.to(path).single().query.toMap()
        assertEquals(mapOf("lat" to "50.941300", "lon" to "6.958300", "time" to "$nine", "contours" to "20,40,60"), asked - "transitModes")
        assertTrue("REGIONAL_RAIL" in asked.getValue("transitModes") && "HIGHSPEED" !in asked.getValue("transitModes"))
        val step = area.steps.single()
        assertEquals(60 to LngLat(7.0, 51.3), step.minutes to step.label)
        assertEquals(listOf(4, 4), step.polygons.map { it.single().size })
        assertNull(area.none)
        assertEquals("SNCF", api.credits.value.timetables.single().name)
    }

    @Test
    fun `areas and plans use the same modes, even with a regional ticket`() = runTest {
        val http = FakeHttp()
        http.on(path) { ok("""{"features":[]}""") }
        val api = TransitApi(http) { "en" }
        val filters = TransitFilters(excludedModes = setOf(VehicleKind.BUS, VehicleKind.SUBWAY))
        for (regional in listOf(false, true)) {
            api.area(dom, 60, nine, regional, filters)
            val modes = http.to(path).last().query.toMap().getValue("transitModes")
            val trip = TransitQuery(dom, LngLat(7.1, 50.7), regionalOnly = regional, filters = filters)
            assertEquals(planQuery(trip, "en").toMap()["transitModes"], modes)
            assertTrue("TRAM" in modes && "REGIONAL_RAIL" in modes)
            assertEquals(!regional, "HIGHSPEED_RAIL" in modes)
            assertTrue(modes.split(",").none { vehicleKind(it) in filters.excludedModes })
        }
        api.area(dom, 60, nine, true, TransitFilters(excludedModes = setOf(VehicleKind.TRAIN)))
        val withoutTrains = http.to(path).last().query.toMap().getValue("transitModes")
        assertTrue("SUBWAY" in withoutTrains && "SUBURBAN" !in withoutTrains && "METRO" !in withoutTrains)
    }

    @Test
    fun `when only planes are allowed but the ticket is regional, make no requests`() = runTest {
        val http = FakeHttp()
        val api = TransitApi(http) { "en" }
        val filters = TransitFilters(excludedModes = VehicleKind.entries.toSet() - VehicleKind.PLANE)
        assertEquals(NoTransitArea.NO_MODES, api.area(dom, 60, nine, true, filters).none)
        assertTrue(api.plan(TransitQuery(dom, LngLat(7.1, 50.7), regionalOnly = true, filters = filters)).itineraries.isEmpty())
        assertTrue(http.requests.isEmpty())
    }

    @Test
    fun `says why there is none, and tells a busy server from one that cannot do this`() = runTest {
        val http = FakeHttp()
        val api = TransitApi(http) { "en" }
        suspend fun answer(res: HttpResponse): TransitArea {
            http.on(path) { res }
            return api.area(dom, 60, nine, regionalOnly = false)
        }
        assertEquals(NoTransitArea.NO_STOPS, answer(ok("""{"features":[],"none":"no-stops"}""")).none)
        val outside = answer(ok("""{"features":[],"none":"outside-timetable","timetable":{"from":1,"until":2}}"""))
        assertEquals(NoTransitArea.OUTSIDE_TIMETABLE to 1L..2L, outside.none to outside.timetable)
        val busy = runCatching { answer(HttpResponse(503, """{"error":"busy"}""")) }.exceptionOrNull() as TransitException
        assertTrue(busy.busy && !busy.noRoute)
        val old = runCatching { answer(HttpResponse(404, "")) }.exceptionOrNull() as TransitException
        assertTrue(old.noRoute && !old.busy)
        val share = runCatching { answer(HttpResponse(429, "")) }.exceptionOrNull()!!
        assertTrue(share.tooManyRequests)
    }
}
