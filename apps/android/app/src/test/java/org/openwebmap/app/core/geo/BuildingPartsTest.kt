package org.openwebmap.app.core.geo

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.atan
import kotlin.math.sinh
import kotlin.random.Random

/** The web app's map/buildings3d.test.ts, and the lookups per group (`inPolygon` is tested with the LEZ). */
class BuildingPartsTest {
    private fun box(w: Double, s: Double, e: Double, n: Double) =
        listOf(LngLat(w, s), LngLat(e, s), LngLat(e, n), LngLat(w, n), LngLat(w, s))

    private fun outline(id: Long, vararg polygons: List<List<LngLat>>) = TileOutline(id, polygons.toList())

    private fun inside(polygons: List<List<List<LngLat>>>, vararg points: LngLat): Set<LngLat> {
        val hits = HashSet<LngLat>()
        PointGrid(points.toList()).forEachIn(polygons, LngLat::lon, LngLat::lat) { hits.add(it) }
        return hits
    }

    /** The scan of a view: every group is asked about once, as the map does it. Counts what is read. */
    private inner class View(val outlines: PartOutlines = PartOutlines()) {
        var asked = 0
        var read = 0

        fun scan(tiles: List<TileOutline<LngLat>>, parts: Set<LngLat>, groups: Int = Int.MAX_VALUE, far: Boolean = false): Set<Long> {
            // These tests isolate the spatial index and caching. Each synthetic
            // point stands for a part large enough to replace its outline.
            outlines.load(parts.map { TilePart(it, far, 1.0, ground = true) })
            goOn(tiles, groups)
            return outlines.outlines
        }

        fun goOn(tiles: List<TileOutline<LngLat>>, groups: Int = Int.MAX_VALUE, sure: Boolean = true) {
            for (group in outlines.waiting.take(groups)) look(group, tiles, sure)
        }

        private fun look(group: PartGroup, tiles: List<TileOutline<LngLat>>, sure: Boolean) {
            asked++
            val known = outlines.read(group)
            // MapLibre's index: the outlines that touch the box (here: whose own box does)
            val near = tiles.filter { o -> o.id !in known && o.polygons.any { rings -> touches(rings[0], group.box) } }
            read += near.size
            outlines.found(group, near, sure, LngLat::lon, LngLat::lat)
        }

        private fun touches(ring: List<LngLat>, b: BBox) = ring.minOf { it.lon } <= b.east && ring.maxOf { it.lon } >= b.west &&
            ring.minOf { it.lat } <= b.north && ring.maxOf { it.lat } >= b.south
    }

    /** A place on the grid of the tiles of zoom 14, steps from Köln's centre. */
    private fun step(x: Double, y: Double): LngLat {
        val world = 4096.0 * (1 shl 14)
        val north = Math.PI * (1 - 2 * (22_490_000 + y) / world)
        return LngLat((34_852_000 + x) / world * 360 - 180, Math.toDegrees(atan(sinh(north))))
    }

    /** What the web app does: every part against every outline. */
    private fun everything(tiles: List<TileOutline<LngLat>>, parts: Set<LngLat>): Set<Long> =
        tiles.filter { inside(it.polygons, *parts.toTypedArray()).isNotEmpty() }.mapTo(HashSet()) { it.id }

    @Test
    fun `finds a part inside a building and ignores one next to it`() {
        val part = LngLat(6.9581, 50.9411)
        assertEquals(setOf(part), inside(listOf(listOf(box(6.958, 50.941, 6.9583, 50.9413))), part))
        assertTrue(inside(listOf(listOf(box(6.9585, 50.941, 6.9588, 50.9413))), part).isEmpty())
    }

    @Test
    fun `finds parts of a building that spans several grid cells`() {
        val part = LngLat(6.9651, 50.9455)
        assertEquals(setOf(part), inside(listOf(listOf(box(6.95, 50.94, 6.97, 50.95))), part))
    }

