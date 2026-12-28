package org.openwebmap.app.core.api

import org.junit.Assert.assertEquals
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place

class FacilitiesTest {
    private val point = LngLat(2.34, 48.86)
    private val osm = Place("osm:1", "Market", point, category = "amenity=toilets", tags = mapOf("fee" to "yes"))
    private val tags = listOf("amenity:toilets")
    private val wc = Facility("a", "toilets", listOf(2.34, 48.86005), "Market WC", "06h00 - 22h00", "Ville de Paris (ODbL 1.0)")
    private val outage = wc.copy(report = Facility.Report("2026-12-26", false))

    @Test fun keepsOsmAndAddsOnlyDistinctWorkingSites() {
        val park = wc.copy(id = "b", lngLat = listOf(2.34, 48.862))
        val found = withFacilities(listOf(osm), listOf(outage, park, park.copy(id = "c"), wc.copy(kind = "drinking_water")), tags, point, 1.0)
        assertEquals(osm.copy(facility = outage), found.first())
        assertEquals(listOf("osm:1", "b"), found.map { it.id })
        assertEquals(emptyList<Place>(), withFacilities(emptyList(), listOf(outage, park), tags, point, 0.1))
    }

    @Test fun leavesUncertainMatchesAlone() {
        val restricted = osm.copy(tags = mapOf("access" to "customers"))
        for (places in listOf(listOf(restricted), listOf(osm, osm.copy(id = "other")))) {
            assertEquals(places, withFacilities(places, listOf(wc), tags, point, 1.0))
        }
        assertEquals(listOf(osm), withFacilities(listOf(osm), listOf(wc, outage), tags, point, 1.0))
    }
}
