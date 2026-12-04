package org.openwebmap.app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** A port of the web app's map/indoor.test.ts, plus the stored layer choice. */
class MapLayersTest {
    @Test
    fun `splits level lists and sorts them, lowest first`() {
        assertEquals(listOf("-1", "0", "1", "2", "3"), levelsOf(listOf("0", "-1;0", "1", "", "2;3", "1")))
    }

    @Test
    fun `shows the chosen level if it is here, else the ground floor, else the lowest`() {
        assertEquals("2", shownLevel(listOf("0", "1", "2"), "2"))
        assertEquals("0", shownLevel(listOf("-1", "0", "1"), "5"))
        assertEquals("1", shownLevel(listOf("1", "2"), "5"))
        assertNull(shownLevel(emptyList(), "0"))
    }

    @Test
    fun `a year the archive does not have is the current imagery`() {
        assertEquals(0, MapLayers(imageryYear = 2017).checked().imageryYear)
        assertEquals(2020, MapLayers(imageryYear = 2020).checked().imageryYear)
    }

    @Test
    fun `names the style groups that are on`() {
        assertEquals(setOf("terrain", "indoor"), MapLayers(terrain = true, indoor = true, contours = true).styleGroups)
    }
}
