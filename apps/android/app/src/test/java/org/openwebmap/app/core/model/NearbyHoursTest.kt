package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

class NearbyHoursTest {
    @Test
    fun sundayAtThreeUsesThePlacesClockAndNeedsKnownOpeningHours() {
        val now = Instant.parse("2026-07-04T20:00:00Z").toEpochMilli()
        assertEquals(now, NearbyHours.Now.at(now))
        val at = NearbyHours.At(LocalDate.of(2026, 7, 5), 3, ZoneId.of("Europe/Berlin")).at(now)
        assertEquals(Instant.parse("2026-07-05T01:00:00Z").toEpochMilli(), at)
        val place = Place("1", "Cafe", LngLat(11.57549, 48.13715))
        fun matches(hours: String) = place.copy(tags = mapOf("opening_hours" to hours)).isOpenAt(at)
        assertTrue(matches("Sa 18:00-04:00"))
        assertTrue(matches("Su 03:00-05:00"))
        assertFalse(matches("Sa 18:00-03:00"))
        assertFalse(matches("Mo 03:00-05:00"))
        assertFalse(matches("sunrise-sunset"))
        assertTrue(matches("22:00-sunrise"))
        assertFalse(matches("ask us"))
        assertFalse(place.isOpenAt(at))
    }

    @Test
    fun oneMomentIsAnotherHourInEachPlace() {
        // 08:30 in Lisbon, 09:30 in Cologne, 10:30 in Helsinki
        val at = Instant.parse("2026-11-25T08:30:00Z").toEpochMilli()
        val places = listOf(LngLat(-9.14, 38.72), LngLat(6.96, 50.94), LngLat(24.94, 60.17))
        fun open(hours: String) = places.map { Place("1", "Cafe", it, tags = mapOf("opening_hours" to hours)).isOpenAt(at) }
        assertEquals(listOf(false, true, false), open("Mo-Fr 09:00-10:00"))
        assertEquals(listOf(false, false, true), open("Mo-Fr 10:00-18:00"))
        assertEquals(listOf(0, 2, 3), hoursOn(LocalDate.of(2027, 3, 28), ZoneId.of("Europe/Lisbon")).take(3).map { it.hour })
    }

    @Test
    fun theSpringClockChangeSkipsTwoButStillOffersThree() {
        val hours = hoursOn(LocalDate.of(2026, 3, 29), ZoneId.of("Europe/Berlin"))
        assertEquals(listOf(0, 1, 3, 4), hours.take(4).map { it.hour })
        assertEquals(Instant.parse("2026-03-29T01:00:00Z").toEpochMilli(), hours[2].millis)
    }
}
