package org.openwebmap.app.core.contours

import org.junit.Assert.assertEquals
import org.junit.Test
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/** Port of maplibre-contour's src/isolines.test.ts (each case also turned by 90°, 180° and 270°). */
class IsolinesTest {
    private fun heightTile(vararg values: Number): HeightTile {
        val size = sqrt(values.size.toDouble()).toInt()
        return HeightTile.fromRawDem(DemTile(size, size, FloatArray(values.size) { values[it].toFloat() }))
    }

    private fun heightTile(rows: List<List<Number>>): HeightTile = heightTile(*rows.flatten().toTypedArray())

    private fun round(n: Double): Double = floor(n * 1000 + 0.001 + 0.5) / 1000

    private fun rotate(x: Double, y: Double, ax: Double, ay: Double, angle: Int): Pair<Double, Double> {
        val theta = angle * PI / 180
        val s = sin(theta)
        val c = cos(theta)
        val rx = x - ax
        val ry = y - ay
        return round(ax + rx * c - ry * s) to round(ay + ry * c + rx * s)
    }

    private fun runTest(name: String, rotation: Int, interval: Double, tile: HeightTile, expected: Map<Double, List<List<Double>>>) {
        val size = tile.width
        val center = (size - 1) / 2.0
        val rotated = HeightTile(tile.width, tile.height) { x, y ->
            require(x in 0 until size) { "x=$x" }
            require(y in 0 until size) { "y=$y" }
            val (nx, ny) = rotate(x.toDouble(), y.toDouble(), center, center, rotation)
            tile.get(round(nx).roundToInt(), round(ny).roundToInt())
        }
        val isolines = generateIsolines(interval, rotated, 4096, 0)
        val result = isolines.mapValues { (_, lines) ->
            lines.map { line ->
                val out = ArrayList<Double>()
                for (i in line.indices step 2) {
                    val (x, y) = rotate(line[i] * (size - 1) / 4096.0, line[i + 1] * (size - 1) / 4096.0, center, center, rotation)
                    // (-0.0 is 0 here, as to the original's test)
                    out += x + 0.0
                    out += y + 0.0
                }
                out
            }
        }
        assertEquals("$name (rotation=$rotation)", expected, result)
    }

    private fun runTestWithRotations(name: String, interval: Double, tile: HeightTile, expected: Map<Double, List<List<Double>>>) {
        for (rotation in listOf(0, 90, 180, 270)) runTest(name, rotation, interval, tile, expected)
    }

    @Test
    fun `corners and edges`() {
        runTestWithRotations("corner halfway", 2.0, heightTile(1, 1, 1, 3), mapOf(2.0 to listOf(listOf(1.0, 0.5, 0.5, 1.0))))
        runTestWithRotations("corner above most of the way", 2.0, heightTile(1, 1, 1, 2.33333), mapOf(2.0 to listOf(listOf(1.0, 0.75, 0.75, 1.0))))
        runTestWithRotations(
            "two contours",
            2.0,
            heightTile(1, 1, 1, 5),
            mapOf(2.0 to listOf(listOf(1.0, 0.25, 0.25, 1.0)), 4.0 to listOf(listOf(1.0, 0.75, 0.75, 1.0))),
        )
        runTestWithRotations("edge above threshold", 2.0, heightTile(1, 1, 2.33333, 2.33333), mapOf(2.0 to listOf(listOf(1.0, 0.75, 0.0, 0.75))))
        runTestWithRotations("corner up to threshold", 2.0, heightTile(1, 1, 1, 2), emptyMap())
        runTestWithRotations("omit empty point??", 2.0, heightTile(2, 3, 3, 3), mapOf(2.0 to listOf(listOf(0.0, 0.0, 0.0, 0.0))))
        runTestWithRotations("side up to threshold", 2.0, heightTile(1, 2, 1, 2), emptyMap())
        runTestWithRotations("side down to threshold", 2.0, heightTile(2, 3, 2, 3), mapOf(2.0 to listOf(listOf(0.0, 0.0, 0.0, 1.0))))
        runTestWithRotations(
            "threshold middle",
            2.0,
            heightTile(listOf(listOf(1, 1, 1, 1), listOf(1, 2, 1, 1), listOf(1, 2, 1, 1), listOf(1, 1, 1, 1))),
            emptyMap(),
        )
        runTestWithRotations(
            "corner below threshold",
            2.0,
            heightTile(listOf(listOf(1, 2.3333333), listOf(2.3333333, 2.3333333))),
            mapOf(2.0 to listOf(listOf(0.75, 0.0, 0.0, 0.75))),
        )
        runTestWithRotations("no contours", 2.0, heightTile(1, 1, 1, 1), emptyMap())
    }

    @Test
    fun `saddle, joined segments and rings`() {
        runTest(
            "saddle",
            0,
            2.0,
            heightTile(listOf(listOf(1, 2.3333333), listOf(2.3333333, 1))),
            mapOf(2.0 to listOf(listOf(0.25, 1.0, 0.0, 0.75), listOf(0.75, 0.0, 1.0, 0.25))),
        )
        runTestWithRotations(
            "connect segments",
            2.0,
            heightTile(listOf(listOf(1, 3, 3), listOf(1, 1, 3), listOf(1, 1, 1))),
            mapOf(2.0 to listOf(listOf(0.5, 0.0, 1.0, 0.5, 1.5, 1.0, 2.0, 1.5))),
        )
        runTest(
            "center point above",
            0,
            2.0,
            heightTile(listOf(listOf(1, 1, 1), listOf(1, 3, 1), listOf(1, 1, 1))),
            mapOf(2.0 to listOf(listOf(1.5, 1.0, 1.0, 0.5, 0.5, 1.0, 1.0, 1.5, 1.5, 1.0))),
        )
        runTest(
            "center point below",
            0,
            2.0,
            heightTile(listOf(listOf(3, 3, 3), listOf(3, 1, 3), listOf(3, 3, 3))),
            mapOf(2.0 to listOf(listOf(1.0, 1.5, 0.5, 1.0, 1.0, 0.5, 1.5, 1.0, 1.0, 1.5))),
        )
    }

    @Test
    fun `no interval, no lines`() {
        assertEquals(emptyMap<Double, List<IntArray>>(), generateIsolines(0.0, heightTile(1, 1, 1, 5)))
    }
}
