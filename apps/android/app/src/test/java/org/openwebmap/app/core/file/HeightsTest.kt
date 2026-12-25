package org.openwebmap.app.core.file

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.contours.DemSource
import org.openwebmap.app.core.contours.DemTile
import org.openwebmap.app.core.geo.LngLat
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList

/** A port of the web app's file/heights.test.ts. */
class HeightsTest {
    private val asked = CopyOnWriteArrayList<String>()

    /** A slope: each pixel's height is its column. */
    private val tile = DemTile(16, 16, FloatArray(256) { (it % 16).toFloat() })

    private fun read(points: List<LngLat>, dem: (Int) -> DemTile?) = runBlocking {
        asked.clear()
        terrainHeights(points, DemSource { z, x, y -> asked += "$z/$x/$y"; dem(z) })
    }

    @Test
    fun `reads each tile of our terrain once, between the pixels`() {
        // tile 2173 begins at 10.98633° and is 0.08789° wide; pixel 4.5 is a quarter into it
        val heights = read(List(1000) { LngLat(10.98633 + 0.08789 * it / 1000, 46.0) }) { tile }
        assertEquals(listOf("12/2173/1457"), asked)
        assertEquals(3.5, heights[250], 0.01)
        assertEquals(0.0, heights[0], 0.01)
        assertEquals(15.0, heights[999], 0.01)
    }

    @Test
    fun `reads coarser tiles for a long track, never more than the limit`() {
        read(List(20_000) { LngLat(it / 500.0, 46.0) }) { tile }
        assertTrue("${asked.size}", asked.size in MAX_TILES / 4..MAX_TILES)
    }

    @Test
    fun `takes the coarser tile where a fine one is left out, and nothing where there is no terrain`() {
        assertTrue(read(listOf(LngLat(11.0, 46.0))) { z -> tile.takeIf { z <= 10 } }.single() >= 0)
        assertEquals(listOf("12/2173/1457", "11/1086/728", "10/543/364"), asked)
        assertTrue(read(listOf(LngLat(11.0, 46.0))) { null }.single().isNaN())
        // beyond the tiles' edge nothing is asked; beyond 180° they begin again
        assertTrue(read(listOf(LngLat(11.0, 89.0))) { tile }.single().isNaN())
        assertTrue(asked.isEmpty())
        read(listOf(LngLat(180.01, 0.1))) { tile }
        assertEquals(listOf("12/0/2046"), asked)
    }

    @Test
    fun `fails when the server can't be reached`() {
        assertThrows(IOException::class.java) { read(listOf(LngLat(11.0, 46.0))) { throw IOException("offline") } }
    }
}
