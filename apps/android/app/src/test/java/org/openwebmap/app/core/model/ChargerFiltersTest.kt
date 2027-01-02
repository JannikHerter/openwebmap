package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A port of the web app's charging/filters.test.ts. */
class ChargerFiltersTest {
    private fun on(vararg f: ChargerFilter) = f.toSet()

    @Test
    fun `reads the usual ways of writing power`() {
        assertEquals(22.0, maxPowerKw(mapOf("socket:type2:output" to "22 kW")), 1e-9)
        assertEquals(150.0, maxPowerKw(mapOf("socket:type2_combo:output" to "150kW")), 1e-9)
        assertEquals(11.0, maxPowerKw(mapOf("charging_station:output" to "11000 W")), 1e-9)
        assertEquals(22.0, maxPowerKw(mapOf("socket:type2:output" to "11 kW;22 kW")), 1e-9)
        assertEquals(3.7, maxPowerKw(mapOf("socket:type2:output" to "3,7 kW")), 1e-9)
    }

    @Test
    fun `ignores other tags`() {
        assertEquals(0.0, maxPowerKw(mapOf("name" to "150 kW Station", "socket:type2" to "2")), 1e-9)
    }

    private val dc = mapOf("socket:type2_combo" to "4", "socket:type2_combo:output" to "150 kW")
    private val ac = mapOf("socket:type2" to "2", "socket:type2:output" to "22 kW")

    @Test
    fun `shows everything without filters, even without tags`() {
        assertTrue(matchesCharger(emptyMap(), on()))
    }

    @Test
    fun `matches any of the chosen plugs`() {
        assertTrue(matchesCharger(dc, on(ChargerFilter.CCS)))
        assertFalse(matchesCharger(ac, on(ChargerFilter.CCS)))
        assertTrue(matchesCharger(ac, on(ChargerFilter.CCS, ChargerFilter.TYPE2)))
    }

    @Test
    fun `treats socket=no as no socket`() {
        assertFalse(matchesCharger(mapOf("socket:chademo" to "no"), on(ChargerFilter.CHADEMO)))
    }

    @Test
    fun `combines plug and fast charging`() {
        assertTrue(matchesCharger(dc, on(ChargerFilter.CCS, ChargerFilter.FAST)))
        assertFalse(matchesCharger(ac, on(ChargerFilter.TYPE2, ChargerFilter.FAST)))
        val mixed = ac + dc + ("socket:type2_combo:output" to "50 kW")
        assertFalse(matchesCharger(mixed, on(ChargerFilter.TYPE2, ChargerFilter.FAST)))
        assertTrue(matchesCharger(mixed, on(ChargerFilter.TYPE2, ChargerFilter.CCS, ChargerFilter.FAST)))
        assertTrue(matchesCharger(mixed, on(ChargerFilter.FAST)))
    }

    @Test
    fun `uses the station rating or DC fallback only for sockets without an output`() {
        val both = mapOf("socket:type2" to "1", "socket:chademo" to "1")
        val type2 = on(ChargerFilter.TYPE2, ChargerFilter.FAST)
        assertFalse(matchesCharger(both, type2))
        assertTrue(matchesCharger(both, on(ChargerFilter.CHADEMO, ChargerFilter.FAST)))
        val rated = mapOf("socket:type2_cable" to "1", "charging_station:output" to "50 kW")
        assertTrue(matchesCharger(rated, type2))
        assertFalse(matchesCharger(rated + ("socket:type2_cable:output" to "22 kW"), type2))
    }

    @Test
    fun `counts a DC plug without a power tag as fast, a tagged slow one not`() {
        assertTrue(matchesCharger(mapOf("socket:type2_combo" to "2"), on(ChargerFilter.FAST)))
        assertFalse(matchesCharger(mapOf("socket:type2_combo" to "1", "charging_station:output" to "24 kW"), on(ChargerFilter.FAST)))
    }

    @Test
    fun `knows which filters the data can answer`() {
        assertTrue(hasChargerData(mapOf("socket:type2" to "2"), ChargerFilter.TYPE2))
        assertFalse(hasChargerData(mapOf("socket:type2" to "2"), ChargerFilter.CHADEMO))
        assertFalse(hasChargerData(mapOf("socket:type2" to "2"), ChargerFilter.FAST))
    }

    @Test
    fun `hides stations without data while a filter is on`() {
        assertFalse(matchesCharger(emptyMap(), on(ChargerFilter.FAST)))
        assertFalse(matchesCharger(emptyMap(), on(ChargerFilter.TYPE2)))
    }
}
