package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Ports apps/web/src/search/placeKinds.test.ts. */
class PlaceKindsTest {
    private fun asks(query: String, language: String) =
        parseQuery(query, kindWords(language)).intent?.categories?.first()?.toString()

    @Test
    fun `shows a kind's name in the app's language, its words count in every language`() {
        val kind = kindWords("de").phrases["spielplatz"] as PlaceKind
        assertEquals("leisure=playground", kind.id)
        assertEquals("Spielplatz", kind.name("de"))
        assertEquals("Playground", kind.name("en"))
        assertEquals(listOf("leisure:playground", "leisure:indoor_play"), kind.osmTags)
        assertEquals(false, kind.ranked)
        assertEquals("leisure=playground", asks("lekplats", "de"))
        assertEquals("leisure=playground", asks("lekplats", "tr"))
    }

    @Test
    fun `takes a town's name or a short word for a kind only in the app's own language`() {
        assertEquals("natural=beach", asks("Strand", "de"))
        assertNull(asks("Strand", "en"))
        assertEquals("shop=clothes", asks("tøj", "da"))
        assertNull(asks("tøj", "en"))
        // begun: "Zahnarzt", but no "reservedele" for the chain
        assertEquals("amenity=dentist", asks("Zahnar", "de"))
        assertNull(asks("Reserved", "de"))
    }

    @Test
    fun `puts the app's language first where a word means two things`() {
        assertEquals("amenity=marketplace", asks("market", "en"))
        assertEquals("SUPERMARKET", asks("market", "tr"))
    }

    @Test
    fun `finds parks for Dutch 'parken' and parking for German 'parken'`() {
        val words = kindWords("nl")
        val park = words.phrases.getValue("park")
        assertEquals(QueryIntent(listOf(park), location = "Utrecht"), parseQuery("parken in Utrecht", words).intent)
        assertEquals(QueryIntent(listOf(park), nearMe = true), parseQuery("parken bij mij in de buurt", words).intent)
        assertEquals(ParsedQuery(null, "De Parken"), parseQuery("De Parken", words))
        assertEquals("PARKING", asks("parkeren", "nl"))
        assertEquals("PARKING", asks("parken", "de"))
        assertEquals("PARKING", asks("wo parken", "de"))
        assertEquals("PARKING", asks("parken", "en"))
    }

    @Test
    fun `keeps the categories' own words as they are`() {
        assertEquals("PHARMACY", asks("Drogerie", "de"))
        assertEquals("CAFE", asks("ijssalon", "nl"))
    }

    @Test
    fun `every category of the table exists here`() {
        for (language in KIND_LANGUAGES) kindWords(language)
        assertEquals(266, KIND_ROWS.size)
    }
}
