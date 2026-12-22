package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok

class FeedBoxesTest {
    private val http = FakeHttp()
    private val center = LngLat(6.406, 50.5178)
    private val area = boxAround(center, 25_330.0)
    private val charging = "/api/places/v1/charging"

    @Test
    fun `a 25 km search covers both edges once and reuses the result across the join`() = runTest {
        val boxes = listOf("6.04814,50.29026,6.40600,50.74534", "6.40600,50.29026,6.76386,50.74534")
        for ((path, field) in listOf("charging" to "locations", "parking" to "sites", "fuel" to "stations")) {
            http.on("/api/places/v1/$path") { r ->
                val box = r.param(if (path == "parking") "cachedBbox" else "bbox")
                val edge = when (box) {
                    boxes.first() -> """{"id":"west","lngLat":[6.06,50.5178]}"""
                    boxes.last() -> """{"id":"east","lngLat":[6.75,50.5178]}"""
                    else -> return@on HttpResponse(400, "bbox too large")
                }
                ok("""{"$field":[$edge,{"id":"middle","lngLat":[6.406,50.5178]}]}""")
            }
        }
        val api = ChargingApi(http)
        val parking = ParkingApi(http)
        val fuel = FuelApi(http)
        val ids = listOf("east", "middle", "west")
        assertEquals(ids, api.inBox(area).locations.map { it.id }.sorted())
        assertTrue(http.to(charging).all { it.param("near") == "6.40600,50.51780" })
        assertEquals(ids, parking.inBox(area).map { it.id }.sorted())
        assertEquals(ids, fuel.inBox(area)!!.stations.map { it.id }.sorted())
        val inner = boxAround(center, 250.0)
        assertEquals("middle", api.inBox(inner).locations.single().id)
        assertEquals("middle", parking.inBox(inner, cachedOnly = true).single().id)
        assertEquals("middle", fuel.inBox(inner)!!.stations.single().id)
        assertEquals(6, http.requests.size)
        // A card can still ask for a fresh count.
        http.on("/api/places/v1/parking") { r ->
            if (r.param("bbox") == null) return@on null
            ok("""{"sites":[{"id":"middle","lngLat":[6.406,50.5178],"free":12}]}""")
        }
        assertEquals(12, parking.inBox(inner).single().free)
    }

    @Test
    fun `a failed half does not hide the other or cache a gap`() = runTest {
        http.on(charging) { r ->
            if (r.param("bbox")!!.startsWith("6.04814,")) throw ApiException("offline")
            ok("""{"locations":[{"id":"east","lngLat":[6.75,50.5178]}]}""")
        }
        val api = ChargingApi(http)
        val partial = api.inBox(area)
        assertTrue(partial.partial)
        assertEquals("east", partial.locations.single().id)
        http.on(charging) { ok("""{"locations":[{"id":"west","lngLat":[6.06,50.5178]}]}""") }
        assertEquals("west", api.inBox(boxAround(LngLat(6.06, 50.5178), 250.0)).locations.single().id)
    }

    @Test
    fun `the area limit applies to the five decimals sent to the service`() = runTest {
        http.on(charging) { ok("""{"locations":[]}""") }
        // Just under 0.25 before rounding, over it on the wire.
        ChargingApi(http).inBox(BBox(6.000004, 50.000004, 6.500006, 50.500001))
        assertEquals(2, http.requests.size)
        for (r in http.requests) {
            val (w, s, e, n) = r.param("bbox")!!.split(",").map { it.toDouble() }
            assertTrue((e - w) * (n - s) <= 0.25)
        }
    }
}
