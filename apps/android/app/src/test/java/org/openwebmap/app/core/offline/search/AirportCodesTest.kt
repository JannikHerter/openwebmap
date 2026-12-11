package org.openwebmap.app.core.offline.search

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** An airport's codes count as names in capitals or for the airport lookup (search.rs). */
class AirportCodesTest {
    @Test
    fun `codes count for a query in capitals or one for aerodromes`() {
        assertTrue(airportCodesCount(SearchParams("BER")))
        assertTrue(airportCodesCount(SearchParams(" EDDB ")))
        assertFalse(airportCodesCount(SearchParams("ber")))
        assertFalse(airportCodesCount(SearchParams("Ber")))
        assertFalse(airportCodesCount(SearchParams("BERLIN")))
        assertFalse(airportCodesCount(SearchParams("123")))
        val aerodromes = listOfNotNull(TagFilter.parse("aeroway:aerodrome"))
        assertTrue(airportCodesCount(SearchParams("ber", tags = aerodromes)))
    }

    @Test
    fun `an exact alternative name before the start of another (rerank)`() {
        val v = View(others = mutableListOf("berlin brandenburg airport", "ber"))
        assertEquals(0.95, rerank(RerankQuery("BER"), v), 0.0)
        assertEquals(0.75, rerank(RerankQuery("BERL"), v), 0.0)
    }

    @Test
    fun `an airport without its codes keeps its other names`() {
        val names = mapOf("default" to "Flughafen Berlin Brandenburg", "iata" to "BER", "icao" to "EDDB")
        val info = DocInfo("W1", names, null, null, IntArray(5), null, "DE", emptyMap(), null, 0, DoubleArray(0))
        assertEquals(mapOf("default" to "Flughafen Berlin Brandenburg"), info.withoutCodes().names)
        val plain = DocInfo("W2", mapOf("default" to "Berlin"), null, null, IntArray(5), null, "DE", emptyMap(), null, 0, DoubleArray(0))
        assertSame(plain, plain.withoutCodes())
    }
}
