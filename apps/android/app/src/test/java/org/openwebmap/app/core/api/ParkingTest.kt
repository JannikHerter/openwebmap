package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok

/** A port of the web app's parking/parking.test.ts, plus the requests. */
class ParkingTest {
    private fun site(id: String, at: LngLat, free: Int? = null, name: String = id) =
        ParkingSite(id = id, name = name, lngLat = listOf(at.lon, at.lat), free = free, capacity = free?.let { 300 })

    @Test
    fun `matches an OSM car park to the nearest feed site, within reach`() {
        val sites = listOf(site("a", LngLat(6.57, 53.219)), site("b", LngLat(6.571, 53.2192)))
        fun at(p: LngLat) = assignSites(listOf(ParkSpot("x", null, p)), sites)["x"]
        assertEquals("b", at(LngLat(6.5711, 53.2192))?.id)
        assertNull(at(LngLat(6.6, 53.3)))
    }

    @Test
    fun `says full when the operator does, even if it counts spaces`() {
        assertEquals(FreeSpaces(0, 300), freeLabel(site("a", LngLat(0.0, 0.0), 12).copy(full = true)))
        assertNull(freeLabel(site("a", LngLat(0.0, 0.0))))
    }

    @Test
    fun `gives each car park its own count in a cluster`() {
        fun s(id: String, name: String, lon: Double, free: Int) = ParkingSite(id = id, name = name, lngLat = listOf(lon, 52.09), free = free)
        val sites = listOf(s("p2", "P2 Hoog Catharijne", 5.1101, 279), s("p3", "P3 Radboud", 5.1105, 285), s("p4", "P4 Stationsstraat", 5.1109, 212))
        val parks = listOf(ParkSpot("osm2", "Hoog Catharijne P2", LngLat(5.1104, 52.09)), ParkSpot("osm3", "Hoog Catharijne P3", LngLat(5.1108, 52.09)))
        val out = assignSites(parks, sites)
        assertEquals(279, out["osm2"]?.free)
        assertEquals(285, out["osm3"]?.free)
    }

    @Test
    fun `matches names with and without the P-number, and equal P-numbers`() {
        assertTrue(sameCarPark("Schwabentor", "Schwabentor (P16)"))
        assertTrue(sameCarPark("Bahnhofsgarage", "Bahnhofsgarage (P1)"))
        assertTrue(sameCarPark("Parkhaus P5", "Konzerthaus P 5"))
        assertFalse(sameCarPark("Parkhaus P5", "Parkhaus P6"))
        assertFalse(sameCarPark("Rotteckring", "Schwabentor"))
    }

    private val http = FakeHttp()
    private var now = 0L
    private val api = ParkingApi(http) { now }
    private val answer = """{"sites":[{"id":"rdw:1","name":"P1","lngLat":[6.95,50.94],"capacity":300,"free":12,"source":"rdw"},{"id":"rdw:2","name":"P2","lngLat":[6.99,50.94],"free":3,"source":"rdw"}]}"""

    @Test
    fun `asks for a box, reuses the answer for a box inside it for a minute`() = runTest {
        http.on("/api/places/v1/parking") { ok(answer) }
        val big = BBox(6.9, 50.9, 7.0, 51.0)
        assertEquals(2, api.inBox(big).size)
        assertEquals("6.90000,50.90000,7.00000,51.00000", http.to("/api/places/v1/parking").single().param("bbox"))
        // a card's small box inside the list's: from the answer, only what lies in it
        assertEquals(listOf("rdw:1"), api.inBox(BBox(6.94, 50.93, 6.96, 50.95)).map { it.id })
        assertEquals(1, http.to("/api/places/v1/parking").size)
        now += 61_000
        api.inBox(BBox(6.94, 50.93, 6.96, 50.95))
        assertEquals(2, http.to("/api/places/v1/parking").size)
    }

    @Test
    fun `a failing service is no car parks, not an error`() = runTest {
        http.on("/api/places/v1/parking") { throw ApiException("no connection") }
        assertEquals(emptyList<ParkingSite>(), api.inBox(BBox(6.9, 50.9, 7.0, 51.0)))
    }
}
