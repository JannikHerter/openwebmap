package org.openwebmap.app.core.offline

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat

class RouteAreasTest {
    private val ehingen = LngLat(9.75, 48.3)
    private val luxembourg = LngLat(6.1, 49.6)

    @Test
    fun `a picked rectangle snaps to whole cells and survives a restart without becoming a temporary route area`() {
        val munich = LngLat(11.57, 48.14)
        val box = OfflineBox.around(munich)
        assertEquals("h1xa", cellsName(box.cells))
        assertEquals(box, box.resize(columns = 2).resize(columns = 1))
        assertEquals(BBox(11.5, 48.0, 11.75, 48.25), box.bounds)
        val json = """{"built":"20499b179c1f53b7","bbox":[11.5,48,11.75,48.25],"cells":1,"mapBytes":11263549,"routingBytes":114493440,"routingGzBytes":45116701}"""
        val region = box.region(json, "Munich")!!
        assertEquals(56_380_250L, region.mapBytes + region.routingGzBytes)
        assertEquals(125_756_989L, region.bytes)
        assertFalse(region.searchReadable)
        assertFalse(region.isArea)
        assertEquals(region, parseRegions(encodeRegions(listOf(region))).single())
        assertNull(parseRegionList(encodeRegions(listOf(region))))
        val larger = OfflineBox.around(munich, 2, 3)
        assertNull(larger.region(json, "Wrong box"))
        assertEquals(larger, OfflineBox.fromId(larger.id))
        assertEquals(listOf(-1441, -1440, -1, 0, 1439, 1440), larger.cells.map { it - cellAt(munich) })
        assertFalse(OfflineBox.around(LngLat(-74.0, 40.7)).supported)
        assertTrue(OfflineBox.around(LngLat(-16.25, 28.47)).supported) // Tenerife
        assertFalse(OfflineBox.around(LngLat(-12.0, 32.0)).supported) // the sea before Morocco
        assertNull(OfflineBox.fromId("box-${cellAt(munich)}-16-17"))
    }

    @Test
    fun `cells are named as the server names them`() {
        // (apps/places/src/offline-corridor.ts cellsName of the same three points)
        assertEquals("b3fz-h313-h8ko", cellsName(listOf(cellAt(luxembourg), cellAt(ehingen), cellAt(LngLat(-0.1, -0.1)))))
        val box = OfflineRegion(cells = listOf(cellAt(ehingen))).coverageBoxes().single()
        assertEquals(9.75, box.west, 1e-9)
        assertEquals(48.25, box.south, 1e-9)
        assertEquals(10.0, box.east, 1e-9)
        assertEquals(48.5, box.north, 1e-9)
    }

    @Test
    fun `the cells within 5 km of the route`() {
        // 9.6 → 10.0 E along 48.3 N: 5 km either way reaches 9.53 and 10.07 E, 48.255 and 48.345 N
        val cells = cellsAlong(listOf(LngLat(9.6, 48.3), LngLat(10.0, 48.3)))
        val row = cellAt(ehingen) / 1440
        assertEquals(listOf(758, 759, 760).map { row * 1440 + it }, cells)
        // 4 km from the cell's southern edge: the cells south of it too
        assertEquals(6, cellsAlong(listOf(LngLat(9.6, 48.29), LngLat(10.0, 48.29))).size)
    }

    @Test
    fun `a route too long for one area gets the cells of its beginning`() {
        val long = listOf(LngLat(6.0, 48.3), LngLat(14.0, 48.3))
        val cells = cellsAlong(long, max = 10)
        assertTrue(cells.size <= 10)
        assertTrue(OfflineRegion(cells = cells).coverageBoxes().all { it.east < 9.0 })
        assertEquals(cells.sorted(), cells)
    }

