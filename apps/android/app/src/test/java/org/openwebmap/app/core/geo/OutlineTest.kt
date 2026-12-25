package org.openwebmap.app.core.geo

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same cases and numbers as the web app's measure/outline.test.ts. */
class OutlineTest {
    /** A box along meridians and parallels. Its area on the sphere is R² · Δλ · (sin φ₂ - sin φ₁). */
    private fun box(west: Double, south: Double, east: Double, north: Double) =
        listOf(LngLat(west, south), LngLat(east, south), LngLat(east, north), LngLat(west, north))

    @Test
    fun `an area agrees with the lengths in a garden`() {
        // 0.0003° by 0.0002° in Cologne: 21.02 m by 22.24 m
        val garden = box(6.9583, 50.9413, 6.9586, 50.9415)
        val (a, b, c) = garden
        assertEquals(467.48, areaM2(garden)!!, 0.05)
        assertEquals(distanceM(a, b) * distanceM(b, c), areaM2(garden)!!, 0.05)
        // whichever way round, and with a spot tapped twice
        assertEquals(467.48, areaM2(garden.reversed())!!, 0.05)
        assertEquals(467.48, areaM2(listOf(a, a) + garden.drop(1) + a)!!, 0.05)
    }

    @Test
    fun `an area is right for a country`() {
        // Colorado's box: 268,995 km² on this sphere (269,601 km² with its real border on the ellipsoid)
        assertEquals(268_995.0, areaM2(box(-109.05, 37.0, -102.05, 41.0))!! / 1e6, 1.0)
        // slanted pieces of 2000 km, against the same outline in pieces of 20 km
        val big = listOf(LngLat(-9.0, 38.0), LngLat(28.0, 41.0), LngLat(25.0, 60.0))
        fun halves(from: LngLat, to: LngLat, depth: Int): List<LngLat> {
            if (depth == 0) return listOf(from)
            val m = middle(from, to)
            return halves(from, m, depth - 1) + halves(m, to, depth - 1)
        }
        val fine = big.indices.flatMap { halves(big[it], big[(it + 1) % 3], 7) }
        assertEquals(1.0, areaM2(big)!! / areaM2(fine)!!, 3e-4)
    }

    @Test
    fun `an outline goes the short way across the date line`() {
        val fiji = listOf(LngLat(179.0, -18.0), LngLat(-179.0, -18.0), LngLat(-179.0, -16.0), LngLat(179.0, -16.0))
        assertEquals(areaM2(box(8.0, -18.0, 10.0, -16.0))!!, areaM2(fiji)!!, 500.0)
        assertEquals(listOf(179.0, 181.0, 181.0, 179.0), unwrap(fiji).map { it.lon })
        assertEquals(180.0, middle(LngLat(179.0, 0.0), LngLat(181.0, 0.0)).lon, 0.0)
    }

    @Test
    fun `an outline that crosses or touches itself has no area`() {
        val (a, b, c, d) = box(0.0, 0.0, 1.0, 1.0)
        val inside = LngLat(0.5, 0.5)
        // a bow tie: its halves would cancel out
        assertNull(areaM2(listOf(a, c, b, d)))
        // through a shared corner, and along its own side
        assertNull(areaM2(listOf(inside, a, b, inside, c, d)))
        assertNull(areaM2(listOf(a, b, c, LngLat(0.8, 0.0), LngLat(0.2, 0.0), d)))
        // a dent isn't a crossing
        assertTrue(areaM2(listOf(a, b, c, inside, d))!! > 0)
        // across the date line too
        assertNull(areaM2(listOf(LngLat(179.0, 0.0), LngLat(-179.0, 1.0), LngLat(-179.0, 0.0), LngLat(179.0, 1.0))))
    }

    @Test
    fun `fewer than three spots or a straight line have no surface`() {
        assertEquals(0.0, areaM2(emptyList())!!, 0.0)
        assertEquals(0.0, areaM2(listOf(LngLat(7.0, 51.0)))!!, 0.0)
        assertEquals(0.0, areaM2(box(7.0, 51.0, 7.0, 52.0))!!, 0.0)
    }

    @Test
    fun `a closed shape's length is its perimeter`() {
        val points = box(7.0, 0.0, 7.001, 0.001)
        assertEquals(3 * 111.195, Shape(points).lengthM, 0.05)
        assertEquals(4 * 111.195, Shape(points, closed = true).lengthM, 0.05)
        assertEquals(5, Shape(points, closed = true).drawn.size)
        assertNull(Shape(points).areaM2)
    }

    @Test
    fun `undo and redo take back every step, a new one drops what was undone`() {
        fun line(vararg lons: Double) = Shape(lons.map { LngLat(it, 0.0) })
        val start = ShapeHistory(line(1.0))
        assertSame(start, start.undo())
        assertSame(start, start.redo())
        var h = start.change(line(1.0, 2.0)).let { it.change(it.now.without(0)) }
        assertEquals(line(2.0), h.now)
        h = h.undo()
        assertEquals(line(1.0, 2.0), h.now)
        assertEquals(line(2.0), h.redo().now)
        h = h.change(line(1.0, 2.0, 3.0))
        assertSame(h, h.redo())
        assertEquals(line(1.0), h.undo().undo().now)
    }

    @Test
    fun `removing a point keeps the last one, and an outline of two is a line`() {
        val points = box(0.0, 0.0, 1.0, 1.0)
        assertEquals(Shape(listOf(points[0], points[2], points[3]), closed = true), Shape(points, closed = true).without(1))
        assertFalse(Shape(points.take(3), closed = true).without(0).closed)
        assertEquals(1, Shape(points.take(1)).without(0).points.size)
    }

    @Test
    fun `a point is moved, or added between two`() {
        val points = box(0.0, 0.0, 1.0, 1.0)
        val at = LngLat(0.5, -1.0)
        assertEquals(listOf(points[0], at, points[2], points[3]), Shape(points).with(1, at).points)
        assertEquals(listOf(points[0], at) + points.drop(1), Shape(points).with(1, at, added = true).points)
        assertEquals(points + at, Shape(points).with(4, at, added = true).points)
    }
}
