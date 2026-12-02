package org.openwebmap.app.core.offline.search

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File

class TextTest {
    /** The geocoder's own outputs (apps/geocoder/src/text.rs writes them): the same here. */
    @Test
    fun `folds and splits like the geocoder`() {
        val file = File("../../geocoder/testdata/text-vectors.json")
        val vectors = Json.parseToJsonElement(file.readText()) as JsonArray
        assert(vectors.size > 50)
        for (v in vectors) {
            v as JsonObject
            val input = v["in"]!!.jsonPrimitive.content
            fun list(k: String) = v[k]!!.jsonArray.map { it.jsonPrimitive.content }
            assertEquals(input, v["fold"]!!.jsonPrimitive.content, fold(input))
            assertEquals(input, list("words"), words(input))
            assertEquals(input, list("query_words"), wordsFolded(fold(input), false))
            assertEquals(input, v["phrase"]!!.jsonPrimitive.content, normPhrase(input))
            assertEquals(input, v["housenumber"]!!.jsonPrimitive.content, normHousenumber(input))
            assertEquals(input, v["postcode"]!!.jsonPrimitive.content, normPostcode(input))
        }
    }

    @Test
    fun `measures typos like the geocoder`() {
        assertEquals(1, editDistance("echternah", "echternach", 2, false))
        assertEquals(1, editDistance("ehcternach", "echternach", 1, false))
        assertEquals(1, editDistance("amsterdm", "amsterdam", 1, false))
        assertEquals(1, editDistance("amstedr", "amsterdam", 1, true))
        assertNull(editDistance("berlin", "bern", 1, false))
    }

    @Test
    fun `splits words into the chunks of the index`() {
        assertEquals(listOf("\u0001mu", "che", "en\u0001", "hen", "mun", "nch", "unc"), trigrams("munchen"))
        assertEquals(5, trigrams("munchen").intersect(trigrams("nunchen").toSet()).size)
        assertEquals("kö", firstChars("köln", 2))
        assertNull(firstChars("ab", 3))
    }
}
