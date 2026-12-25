package org.openwebmap.app.core.place

import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.api.TideEvent
import org.openwebmap.app.core.api.Tides
import java.time.Instant

class TidesTest {
    @Test
    fun `beaches, harbours and piers ask for tides, other places don't`() {
        for (c in listOf("natural=beach", "leisure=marina", "amenity=ferry_terminal", "harbour=yes", "man_made=pier"))
            assertEquals(c, true, isTidePlace(c))
        for (c in listOf("amenity=cafe", "natural=beachfront", "place=town", null)) assertEquals(c, false, isTidePlace(c))
    }

    @Test
    fun `only what is still to come is shown, and nothing of an old answer`() {
        val tides = Tides(
            events = listOf("2026-12-25T06:00:00Z", "2026-12-25T12:12:00.000Z", "soon", "2026-12-25T18:24:00Z").map { TideEvent(it) },
        )
        fun at(time: String) = tides.ahead(Instant.parse(time).toEpochMilli()).map { it.event.time }
        assertEquals(3, at("2026-12-25T05:00:00Z").size)
        assertEquals(listOf("2026-12-25T12:12:00.000Z", "2026-12-25T18:24:00Z"), at("2026-12-25T06:00:00Z"))
        assertEquals(emptyList<String>(), at("2026-12-25T13:00:00Z"))
    }
}
