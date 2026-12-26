package org.openwebmap.app.core.api

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import java.time.Instant

class ParkWalkTest {
    private val trip = ParkingApproach(LngLat(6.99, 51.0), beforeS = 60.0)
    private fun park(i: Int, vararg tags: Pair<String, String>) = Place(
        "$i", "Park $i", LngLat(7 + i * 0.001, 51.0), category = "amenity=parking", tags = mapOf("access" to "yes", *tags),
    )

    @Test fun onlyPublicAndSuitable() {
        val places = listOf(park(1, "access" to "private"), park(2, "access" to "customers"), park(3).copy(tags = emptyMap()),
            park(4, "motorcar" to "no"), park(5, "maxheight" to "1,8 m"), park(6, "maxstay" to "15 min"),
            park(7, "access:conditional" to "permit @ (Mo)"), park(8, "opening_hours" to "Mo-Fr 09:00-18:00"), park(9), park(10), park(11))
        val sites = listOf(ParkingSite("closed", lngLat = listOf(7.008, 51.0), open = false),
            ParkingSite("full", lngLat = listOf(7.009, 51.0), free = 0),
            ParkingSite("low", lngLat = listOf(7.01, 51.0), maxHeightM = 1.9))
        assertEquals(listOf("11"), parkCandidates(places, sites, planned = false).map { it.place.id })
        val later = parkCandidates(places, sites, planned = true)
        assertEquals(listOf("8", "9", "11"), later.map { it.place.id })
        val at = Instant.parse("2026-03-10T11:00:00Z").toEpochMilli()
        assertEquals("8", rankParking(later, trip.copy(departAt = at), listOf(120.0), listOf(0.0), at - 43200000).first().park.place.id)
    }

    @Test fun byTotalAndOpenAtArrival() {
        val parks = parkCandidates((1..12).map { park(it, "opening_hours" to "Mo-Fr 09:00-18:00") }, emptyList(), planned = false)
        assertEquals(8, parks.size)
        val now = Instant.parse("2026-03-10T16:30:00Z").toEpochMilli()
        val rows = rankParking(parks, trip, listOf(120.0, 180.0, null, 1800.0, 300.0, 360.0),
            listOf(420.0, 60.0, 30.0, 60.0, null, 800.0), now)
        assertEquals(listOf("2", "1"), rows.map { it.park.place.id })
        assertEquals(now + 240000, rows.first().at)
        assertTrue(rankParking(parks, trip.copy(arriveBy = now + 3600000), listOf(120.0), listOf(60.0), now).isEmpty())
    }
}
