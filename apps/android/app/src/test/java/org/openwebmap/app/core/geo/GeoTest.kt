package org.openwebmap.app.core.geo

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The expected numbers are what the web app's lib/geo.ts gives for the same input: both must
 * put a position on a route in the same place.
 */
class GeoTest {
    @Test
    fun `route times go on the separate branches even when the middle is shared`() {
        val start = LngLat(11.5, 48.1)
        val join = LngLat(11.5, 48.13)
        val end = LngLat(11.5, 48.2)
        val direct = listOf(start, end)
        val detour = listOf(start, LngLat(11.53, 48.115), join, end)
        val (a, b) = routeLabelPoints(listOf(direct, detour))
        assertTrue(a.first().lat < join.lat)
        assertTrue(b.first().lon > 11.51)
        assertEquals(11.5, a.first().lon, 0.00001)
    }

    private val dom = LngLat(6.9583, 50.9413)
    private val duesseldorf = LngLat(6.7735, 51.2277)

    // east along 52° N, then north: 685 m and 1112 m
    private val corner = listOf(LngLat(13.0, 52.0), LngLat(13.01, 52.0), LngLat(13.01, 52.01))

    @Test
    fun `measures the distance between two places like the web app`() {
        assertEquals(34_362.854, distanceM(dom, duesseldorf), 0.001)
        assertEquals(0.0, distanceM(dom, dom), 0.0)
    }

    @Test
    fun `gives the compass bearing from one place to another`() {
        assertEquals(338.0077, bearingDeg(dom, duesseldorf), 0.0001)
        assertEquals(157.8639, bearingDeg(duesseldorf, dom), 0.0001)
        assertEquals(90.0, bearingDeg(LngLat(7.0, 51.0), LngLat(7.001, 51.0)), 0.001)
        assertEquals(180.0, bearingDeg(LngLat(7.0, 51.0), LngLat(7.0, 50.9)), 0.0)
    }

    @Test
    fun `takes the short way round between two bearings`() {
        assertEquals(20.0, angleDiff(350.0, 10.0), 1e-9)
        assertEquals(180.0, angleDiff(0.0, 180.0), 1e-9)
        assertEquals(90.0, angleDiff(45.0, 315.0), 1e-9)
    }

    @Test
    fun `snaps a point beside a segment onto it`() {
        val snap = snapToLine(corner, LngLat(13.004, 52.0003))!!
        assertEquals(0, snap.index)
        assertEquals(13.004, snap.point.lon, 1e-9)
        assertEquals(52.0, snap.point.lat, 1e-9)
        assertEquals(33.3585, snap.distanceM, 0.0001)
        // (along the line in great-circle metres, as `cumulative`)
        assertEquals(273.8341, snap.alongM, 0.0001)
    }

    @Test
    fun `snaps a point on the second segment with the distance along the whole line`() {
        val snap = snapToLine(corner, LngLat(13.0102, 52.004))!!
        assertEquals(1, snap.index)
        assertEquals(13.6905, snap.distanceM, 0.0001)
        assertEquals(1129.3656, snap.alongM, 0.0001)
    }

    @Test
    fun `snaps a point before the start to the first vertex`() {
        val snap = snapToLine(corner, LngLat(12.99, 52.0))!!
        assertEquals(0, snap.index)
        assertEquals(LngLat(13.0, 52.0), snap.point)
        assertEquals(684.5853, snap.distanceM, 0.0001)
        assertEquals(0.0, snap.alongM, 0.0)
    }

    @Test
    fun `has nothing to snap to on a line of one point`() {
        assertNull(snapToLine(listOf(LngLat(13.0, 52.0)), LngLat(13.0, 52.0)))
        assertNull(snapToLine(emptyList(), LngLat(13.0, 52.0)))
    }