    @Test
    fun `respects courtyards and west and south coordinates`() {
        val yard = listOf(box(-1.0, -1.0, 1.0, 1.0), box(-0.5, -0.5, 0.5, 0.5))
        val wing = LngLat(-0.75, -0.75)
        assertEquals(setOf(wing), inside(listOf(yard), LngLat(0.0, 0.0), wing))
    }

    @Test
    fun `handles empty geometry`() {
        assertTrue(inside(emptyList(), LngLat(0.0, 0.0)).isEmpty())
        assertTrue(inside(listOf(emptyList(), listOf(emptyList())), LngLat(0.0, 0.0)).isEmpty())
        assertNull(tilePart(emptyList(), LngLat::lon, LngLat::lat))
        assertNull(tilePart(listOf(listOf(emptyList())), LngLat::lon, LngLat::lat))
    }

    @Test
    fun `a part is where its outer ring's vertices are on average`() {
        val part = tilePart(listOf(listOf(box(1.0, 1.0, 2.0, 3.0), box(1.4, 1.4, 1.6, 1.6))), LngLat::lon, LngLat::lat)
        assertEquals(LngLat(1.4, 1.8), part?.at) // the closing vertex counts twice, as on the web
    }

    @Test
    fun `a porch, upper storey or duplicate tile does not hollow out a building`() {
        val house = outline(1, listOf(box(0.0, 0.0, 0.001, 0.001)))
        val slice = outline(1, listOf(box(0.0, 0.0, 0.0004, 0.001)))
        val view = View()
        fun part(id: String, from: Double, to: Double, elevated: Boolean = false) =
            checkNotNull(tilePart(listOf(listOf(box(from, 0.0, to, 0.001))), LngLat::lon, LngLat::lat, id, elevated))
        fun scan(vararg parts: TilePart): Set<Long> {
            view.outlines.load(parts.toList())
            view.goOn(listOf(slice, house))
            return view.outlines.outlines
        }
        val porch = part("a", 0.0, 0.0003)
        val wing = part("b", 0.0003, 0.0006)
        assertTrue(scan(porch, part("a", 0.0, 0.00025)).isEmpty())
        assertTrue(scan(part("c", 0.0, 0.0009, elevated = true)).isEmpty())
        assertEquals(setOf(1L), scan(porch, wing))
        assertTrue("unloading the wing restores the house", scan(porch).isEmpty())
        assertEquals(setOf(1L), scan(part("a", 0.0, 0.0005)))
    }

    @Test
    fun `a vertex off the grid of zoom 14 is from a tile of zoom 15`() {
        fun far(vararg ring: LngLat) = tilePart(listOf(listOf(ring.toList())), LngLat::lon, LngLat::lat)?.far
        assertEquals(true, far(step(0.0, 0.0), step(3.0, 0.0), step(3.0, 4.0), step(0.0, 0.0)))
        assertEquals(false, far(step(0.0, 0.0), step(2.5, 0.0), step(3.0, 4.0), step(0.0, 0.0)))
        assertEquals(false, far(step(0.0, 0.0), step(3.0, 0.0), step(3.0, 4.5), step(0.0, 0.0)))
    }

    @Test
    fun `the outlines with parts in them, by id`() {
        val cathedral = outline(1, listOf(box(6.957, 50.941, 6.959, 50.942)))
        val house = outline(3, listOf(box(6.96, 50.941, 6.9602, 50.9412)))
        val tower = LngLat(6.9576, 50.9413)
        assertEquals(setOf(1L), View().scan(listOf(cathedral, house), setOf(tower)))
        val none = View()
        assertEquals(emptySet<Long>(), none.scan(listOf(cathedral, house), emptySet()))
        assertEquals("nothing is asked for without parts", 0, none.asked)
    }

