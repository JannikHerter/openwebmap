package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.AirStation
import java.time.Instant

/** The web app's weather/air.test.ts, ported. */
class AirTest {
    private fun station(id: String, index: Int, measuredAt: String = "2026-12-06T09:00:00.000Z") =
        AirStation(id = id, name = id, lon = 6.9, lat = 50.9, index = index, measuredAt = measuredAt, source = "Umweltbundesamt", license = "dl-de/by-2-0")

    @Test
    fun `draws the worst stations on top and drops unknown levels`() {
        val shown = mapAirStations(listOf(station("a", 3), station("b", 0), station("c", 7), station("d", 1), station("e", -1)))
        assertEquals(listOf("b", "d", "a"), shown.map { it.id })
    }

    @Test
    fun `marks readings older than two hours`() {
        val now = Instant.parse("2026-12-06T11:30:00.000Z").toEpochMilli()
        assertFalse(isOldReading(station("fresh", 0, "2026-12-06T10:00:00.000Z"), now))
        assertTrue(isOldReading(station("old", 1, "2026-12-06T09:00:00.000Z"), now))
        // a time we can't read: as the web app's (NaN compares false)
        assertFalse(isOldReading(station("x", 1, "soon"), now))
    }

    @Test
    fun `finds the newest reading`() {
        assertEquals("2026-12-06T09:00:00.000Z", newestReading(listOf(station("a", 0, "2026-12-06T08:00:00.000Z"), station("b", 0))))
        assertNull(newestReading(emptyList()))
    }

    @Test
    fun `a colour for every level`() {
        assertEquals(AIR_LEVEL_COUNT, AIR_COLORS.size)
    }
}
