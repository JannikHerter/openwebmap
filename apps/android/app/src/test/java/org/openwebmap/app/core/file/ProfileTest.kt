package org.openwebmap.app.core.file

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.importer.Line
import org.openwebmap.app.core.importer.LineReader
import org.openwebmap.app.core.importer.MAX_POINTS
import org.openwebmap.app.core.importer.Shape

/** A port of the web app's file/profile.test.ts, with the same numbers. */
class ProfileTest {
    /** 0.001° of latitude: 111.2 m. */
    private fun north(n: Int, from: Double = 50.0) = List(n) { LngLat(6.0, from + it / 1000.0) }

    private fun profile(lines: List<Line>) = sample(lines).let { profileOf(it, checkNotNull(it.heightsM)) }?.profile

    @Test
    fun `a track's length doesn't count the way across a gap`() {
        val (a, b) = listOf(Line(north(11)), Line(north(11, 51.0)))
        assertEquals(1112.0, lengthM(listOf(a)), 0.5)
        assertEquals(2224.0, lengthM(listOf(a, b)), 0.5)
        assertEquals(0.0, lengthM(listOf(Line(north(1)))), 0.0)
    }

    @Test
    fun `it is the short way across the 180° line`() {
        val line = LineReader()
        for (lon in listOf(179.99, -179.99, 179.98)) line.add(LngLat(lon, 0.0))
        assertEquals(5560.0, lengthM(listOf(checkNotNull(line.done()))), 5.0)
    }

    @Test
    fun `heights are read every 30 m, and at each end`() {
        val samples = sample(listOf(Line(north(2)), Line(north(2, 51.0))))
        assertEquals(listOf(0L, 30, 60, 90, 111, 111, 141, 171, 201, 222), samples.distancesM.map(Math::round))
        assertEquals(listOf(0, 5), samples.starts)
        assertEquals(LngLat(6.0, 50.001), samples.points[4])
        assertEquals(LngLat(6.0, 51.0), samples.points[5])
        assertNull(samples.heightsM)
    }

    @Test
    fun `the climb of each part counts, and no climb between them`() {
        // up 100 m, then a part that lies 500 m higher and goes down 50 m
        val up = Line(north(11), DoubleArray(11) { 100.0 + it * 10 })
        val down = Line(north(11, 51.0), DoubleArray(11) { 700.0 - it * 5 })
        val samples = sample(listOf(up, down))
        val profile = checkNotNull(profileOf(samples, checkNotNull(samples.heightsM)))
        // (smoothed like a route's: a little less at the ends)
        assertTrue("${profile.profile}", profile.profile.ascentM in 91..100 && profile.profile.descentM in 41..50)
        assertEquals(samples.starts, profile.starts)
    }

    @Test
    fun `a climb that is cut into short pieces adds up`() {
        // 100 pieces of 111 m, 4 m up in each, and 1 m more while the watch was paused
        val profile = checkNotNull(profile(List(100) { Line(north(2, 50 + it / 500.0), doubleArrayOf(it * 5.0, it * 5.0 + 4)) }))
        assertTrue("$profile", profile.ascentM in 386..400)
        assertEquals(0, profile.descentM)
    }

    @Test
    fun `single gaps are filled, and nothing is said when too much is missing`() {
        val heights = doubleArrayOf(100.0, Double.NaN, 120.0, 130.0, 140.0, 150.0, 160.0, 170.0, 180.0, 190.0, 200.0)
        val samples = sample(listOf(Line(north(11), heights)))
        assertEquals(110.8, checkNotNull(samples.heightsM)[4], 0.5)
        assertNotNull(profileOf(samples, checkNotNull(samples.heightsM)))
        assertNull(profileOf(samples, DoubleArray(samples.points.size) { if (it % 2 == 1) 100.0 else Double.NaN }))
        // a single point has no profile
        assertNull(profile(listOf(Line(north(1), doubleArrayOf(5.0)))))
    }

    @Test
    fun `a very long track has a fixed number of samples and drawn points, and keeps its summit`() {
        val samples = sample(listOf(Line(List(100_000) { LngLat(6 + it / 10_000.0, 50.0) })))
        assertTrue(samples.points.size <= MAX_SAMPLES + 2)
        val heights = DoubleArray(samples.points.size) { 100.0 }
        heights[12_345] = 2_000.0
        val profile = checkNotNull(profileOf(samples, heights))
        assertTrue(profile.points.size <= MAX_DRAWN)
        assertEquals(2_000.0, profile.profile.heightsM.max(), 0.0)
    }

    @Test
    fun `it is looked through once, not once a line`() {
        val lines = List(MAX_POINTS / 20) { Line(north(2, it / 1000.0)) }
        val samples = sample(lines)
        var reads = 0
        val starts = object : AbstractList<Int>() {
            override val size get() = samples.starts.size
            override fun get(index: Int) = samples.starts[index].also { reads++ }
        }
        profileOf(Samples(samples.points, samples.distancesM, null, starts), DoubleArray(samples.points.size) { it % 50.0 })
        assertTrue("$reads", reads < 10 * lines.size)
    }

    @Test
    fun `a file is one box, also across the 180° line`() {
        fun at(vararg points: Pair<Double, Double>) = Shape("", listOf(Line(points.map { LngLat(it.first, it.second) })))
        assertEquals(
            BBox(178.0, -18.0, 181.0, -16.0),
            boundsOf(listOf(at(179.0 to -17.0, 181.0 to -16.0), at(-179.5 to -18.0)), listOf(LngLat(178.0, -17.0))),
        )
        assertEquals(BBox(5.0, 5.0, 5.0, 5.0), boundsOf(listOf(at(5.0 to 5.0))))
        assertNull(boundsOf(emptyList()))
    }
}
