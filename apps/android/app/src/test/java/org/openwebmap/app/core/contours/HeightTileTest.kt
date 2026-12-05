package org.openwebmap.app.core.contours

import org.junit.Assert.assertEquals
import org.junit.Test

/** Port of maplibre-contour's src/height-tile.test.ts. */
class HeightTileTest {
    private val initial = HeightTile.fromRawDem(DemTile(2, 2, floatArrayOf(0f, 1f, 2f, 3f)))

    // 0  1  | 2  3  | 4  5
    // 6  7  | 8  9  | 10 11
    // ------ ------- ------
    // 12 13 | 14 15 | 16 17
    // 18 19 | 20 21 | 22 23
    // ------ ------- ------
    // 24 25 | 26 27 | 28 29
    // 30 31 | 32 33 | 34 35
    private val neighbors = List(9) { i ->
        val row = i / 3
        val start = (i * 2 + row * 6).toFloat()
        HeightTile.fromRawDem(DemTile(2, 2, floatArrayOf(start, start + 1, start + 6, start + 7)))
    }

    private fun virtual() = HeightTile.combineNeighbors(neighbors)!!

    @Test
    fun `raw tile`() {
        assertEquals(0.0, initial.get(0, 0), 0.0)
        assertEquals(1.0, initial.get(1, 0), 0.0)
        assertEquals(3.0, initial.get(1, 1), 0.0)
    }

    @Test
    fun `split height tile`() {
        val split = initial.split(1, 0, 0)
        assertEquals(0.0, split.get(0, 0), 0.0)
        assertEquals(1, split.width)
        val split2 = initial.split(1, 1, 1)
        assertEquals(3.0, split2.get(0, 0), 0.0)
        assertEquals(1, split2.width)
    }

    @Test
    fun `neighboring tiles`() {
        val t = virtual()
        assertEquals(listOf(7.0, 8.0, 9.0, 10.0), (-1..2).map { t.get(it, -1) })
        assertEquals(listOf(13.0, 14.0, 15.0, 16.0), (-1..2).map { t.get(it, 0) })
        assertEquals(listOf(25.0, 26.0, 27.0, 28.0), (-1..2).map { t.get(it, 2) })
    }

    @Test
    fun `average pixel centers to grid`() {
        val t = virtual().averagePixelCentersToGrid()
        assertEquals((7 + 8 + 13 + 14) / 4.0, t.get(0, 0), 0.0)
        assertEquals((8 + 9 + 14 + 15) / 4.0, t.get(1, 0), 0.0)
        assertEquals((9 + 10 + 15 + 16) / 4.0, t.get(2, 0), 0.0)
        assertEquals((19 + 20 + 25 + 26) / 4.0, t.get(0, 2), 0.0)
        assertEquals((21 + 22 + 27 + 28) / 4.0, t.get(2, 2), 0.0)
        assertEquals(3, t.width)
        assertEquals(3, t.height)
    }

    @Test
    fun `subsample pixel centers`() {
        val t = virtual().subsamplePixelCenters(2)
        assertEquals((7.75 + 3 * 13.75) / 4, t.get(0, 0), 0.0)
        assertEquals((7.25 * 3 + 13.25) / 4, t.get(-1, -1), 0.0)
        assertEquals(4, t.width)
        assertEquals(4, t.height)
    }

    @Test
    fun `subsample and average centers alignment between tiles`() {
        val subsampled = virtual().subsamplePixelCenters(2).averagePixelCentersToGrid()
        val notSubsampled = virtual().averagePixelCentersToGrid()
        assertEquals(5, subsampled.width)
        assertEquals(3, notSubsampled.width)
        assertEquals(notSubsampled.get(0, 0), subsampled.get(0, 0), 0.0)
        assertEquals(notSubsampled.get(1, 1), subsampled.get(2, 2), 0.0)
        assertEquals(notSubsampled.get(-1, -1), subsampled.get(-2, -2), 0.0)
    }

    @Test
    fun `implausible values and values past the end are no values`() {
        val t = HeightTile.fromRawDem(DemTile(2, 1, floatArrayOf(-20000f, 12000f)))
        assertEquals(Double.NaN, t.get(0, 0), 0.0)
        assertEquals(Double.NaN, t.get(1, 0), 0.0)
        assertEquals(Double.NaN, t.get(5, 5), 0.0)
    }
}
