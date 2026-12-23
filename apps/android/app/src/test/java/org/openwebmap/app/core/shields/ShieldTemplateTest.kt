package org.openwebmap.app.core.shields

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import java.io.File

/** The offline road shields (web: src/map/nativeStyle.test.ts checks what the layers draw). */
class ShieldTemplateTest {
    private val template = File("src/main/assets/style/local-shields.json").readText()

    private fun ids(layers: JsonArray) = layers.map { it.jsonObject.getValue("id").jsonPrimitive.content }

    @Test
    fun `three layers per country and the neutral one on top, every placeholder filled in`() {
        val layers = fillShieldTemplate(template, listOf("de", "be", "gb"))
        assertEquals(
            listOf("de", "be", "gb").flatMap { listOf("roads_shields_${it}_3", "roads_shields_${it}_2", "roads_shields_$it") } + "roads_shields",
            ids(layers),
        )
        val json = layers.toString()
        assertFalse("owm:" in json)
        // Germany's Autobahn, Belgium's N roads and the British trunk roads
        for (look in listOf("shield-blue-hex", "shield-blue", "shield-green-gold")) assertTrue(look, "\"$look\"" in json)
        // the neutral shields are for roads in none of the three
        val filter = layers.last().jsonObject.getValue("filter").jsonArray.last().jsonArray
        assertEquals("!", filter[0].jsonPrimitive.content)
        assertEquals(1 + 3, filter[1].jsonArray.size)
    }

    @Test
    fun `without a country everything is neutral`() {
        // Andorra has no source for its signs
        for (countries in listOf(emptyList(), listOf("ad"))) {
            val layers = fillShieldTemplate(template, countries)
            assertEquals(listOf("roads_shields"), ids(layers))
            assertTrue("""["!",["any"]]""" in layers.toString())
        }
    }

    @Test
    fun `the countries near the middle of the map, its own first`() {
        assertEquals("de", shieldCountriesAround(LngLat(6.96, 50.94)).first())
        assertEquals(setOf("de", "be", "nl", "lu"), shieldCountriesAround(LngLat(6.96, 50.94)).toSet())
        assertEquals(listOf("ie"), shieldCountriesAround(LngLat(-8.5, 52.3)))
        // zoomed out far, no more than four
        val europe = shieldCountriesAround(LngLat(13.4, 52.5), BBox(-20.0, 35.0, 40.0, 70.0))
        assertEquals("de", europe.first())
        assertEquals(SHIELD_SEATS, europe.size)
        // the middle of the sea
        assertEquals(emptyList<String>(), shieldCountriesAround(LngLat(-20.0, 48.0)))
    }

    @Test
    fun `a download's box`() {
        // Austria: the box has much of Germany and Slovenia too
        assertTrue(shieldCountries(BBox(9.5, 46.3, 17.2, 49.1)).containsAll(listOf("at", "de")))
        assertEquals(listOf("is"), shieldCountries(BBox(-24.6, 63.3, -13.4, 66.6)))
    }
}
