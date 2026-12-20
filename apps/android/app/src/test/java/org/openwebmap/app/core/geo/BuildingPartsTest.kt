package org.openwebmap.app.core.geo

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A port of the web app's map/buildings3d.test.ts (`inPolygon` is tested with the LEZ). */
class BuildingPartsTest {
    private fun containsAny(polygons: List<List<List<LngLat>>>, grid: PointGrid) =
        containsAny(polygons, grid, LngLat::lon, LngLat::lat)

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
        assertEquals(setOf(1L), outlinesWithParts(listOf(cathedral, tower, house, noId), LngLat::lon, LngLat::lat))
        assertEquals(emptySet<Long>(), outlinesWithParts(listOf(cathedral, house), LngLat::lon, LngLat::lat))
    }

    @Test
    fun `reads tile vertices directly and respects courtyards in a multipolygon`() {
        class Vertex(val x: Double, val y: Double)
        fun ring(w: Double, e: Double) = box(w, 50.940, e, 50.942).map { Vertex(it.lon, it.lat) }
        val wing = listOf(ring(6.950, 6.951))
        val outer = ring(6.956, 6.959)
        val yard = box(6.957, 50.9402, 6.958, 50.9418).map { Vertex(it.lon, it.lat) }
        val tower = TileBuilding(1, true, listOf(listOf(ring(6.9573, 6.9577))))
        val full = TileBuilding(2, false, listOf(wing, listOf(outer)))
        val courtyard = TileBuilding(3, false, listOf(wing, listOf(outer, yard)))
        assertEquals(setOf(2L), outlinesWithParts(listOf(tower, courtyard, full), Vertex::x, Vertex::y))
        // In the absence of parts the outlines' coordinates need never be read.
        val unused: (Vertex) -> Double = { error("read an outline without parts") }
        assertTrue(outlinesWithParts(listOf(full, courtyard), unused, unused).isEmpty())
    }
}
