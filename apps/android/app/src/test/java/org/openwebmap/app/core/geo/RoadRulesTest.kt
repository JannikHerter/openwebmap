package org.openwebmap.app.core.geo

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.floor
import kotlin.math.round

/** Web: roadRules.test.ts. */
class RoadRulesTest {
    @Test
    fun `knows where the signs say miles per hour`() {
        assertTrue(listOf("gb", "im", "je", "gg").all(::signsInMph))
        assertFalse(listOf("ie", "mt", "cy", "de", null).any(::signsInMph))
    }

    @Test
    fun `gives the number on the sign back whichever way the router rounded it`() {
        val signs = (5..70 step 5).toList()
        assertEquals(signs, signs.map { toMph(round(it * 1.609344)) })
        assertEquals(signs, signs.map { toMph(floor(it * 1.609344)) })
    }
}
