package org.openwebmap.app.core.api

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.ChargerFilter
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok
import java.time.Instant

/** A port of the web app's charging/charging.test.ts and feedPlaces.test.ts. */
class ChargingTest {
    private fun loc(id: String, at: LngLat, available: Int? = null) = ChargeLocation(
        id = id,
        lngLat = listOf(at.lon, at.lat),
        source = "ndw",
        connectors = listOf(ChargeConnectors("type2", 11.0, false, 2, available)),
    )

    @Test
    fun `matches the nearest feed location within 60 m`() {
        val at = LngLat(4.9, 52.37)
        val near = loc("near", LngLat(4.9003, 52.37)) // ~20 m
        val far = loc("far", LngLat(4.902, 52.37)) // ~140 m
        assertEquals("near", nearestLocation(listOf(far, near), at)?.id)
        assertNull(nearestLocation(listOf(far), at))
    }

    @Test
    fun `matches further when the OSM name names the operator`() {
        val at = LngLat(4.9, 52.37)
        val total = loc("total", LngLat(4.902, 52.37)).copy(operator = "TotalEnergies")
        assertEquals("total", nearestLocation(listOf(total), at, 60.0, "TotalEnergies Laadstation")?.id)
        assertNull(nearestLocation(listOf(total), at, 60.0, "Shell Recharge"))
    }

    @Test
    fun `shows the feed's own location for a row from the feed, even with another at the spot`() {
        val at = LngLat(10.53, 52.27)
        val a = loc("ocpdb:1", at).copy(source = "ocpdb")
        val b = loc("ocpdb:2", at).copy(source = "ocpdb")
        val register = loc("bnetza:2", at).copy(source = "bnetza")
        val city = register.copy(source = "hamburg")
        val saved = placeFromLocation(city, "Station")
        assertEquals(placeFromLocation(register, "Station").id, saved.id)
        assertEquals(register, locationFor(listOf(a, register), saved))
        assertEquals(city, locationFor(listOf(a, city), saved))
        val locate = chargerLookup(listOf(a, city, register))
        assertEquals(city, locate(saved))
        assertEquals(register, chargerLookup(listOf(a, register, city))(saved))
        assertEquals(a, locate(Place("osm:node:1", "Station", at)))
        assertEquals("ocpdb:2", locationFor(listOf(a, b), Place("charging:ocpdb:ocpdb:2", "B", at))?.id)
        assertEquals("ocpdb:1", locationFor(listOf(a, b), Place("osm:node:1", "Station", at))?.id)
    }

    @Test
    fun `sums availability only when live data is there`() {
        assertEquals(Availability(1, 2), availability(loc("a", LngLat(0.0, 0.0), 1)))
        assertNull(availability(loc("b", LngLat(0.0, 0.0))))
    }

    @Test
    fun `counts only the connectors the driver selected`() {
        val station = loc("mixed", LngLat(4.9, 52.37)).copy(connectors = listOf(
            ChargeConnectors("type2", 22.0, false, 3, 2),
            ChargeConnectors("ccs", 50.0, true, 1, 0),
        ))
        val ccs = setOf(ChargerFilter.CCS)
        assertEquals(Availability(2, 4), availability(station))
        assertEquals(Availability(0, 1), availability(station, ccs))
        assertEquals(Availability(0, 1), availability(station, ccs + ChargerFilter.FAST))
        assertEquals(Availability(0, 1), availability(station, setOf(ChargerFilter.FAST)))
        assertNull(availability(station, setOf(ChargerFilter.CHADEMO)))
        val partial = station.copy(connectors = station.connectors + ChargeConnectors("ccs", 24.0, true, 1))
        assertNull(availability(partial, ccs))
        assertEquals(Availability(0, 1), availability(partial, ccs + ChargerFilter.FAST))
        assertEquals(Availability(2, 3), availability(partial, setOf(ChargerFilter.TYPE2)))
    }

    @Test
    fun `builds a box around a point`() {
        val b = boxAround(LngLat(4.9, 52.37), 150.0)
        assertEquals(0.0044, b.east - b.west, 0.0005)
        assertEquals(0.0027, b.north - b.south, 0.0005)
    }