    @Test
    fun `an area holds what its cells hold, not its box`() {
        // two cells on a diagonal: their box holds the other two cells as well
        val a = cellAt(ehingen)
        val b = cellAt(LngLat(10.1, 48.6))
        val area = areaRegion(listOf(b, a), info())!!
        assertTrue(area.isArea)
        assertEquals(listOf(a, b), area.cells)
        assertTrue(area.contains(ehingen))
        assertFalse(area.contains(LngLat(10.1, 48.3)))
        assertEquals(listOf(BBox(9.75, 48.25, 10.0, 48.5), BBox(10.0, 48.5, 10.25, 48.75)), area.coverageBoxes())
        assertEquals(listOf(area.bounds), area.copy(cells = emptyList()).coverageBoxes())
        assertEquals(areaId(listOf(a, b)), area.id)
        assertTrue(isRegionId(area.id))
    }

    @Test
    fun `panning past a downloaded town keeps its map in a gap between route cells`() {
        val town = OfflineRegion(bbox = listOf(7.25, 51.75, 7.5, 52.0))
        val cells = cellsAlong(listOf(LngLat(7.1, 50.1), LngLat(9.1, 52.1)))
        val route = areaRegion(cells, info().copy(bbox = listOf(7.0, 50.0, 9.25, 52.25)))!!
        val maps = listOf(town, route)
        assertSame(town, regionNear(maps, LngLat(7.251, 51.83)))
        assertSame(town, regionNear(maps, LngLat(7.249, 51.83)))
        // Just beyond the last route cell, the route's map is nearer.
        assertSame(route, regionNear(maps, LngLat(9.251, 52.1)))
    }

    @Test
    fun `an answer that is no area is none`() {
        val cells = listOf(cellAt(ehingen))
        assertNull(areaRegion(cells, info().copy(built = "../x")))
        assertNull(areaRegion(cells, info().copy(mapBytes = 0)))
        assertNull(areaRegion(cells, info().copy(routingGzBytes = 0)))
        assertNull(areaRegion(cells, info().copy(bbox = emptyList())))
        assertNull(areaRegion(emptyList(), info()))
    }

    @Test
    fun `the route is held by a region or an area that has all of it`() {
        val route = listOf(LngLat(9.6, 48.3), LngLat(9.9, 48.3))
        val bw = OfflineRegion("bw", "BW", listOf(7.5, 47.5, 10.5, 49.8), mapBytes = 1, routingBytes = 1, built = "b1")
        val area = areaRegion(cellsAlong(route), info())!!
        assertSame(area, coveredBy(listOf(area), route))
        // a region first, though the area is smaller (all its roads, its extra POIs)
        assertSame(bw, coveredBy(listOf(area, bw), route))
        assertSame(bw, regionAt(listOf(area, bw), route[0]))
        assertSame(bw, coveredBy(listOf(bw, area), route + LngLat(10.4, 49.0)))
        assertNull(coveredBy(listOf(area), route + LngLat(10.4, 49.0)))
        assertNull(coveredBy(listOf(bw), emptyList()))
    }

    @Test
    fun `three areas are kept, none unused for 8 days`() {
        val day = 24 * 60 * 60 * 1000L
        val now = 100 * day
        fun used(daysAgo: Double, n: Int) = RouteArea(areaRegion(listOf(n), info())!!, now - (daysAgo * day).toLong())
        val areas = listOf(used(1.0, 1), used(7.9, 2), used(8.1, 3), used(0.0, 4), used(3.0, 5))
        assertEquals(listOf(4, 1, 5), areasKept(areas, now).map { it.region.cells.single() })
        assertEquals(listOf(4, 1, 5, 2), areasKept(areas, now, kept = 9).map { it.region.cells.single() })
    }

    @Test
    fun `a region of the server's list is never an area`() {
        val list = parseRegionList(
            """{"regions":[{"id":"bw","name":"BW","bbox":[7.5,47.5,10.5,49.8],"mapBytes":1,"routingBytes":1,"built":"b1","cells":[1,2]}]}""",
        )!!
        assertFalse(list.single().isArea)
        assertTrue(list.single().contains(ehingen))
    }

    private fun info() = AreaInfo(built = "0123456789abcdef", bbox = listOf(9.75, 48.25, 10.25, 48.75), mapBytes = 10, routingBytes = 20, routingGzBytes = 8)
}
