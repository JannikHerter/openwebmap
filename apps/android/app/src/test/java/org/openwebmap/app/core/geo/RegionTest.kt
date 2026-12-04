package org.openwebmap.app.core.geo

import org.junit.Assert.assertEquals
import org.junit.Test

/** Port of apps/web/src/lib/region.test.ts (`countryAt`). */
class RegionTest {
    @Test
    fun `knows the cities of the region`() {
        val cities = listOf(
            Triple(4.9041, 52.3676, "nl"), // Amsterdam
            Triple(6.5665, 53.2194, "nl"), // Groningen
            Triple(5.6913, 50.8514, "nl"), // Maastricht
            Triple(6.8937, 52.2215, "nl"), // Enschede
            Triple(3.6105, 51.4988, "nl"), // Middelburg
            Triple(4.3517, 50.8503, "be"), // Brussels
            Triple(5.5797, 50.6326, "be"), // Liège
            Triple(6.1296, 49.6116, "lu"), // Luxembourg
            Triple(6.0839, 50.7753, "de"), // Aachen
            Triple(7.0379, 52.2136, "de"), // Gronau
            Triple(6.6441, 49.7499, "de"), // Trier
            Triple(13.405, 52.52, "de"), // Berlin
        )
        for ((lon, lat, country) in cities) assertEquals("$lon,$lat", country, countryAt(LngLat(lon, lat)))
    }
}
