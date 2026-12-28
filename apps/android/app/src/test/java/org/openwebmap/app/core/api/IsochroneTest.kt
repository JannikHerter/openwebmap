package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.BikeType
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok

/** The reachable area's request and answer (web: reach/isochrone.ts). */
class IsochroneTest {
    private val dom = LngLat(6.9583, 50.9413)

    @Test
    fun `asks for one contour with the router's profile, live traffic for cars`() {
        val car = isochroneBody(dom, 15, TravelMode.CAR, RouteOptions())
        assertEquals("auto", car["costing"]!!.jsonPrimitive.content)
        assertEquals(15, car["contours"]!!.jsonArray[0].jsonObject["time"]!!.jsonPrimitive.content.toInt())
        assertEquals("true", car["polygons"]!!.jsonPrimitive.content)
        assertEquals(0, car["date_time"]!!.jsonObject["type"]!!.jsonPrimitive.content.toInt())
        val bike = isochroneBody(dom, 10, TravelMode.BIKE, RouteOptions(bikeType = BikeType.ROAD))
        assertEquals("bicycle", bike["costing"]!!.jsonPrimitive.content)
        assertEquals("Road", bike["costing_options"]!!.jsonObject["bicycle"]!!.jsonObject["bicycle_type"]!!.jsonPrimitive.content)
        assertFalse("date_time" in bike)
    }

    @Test
    fun `reads Valhalla's polygons and multipolygons`() {
        val area = parseIsochrone(fixture("route/isochrone-koeln-bike.json"))!!
        assertEquals(1, area.size)
        val outline = area[0][0]
        assertTrue(outline.size > 20)
        assertEquals(outline.first(), outline.last())
        val multi = """{"features":[{"geometry":{"type":"MultiPolygon","coordinates":[
            [[[0,0],[1,0],[1,1],[0,0]]],[[[2,2],[3,2],[3,3],[2,2]],[[2.1,2.1],[2.2,2.1],[2.2,2.2],[2.1,2.1]]]]}}]}"""
        val two = parseIsochrone(multi)!!
        assertEquals(2, two.size)
        assertEquals(2, two[1].size)
        assertNull(parseIsochrone("""{"features":[]}"""))
        assertNull(parseIsochrone("""{"error":"no"}"""))
    }

    @Test
    fun `the router posts it and says when there is none`() = runTest {
        val http = FakeHttp()
        val router = Router(http, { "en" }) { "" }
        http.on("/api/route/isochrone") { ok(fixture("route/isochrone-koeln-bike.json")) }
        assertEquals(1, router.isochrone(dom, 10, TravelMode.BIKE, RouteOptions()).size)
        val sent = Json.parseToJsonElement(http.to("/api/route/isochrone").single().body!!).jsonObject
        assertEquals(0.3, sent["denoise"]!!.jsonPrimitive.content.toDouble(), 0.0)
        http.on("/api/route/isochrone") { org.openwebmap.app.core.api.HttpResponse(400, """{"error":"Exceeded max time"}""") }
        val e = runCatching { router.isochrone(dom, 60, TravelMode.WALK, RouteOptions()) }.exceptionOrNull()
        assertTrue(e is RoutingException && e.message == "Exceeded max time")
        assertFalse(e!!.tooManyRequests)
    }

    @Test
    fun `routing and search say when the server has had enough of this connection`() = runTest {
        val http = FakeHttp()
        val router = Router(http, { "en" }) { "" }
        val geocoder = Geocoder(http) { "en" }
        for (path in listOf("/api/route/route", "/api/route/isochrone", "/api/route/trace_route", "/api/search/api", "/api/search/reverse")) {
            http.on(path) { HttpResponse(429, """{"error":"too many requests, try later"}""") }
        }
        val there = LngLat(6.9583, 50.9)
        val asked = listOf<suspend () -> Any?>(
            { router.routes(listOf(dom, there), TravelMode.CAR, RouteOptions()) },
            { router.isochrone(dom, 10, TravelMode.BIKE, RouteOptions()) },
            { geocoder.searchPlaces("Dom") },
            { geocoder.nearby(dom, listOf("amenity:cafe"), 1.0, 10) },
        )
        for ((i, ask) in asked.withIndex()) {
            assertTrue("$i", runCatching { ask() }.exceptionOrNull()!!.tooManyRequests)
        }
    }
}
