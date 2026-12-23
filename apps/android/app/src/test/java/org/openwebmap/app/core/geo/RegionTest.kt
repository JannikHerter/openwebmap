package org.openwebmap.app.core.geo

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File
import java.util.Locale

/** Port of packages/shared/src/countries.test.ts and apps/web/src/lib/region.test.ts. */
class RegionTest {
    @Test
    fun `countryAt knows capitals and towns at borders all over Europe`() {
        val towns = File("../../../packages/shared/src/fixtures/towns.tsv").readLines().filter { it.isNotEmpty() }.map { it.split("\t") }
        assertEquals(emptyList<String>(), towns.filter { (lon, lat, code) -> countryAt(LngLat(lon.toDouble(), lat.toDouble())) != code }.map { it[3] })
        assertEquals(KNOWN_COUNTRIES, towns.map { it[2] }.toSet())
    }

    @Test
    fun `countryAt says nothing outside the countries it knows`() {
        // the North Sea, the Mediterranean, Moscow, Kaliningrad, Casablanca, New York
        for ((lon, lat) in listOf(4.0 to 56.0, 5.0 to 40.0, 37.62 to 55.75, 20.51 to 54.71, -7.62 to 33.59, -74.0 to 40.7)) {
            assertNull("$lon,$lat", countryAt(LngLat(lon, lat)))
        }
    }

    @Test
    fun `outsideRegion names the first country without our roads`() {
        val berlin = LngLat(13.4, 52.52)
        val kyiv = LngLat(30.52, 50.45)
        assertEquals(OutsideRegion("ua"), outsideRegion(listOf(berlin, kyiv)))
        assertEquals(OutsideRegion(null), outsideRegion(listOf(berlin, LngLat(-74.0, 40.7))))
        assertNull(outsideRegion(listOf(berlin)))
    }

    @Test
    fun `countryName is in the app's language, for every country`() {
        assertEquals("Belgien", countryName("be", Locale.GERMAN))
        for (code in KNOWN_COUNTRIES) assert(countryName(code, Locale.ENGLISH).length > 3) { code }
    }
}