    @Test
    fun `treats a status older than a day as stale`() {
        val now = Instant.parse("2026-11-25T12:00:00Z").toEpochMilli()
        assertTrue(freshStatus(loc("x", LngLat(0.0, 0.0)).copy(updated = "2026-11-25T08:00:00Z"), now))
        assertFalse(freshStatus(loc("x", LngLat(0.0, 0.0)).copy(updated = "2026-11-13T08:00:00Z"), now))
        assertTrue(freshStatus(loc("x", LngLat(0.0, 0.0)), now))
    }

    @Test
    fun `answers a box inside a recent complete answer without asking again`() = runTest {
        val http = FakeHttp()
        var now = 0L
        val api = ChargingApi(http) { now }
        http.on("/api/places/v1/charging") {
            ok("""{"locations":[{"id":"in","lngLat":[4.9,52.37],"connectors":[],"source":"ndw"},{"id":"out","lngLat":[4.95,52.37],"connectors":[],"source":"ndw"}],"fetched":{}}""")
        }
        api.inBox(org.openwebmap.app.core.geo.BBox(4.8, 52.3, 5.0, 52.4))
        val inner = api.inBox(org.openwebmap.app.core.geo.BBox(4.89, 52.36, 4.91, 52.38))
        assertEquals(1, http.requests.size)
        assertEquals(listOf("in"), inner.locations.map { it.id })
        assertEquals("4.80000,52.30000,5.00000,52.40000", http.to("/api/places/v1/charging").single().param("bbox"))
        // only the publishers this build credits (the service leaves the others out)
        assertEquals("ndw,chargy,ocpdb,bnetza,bfe,ecomovement,irve,fintraffic,vialietuva,tii,yme,hamburg,belib,letel,greenmobility,evolt,chargyuk,indigo", http.to("/api/places/v1/charging").single().param("sources"))
        // a minute later the counts are old
        now = 61_000
        api.inBox(org.openwebmap.app.core.geo.BBox(4.89, 52.36, 4.91, 52.38))
        assertEquals(2, http.requests.size)
    }

    @Test
    fun `names unnamed stations after the operator and keeps plugs as tags`() {
        val feed = ChargeLocation(
            id = "NL-ABC",
            lngLat = listOf(4.89, 52.37),
            operator = "Vattenfall",
            connectors = listOf(ChargeConnectors("type2", 11.0, false, 2), ChargeConnectors("ccs", 150.0, true, 1)),
            source = "ndw",
        )
        val p = placeFromLocation(feed, "Charging station")
        assertEquals("Vattenfall", p.name)
        assertEquals("charging:ndw:NL-ABC", p.id)
        // the list's credit line names the feed of such a row (web: feedPlaces.test.ts)
        assertEquals("ndw", feedSourceOf(p.id))
        assertEquals(null, feedSourceOf("node/123"))
        assertEquals("2", p.tags["socket:type2"])
        assertEquals("1", p.tags["socket:type2_combo"])
        assertEquals("150 kW", p.tags["socket:type2_combo:output"])
    }

    // port of charging.test.ts "formatChargePrice"
    @Test
    fun formatsAdHocPrices() {
        val perSession = { p: String -> "$p per session" }
        assertEquals("€0.79/kWh", formatChargePrice(ChargePrice("EUR", kWh = 0.79), java.util.Locale.ENGLISH, perSession))
        assertEquals(
            "€0.47–€0.57/kWh + €0.10/min",
            formatChargePrice(ChargePrice("EUR", kWh = 0.47, kWhMax = 0.57, minute = 0.1), java.util.Locale.ENGLISH, perSession),
        )
        assertEquals("€1.00 per session", formatChargePrice(ChargePrice("EUR", session = 1.0), java.util.Locale.ENGLISH, perSession))
        assertTrue(formatChargePrice(ChargePrice("EUR", kWh = 0.79), java.util.Locale.GERMAN, perSession).startsWith("0,79"))
    }

    @Test
    fun readsPriceAndPublisher() {
        val json = """{"locations":[{"id":"ocpdb:1","lngLat":[9.6,48.7],"source":"ocpdb","publisher":"EnBW (CC BY 4.0)",
            "connectors":[{"plug":"ccs","powerKw":150,"dc":true,"total":4,"available":2,"price":{"currency":"EUR","kWh":0.79}}]}],"fetched":{}}"""
        val res = lenientJson.decodeFromString<ChargingResponse>(json)
        val loc = res.locations.single()
        assertEquals("EnBW (CC BY 4.0)", loc.publisher)
        assertEquals(0.79, loc.connectors.single().price?.kWh ?: 0.0, 1e-9)
    }
}