    @Test
    fun `a merged outline is read once, and marks its houses for all groups in it`() {
        // z14: the houses of a tile are one feature with hundreds of polygons
        val houses = (0 until 40).map { listOf(box(6.90 + it * 0.002, 50.94, 6.901 + it * 0.002, 50.941)) }
        val merged = TileOutline(7, houses)
        val parts = (0 until 40).mapTo(HashSet()) { LngLat(6.9005 + it * 0.002, 50.9405) }
        val view = View()
        assertEquals(setOf(7L), view.scan(listOf(merged), parts))
        assertEquals(40, view.asked)
        assertEquals(1, view.read)
    }

    @Test
    fun `a building across a tile's edge stays flat when one of the tiles goes`() {
        fun big(w: Double, e: Double) = (0..50).map { LngLat(w + (e - w) * it / 50, 50.94) } +
            listOf(LngLat(e, 50.942), LngLat(w, 50.942), LngLat(w, 50.94))
        // both tiles hold a copy with the same id, each cut at the edge
        val west = outline(5, listOf(big(6.950, 6.9555)))
        val east = outline(5, listOf(big(6.9545, 6.960)))
        val westPart = LngLat(6.951, 50.941)
        val eastPart = LngLat(6.959, 50.941)
        val view = View()
        assertEquals(setOf(5L), view.scan(listOf(west, east), setOf(westPart, eastPart)))
        assertEquals(setOf(5L), view.scan(listOf(east), setOf(eastPart)))
        assertEquals(emptySet<Long>(), view.scan(emptyList(), emptySet()))
    }

    @Test
    fun `an id that means a merged outline at one zoom and a plain house at the next stands up again`() {
        val merged = outline(9, listOf(box(6.95, 50.94, 6.951, 50.941)), listOf(box(6.96, 50.94, 6.961, 50.941)))
        val house = outline(9, listOf(box(6.95, 50.94, 6.951, 50.941)))
        val church = outline(10, listOf(box(6.96, 50.94, 6.961, 50.941)))
        val view = View()
        assertEquals(setOf(9L), view.scan(listOf(merged), setOf(LngLat(6.9605, 50.9405))))
        assertEquals(setOf(10L), view.scan(listOf(house, church), setOf(LngLat(6.96051, 50.94051))))
    }

    @Test
    fun `a part at the same place in the tiles of two zooms gets the outline shown`() {
        val tower = setOf(LngLat(6.9502, 50.9402))
        val merged = listOf(outline(1, listOf(box(6.950, 50.940, 6.9505, 50.9405)), listOf(box(6.96, 50.94, 6.961, 50.941))))
        val church = listOf(outline(2, listOf(box(6.950, 50.940, 6.9505, 50.9405))))
        val view = View()
        assertEquals(setOf(2L), view.scan(church, tower))
        assertEquals(setOf(1L), view.scan(merged, tower, far = true))
        assertEquals("until it is looked up again", setOf(1L), view.scan(church, tower, groups = 0))
        assertEquals(setOf(2L), view.scan(church, tower))
    }

    @Test
    fun `a merged outline that reaches into a tile of zoom 15 is forgotten with its own tile`() {
        val part = step(5.0, 5.0)
        val merged = outline(1, listOf(listOf(step(0.0, 0.0), step(9.0, 0.0), step(9.0, 9.0), step(0.0, 9.0), step(0.0, 0.0))))
        val church = outline(2, listOf(listOf(step(1.5, 1.0), step(8.0, 1.0), step(8.0, 8.0), step(1.5, 8.0), step(1.5, 1.0))))
        val view = View()
        assertEquals(setOf(1L, 2L), view.scan(listOf(merged, church), setOf(part)))
        assertEquals(setOf(2L), view.scan(listOf(church), setOf(part)))
    }

