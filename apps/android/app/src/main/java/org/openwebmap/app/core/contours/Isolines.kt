package org.openwebmap.app.core.contours

import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/*
 * Port of maplibre-contour's src/isolines.ts (BSD-3-Clause, © Michael Barry), itself adapted from
 * d3-contour (https://github.com/d3/d3-contour, ISC, © 2012-2023 Mike Bostock):
 *
 *   Permission to use, copy, modify, and/or distribute this software for any purpose with or
 *   without fee is hereby granted, provided that the above copyright notice and this permission
 *   notice appear in all copies.
 *
 *   THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS
 *   SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL
 *   THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY
 *   DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF
 *   CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE
 *   OR PERFORMANCE OF THIS SOFTWARE.
 *
 * The web app's contour lines (apps/web/src/map/contours.ts) are computed with it.
 */

private class Fragments {
    val byStart = LinkedHashMap<Int, Fragment>()
    val byEnd = HashMap<Int, Fragment>()
}

/** A line grows at either end. Leave room at both ends so prepending a point is constant
 * time on average, and keep the coordinates as unboxed ints all the way to the result. */
private class Fragment(var end: Int) {
    private var points = IntArray(16)
    private var from = points.size / 2
    private var to = from

    private fun grow(extra: Int) {
        val size = to - from
        val larger = IntArray(2 * max(points.size, size + extra))
        val start = (larger.size - size) / 2
        points.copyInto(larger, start, from, to)
        points = larger
        from = start
        to = start + size
    }

    fun add(x: Double, y: Double, prepend: Boolean) {
        val offset: Int
        if (prepend) {
            if (from < 2) grow(2)
            from -= 2
            offset = from
        } else {
            if (to + 2 > points.size) grow(2)
            offset = to
            to += 2
        }
        // JavaScript's Math.round: halves go up.
        points[offset] = floor(x + 0.5).toInt()
        points[offset + 1] = floor(y + 0.5).toInt()
    }

    fun appendFragment(other: Fragment) {
        val size = other.to - other.from
        if (to + size > points.size) grow(size)
        other.points.copyInto(points, to, other.from, other.to)
        to += size
        end = other.end
    }

    fun lineString(): IntArray = points.copyOfRange(from, to)
}

/** Marching squares: for each of the 16 corner cases, the segments as pairs of edge points. */
private val CASES: Array<Array<Array<IntArray>>> = arrayOf(
    arrayOf(),
    arrayOf(arrayOf(intArrayOf(1, 2), intArrayOf(0, 1))),
    arrayOf(arrayOf(intArrayOf(2, 1), intArrayOf(1, 2))),
    arrayOf(arrayOf(intArrayOf(2, 1), intArrayOf(0, 1))),
    arrayOf(arrayOf(intArrayOf(1, 0), intArrayOf(2, 1))),
    arrayOf(arrayOf(intArrayOf(1, 2), intArrayOf(0, 1)), arrayOf(intArrayOf(1, 0), intArrayOf(2, 1))),
    arrayOf(arrayOf(intArrayOf(1, 0), intArrayOf(1, 2))),
    arrayOf(arrayOf(intArrayOf(1, 0), intArrayOf(0, 1))),
    arrayOf(arrayOf(intArrayOf(0, 1), intArrayOf(1, 0))),
    arrayOf(arrayOf(intArrayOf(1, 2), intArrayOf(1, 0))),
    arrayOf(arrayOf(intArrayOf(0, 1), intArrayOf(1, 0)), arrayOf(intArrayOf(2, 1), intArrayOf(1, 2))),
    arrayOf(arrayOf(intArrayOf(2, 1), intArrayOf(1, 0))),
    arrayOf(arrayOf(intArrayOf(0, 1), intArrayOf(2, 1))),
    arrayOf(arrayOf(intArrayOf(1, 2), intArrayOf(2, 1))),
    arrayOf(arrayOf(intArrayOf(0, 1), intArrayOf(1, 2))),
    arrayOf(),
)

private fun index(width: Int, x: Int, y: Int, point: IntArray): Int = (x * 2 + point[0]) + (y * 2 + point[1]) * (width + 1) * 2

private fun ratio(a: Double, b: Double, c: Double) = (b - a) / (c - a)

