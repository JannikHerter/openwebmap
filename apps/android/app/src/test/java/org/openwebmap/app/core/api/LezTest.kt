package org.openwebmap.app.core.api

import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Vehicle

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
            {"type":"Feature","geometry":{"type":"Point","coordinates":[1,2]},"properties":{"name":"not a zone"}}]}"""
        val zones = parseLez(text)
        assertEquals(listOf("Umweltzone Köln", "ZE Amsterdam"), zones.map { it.name })
        assertEquals(null, zones[0].url)
        assertEquals("https://example.nl", zones[1].url)
        assertEquals("green", zones[0].sticker)
        assertEquals(1, zones[0].polygons.size)
        assertEquals(emptyList<LezZone>(), parseLez("not json"))
    }
}
