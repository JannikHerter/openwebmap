package org.openwebmap.app.core.geo

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A port of the web app's map/buildings3d.test.ts (`inPolygon` is tested with the LEZ). */
class BuildingPartsTest {
    private fun box(w: Double, s: Double, e: Double, n: Double) =
        listOf(LngLat(w, s), LngLat(e, s), LngLat(e, n), LngLat(w, n), LngLat(w, s))

    @Test
    fun `finds a part inside a building and ignores one next to it`() {
        val grid = indexPoints(listOf(LngLat(6.9581, 50.9411)))
        assertTrue(containsAny(listOf(listOf(box(6.958, 50.941, 6.9583, 50.9413))), grid))
        assertFalse(containsAny(listOf(listOf(box(6.9585, 50.941, 6.9588, 50.9413))), grid))
    }

    @Test
    fun `finds parts of a building that spans several grid cells`() {
        val grid = indexPoints(listOf(LngLat(6.9651, 50.9455)))
        assertTrue(containsAny(listOf(listOf(box(6.95, 50.94, 6.97, 50.95))), grid))
    }

    @Test
    fun `respects courtyards and west and south coordinates`() {
        val yard = listOf(box(-1.0, -1.0, 1.0, 1.0), box(-0.5, -0.5, 0.5, 0.5))
        assertFalse(containsAny(listOf(yard), indexPoints(listOf(LngLat(0.0, 0.0)))))
        assertTrue(containsAny(listOf(yard), indexPoints(listOf(LngLat(-0.75, -0.75)))))
    }

    @Test
    fun `handles empty geometry`() {
        assertFalse(containsAny(emptyList(), indexPoints(listOf(LngLat(0.0, 0.0)))))
    }

    @Test
    fun `the outlines with parts in them, by id`() {
        val cathedral = TileBuilding(1, part = false, listOf(listOf(box(6.957, 50.941, 6.959, 50.942))))
        val tower = TileBuilding(2, part = true, listOf(listOf(box(6.9575, 50.9412, 6.9578, 50.9415))))
        val house = TileBuilding(3, part = false, listOf(listOf(box(6.96, 50.941, 6.9602, 50.9412))))
        val noId = TileBuilding(null, part = false, listOf(listOf(box(6.957, 50.941, 6.959, 50.942))))
        assertEquals(setOf(1L), outlinesWithParts(listOf(cathedral, tower, house, noId)))
        assertEquals(emptySet<Long>(), outlinesWithParts(listOf(cathedral, house)))
    }
}
