package org.openwebmap.app.core.geo

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Port of apps/web/src/lib/region.test.ts (`countryAt`). */
class RegionTest {
    @Test
    fun `recognizes generated outlines with holes`() {
        fun square(a: Double, b: Double, precision: Int) =
            precision to encodePolyline(listOf(LngLat(a, a), LngLat(b, a), LngLat(b, b), LngLat(a, b)), precision)
        val area = CountryArea("fr", BBox(-3.0, -3.0, 3.0, 3.0), listOf(square(-3.0, 3.0, 3), square(-1.0, 1.0, 5)))
        assertTrue(area.contains(LngLat(-2.0, 0.0)))
        assertFalse(area.contains(LngLat(0.0, 0.0)))
        assertFalse(area.contains(LngLat(4.0, 4.0)))
    }

    @Test
    fun `the ray can cross the closing edge with either winding`() {
        val ring = listOf(LngLat(0.0, 0.0), LngLat(0.0, 2.0), LngLat(2.0, 1.0))
        val point = LngLat(0.5, 0.5)
        assertTrue(insideRing(point, ring))
        assertTrue(insideRing(point, ring.reversed()))
        assertFalse(insideRing(LngLat(1.5, 0.5), ring))
        assertFalse(insideRing(point, emptyList()))
    }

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
            Triple(16.3725, 48.2083, "at"), // Wien
            Triple(13.055, 47.8095, "at"), // Salzburg
            Triple(11.3933, 47.2692, "at"), // Innsbruck
            Triple(9.7471, 47.5031, "at"), // Bregenz
            Triple(8.5417, 47.3769, "ch"), // Zürich
            Triple(6.1432, 46.2044, "ch"), // Genève
            Triple(7.5886, 47.5596, "ch"), // Basel
            Triple(8.9511, 46.0037, "ch"), // Lugano
            Triple(9.5215, 47.141, "li"), // Vaduz
            Triple(9.5022, 47.0667, "li"), // Balzers
            Triple(7.6614, 47.6143, "de"), // Lörrach
            Triple(8.7323, 47.6603, "ch"), // Schaffhausen (north of the Rhine)
            Triple(12.9, 47.72, "de"), // Freilassing
            Triple(9.6842, 47.5459, "de"), // Lindau
            Triple(10.2283, 47.4049, "de"), // Oberstdorf
            Triple(10.62, 47.57, "de"), // Füssen
            Triple(9.1757, 47.66, "de"), // Konstanz (the land border with Kreuzlingen)
            Triple(9.1753, 47.6505, "ch"), // Kreuzlingen
            Triple(7.7871, 47.5609, "de"), // Rheinfelden (Baden), across the Rhine from the Swiss one
            Triple(9.6382, 47.4532, "ch"), // St. Margrethen (on the Rhine)
            Triple(9.0311, 45.8322, "ch"), // Chiasso
            Triple(13.4317, 48.4569, "at"), // Schärding (on the Inn)
        )
        for ((lon, lat, country) in cities) assertEquals("$lon,$lat", country, countryAt(LngLat(lon, lat)))
    }
}
