package org.openwebmap.app.core.text

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import java.io.File

/** Ports apps/web/src/search/plusCode.test.ts, on the same reference test data. */
class PlusCodeTest {
    /** The reference implementation's test data (apps/web/src/search/fixtures/plus-codes/README.md). */
    private fun rows(name: String): List<List<String>> =
        File("../../web/src/search/fixtures/plus-codes/$name").readLines()
            .filter { it.isNotBlank() && !it.startsWith("#") }
            .map { it.split(",") }

    @Test
    fun `tells valid, short and full codes`() {
        val tests = rows("validityTests.csv")
        assertTrue(tests.size > 20)
        for ((code, valid, short, full) in tests) {
            assertEquals(code, listOf(valid, short, full).map { it == "true" }, listOf(PlusCode.isValid(code), PlusCode.isShort(code), PlusCode.isFull(code)))
        }
    }

    // all of them, where the reference implementation allows 5 % off by floating point
    @Test
    fun encodes() {
        val tests = rows("encoding.csv")
        assertTrue(tests.size > 250)
        for (t in tests) {
            val (lat, lng, latInt, lngInt, length) = t
            val expected = t[5]
            assertEquals(t.toString(), latInt.toLong() to lngInt.toLong(), PlusCode.locationToIntegers(lat.toDouble(), lng.toDouble()))
            assertEquals(t.toString(), expected, PlusCode.encodeIntegers(latInt.toLong(), lngInt.toLong(), length.toInt()))
            assertEquals(t.toString(), expected, PlusCode.encode(lat.toDouble(), lng.toDouble(), length.toInt()))
        }
    }

    @Test
    fun decodes() {
        val tests = rows("decoding.csv")
        assertTrue(tests.size > 350)
        for (t in tests) {
            val a = PlusCode.decode(t[0])
            assertEquals(t[0], t[1].toInt(), a.length)
            assertEquals(t[0], t[2].toDouble(), a.south, 1e-10)
            assertEquals(t[0], t[3].toDouble(), a.west, 1e-10)
            assertEquals(t[0], t[4].toDouble(), a.north, 1e-10)
            assertEquals(t[0], t[5].toDouble(), a.east, 1e-10)
        }
    }

    @Test
    fun `shortens and recovers`() {
        val tests = rows("shortCodeTests.csv")
        assertTrue(tests.size > 15)
        for ((full, lat, lng, short, kind) in tests) {
            if (kind == "B" || kind == "S") assertEquals("$full $lat,$lng", short, PlusCode.shorten(full, lat.toDouble(), lng.toDouble()))
            if (kind == "B" || kind == "R") assertEquals("$short $lat,$lng", full, PlusCode.recoverNearest(short, lat.toDouble(), lng.toDouble()))
        }
    }

    @Test
    fun `finds full codes, with or without digits after the +`() {
        assertEquals(FoundPlusCode("9F4MG9WG+", full = true), findPlusCode("9F4MG9WG+"))
        assertEquals(FoundPlusCode("9F4MG9WG+3V", full = true), findPlusCode(" 9f4mg9wg+3v "))
        // a town after a full code changes nothing
        assertEquals(FoundPlusCode("9F4MG9WG+3V", full = true), findPlusCode("9F4MG9WG+3V Berlin"))
    }

    @Test
    fun `finds short codes and the town they are near`() {
        assertEquals(FoundPlusCode("9V5P+X3", full = false, near = "Amsterdam"), findPlusCode("9V5P+X3 Amsterdam"))
        assertEquals("Amsterdam, Netherlands", findPlusCode("9V5P+X3, Amsterdam, Netherlands")?.near)
        assertEquals(FoundPlusCode("F9VQ+93", full = false, near = "Berlin"), findPlusCode("Berlin, F9VQ+93"))
        assertEquals(FoundPlusCode("F9VQ+93", full = false, near = ""), findPlusCode("F9VQ+93"))
        // one letter while typing is no town yet
        assertEquals("", findPlusCode("9V5P+X3 A")?.near)
    }

    @Test
    fun `reads codes in sentences and brackets`() {
        assertEquals(FoundPlusCode("9F4MG98H+G3", full = true), findPlusCode("Meet at 9F4MG98H+G3."))
        assertEquals("9F4MG98H+G3", findPlusCode("Entrance: 9F4MG98H+G3!")?.code)
        assertEquals(FoundPlusCode("F9VQ+93", full = false, near = ""), findPlusCode("(F9VQ+93)"))
        assertEquals("Berlin", findPlusCode("Berlin (F9VQ+93)")?.near)
        assertEquals("Berlin", findPlusCode("\"F9VQ+93 Berlin\".")?.near)
        assertEquals("Berlin", findPlusCode("F9VQ+93\u00a0Berlin")?.near)
        assertEquals("9F4MG98H+G3", findPlusCode("„9F4MG98H+G3“")?.code)
        assertEquals("Neustadt (Weinstraße)", findPlusCode("«F9VQ+93» Neustadt (Weinstraße)")?.near)
    }

    @Test
    fun `leaves other searches alone`() {
        for (text in listOf("Hauptstraße 12", "22+33", "+49 30 123456", "C++", "9V5P+X", "9V5P+X3X3+2", "Rijksmuseum", "52.5163, 13.3777", "AB12+CD")) {
            assertNull(text, findPlusCode(text))
        }
    }

    @Test
    fun `puts a full code at the middle of its cell`() {
        // 8 digits: a cell of 0.0025°
        val at = plusCodeSpot("9F4MG9WG+")!!
        assertEquals(52.54625, at.lat, 1e-6)
        assertEquals(13.37625, at.lon, 1e-6)
    }

    @Test
    fun `recovers a short code from a spot nearby`() {
        // the Rijksmuseum (52.3600, 4.8852), from the middle of Amsterdam (Dam)
        val museum = plusCodeSpot("9V5P+X3", LngLat(4.8932, 52.3731))!!
        assertEquals(52.36, museum.lat, 0.0005)
        assertEquals(4.8852, museum.lon, 0.0005)
        // Curry 36 (52.4935, 13.3878), from the middle of Berlin
        val curry = plusCodeSpot("F9VQ+93", LngLat(13.405, 52.52))!!
        assertEquals(52.4935, curry.lat, 0.0005)
        assertEquals(13.3878, curry.lon, 0.0005)
        assertNull(plusCodeSpot("9V5P+X3"))
    }

    @Test
    fun `names a place's code with 10 digits`() {
        // the Brandenburg Gate
        assertEquals("9F4MG98H+G3", plusCodeOf(LngLat(13.3777, 52.5163)))
        // the Rijksmuseum: Google Maps shows it as "9V5P+X3 Amsterdam", a cell further south
        assertEquals("9F469V6P+23", plusCodeOf(LngLat(4.8852, 52.36)))
        assertEquals("9V5P+X3", PlusCode.shorten("9F469V5P+X3", 52.45, 4.8))
    }
}
