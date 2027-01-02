package org.openwebmap.app.core.offline.search

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class AddressRulesTest {
    private val table = Json.parseToJsonElement(File("../../../engine/crates/owm-search/src/countries.json").readText()).jsonObject

    /** What an index of these countries has in its meta table. */
    private fun rules(countries: String) =
        AddressRules.parse(JsonObject(table.filterKeys { it in countries.split(' ') }).toString(), """{"francia":"fr","yunanistan":"gr"}""")

    /** The geocoder's own outputs (engine/crates/owm-search/src/search.rs writes them): the same here. */
    @Test
    fun `reads addresses like the geocoder`() {
        val vectors = Json.parseToJsonElement(File("../../../engine/crates/owm-search/testdata/address-vectors.json").readText()) as JsonArray
        assertTrue(vectors.size > 40)
        for (v in vectors.map { it.jsonObject }) {
            fun text(k: String) = v.getValue(k).jsonPrimitive.content
            fun list(e: Any?) = (e as JsonArray).map { it.jsonPrimitive.content }
            val input = text("in")
            val rules = rules(text("countries"))
            val q = QueryWords.of(input)
            assertEquals(input, text("seps"), q.seps.joinToString(""))
            assertEquals(input, list(v["postcodes"]), rules.postcodes(q).map { q.words.slice(it).joinToString(" ") })
            fun readings(e: JsonElement) = e.jsonArray.map { it.jsonArray }
                .map { Triple(it[0].jsonPrimitive.int, it[1].jsonPrimitive.contentOrNull, list(it[2])) }
            val readings = readings(v.getValue("readings"))
            assertEquals(input, readings, hnReadings(q, rules))
            val rewrites = v.getValue("rewrites").jsonArray.map { it.jsonObject }.map { r ->
                val seps = r.getValue("seps").jsonPrimitive.content.toList()
                val query = QueryWords(list(r["words"]), seps)
                val whole = r.getValue("whole").takeIf { it != JsonNull }
                if (whole != null) assertEquals(input, readings(whole), wholeReadings(query, rules))
                Rewrite(
                    query, r.getValue("same").jsonObject.mapValues { list(it.value) }, r.getValue("country").jsonPrimitive.contentOrNull, whole != null,
                    r["quarter"]?.let(::list).orEmpty(), r["postcode"]?.jsonPrimitive?.content,
                )
            }
            assertEquals(input, rewrites, rules.rewrites(q))
        }
    }

    @Test
    fun `a country named in another language`() {
        val rules = AddressRules.parse("{}", """{"almanya":"de","birlesik krallik":"gb"}""")
        assertEquals(
            Rewrite(QueryWords.of("Hauptstraße 5, Heidelberg"), emptyMap(), "de"),
            rules.rewrites(QueryWords.of("Hauptstraße 5, Heidelberg, Almanya")).single(),
        )
        assertEquals("gb", rules.rewrites(QueryWords.of("Londra Birleşik Krallık")).single().country)
        // the country itself, and a name with the word in it
        assertTrue(rules.rewrites(QueryWords.of("Almanya")).isEmpty())
        assertTrue(rules.rewrites(QueryWords.of("Almanya Caddesi")).isEmpty())
    }

    @Test
    fun `a Czech postcode is written in two halves`() {
        val q = QueryWords.of("Masarykova 5, 602 00 Brno")
        assertTrue(hnReadings(q, rules("cz")).any { it.second == "5" && it.third == listOf("masarykova", "brno") })
    }

    @Test
    fun `an index from before the rules has today's postcodes`() {
        val q = QueryWords.of("Damrak 1, 1012 LG Amsterdam")
        assertEquals(listOf(2..3), AddressRules.parse(null).postcodes(q))
        assertTrue(AddressRules.parse(null).postcodes(QueryWords.of("Hlavná 5, 811 01 Bratislava")).isEmpty())
    }
}
