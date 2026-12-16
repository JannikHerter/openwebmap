package org.openwebmap.app.core.contours

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import kotlin.math.hypot

/** Contour tiles as the web app's map/contours.ts sets up maplibre-contour (and its local-dem-manager makes them). */
class ContourTilesTest {
    @Test
    fun `intervals per zoom are the web app's`() {
        assertEquals(emptyList<Double>(), contourLevels(10))
        assertEquals(listOf(50.0, 250.0), contourLevels(11))
        assertEquals(listOf(20.0, 100.0), contourLevels(12))
        assertEquals(listOf(10.0, 50.0), contourLevels(13))
        assertEquals(listOf(5.0, 25.0), contourLevels(15))
        // overzoomed past the source's 15
        assertEquals(listOf(5.0, 25.0), contourLevels(17))
    }

    @Test
    fun `terrarium pixels are metres`() {
        // r * 256 + g + b / 256 - 32768: 0x80 0x64 0x80 = 100.5 m, 0x7f 0xff 0x00 = -1 m
        val dem = decodeTerrarium(intArrayOf(0xff806480.toInt(), 0xff7fff00.toInt()), 2, 1)
        assertEquals(100.5f, dem.data[0], 0f)
        assertEquals(-1f, dem.data[1], 0f)
    }

    @Test
    fun `tile coordinates and positions agree`() {
        val dom = LngLat(6.9583, 50.9413)
        val (x, y) = lngLatToTile(13, dom)
        assertEquals(4254 to 2744, x to y)
        val nw = tilePointToLngLat(13, x, y, 0.0, 0.0)
        val se = tilePointToLngLat(13, x, y, 4096.0, 4096.0)
        assertTrue(nw.lon <= dom.lon && dom.lon < se.lon)
        assertTrue(se.lat < dom.lat && dom.lat <= nw.lat)
    }

    /** A cone: 1000 m at the centre of DEM tile 12/2127/1371, 1 m lower every 10 m of pixels. */
    private fun cone(z: Int, x: Int, y: Int): DemTile {
        val size = 64
        return DemTile(size, size, FloatArray(size * size) { i ->
            val px = (x - 2127) * size + i % size + 0.5 - size / 2
            val py = (y - 1371) * size + i / size + 0.5 - size / 2
            (1000 - hypot(px, py) * 4).toFloat()
        })
    }

    @Test
    fun `a summit gives closed rings at its elevations, every 5th an index line`() = runTest {
        var asked = 0
        val tiles = ContourTiles({ z, x, y ->
            asked++
            assertEquals(DEM_MAX_ZOOM, z)
            cone(z, x, y)
        })
        // zoom 13: a quarter of the DEM tile (overzoom 1), here its top-left one
        val lines = tiles.lines(13, 4254, 2742)
        assertTrue(lines.isNotEmpty())
        val eles = lines.map { it.ele }.toSet()
        assertTrue(eles.all { it % 10 == 0.0 && it <= 1000 })
        for (line in lines) assertEquals(if (line.ele % 50 == 0.0) 1 else 0, line.level)
        // the lines lie where the cone has that elevation (a pixel of 64 is ~19 m at zoom 12)
        val top = tilePointToLngLat(12, 2127, 1371, 2048.0, 2048.0)
        val metresPerPixel = distanceM(tilePointToLngLat(12, 2127, 1371, 0.0, 0.0), tilePointToLngLat(12, 2128, 1371, 0.0, 0.0)) / 64
        for (line in lines) {
            for (p in line.points) {
                val expectedM = (1000 - line.ele) / 4 * metresPerPixel
                assertEquals(expectedM, distanceM(top, p), metresPerPixel * 1.5)
            }
        }
        // asked again: from memory
        val before = asked
        tiles.lines(13, 4254, 2742)
        assertEquals(before, asked)
    }

    @Test
    fun `no terrain, no lines, and below zoom 11 nothing is asked`() = runTest {
        var asked = 0
        val tiles = ContourTiles({ _, _, _ ->
            asked++
            null
        })
        assertEquals(emptyList<ContourLine>(), tiles.lines(13, 4254, 2742))
        val before = asked
        assertEquals(emptyList<ContourLine>(), tiles.lines(10, 531, 342))
        assertEquals(before, asked)
    }

    @Test
    fun `overzoomed neighbours and adjacent tiles share a single pending DEM read`() = runTest {
        var asked = 0
        val tiles = ContourTiles({ z, x, y ->
            asked++
            delay(10)
            cone(z, x, y)
        })
        // All 3 by 3 neighbourhoods fit in the same 8 by 8 block of 12/2127/1371.
        val lines = listOf(17017, 17018, 17017).map { x -> async { tiles.lines(15, x, 10969) } }.awaitAll()
        assertEquals(1, asked)
        assertTrue(lines[0].isNotEmpty())
        assertTrue(lines[0] === lines[2])
    }

    @Test
    fun `a tile that couldn't be read is asked again`() = runTest {
        var fail = true
        val tiles = ContourTiles({ z, x, y -> if (fail) throw java.io.IOException("offline") else cone(z, x, y) })
        assertTrue(runCatching { tiles.lines(13, 4254, 2742) }.isFailure)
        fail = false
        assertTrue(tiles.lines(13, 4254, 2742).isNotEmpty())
    }
}
