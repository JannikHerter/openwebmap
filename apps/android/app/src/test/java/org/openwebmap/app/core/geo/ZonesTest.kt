package org.openwebmap.app.core.geo

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant
import java.time.ZoneId

/** Ports packages/shared/src/zone.test.ts, on the same places. */
class ZonesTest {
    /** In winter, in summer, and on either side of both changes of the clocks. */
    private val moments = listOf(
        "2027-01-15T12:00:00Z", "2027-07-15T12:00:00Z",
        "2027-03-28T00:59:00Z", "2027-03-28T01:00:00Z",
        "2027-10-31T00:59:00Z", "2027-10-31T01:00:00Z",
    ).map(Instant::parse)

    private fun offsets(zone: ZoneId) = moments.map { zone.rules.getOffset(it) }

    @Test
    fun `shows the time of real places, most of them near a border`() {
        val file = File("../../../packages/shared/testdata/zones.json")
        val places = Json.parseToJsonElement(file.readText()).jsonObject["places"]!!.jsonArray
        assertTrue(places.size > 60)
        for (place in places) {
            val (name, lon, lat, zone) = place.jsonArray.map { it.jsonPrimitive }
            assertEquals(name.content, offsets(ZoneId.of(zone.content)), offsets(zoneAt(LngLat(lon.double, lat.double))))
        }
    }

    @Test
    fun `knows the seven countries' zone by the name the app always used`() {
        for (x in 0..58) for (y in 0..37) {
            val p = LngLat(2.5 + x / 4.0, 45.8 + y / 4.0)
            // British waters
            if (p.lon < 4 && p.lat > 51.6) continue
            assertEquals("$p", REGION_ZONE, zoneAt(p))
        }
    }

    @Test
    fun `agrees with the borders where the grid is sure`() {
        for (lon in -31..43 step 2) for (lat in 27..71 step 2) {
            val p = LngLat(lon + 0.5, lat + 0.5)
            val letter = GRID_ROWS[lat - GRID_SOUTH][lon - GRID_WEST]
            if (letter in 'A'..'Z') assertEquals("$p", zoneByBorders(p), zoneAt(p))
        }
    }

    @Test
    fun `keeps the coast's clock at sea and the region's outside Europe`() {
        assertEquals(REGION_ZONE, zoneAt(LngLat(19.6, 57.2)))
        assertEquals(ZoneId.of("Europe/Athens"), zoneAt(LngLat(23.5, 59.6)))
        assertEquals(REGION_ZONE, zoneAt(LngLat(139.7, 35.7)))
        assertFalse(isZoneKnown(LngLat(139.7, 35.7)))
        assertTrue(isZoneKnown(LngLat(-9.1, 38.7)))
        assertEquals(REGION_ZONE, zoneAt(LngLat(Double.NaN, 50.0)))
    }

    @Test
    fun `a name the phone's time zones don't have yet breaks nothing`() {
        assertEquals(ZoneId.of("Europe/London"), zoneNamed("Europe/London"))
        assertEquals(REGION_ZONE, zoneNamed("Europe/Atlantis"))
    }

    @Test
    fun `a time is elsewhere's only where the phone's clock shows another`() {
        val at = Instant.parse("2026-12-01T22:30:00Z").toEpochMilli()
        val vienna = ZoneId.of("Europe/Vienna")
        assertFalse(isElsewhere(at, REGION_ZONE, vienna))
        assertTrue(isElsewhere(at, ZoneId.of("Europe/London"), vienna))
        assertEquals(0, minutesAhead(at, REGION_ZONE, vienna))
        assertEquals(-60, minutesAhead(at, ZoneId.of("Europe/London"), vienna))
        assertEquals(60, minutesAhead(at, ZoneId.of("Europe/Helsinki"), vienna))
        assertEquals(-270, minutesAhead(Instant.parse("2026-12-01T22:30:00Z").toEpochMilli(), vienna, ZoneId.of("Asia/Kolkata")))
    }
}
