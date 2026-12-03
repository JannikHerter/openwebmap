package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** A port of the web app's directions/fuel.test.ts. */
class FuelTest {
    private fun at(kmh: Double) = listOf(
        Maneuver(type = 1, instruction = "", lengthM = 100_000.0, timeS = 100 / kmh * 3600, beginShapeIndex = 0, endShapeIndex = 1),
    )

    @Test
    fun `is lowest at country-road speeds and grows on fast motorways`() {
        val country = energyEstimate(at(80.0), false).amount
        val fast = energyEstimate(at(140.0), false).amount
        assertEquals(5.47, country, 0.05)
        assertTrue(fast > country * 1.4)
        assertEquals(country * 2.31, energyEstimate(at(80.0), false).co2Kg!!, 1e-5)
        assertEquals(17.0, energyEstimate(at(100.0), true).amount, 0.5)
    }
}
