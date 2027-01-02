package org.openwebmap.app.core.geo

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.Locale

/** Port of packages/shared/src/countries.test.ts and apps/web/src/lib/region.test.ts. */
class RegionTest {
    /** region.json as scripts/data/regions.sh writes it for these countries ("": ours). */
    private fun regionJson(countries: String): String {
        val build = ProcessBuilder("bash", "-euc", "source ../../../scripts/data/regions.sh; region_json 20270101")
        build.environment()["OWM_COUNTRIES"] = countries
        return build.start().inputStream.bufferedReader().use { it.readText() }
    }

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
    fun `reads the region the data scripts write, for three more countries and all of Europe`() {
        assertEquals(BUILT_IN_REGION, parseRegion(regionJson("")))
        val more = parseRegion(regionJson("de nl be lu at ch li fr es pt"))!!
        val europe = parseRegion(regionJson("all"))!!
        assertEquals(KNOWN_COUNTRIES, europe.countries)
        val (berlin, lisbon, warsaw) = listOf(LngLat(13.4, 52.52), LngLat(-9.14, 38.72), LngLat(21.01, 52.23))
        assertEquals(OutsideRegion("pt"), outsideRegion(listOf(berlin, lisbon), parseRegion(regionJson("de"))!!))
        assertNull(outsideRegion(listOf(berlin, lisbon), more))
        assertEquals(OutsideRegion("pl"), outsideRegion(listOf(berlin, warsaw), more))
        assertNull(outsideRegion(listOf(berlin, warsaw, lisbon), europe))
        // islands far from the rest have boxes of their own, the sea before them hasn't
        val tenerife = LngLat(-16.25, 28.47)
        assertTrue(more.contains(tenerife))
        assertFalse(more.bounds.contains(tenerife))
        assertFalse(more.contains(LngLat(-12.0, 32.0)))
        // (a server's data from before the islands)
        val before = parseRegion(regionJson("es").replace(Regex(""""islands":.*]],"""), ""))!!
        assertEquals(emptyList<BBox>(), before.islands)
        assertNull(parseRegion(regionJson("es").replace("29.5", "9.5")))
        for (broken in listOf("", "<html>", "{}", regionJson("lu").replace("\"lu\"", "\"LU\""), regionJson("lu").replace("50.2", "5.2"))) {
            assertNull(broken, parseRegion(broken))
        }
    }

    @Test
    fun `the exported styles take the region they are shown for`() {
        for (name in listOf("light", "dark", "satellite", "satellite-dark")) {
            val style = File("src/main/assets/style/$name.json").readText()
            val filled = styleForRegion(style, BUILT_IN_REGION.copy(bounds = BBox(-9.6, 35.2, 17.2, 55.1), islands = listOf(BBox(-18.2, 27.6, -13.3, 29.5))))
            assertFalse(name, "\"owm:region\"" in filled || "\"owm:camera\"" in filled)
            assertTrue(name, """["within",{"type":"MultiPolygon","coordinates":[[[[-9.6,35.2],[17.2,35.2],[17.2,55.1],[-9.6,55.1],[-9.6,35.2]]],[[[-18.2,27.6],[-13.3,27.6],[-13.3,29.5],[-18.2,29.5],[-18.2,27.6]]]]}]""" in filled)
            if ("satellite" in name) assertTrue(name, """"bounds":[-19.2,26.6,18.2,56.1]""" in filled)
        }
    }

    @Test
    fun `countryName is in the app's language, for every country`() {
        assertEquals("Belgien", countryName("be", Locale.GERMAN))
        for (code in KNOWN_COUNTRIES) assert(countryName(code, Locale.ENGLISH).length > 3) { code }
    }
}
