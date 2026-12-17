package org.openwebmap.app.core.contours

import java.io.ByteArrayOutputStream

internal const val CONTOUR_LAYER = "contours"

/**
 * The line layer for MapLibre's CustomVectorSource. Marching squares already gives us
 * buffered coordinates in the tile's grid. The only attributes are whole metres and
 * the index-line flag. Field numbers from https://github.com/mapbox/vector-tile-spec/tree/master/2.1
 */
internal fun contourVectorTile(lines: List<ContourLine>): ByteArray {
    if (lines.isEmpty()) return byteArrayOf()
    val tile = ByteArrayOutputStream()
    tile.message(3) { // layer
        message(1) { write(CONTOUR_LAYER.toByteArray()) }
        val values = linkedMapOf<Int, Int>()
        fun index(value: Int) = values.getOrPut(value) { values.size }
        for (line in lines) {
            val xy = line.xy
            // Rounding can put two points on top of each other. A LineTo must move.
            val deltas = ByteArrayOutputStream()
            var segments = 0
            for (i in 2 until xy.size step 2) {
                val dx = xy[i] - xy[i - 2]
                val dy = xy[i + 1] - xy[i - 1]
                if (dx == 0 && dy == 0) continue
                deltas.varint(zigzag(dx))
                deltas.varint(zigzag(dy))
                segments++
            }
            if (segments == 0) continue
            message(2) { // feature
                message(2) { // tags, pairs of key and value indices
                    varint(0)
                    varint(index(line.ele.toInt()))
                    varint(1)
                    varint(index(line.level))
                }
                number(3, 2) // LINESTRING
                message(4) { // geometry
                    varint(9) // MoveTo once
                    varint(zigzag(xy[0]))
                    varint(zigzag(xy[1]))
                    varint((segments shl 3) or 2) // LineTo
                    deltas.writeTo(this)
                }
            }
        }
        message(3) { write("ele".toByteArray()) }
        message(3) { write("level".toByteArray()) }
        for (value in values.keys) message(4) {
            if (value < 0) number(6, zigzag(value)) else number(5, value)
        }
        number(5, CONTOUR_EXTENT)
        number(15, 2) // MVT version
    }
    return tile.toByteArray()
}

private fun zigzag(v: Int) = (v shl 1) xor (v shr 31)

private fun ByteArrayOutputStream.varint(value: Int) {
    var n = value
    while (n >= 128) {
        write((n and 127) or 128)
        n = n ushr 7
    }
    write(n)
}

private fun ByteArrayOutputStream.number(field: Int, value: Int) {
    varint(field shl 3)
    varint(value)
}

private inline fun ByteArrayOutputStream.message(field: Int, fill: ByteArrayOutputStream.() -> Unit) {
    val bytes = ByteArrayOutputStream().apply(fill)
    varint((field shl 3) or 2)
    varint(bytes.size())
    bytes.writeTo(this)
}
