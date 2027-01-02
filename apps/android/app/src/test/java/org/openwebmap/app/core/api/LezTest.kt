package org.openwebmap.app.core.api

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok
import java.time.LocalDate

/** Port of the web app's lez/lez.test.ts, plus reading the server's file. */
class LezTest {
    private fun zone(name: String, x0: Double, sticker: String? = null, kind: String = "environmental", vehicles: String = "all", validFrom: String? = null) =
        LezZone(
            name, kind, vehicles, sticker, validFrom,
            polygons = listOf(listOf(listOf(LngLat(x0, 0.0), LngLat(x0 + 1, 0.0), LngLat(x0 + 1, 1.0), LngLat(x0, 1.0), LngLat(x0, 0.0)))),
        )

    private val route = (0..40).map { LngLat(it * 0.1, 0.5) }
    private val zones = listOf(
        zone("B", 2.2, sticker = "green"),
        zone("A", 0.2),
        zone("ZE", 3.2, kind = "zero_emission", vehicles = "goods"),
        zone("Later", 1.2, validFrom = "2030-01-01"),
        zone("Off route", 10.0),
    )

    private fun m(begin: Int, end: Int, highway: Boolean = false) = Maneuver(1, "", lengthM = 0.0, timeS = 0.0, beginShapeIndex = begin, endShapeIndex = end, highway = highway)

    @Test
    fun `doesn't count motorway stretches through a German Umweltzone`() {
        // points 20–36 (x 2.0–3.6) are motorway: zone B (x 2.2–3.2) only on the motorway
        val maneuvers = listOf(m(0, 20), m(20, 36, highway = true), m(36, 40))
        assertEquals(listOf("A"), zonesOnRoute(route, zones, Vehicle.CAR, "2026-11-20", maneuvers).map { it.name })
    }

    @Test
    fun `lists active zones on the route in route order for cars`() {
        assertEquals(listOf("A", "B"), zonesOnRoute(route, zones, Vehicle.CAR, "2026-11-20").map { it.name })
    }

    @Test
    fun `adds goods-vehicle zones for trucks and skips German sticker zones for motorcycles`() {
        assertEquals(listOf("A", "B", "ZE"), zonesOnRoute(route, zones, Vehicle.TRUCK, "2026-11-20").map { it.name })
        assertEquals(listOf("A"), zonesOnRoute(route, zones, Vehicle.MOTORCYCLE, "2026-11-20").map { it.name })
    }

    @Test
    fun `reads the zones of the server's file, links only over https`() {
        val text = """{"type":"FeatureCollection","features":[
            {"type":"Feature","geometry":{"type":"MultiPolygon","coordinates":[[[[6.9,50.9],[7.0,50.9],[7.0,51.0],[6.9,50.9]]]]},
             "properties":{"name":"Umweltzone Köln","kind":"environmental","vehicles":"all","sticker":"green","url":"http://example.org","source":"osm"}},
            {"type":"Feature","geometry":{"type":"Polygon","coordinates":[[[4.8,52.3],[4.9,52.3],[4.9,52.4],[4.8,52.3]]]},
             "properties":{"name":"ZE Amsterdam","kind":"zero_emission","vehicles":"goods","validFrom":"2025-01-01","url":"https://example.nl","source":"ndw"}},
            {"type":"Feature","geometry":{"type":"Polygon","coordinates":[[[3.7,51.0],[3.8,51.0],[3.8,51.1],[3.7,51.0]]]},
             "properties":{"name":"Lage-emissiezone Gent","kind":"environmental","vehicles":"all","car":{"diesel":5,"petrol":2,"edited":"2024-01-22"},"source":"osm"}},
            {"type":"Feature","geometry":{"type":"Point","coordinates":[1,2]},"properties":{"name":"not a zone"}}]}"""
        val zones = requireNotNull(parseLez(text))
        assertEquals(listOf("Umweltzone Köln", "ZE Amsterdam", "Lage-emissiezone Gent"), zones.map { it.name })
        assertEquals(null, zones[0].url)
        assertEquals("https://example.nl", zones[1].url)
        assertEquals("green", zones[0].sticker)
        assertEquals(listOf(null, null, LezCarRules(5, 2, LocalDate.of(2024, 1, 22))), zones.map { it.car })
        assertEquals(1, zones[0].polygons.size)
        assertEquals(null, parseLez("not json"))
    }

    private val http = FakeHttp()
    private var server = "https://a.example"
    private val lez = LezZones(http) { server }
    private val noZones = ok("""{"type":"FeatureCollection","features":[]}""")
    private fun onRoute(name: String) = ok("""{"type":"FeatureCollection","features":[
        {"type":"Feature","properties":{"name":"$name"},"geometry":{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,1],[0,0]]]}}]}""")

    private suspend fun warnings() = zonesOnRoute(route, lez.all(), Vehicle.CAR, "2026-11-20").map { it.name }

    @Test
    fun `a failed or unreadable reply doesn't hide zones on later routes`() = runTest {
        val replies = listOf(HttpResponse(503, ""), ok("<html>Unavailable</html>"), ok("{}"), onRoute("Centre"))
        var requests = 0
        http.on("/tiles/lez.geojson") { replies[requests++] }
        repeat(3) { assertEquals(emptyList<String>(), warnings()) }
        assertEquals(listOf("Centre"), warnings())
        assertEquals(listOf("Centre"), warnings())
        assertEquals(4, requests)
    }

    @Test
    fun `the same car route uses the new gateway's zones after an origin or path change`() = runTest {
        http.on("/tiles/lez.geojson") {
            when (it.server ?: server) {
                "https://a.example" -> onRoute("Centre")
                "https://b.example" -> noZones
                "https://b.example/maps" -> onRoute("North")
                else -> error("unexpected gateway")
            }
        }
        assertEquals(listOf("Centre"), warnings())
        assertEquals(listOf("Centre"), warnings())
        server = "https://b.example"
        assertEquals(emptyList<String>(), warnings())
        assertEquals(emptyList<String>(), warnings())
        server = "https://b.example/maps"
        assertEquals(listOf("North"), warnings())
        assertEquals(listOf("https://a.example", "https://b.example", "https://b.example/maps"), http.requests.map { it.server })
    }

    @Test
    fun `a late reply from the previous gateway cannot supply a warning or fill the new cache`() = runTest {
        val reply = CompletableDeferred<HttpResponse>()
        http.on("/tiles/lez.geojson") { if ((it.server ?: server) == "https://a.example") reply.await() else onRoute("North") }
        val old = async(start = CoroutineStart.UNDISPATCHED) { warnings() }
        server = "https://b.example"
        val current = async(start = CoroutineStart.UNDISPATCHED) { warnings() }
        reply.complete(onRoute("Centre"))

        assertEquals(emptyList<String>(), old.await())
        assertEquals(listOf("North"), current.await())
        assertEquals(listOf("North"), warnings())
        assertEquals(2, http.requests.size)
    }
}
