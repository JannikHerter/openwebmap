package org.openwebmap.app.core.offline.search

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File

class TextTest {
    /** The geocoder's own outputs (engine/crates/owm-search/src/text.rs writes them): the same here. */
    @Test
    fun `folds and splits like the geocoder`() {
        val file = File("../../../engine/crates/owm-search/testdata/text-vectors.json")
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
            assertEquals(input, v["latin"]!!.jsonPrimitive.contentOrNull, latin(input))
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
    fun `inner punctuation joins word parts but leaves adjacent ideographs separate`() {
        assertEquals(listOf("a", "b", "c", "abc", "𠀀", "d", "e", "de"), words("a-b/c-𠀀d’e"))
        assertEquals("a b c 𠀀 d e", normPhrase("a-b/c-𠀀d’e"))
    }

    @Test
    fun `index-guided edits find every one-edit word and prefix, including supplementary characters`() {
        val names = listOf("a", "ab", "abb", "acb", "ba", "rewe", "stiftskirche", "ä", "あ", "𠀀", "𠀀a", "a𠀀", "a界", "\uE000")
            .sortedWith(::compareBytes)
        val list = WordList(names.joinToString("\n").toByteArray())
        for ((i, name) in names.withIndex()) assertEquals(name, i, list.find(name))
        for (q in names + listOf("b", "ax", "xx", "rwee", "erwe", "stifskirch", "za𠀀", "𠀀z")) {
            val edits = oneEditAway(q, list::lettersAfter)
            val whole = edits.map { list.find(it) }.filter { it >= 0 }.toSet()
            val prefixes = edits.flatMap { list.startingWith(it) }.toSet()
            fun expected(prefix: Boolean) = names.indices.filter { editDistance(q, names[it], 1, prefix) != null }.toSet()
            assertEquals(q, expected(false), whole)
            assertEquals(q, expected(true), prefixes)
        }
    }

    @Test
    fun `splits words into the chunks of the index`() {
        assertEquals(listOf("\u0001mu", "che", "en\u0001", "hen", "mun", "nch", "unc"), trigrams("munchen"))
        assertEquals(5, trigrams("munchen").intersect(trigrams("nunchen").toSet()).size)
        assertEquals("kö", firstChars("köln", 2))
        assertNull(firstChars("ab", 3))
    }
}