    @Test
    fun `the route index agrees with the full scan including ties and the distance limit`() {
        // A bend and a stretch driven both ways. Test vertices, points between, duplicate
        // vertices and the gaps between groups of segments in the index.
        val outward = List(87) { i -> LngLat(7.0 + i * 0.0007, 51.0 + (i % 19) * 0.0003) }
        val line = outward + outward.asReversed()
        val index = LineIndex(line)
        for (vertex in outward) {
            for (p in listOf(vertex, vertex.copy(lon = vertex.lon + 0.0002, lat = vertex.lat - 0.0001))) {
                val snap = snapToLine(line, p)!!
                assertEquals(snap, index.near(p, snap.distanceM))
                assertEquals(snap, index.near(p, 1500.0))
                if (snap.distanceM > 0) assertNull(index.near(p, snap.distanceM / 2))
            }
        }
        assertNull(LineIndex(emptyList()).near(dom, 100.0))
        assertNull(LineIndex(listOf(dom)).near(dom, 100.0))
    }

    @Test
    fun `the endpoint of a segment belongs to the first one reaching it even at duplicate vertices`() {
        val line = listOf(corner[0], corner[1], corner[1], corner[1], corner[2])
        val cum = cumulative(line)
        assertEquals(0, pointAlong(line, cum, cum[1]).index)
        assertEquals(3, pointAlong(line, cum, cum[1] + 0.01).index)
        assertEquals(3, pointAlong(line, cum, cum.last()).index)
        assertEquals(3, pointAlong(line, cum, cum.last() + 1).index)
    }

    @Test
    fun `sums the distance up to each vertex`() {
        val cum = cumulative(corner)
        assertEquals(3, cum.size)
        assertEquals(0.0, cum[0], 0.0)
        assertEquals(684.5853, cum[1], 0.0001)
        assertEquals(1796.5361, cum[2], 0.0001)
        assertEquals(1796.5361, lineLength(corner), 0.0001)
    }

    @Test
    fun `finds the point a given distance along a line`() {
        val cum = cumulative(corner)
        val onFirst = pointAlong(corner, cum, 500.0)
        assertEquals(0, onFirst.index)
        assertEquals(13.0073037, onFirst.point.lon, 1e-7)
        assertEquals(52.0, onFirst.point.lat, 1e-9)
        val onSecond = pointAlong(corner, cum, 1000.0)
        assertEquals(1, onSecond.index)
        assertEquals(13.01, onSecond.point.lon, 1e-9)
        assertEquals(52.0028366, onSecond.point.lat, 1e-7)
    }

    @Test
    fun `stays on the line when asked for a point before its start or beyond its end`() {
        val cum = cumulative(corner)
        assertEquals(PointOnLine(LngLat(13.0, 52.0), 0), pointAlong(corner, cum, -5.0))
        assertEquals(PointOnLine(LngLat(13.01, 52.01), 1), pointAlong(corner, cum, 99_999.0))
    }

    @Test
    fun `gives the box around a line as west south east north`() {
        assertEquals(BBox(13.0, 52.0, 13.01, 52.01), bboxOf(corner))
    }

    @Test
    fun `tells whether a box contains a point or another box`() {
        val box = BBox(6.9, 50.9, 7.0, 51.0)
        assertTrue(box.contains(LngLat(6.95, 50.95)))
        assertFalse(box.contains(LngLat(7.05, 50.95)))
        assertTrue(box.contains(BBox(6.91, 50.91, 6.99, 50.99)))
        assertFalse(box.contains(BBox(6.91, 50.91, 7.01, 50.99)))
    }

    @Test
    fun `accepts only coordinates on the globe`() {
        assertTrue(LngLat(6.95, 50.94).isValid)
        assertTrue(LngLat(-180.0, -90.0).isValid)
        assertFalse(LngLat(6.95, 95.0).isValid)
        assertFalse(LngLat(181.0, 50.0).isValid)
        assertFalse(LngLat(Double.NaN, 50.0).isValid)
        assertFalse(LngLat(6.95, Double.POSITIVE_INFINITY).isValid)
    }

