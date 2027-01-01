package org.openwebmap.app.core.offline.search

import org.openwebmap.app.core.geo.LngLat
import kotlin.math.PI
import kotlin.math.atan
import kotlin.math.sinh

internal class MapLabel(
    val name: String,
    val kind: String,
    val at: LngLat,
    val words: List<String> = wordsFolded(fold(name), joined = false),
    val localWords: List<String> = words,
)

/**
 * Read just the named points of one Protomaps layer (vector-tile-spec 2.1). An MVT feature
 * refers to a layer's key and value tables, which can follow the features in the file.
 * Feature ids in the tile use their own encoding. Place cards use the point's coordinates.
 */
internal fun mapLabels(bytes: ByteArray, z: Int, x: Int, y: Int, layer: String): List<MapLabel> = buildList {
    Proto(bytes).fields { tag, tile ->
        if (tag != 26) return@fields
        val data = tile.message()
        var name = ""
        var extent = 4096
        data.fields { field, p ->
            when (field) {
                10 -> name = p.string()
                40 -> extent = p.number()
            }
        }
        if (name != layer || extent <= 0) return@fields
        val keys = ArrayList<String>()
        val values = ArrayList<String?>()
        val features = ArrayList<Proto>()
        data.fields { field, p ->
            when (field) {
                18 -> features += p.message()
                26 -> keys += p.string()
                34 -> {
                    var value: String? = null
                    p.message().fields { type, v -> if (type == 10) value = v.string() }
                    values += value
                }
            }
        }
        for (feature in features) {
            var point = false
            var geometry: Proto? = null
            var label: String? = null
            var kind: String? = null
            val translations = if (layer == "places") mutableListOf<String>() else null
            feature.fields { field, p ->
                when (field) {
                    18 -> {
                        val tags = p.message()
                        while (tags.more()) {
                            val key = keys[tags.number()]
                            val value = values[tags.number()]
                            when (key) {
                                "name" -> label = value
                                "kind" -> kind = value
                                else -> if (translations != null && value != null && key.startsWith("name:")) {
                                    translations.add(value)
                                }
                            }
                        }
                    }
                    24 -> point = p.number() == 1
                    34 -> geometry = p.message()
                }
            }
            val text = label?.takeIf { it.isNotBlank() } ?: continue
            val g = geometry ?: continue
            if (!point || g.number() != 9) continue // one MoveTo
            val dx = g.delta()
            val dy = g.delta()
            // Buffered copies belong to the neighbouring tile.
            if (dx !in 0 until extent || dy !in 0 until extent) continue
            val n = 1 shl z
            val lon = (x + dx.toDouble() / extent) / n * 360 - 180
            val lat = Math.toDegrees(atan(sinh(PI * (1 - 2 * (y + dy.toDouble() / extent) / n))))
            val local = MapLabel(text, kind.orEmpty(), LngLat(lon, lat))
            add(local)
            // Each translation can locate the town and remove just its own words from the query.
            if (local.kind == "locality" && !translations.isNullOrEmpty()) {
                val seen = mutableSetOf(local.words)
                for (translation in translations) {
                    val words = wordsFolded(fold(translation), joined = false)
                    if (words.isNotEmpty() && seen.add(words)) {
                        add(MapLabel(text, local.kind, local.at, words, local.words))
                    }
                }
            }
        }
    }
}

/** A slice of a protobuf message. Skip unknown fields, including other layers' geometries. */
private class Proto(private val bytes: ByteArray, private var pos: Int = 0, private val end: Int = bytes.size) {
    fun more() = pos < end

    fun number(): Int {
        var v = 0
        // Only the low 32 bits are needed. A skipped id can use all ten bytes.
        for (shift in 0..63 step 7) {
            require(more())
            val b = bytes[pos++].toInt()
            if (shift < 32) v = v or ((b and 127) shl shift)
            if (b >= 0) return v
        }
        throw IllegalArgumentException("Invalid varint")
    }

    fun delta(): Int = number().let { (it ushr 1) xor -(it and 1) }

    private fun advance(size: Int) {
        require(size in 0..end - pos)
        pos += size
    }

    fun message(): Proto {
        val size = number()
        val start = pos
        advance(size)
        return Proto(bytes, start, pos)
    }

    fun string(): String {
        val size = number()
        advance(size)
        return String(bytes, pos - size, size, Charsets.UTF_8)
    }

    inline fun fields(read: (Int, Proto) -> Unit) {
        val p = Proto(bytes, pos, end)
        while (p.more()) {
            val tag = p.number()
            val start = p.pos
            read(tag, p)
            if (p.pos == start) when (tag and 7) {
                0 -> p.number()
                1 -> p.advance(8)
                2 -> p.advance(p.number())
                5 -> p.advance(4)
                else -> throw IllegalArgumentException("Invalid wire type")
            }
        }
    }
}