    @Test
    fun `moving on asks only about the new parts, and again about those without an outline or of zoom 14`() {
        val a = outline(1, listOf(box(6.950, 50.940, 6.9505, 50.9405)))
        val b = outline(2, listOf(box(6.970, 50.940, 6.9705, 50.9405)))
        val inA = LngLat(6.9502, 50.9402)
        val inB = LngLat(6.9702, 50.9402)
        val alone = LngLat(6.9602, 50.9402)
        val view = View()
        assertEquals(setOf(1L), view.scan(listOf(a), setOf(inA, alone)))
        assertEquals(2, view.asked)
        assertEquals(setOf(1L, 2L), view.scan(listOf(a, b), setOf(inA, alone, inB)))
        assertEquals("alone and inB", 4, view.asked)
        assertEquals(setOf(1L, 2L), view.scan(listOf(a, b), setOf(inA, inB), far = true))
        assertEquals(6, view.asked)
    }

    @Test
    fun `what a moving map missed is asked for again when it stands still`() {
        val tiles = listOf(outline(1, listOf(box(6.950, 50.940, 6.9505, 50.9405))), outline(2, listOf(box(6.970, 50.940, 6.9705, 50.9405))))
        val parts = setOf(LngLat(6.9502, 50.9402), LngLat(6.9702, 50.9402))
        val view = View()
        view.scan(tiles, parts)
        // the same place, with more tiles to come: nothing is known for good while it moves
        assertEquals(setOf(1L, 2L), view.scan(tiles, parts, groups = 0, far = true))
        view.goOn(tiles.take(1), sure = false)
        assertEquals("what was known of the second still counts", setOf(1L, 2L), view.outlines.outlines)
        assertTrue(view.outlines.waiting.isEmpty())
        view.outlines.retry()
        assertEquals(1, view.outlines.waiting.size)
        view.goOn(tiles.take(1))
        assertEquals(setOf(1L), view.outlines.outlines)
    }

    @Test
    fun `a scan the user interrupts keeps what it found and goes on with the rest`() {
        val tiles = (0 until 10).map { outline(it + 1L, listOf(box(6.90 + it * 0.01, 50.94, 6.905 + it * 0.01, 50.941))) }
        val parts = (0 until 10).mapTo(HashSet()) { LngLat(6.902 + it * 0.01, 50.9405) }
        val view = View()
        assertEquals(3, view.scan(tiles, parts, groups = 3).size)
        assertEquals(7, view.outlines.waiting.size)
        view.goOn(tiles)
        assertEquals((1L..10L).toSet(), view.outlines.outlines)
        assertEquals(10, view.asked)
    }

    @Test
    fun `finds what comparing everything with everything finds, wherever the map moves`() {
        val random = Random(5)
        fun house(cx: Double, cy: Double, r: Double) = box(cx - r, cy - r, cx + r, cy + r)
        val spots = List(400) { LngLat(6.90 + random.nextDouble() * 0.08, 50.90 + random.nextDouble() * 0.04) }
        val tiles = spots.mapIndexed { i, at ->
            // every tenth is a merged one: houses far apart under one id
            val more = if (i % 10 == 0) List(30) { listOf(house(at.lon + it * 0.0007, at.lat, 0.0002)) } else emptyList()
            TileOutline(i.toLong(), listOf(listOf(house(at.lon, at.lat, 0.0001 + random.nextDouble() * 0.0006))) + more)
        }
        val parts = List(300) { LngLat(6.90 + random.nextDouble() * 0.09, 50.90 + random.nextDouble() * 0.04) }
        val view = View()
        for (west in listOf(6.90, 6.92, 6.94, 6.96, 6.90)) {
            val here = tiles.filter { it.polygons[0][0][0].lon in west..west + 0.04 }
            val parts = parts.filterTo(HashSet()) { it.lon in west..west + 0.04 }
            val before = view.read
            // (an id whose outline has left may stay marked: there is nothing to draw)
            assertEquals(everything(here, parts), view.scan(here, parts).filterTo(HashSet()) { id -> here.any { it.id == id } })
            assertTrue("reads ${view.read - before} of ${here.size}", view.read - before < here.size * 2)
        }
    }
}
