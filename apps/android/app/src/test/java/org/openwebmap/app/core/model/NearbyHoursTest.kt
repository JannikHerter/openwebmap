package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import java.time.Instant
import java.time.LocalDate

class NearbyHoursTest {
    @Test
    fun sundayAtThreeUsesThePlacesClockAndNeedsKnownOpeningHours() {
        val at = NearbyHours.At(LocalDate.of(2026, 7, 5), 3).clock()
        assertEquals(Instant.parse("2026-07-05T01:00:00Z").toEpochMilli(), at.timeInMillis)
        val place = Place("1", "Cafe", LngLat(11.57549, 48.13715))
        fun matches(hours: String) = place.copy(tags = mapOf("opening_hours" to hours)).isOpenAt(at)
        assertTrue(matches("Sa 18:00-04:00"))
        assertTrue(matches("Su 03:00-05:00"))
        assertFalse(matches("Sa 18:00-03:00"))
        assertFalse(matches("Mo 03:00-05:00"))
        assertFalse(matches("sunrise-sunset"))
        assertFalse(place.isOpenAt(at))
    }

    @Test
    fun theSpringClockChangeSkipsTwoButStillOffersThree() {
        val hours = hoursOn(LocalDate.of(2026, 3, 29))
        assertEquals(listOf(0, 1, 3, 4), hours.take(4).map { it.hour })
        assertEquals(Instant.parse("2026-03-29T01:00:00Z").toEpochMilli(), hours[2].millis)
    }
}
