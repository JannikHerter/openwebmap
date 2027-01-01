package org.openwebmap.app.core.offline.search

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** House numbers that are a range of numbers ("8A-8C"), as search.rs reads them. */
class HouseNumberRangeTest {
    private fun hnReadings(s: String) = hnReadings(QueryWords.of(s), AddressRules.BEFORE)

    @Test
    fun `a range with letters is read as one number`() {
        val r = hnReadings("Lëtzebuergerstrooss 8A-8C, Frisange")
        assertEquals("8a-8c", r[0].second)
        assertEquals(listOf("letzeburgerstrooss", "frisange"), r[0].third)
        assertEquals("12-14a", hnReadings("Hauptstraße 12-14a Köln")[0].second)
        assertEquals("5a-c", hnReadings("Hauptstraße 5a-c Köln")[0].second)
        // … but not a letter after a number without one ("12 a"), nor a postcode
        assertEquals("12a", hnReadings("Hauptstraße 12 a")[0].second)
        assertFalse(hnReadings("Hauptstraße 12a 50667 Köln").any { '-' in it.second })
    }

    @Test
    fun `an addition with letters belongs to the number`() {
        for ((typed, hn) in listOf("13-ZW" to "13-zw", "5a-H58" to "5a-h58", "580-GB35" to "580-gb35", "14-BIS" to "14-bis")) {
            val r = hnReadings("Hoofdstraat $typed, Haarlem")
            assertTrue("$typed: $r", r.any { it.second == hn && it.third == listOf("hoofdstraat", "haarlem") })
        }
        // … or it is the town
        assertTrue(hnReadings("Hauptstraße 5-Köln").any { it.second == "5" && it.third == listOf("hauptstrasse", "koln") })
        assertFalse(hnReadings("Hauptstraße 5 - Köln").any { '-' in it.second })
    }

    @Test
    fun `German spellings apply to names but not house numbers`() {
        val r = hnReadings("Koelner Straße 13-AE, Muenchen")
        assertEquals(r, hnReadings("Kölner Straße 13-ae, München"))
        assertEquals("13-ae", r.first().second)
        assertEquals(listOf("kolner", "strasse", "munchen"), r.first().third)
        val joined = QueryWords.of("Koelnerstrasse 13-AE, Muenchen")
        val split = requireNotNull(splitStreetWords(joined, true, false)).first
        assertEquals(r, hnReadings(split, AddressRules.BEFORE))
        assertFalse(r.any { it.second in listOf("13a", "13/a", "13-a") })
        assertTrue(hnReadings("Hauptstraße 5-Koeln").any { it.second == "5" && it.third == listOf("hauptstrasse", "koln") })
    }

    @Test
    fun `a French bis belongs to the number`() {
        val r = hnReadings("12 bis Place Carnot, Paris")
        assertEquals("12bis", r[0].second)
        assertEquals(listOf("place", "carnot", "paris"), r[0].third)
        assertEquals("12ter", hnReadings("Rue Haute 12 ter")[0].second)
        // … or to the place
        assertTrue(hnReadings("Hoofdstraat 12 Ter Apel").any { it.second == "12" && "ter" in it.third })
    }

    @Test
    fun `a range covers its ends and the numbers between them`() {
        assertTrue(hnRangeCovers("8a-8c", "8a"))
        assertTrue(hnRangeCovers("8a-8c", "8b"))
        assertTrue(hnRangeCovers("8a-8c", "8c"))
        assertTrue(hnRangeCovers("8a-8c", "8"))
        assertFalse(hnRangeCovers("8a-8c", "8d"))
        assertFalse(hnRangeCovers("8a-8c", "9"))
        assertTrue(hnRangeCovers("5a-c", "5b"))
        assertFalse(hnRangeCovers("5a-c", "6"))
        // one side of the street
        assertTrue(hnRangeCovers("12-16", "12") && hnRangeCovers("12-16", "14") && hnRangeCovers("12-16", "16"))
        assertFalse(hnRangeCovers("12-16", "13") || hnRangeCovers("12-16", "13a") || hnRangeCovers("12-16", "18"))
        assertTrue(hnRangeCovers("12-16", "14a"))
        // both sides
        assertTrue(hnRangeCovers("12-15", "13"))
        // no range: a sub-number, the wrong way round, a block, not a number
        assertFalse(hnRangeCovers("14/1", "14"))
        // one house on two plots, but no flat
        assertTrue(hnRangeCovers("30/31", "30") && hnRangeCovers("30/31", "31") && hnRangeCovers("12/14", "14"))
        assertFalse(hnRangeCovers("12/14", "13") || hnRangeCovers("31/5", "31") || hnRangeCovers("5/31", "31"))
        assertFalse(hnRangeCovers("12-1", "5"))
        assertFalse(hnRangeCovers("1-99", "51"))
        assertFalse(hnRangeCovers("12-h", "12"))
        assertFalse(hnRangeCovers("8a-8c", "8a-8c"))
    }
}
