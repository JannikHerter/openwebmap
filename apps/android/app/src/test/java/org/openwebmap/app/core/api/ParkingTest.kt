package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.REGION_ZONE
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
    fun `a height in OpenStreetMap counts in metres or feet, words and mistakes don't`() {
        val heights = mapOf("2.1" to 2.1, "2" to 2.0, "2,05 m" to 2.05, "1.9m" to 1.9, "6'6\"" to 1.98, "7'" to 2.13)
        for ((value, metres) in heights) assertEquals(value, metres, osmHeight(value) ?: 0.0, 1e-9)
        for (value in listOf("default", "below_default", "none", "1.9;2.6", "210", "0", "", null)) assertNull(value, osmHeight(value))
    }

    @Test
    fun `the lower height counts, with its source`() {
        val rdw = site("a", LngLat(5.0, 52.0)).copy(name = "Garage Forum (Groningen)", maxHeightM = 2.0)
        assertEquals(MaxHeight(2.0, "RDW"), maxHeight("Forum", "2.1", rdw))
        assertEquals(MaxHeight(1.9, "OpenStreetMap"), maxHeight("Forum", "1.9", rdw))
        assertEquals(MaxHeight(2.0, "Stadt X"), maxHeight("Forum", "none", rdw.copy(publisher = "Stadt X")))
        assertEquals(MaxHeight(2.1, "OpenStreetMap"), maxHeight(null, "2.1", null))
        // the garage next door
        assertNull(maxHeight("Provincie", null, rdw))
        assertEquals(MaxHeight(2.1, "OpenStreetMap"), maxHeight("Provincie", "2.1", rdw))
    }

    @Test
    fun `a height needs a word that few car parks have, or the same P-number`() {
        for ((a, b, same) in listOf(
            Triple("Parkeergarage Rokin", "GAR061RKN Rokingarage", true),
            Triple("Tiefgarage Schlossstraße", "Schloßstraße", true),
            Triple("Bülow Carré", "Bülow Carre", true),
            Triple("Hoog Catharijne P6", "Garage P6 Rijnkade (Utrecht)", true),
            Triple("Hoog Catharijne P1", "Garage Hoog Catharijne P2 (Utrecht)", false),
            Triple("Q-Park Enschede", "Parkeergarage Mooienhof", false),
            Triple("K&R Station Breda", "P+R Station (Breda)", false),
            Triple("City Parkhaus", "City-Garage", false),
            Triple(null, "Garage Forum", false),
        )) assertEquals(a, same, sharesName(a, b))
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

    // ---- how full it usually is (web: parking.test.ts "usual occupancy") ----

    /** Saturday 2026-12-05 14:10 in Berlin. */
    private val sat14 = java.time.Instant.parse("2026-12-05T13:10:00Z").toEpochMilli()
    private val typical = ParkingTypical(
        "a",
        List(7) { d -> List(24) { h -> if (d == 5 && h == 14) 60 else if (d == 0 && h == 7) 20 else if (d == 3 && h == 22) 10 else null } },
        "2026-11-20",
    )

    @Test
    fun `uses the region's local time, Monday first`() {
        assertEquals(WeekHour(5, 14), weekHour(sat14, REGION_ZONE))
        // summer time: 12:00 UTC is 14:00 in Berlin
        assertEquals(WeekHour(0, 14), weekHour(java.time.Instant.parse("2026-07-06T12:00:00Z").toEpochMilli(), REGION_ZONE))
        assertEquals(0, weekHour(java.time.Instant.parse("2026-12-06T23:30:00Z").toEpochMilli(), REGION_ZONE).day)
    }

    @Test
    fun `compares the live count with the usual for this hour`() {
        // 300 spaces, 30 free: 90 % taken against a usual 60 %
        assertEquals(NowVsUsual(90, 60, Usual.FULLER), nowVsUsual(site("a", LngLat(0.0, 0.0), 30), typical, sat14))
        assertEquals(Usual.USUAL, nowVsUsual(site("a", LngLat(0.0, 0.0), 120), typical, sat14)?.verdict)
        assertEquals(Usual.EMPTIER, nowVsUsual(site("a", LngLat(0.0, 0.0), 270), typical, sat14)?.verdict)
        // an hour without a usual value, or no live count: no verdict
        assertNull(nowVsUsual(site("a", LngLat(0.0, 0.0), 30), typical, sat14 + 3_600_000))
        assertNull(nowVsUsual(site("a", LngLat(0.0, 0.0)), typical, sat14))
        // the hour on the car park's clock: 13:10 in Lisbon, 14:10 an hour later
        val lisbon = site("a", LngLat(-9.14, 38.72), 30)
        assertNull(nowVsUsual(lisbon, typical, sat14))
        assertEquals(60, nowVsUsual(lisbon, typical, sat14 + 3_600_000)?.usual)
    }

    @Test
    fun `reads closed and full car parks`() {
        assertNull(percentTaken(site("a", LngLat(0.0, 0.0), 30).copy(open = false)))
        assertEquals(100, percentTaken(site("a", LngLat(0.0, 0.0), 30).copy(full = true)))
    }

    @Test
    fun `uses one hour axis for the whole week`() {
        assertEquals(7..22, hourRange(typical))
        assertNull(hourRange(typical.copy(week = List(7) { List(24) { null } })))
    }

    @Test
    fun `asks for the usual once an hour, also when it isn't known yet`() = runTest {
        var known = false
        http.on("/api/places/v1/parking/typical") { if (known) ok("""{"id":"rdw:1","week":${List(7) { List(24) { 40 } }},"since":"2026-11-20"}""") else HttpResponse(404, "{}") }
        assertNull(api.typical("rdw:1"))
        assertEquals("rdw:1", http.to("/api/places/v1/parking/typical").single().param("id"))
        known = true
        // the 404 is remembered for the hour
        assertNull(api.typical("rdw:1"))
        now += 3_601_000
        assertEquals(40, api.typical("rdw:1")?.week?.get(3)?.get(12))
        assertEquals(2, http.to("/api/places/v1/parking/typical").size)
        api.typical("rdw:1")
        assertEquals(2, http.to("/api/places/v1/parking/typical").size)
    }

    @Test
    fun `asks for the usual again after a failure`() = runTest {
        var down = true
        http.on("/api/places/v1/parking/typical") { if (down) HttpResponse(502, "") else ok("""{"id":"rdw:1","week":${List(7) { List(24) { 40 } }},"since":"2026-11-20"}""") }
        assertNull(api.typical("rdw:1"))
        down = false
        assertEquals(40, api.typical("rdw:1")?.week?.get(3)?.get(12))
    }
}
