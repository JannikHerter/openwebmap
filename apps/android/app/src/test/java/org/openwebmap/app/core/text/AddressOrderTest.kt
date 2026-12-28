package org.openwebmap.app.core.text

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** A port of packages/shared/src/addresses.test.ts. */
class AddressOrderTest {
    private fun line(cc: String, street: String, hn: String, pc: String, city: String) =
        "${streetLine(cc, street, hn)}, ${townLine(cc, pc, city)}"

    @Test
    fun `writes addresses as each country does`() {
        assertEquals("12 rue de la Paix, 75002 Paris", line("fr", "rue de la Paix", "12", "75002", "Paris"))
        assertEquals("Calle Mayor 1, 28013 Madrid", line("es", "Calle Mayor", "1", "28013", "Madrid"))
        assertEquals("10 Downing Street, London SW1A 2AA", line("GB", "Downing Street", "10", "SW1A 2AA", "London"))
        assertEquals("1 Grafton Street, Dublin, D02 X285", line("ie", "Grafton Street", "1", "D02 X285", "Dublin"))
        assertEquals("Brīvības iela 1, Rīga, LV-1050", line("lv", "Brīvības iela", "1", "LV-1050", "Rīga"))
        assertEquals("Hauptstraße 5, 10115 Berlin", line("de", "Hauptstraße", "5", "10115", "Berlin"))
    }

    @Test
    fun `leaves out what is missing`() {
        assertEquals("rue de la Paix", streetLine("fr", "rue de la Paix", null))
        assertEquals("Cork", townLine("ie", null, "Cork"))
        assertEquals("SW1A 2AA", townLine("gb", "SW1A 2AA", null))
        assertEquals("Dam 1", streetLine(null, "Dam", "1"))
    }

    @Test
    fun `knows the same orders as the geocoder's table`() {
        val table = Json.parseToJsonElement(File("../../../engine/crates/owm-search/src/countries.json").readText()).jsonObject
        assertTrue(table.size > 50)
        for ((cc, row) in table) {
            assertEquals(cc, row.jsonObject["address"]?.jsonPrimitive?.content ?: "s n, z c", addressOrder(cc))
        }
    }
}