/**
 * Contour lines of a height tile (values at the top-left of each pixel), every `interval`.
 * `buffer`: how many pixels into the neighbouring tiles to go. Returns, per elevation, the lines
 * as `[x1, y1, x2, y2, …]` in tile coordinates (0 to `extent`).
 */
fun generateIsolines(interval: Double, tile: HeightTile, extent: Int = 4096, buffer: Int = 1): Map<Double, List<IntArray>> {
    if (interval == 0.0 || interval.isNaN()) return emptyMap()
    val multiplier = extent.toDouble() / (tile.width - 1)
    var tld = 0.0
    var trd = 0.0
    var bld = 0.0
    var brd = 0.0
    var r: Int
    var c = 0
    val segments = LinkedHashMap<Double, MutableList<IntArray>>()
    val fragments = LinkedHashMap<Double, Fragments>()

    fun interpolate(r: Int, point: IntArray, threshold: Double, line: Fragment, prepend: Boolean = false) {
        when {
            point[0] == 0 -> line.add(multiplier * (c - 1), multiplier * (r - ratio(bld, threshold, tld)), prepend) // left
            point[0] == 2 -> line.add(multiplier * c, multiplier * (r - ratio(brd, threshold, trd)), prepend) // right
            point[1] == 0 -> line.add(multiplier * (c - ratio(trd, threshold, tld)), multiplier * (r - 1), prepend) // top
            else -> line.add(multiplier * (c - ratio(brd, threshold, bld)), multiplier * r, prepend) // bottom
        }
    }

    // one pass through the matrix for all thresholds at once (d3-contour makes one per threshold)
    r = 1 - buffer
    while (r < tile.height + buffer) {
        trd = tile.get(0, r - 1)
        brd = tile.get(0, r)
        var minR = min(trd, brd)
        var maxR = max(trd, brd)
        c = 1 - buffer
        while (c < tile.width + buffer) {
            tld = trd
            bld = brd
            trd = tile.get(c, r - 1)
            brd = tile.get(c, r)
            val minL = minR
            val maxL = maxR
            minR = min(trd, brd)
            maxR = max(trd, brd)
            if (tld.isNaN() || trd.isNaN() || brd.isNaN() || bld.isNaN()) {
                c++
                continue
            }
            val lo = min(minL, minR)
            val hi = max(maxL, maxR)
            val end = floor(hi / interval) * interval
            var threshold = ceil(lo / interval) * interval
            while (threshold <= end) {
                val tl = tld > threshold
                val tr = trd > threshold
                val bl = bld > threshold
                val br = brd > threshold
                for (segment in CASES[(if (tl) 8 else 0) or (if (tr) 4 else 0) or (if (br) 2 else 0) or (if (bl) 1 else 0)]) {
                    val level = fragments.getOrPut(threshold) { Fragments() }
                    val start = segment[0]
                    val stop = segment[1]
                    val startIndex = index(tile.width, c, r, start)
                    val endIndex = index(tile.width, c, r, stop)
                    val f = level.byEnd.remove(startIndex)
                    if (f != null) {
                        val g = level.byStart.remove(endIndex)
                        if (g != null) {
                            if (f === g) {
                                // closing a ring
                                interpolate(r, stop, threshold, f)
                                segments.getOrPut(threshold) { ArrayList() }.add(f.lineString())
                            } else {
                                // connecting two segments
                                f.appendFragment(g)
                                level.byEnd[f.end] = f
                            }
                        } else {
                            // adding to the end of f
                            interpolate(r, stop, threshold, f)
                            f.end = endIndex
                            level.byEnd[endIndex] = f
                        }
                    } else {
                        val h = level.byStart.remove(endIndex)
                        if (h != null) {
                            // extending the start of h
                            interpolate(r, start, threshold, h, prepend = true)
                            level.byStart[startIndex] = h
                        } else {
                            // starting a new fragment
                            val fresh = Fragment(endIndex)
                            interpolate(r, start, threshold, fresh)
                            interpolate(r, stop, threshold, fresh)
                            level.byStart[startIndex] = fresh
                            level.byEnd[endIndex] = fresh
                        }
                    }
                }
                threshold += interval
            }
            c++
        }
        r++
    }

    for ((level, open) in fragments) {
        for (value in open.byStart.values) {
            segments.getOrPut(level) { ArrayList() }.add(value.lineString())
        }
    }
    return segments
}
