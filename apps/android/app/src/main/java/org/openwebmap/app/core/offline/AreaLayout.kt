package org.openwebmap.app.core.offline

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.security.MessageDigest

/** One consecutive range of an offline file. Ends are exclusive, in both coordinate systems. */
data class AreaRange(
    val tag: String,
    val total: Long,
    val packed: Boolean,
    val start: Long,
    val end: Long,
    val startBytes: Long,
    val endBytes: Long,
)

/** An answer that isn't the range asked for (another layout, a proxy that drops the header or
 * the range, broken members), unlike a lost connection: asking again brings the same. */
class RangeRefused : IOException()

/** Only the requested bytes, unpacked as they arrive. A packed range ends on a member boundary. */
interface AreaRanges {
    /** False when the connection or the server fails. Throws `RangeRefused`. */
    suspend fun downloadRange(
        path: String,
        server: String,
        range: AreaRange,
        out: OutputStream,
        onMember: (bytes: Long, packed: Long) -> Unit,
    ): Boolean
}

/**
 * The server's offsets in one immutable source, compressed lengths and lengths on disk
 * (offline-corridor.ts). The map is sent as is. Its header and the tar end have no source
 * offset (-1): they belong to the requested area and must come from the server.
 */
@Serializable
data class AreaLayout(val map: List<Long>, val routing: List<Long>) {
    internal fun valid(area: OfflineRegion): Boolean =
        validParts(map, area.mapBytes, area.mapBytes, false) &&
            validParts(routing, area.routingBytes, area.routingGzBytes, true)
}

internal fun validParts(parts: List<Long>, bytes: Long, wire: Long, packed: Boolean, limit: Int = if (packed) MAX_AREA_CELLS * 3 + 1 else 4096): Boolean {
    if (parts.size !in 3..3 * limit || parts.size % 3 != 0) return false
    var left = bytes
    var remaining = wire
    for (i in parts.indices step 3) {
        val offset = parts[i]
        val size = parts[i + 1]
        val length = parts[i + 2]
        val own = if (packed) i == parts.size - 3 else i == 0
        if (size !in 1..remaining || length !in 1..left || (!packed && length != size)) return false
        if (own && offset != -1L || !own && offset !in 0..Long.MAX_VALUE - size) return false
        left -= length
        remaining -= size
    }
    return left == 0L && remaining == 0L
}

internal fun sha256(text: String): String = MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).toHexString()

/** Only read on a new, overlapping trip. A missing or damaged index costs a normal download. */
@Serializable
internal data class AreaIndex(val layout: AreaLayout, val map: List<Long>, val routing: List<Long>) {
    fun save(file: File, server: String): String? = runCatching {
        val text = Json.encodeToString(serializer(), this)
        file.writeText(text)
        sha256("$server/${file.name}:$text")
    }.getOrNull()

    companion object {
        fun read(file: File, server: String, area: RouteArea): AreaIndex? = runCatching {
            if (area.indexHash == null || file.length() !in 1..512 * 1024L) return null
            val text = file.readText()
            if (sha256("$server/${file.name}:$text") != area.indexHash) return null
            Json.decodeFromString(serializer(), text).takeIf {
                it.layout.valid(area.region) && it.map.size == it.layout.map.size / 3 && it.routing.size == it.layout.routing.size / 3
            }
        }.getOrNull()
    }
}

/** The same triple in another file of this server and immutable source means the same bytes. */
internal data class AreaPart(val source: Long, val wire: Long, val bytes: Long)
internal data class CopyFrom(val file: File, val offset: Long, val checksum: Long)

internal fun parts(layout: List<Long>): List<AreaPart> = layout.chunked(3) { (source, wire, bytes) -> AreaPart(source, wire, bytes) }

internal fun available(file: File, layout: List<Long>, checksums: List<Long>): Map<AreaPart, CopyFrom> = buildMap {
    var offset = 0L
    parts(layout).forEachIndexed { i, part ->
        if (part.source >= 0) put(part, CopyFrom(file, offset, checksums[i]))
        offset += part.bytes
    }
}

/**
 * Copy the largest consecutive runs. Keep small fragments in the download to save round
 * trips. At most eleven requests per file, however fragmented the overlap.
 */
internal fun copies(parts: List<AreaPart>, local: Map<AreaPart, CopyFrom>): Map<Int, CopyFrom> {
    val runs = mutableListOf<Pair<IntRange, Long>>()
    var i = 0
    while (i < parts.size) {
        if (parts[i] !in local) {
            i++
            continue
        }
        val start = i
        var saved = 0L
        while (i < parts.size && parts[i] in local) saved += parts[i++].wire
        if (saved >= 1024 * 1024) runs += (start until i) to saved
    }
    return buildMap {
        for ((run, _) in runs.sortedByDescending { it.second }.take(10)) {
            for (index in run) put(index, local.getValue(parts[index]))
        }
    }
}