    // ~111 m per 0.001° latitude
    private val north = List(101) { LngLat(7.0, 50 + it * 0.001) }

    @Test
    fun `keeps a short shape in one piece`() {
        val chunks = chunkShape(north, 50_000.0)
        assertEquals(1, chunks.size)
        assertEquals(101, chunks[0].size)
    }

    @Test
    fun `ends a piece at every stop it is given`() {
        val chunks = chunkShape(north, 50_000.0, breaks = listOf(40, 70))
        assertEquals(listOf(41, 31, 31), chunks.map { it.size })
        assertEquals(north[40], chunks[0].last())
        assertEquals(north[70], chunks[2].first())
    }

    @Test
    fun `splits a long shape into connected pieces below the limit`() {
        val chunks = chunkShape(north, 2_000.0)
        assertTrue(chunks.size > 4)
        for ((i, chunk) in chunks.withIndex()) {
            assertTrue(lineLength(chunk) <= 2_000.0)
            // the last point of a piece is the first of the next one
            chunks.getOrNull(i + 1)?.let { assertEquals(chunk.last(), it.first()) }
        }
        assertEquals(north.first(), chunks.first().first())
        assertEquals(north.last(), chunks.last().last())
        // every point once, apart from the shared ends
        assertEquals(north.size + chunks.size - 1, chunks.sumOf { it.size })
    }

    @Test
    fun `sends a segment longer than the limit as a piece of its own`() {
        val chunks = chunkShape(listOf(LngLat(7.0, 50.0), LngLat(7.0, 51.0), LngLat(7.0, 51.001)), 2_000.0)
        assertEquals(2, chunks.size)
        // the 111 km segment, with points added at most 1 km apart
        assertEquals(LngLat(7.0, 50.0), chunks[0].first())
        assertEquals(LngLat(7.0, 51.0), chunks[0].last())
        assertTrue(chunks[0].zipWithNext().all { (a, b) -> distanceM(a, b) <= 1_000.0 })
        assertEquals(listOf(LngLat(7.0, 51.0), LngLat(7.0, 51.001)), chunks[1])
    }

    @Test
    fun `adds points where the shape's are more than 1 km apart, as map matching needs`() {
        // a straight motorway: vertices 3.6 km and 2.2 km apart (the E17 near Gent), then 111 m
        val shape = listOf(LngLat(3.928015, 51.071187), LngLat(3.979149, 51.074307), LngLat(4.009, 51.081), LngLat(4.009, 51.082))
        val points = chunkShape(shape).single()
        // 4 + 3 for the 3.6 km gap, + 2 for the 2.2 km one
        assertEquals(9, points.size)
        assertTrue(points.containsAll(shape))
        assertTrue(points.zipWithNext().all { (a, b) -> distanceM(a, b) <= 1_000.0 })
        assertEquals(lineLength(shape), lineLength(points), 1e-3)
    }

    @Test
    fun `has no pieces for a shape without a segment`() {
        assertEquals(emptyList<List<LngLat>>(), chunkShape(listOf(LngLat(7.0, 50.0))))
        assertEquals(emptyList<List<LngLat>>(), chunkShape(emptyList()))
    }

    @Test
    fun `searches around the user while they are on the map, else around its middle`() {
        val middle = LngLat(9.4, 48.1)
        val view = BBox(9.3, 48.0, 9.5, 48.2)
        assertEquals(LngLat(9.45, 48.05), searchPivot(middle, view, LngLat(9.45, 48.05)))
        // the map moved to another city: that city
        assertEquals(middle, searchPivot(middle, view, LngLat(6.95, 50.94)))
        assertEquals(middle, searchPivot(middle, view, null))
        assertEquals(middle, searchPivot(middle, null, LngLat(9.45, 48.05)))
        assertNull(searchPivot(null, null, null))
    }
}
