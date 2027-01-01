package org.openwebmap.app.core.model

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Ports apps/web/src/search/intent.test.ts, against the same eval set. */
class QueryIntentTest {
    @Test
    fun `normalizes phrases across punctuation, spacing and accents`() {
        assertEquals("station service", normalizeQuery(" STATION-Service "))
        assertEquals("ouvert 24h/24", normalizeQuery("Ouvert 24h/24"))
        assertEquals("pres d'ici", normalizeQuery("Pres d'ici"))
        assertEquals("station service", normalizeQuery("station -- service"))
        assertEquals("open now", normalizeQuery(" open\t now\n"))
        assertEquals("cafe strasse", normalizeQuery("Café–Straße"))
        assertEquals("lodz", normalizeQuery("Łódź"))
        assertEquals("kobenhavn", normalizeQuery("København"))
        assertEquals("", normalizeQuery("  -- "))
        assertEquals("", normalizeQuery(""))
    }

    @Test
    fun `understands the queries of the eval set as the web app does`() {
        val cases = Json.parseToJsonElement(File("../../web/src/search/intent-cases.json").readText()) as JsonArray
        assertTrue(cases.size >= 80)
        val words = kindWords("en")
        val kinds = words.phrases.values.associateBy { it.toString().lowercase() }
        fun intentOf(want: JsonObject): QueryIntent {
            fun list(k: String) = want[k]?.jsonArray?.map { it.jsonPrimitive.content } ?: emptyList()
            return QueryIntent(
                categories = list("categories").map { id -> kinds[id] ?: Category.valueOf(id.uppercase()) },
                cuisine = want["cuisine"]?.jsonPrimitive?.content?.let { id -> Cuisine.entries.first { it.id == id } },
                filters = list("filters").map { id -> Filter.entries.first { it.id == id } },
                nearMe = want["nearMe"]?.jsonPrimitive?.boolean ?: false,
                nearest = want["nearest"]?.jsonPrimitive?.boolean ?: false,
                location = want["location"]?.jsonPrimitive?.content,
                notes = list("notes").map { id -> Note.entries.first { it.id == id } },
            )
        }
        for (c in cases) {
            c as JsonObject
            val q = c["q"]!!.jsonPrimitive.content
            val parsed = parseQuery(q, c["lang"]?.jsonPrimitive?.content?.let(::kindWords) ?: words)
            assertEquals(q, (c["intent"] as? JsonObject)?.let(::intentOf), parsed.intent)
            (c["guess"] as? JsonObject)?.let { assertEquals(q, intentOf(it), parsed.guess) }
            c["search"]?.jsonPrimitive?.content?.let { assertEquals(q, it, parsed.searchText) }
        }
    }

    @Test
    fun `takes a begun modifier at the end as the whole one`() {
        assertEquals(true, parseQuery("pizza near m").intent?.nearMe)
        assertEquals(listOf(Filter.OPEN), parseQuery("Café geöf").intent?.filters)
        assertEquals(true, parseQuery("Apotheke in der N").intent?.nearMe)
        assertNull(parseQuery("pizza n").intent)
        assertNull(parseQuery("pizza in").intent?.location)
    }

    @Test
    fun `filters check the places' tags and name, and ask the geocoder for the same`() {
        assertTrue(matchesIntent("Slice it!", mapOf("cuisine" to "italian;pizza"), Cuisine.PIZZA, emptyList()))
        assertTrue(matchesIntent("Pizzeria Bürgerhof", emptyMap(), Cuisine.PIZZA, emptyList()))
        // a related cuisine tag doesn't hide the name; umlauts kept; a three-letter word whole
        assertTrue(matchesIntent("Pizza Licata", mapOf("cuisine" to "italian"), Cuisine.PIZZA, emptyList()))
        assertTrue(!matchesIntent("Bürgerhof", mapOf("cuisine" to "german"), Cuisine.BURGER, emptyList()))
        assertTrue(!matchesIntent("Bürgerstuben", emptyMap(), Cuisine.BURGER, emptyList()))
        assertTrue(matchesIntent("Burgerladen", emptyMap(), Cuisine.BURGER, emptyList()))
        assertTrue(!matchesIntent("Visconti", emptyMap(), Cuisine.SEAFOOD, emptyList()))
        assertTrue(!matchesIntent("Gasthaus Fischer", mapOf("cuisine" to "german"), Cuisine.SEAFOOD, emptyList()))
        assertTrue(matchesIntent("Vis & Meer", emptyMap(), Cuisine.SEAFOOD, emptyList()))
        assertTrue(matchesIntent("Döner Palast", emptyMap(), Cuisine.KEBAB, emptyList()))
        assertTrue(!matchesIntent("Gaffel am Dom", mapOf("cuisine" to "regional"), Cuisine.PIZZA, emptyList()))
        assertTrue(matchesIntent("x", mapOf("diet:vegan" to "only"), null, listOf(Filter.VEGAN)))
        assertTrue(!matchesIntent("x", mapOf("diet:vegan" to "no"), null, listOf(Filter.VEGAN)))
        assertTrue(!matchesIntent("x", mapOf("outdoor_seating" to "yes", "wheelchair" to "limited"), null, listOf(Filter.OUTDOOR, Filter.WHEELCHAIR)))
        assertTrue(matchesIntent("x", emptyMap(), null, listOf(Filter.OPEN)))
        assertTrue(matchesIntent("x", mapOf("opening_hours" to "24/7"), null, listOf(Filter.ALL_DAY)))
        assertTrue(!matchesIntent("x", mapOf("opening_hours" to "24/7; Dec 25 off"), null, listOf(Filter.ALL_DAY)))
        assertEquals(
            listOf("cuisine:pizza", "diet:vegan:yes,only|cuisine:vegan"),
            extraParams(Cuisine.PIZZA, listOf(Filter.OPEN, Filter.VEGAN)),
        )
    }
}
