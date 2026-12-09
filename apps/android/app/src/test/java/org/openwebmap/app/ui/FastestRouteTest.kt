package org.openwebmap.app.ui

import org.junit.Assert.assertEquals
import org.junit.Test

/** Which route card says "fastest" (web: DirectionsPanel.tsx `fastestIndex`). */
class FastestRouteTest {
    @Test
    fun `the quickest route, also when it is not the router's first`() {
        // Berlin Hbf → Potsdam Hbf by bike: the router's route, then the one over the B 1
        assertEquals(1, fastestIndex(listOf(107.8 * 60, 103.7 * 60, 108.5 * 60)))
        assertEquals(0, fastestIndex(listOf(600.0, 700.0)))
    }

    @Test
    fun `none for a single route, or when the next is less than a minute slower`() {
        assertEquals(-1, fastestIndex(listOf(600.0)))
        assertEquals(-1, fastestIndex(listOf(600.0, 630.0, 900.0)))
    }
}
