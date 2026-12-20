package org.openwebmap.app.core.contours

import kotlin.math.floor

/*
 * Port of maplibre-contour's src/height-tile.ts (BSD-3-Clause, © Michael Barry), which the web
 * app's contour lines (apps/web/src/map/contours.ts) are computed with.
 */

private const val MIN_VALID_M = -12000.0
private const val MAX_VALID_M = 9000.0

private fun valid(v: Double) = !v.isNaN() && v >= MIN_VALID_M && v <= MAX_VALID_M

/** Elevations of one DEM tile, row by row (as decoded from a terrarium image). */
class DemTile(val width: Int, val height: Int, val data: FloatArray)

/** A primitive JVM signature avoids boxing x, y and every height at every interpolation step. */
fun interface HeightSample {
    operator fun invoke(x: Int, y: Int): Double
}

/** A tile of elevation values on a grid; until [materialize] every `get` goes down the chain. */
class HeightTile(val width: Int, val height: Int, val get: HeightSample) {
    /** Splits this tile into a `1 << subz` grid and returns the tile at `subx, suby`. */
    fun split(subz: Int, subx: Int, suby: Int): HeightTile {
        if (subz == 0) return this
        val by = 1 shl subz
        val dx = subx * width / by
        val dy = suby * height / by
        return HeightTile(width / by, height / by) { x, y -> get(x + dx, y + dy) }
    }

    /**
     * Scaled up by `factor`, the values interpolated bilinearly between the original ones (both
     * taken at the centre of each pixel).
     */
    fun subsamplePixelCenters(factor: Int): HeightTile {
        fun lerp(a: Double, b: Double, f: Double) = if (a.isNaN()) b else if (b.isNaN()) a else a + (b - a) * f
        if (factor <= 1) return this
        val sub = 0.5 - 1.0 / (2 * factor)
        return HeightTile(width * factor, height * factor) { x, y ->
            val dx = x.toDouble() / factor - sub
            val dy = y.toDouble() / factor - sub
            val ox = floor(dx).toInt()
            val oy = floor(dy).toInt()
            val a = get(ox, oy)
            val b = get(ox + 1, oy)
            val c = get(ox, oy + 1)
            val d = get(ox + 1, oy + 1)
            val fx = dx - ox
            val fy = dy - oy
            lerp(lerp(a, b, fx), lerp(c, d, fx), fy)
        }
    }

    /**
     * From values at the centre of each pixel to values at its top-left corner: the average of the
     * four pixels around that corner.
     */
    fun averagePixelCentersToGrid(radius: Int = 1): HeightTile = HeightTile(width + 1, height + 1) { x, y ->
        var sum = 0.0
        var count = 0
        for (nx in x - radius until x + radius) {
            for (ny in y - radius until y + radius) {
                val v = get(nx, ny)
                if (!v.isNaN()) {
                    count++
                    sum += v
                }
            }
        }
        if (count == 0) Double.NaN else sum / count
    }

    fun scaleElevation(multiplier: Double): HeightTile =
        if (multiplier == 1.0) this else HeightTile(width, height) { x, y -> get(x, y) * multiplier }

    /** Every value from `-buffer` to `width + buffer`, computed once (as 32-bit floats, like the original). */
    fun materialize(buffer: Int = 2): HeightTile {
        val stride = width + 2 * buffer
        val data = FloatArray(stride * (height + 2 * buffer))
        var i = 0
        for (y in -buffer until height + buffer) {
            for (x in -buffer until width + buffer) data[i++] = get(x, y).toFloat()
        }
        return HeightTile(width, height) { x, y -> data[(y + buffer) * stride + x + buffer].toDouble() }
    }

    companion object {
        /** Out of range or implausible values are NaN (as the original reads past an array's end). */
        fun fromRawDem(dem: DemTile): HeightTile = HeightTile(dem.width, dem.height) { x, y ->
            val i = y * dem.width + x
            val v = if (i in dem.data.indices) dem.data[i].toDouble() else Double.NaN
            if (valid(v)) v else Double.NaN
        }

        /**
         * A tile plus its 8 neighbours (`[nw, n, ne, w, c, e, sw, s, se]`), so that values just
         * outside it can be read; null without the centre tile.
         */
        fun combineNeighbors(neighbors: List<HeightTile?>): HeightTile? {
            require(neighbors.size == 9) { "Must include a tile plus 8 neighbors" }
            val main = neighbors[4] ?: return null
            val w = main.width
            val h = main.height
            return HeightTile(w, h) { x0, y0 ->
                var grid = 0
                var x = x0
                var y = y0
                when {
                    y < 0 -> y += h
                    y < h -> grid += 3
                    else -> {
                        y -= h
                        grid += 6
                    }
                }
                when {
                    x < 0 -> x += w
                    x < w -> grid += 1
                    else -> {
                        x -= w
                        grid += 2
                    }
                }
                val neighbor = neighbors[grid]
                if (neighbor == null) Double.NaN else neighbor.get(x, y)
            }
        }
    }
}
