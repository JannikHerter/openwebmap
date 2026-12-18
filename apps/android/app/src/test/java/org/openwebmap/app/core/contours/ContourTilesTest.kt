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
import kotlin.math.PI
import kotlin.math.atan
import kotlin.math.hypot
import kotlin.math.sinh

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
    fun `vector tile matches the web encoder including the buffer and negative elevations`() {
        // maplibre-contour's vtpbf.ts with these two lines, omitting the repeated point.
        val expected = "1a590a08636f6e746f75727312171204000001011802220d091ff40312a0028b01823ee702" +
            "1213120400020103180222090980408c010af53f091a03656c651a056c6576656c" +
            "2202287d2202280122023013220228002880207802"
        val lines = listOf(
            ContourLine(125.0, 1, intArrayOf(-16, 250, 128, 180, 128, 180, 4097, 0)),
            ContourLine(-10.0, 0, intArrayOf(4096, 70, 5, 65)),
        )
        assertEquals(expected, contourVectorTile(lines).toHexString())
        assertTrue(contourVectorTile(emptyList()).isEmpty())
    }

    /** A point of tile z/x/y given in tile coordinates (0 to 4096) on the map. */
    private fun tilePointToLngLat(z: Int, x: Int, y: Int, px: Double, py: Double): LngLat {
        val n = (1L shl z).toDouble()
        val wx = (x + px / CONTOUR_EXTENT) / n
        val wy = (y + py / CONTOUR_EXTENT) / n
        return LngLat(wx * 360 - 180, atan(sinh(PI * (1 - 2 * wy))) * 180 / PI)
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
            for (i in line.xy.indices step 2) {
                val p = tilePointToLngLat(13, 4254, 2742, line.xy[i].toDouble(), line.xy[i + 1].toDouble())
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
