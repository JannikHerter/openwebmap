package org.openwebmap.app.data

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import org.openwebmap.app.core.offline.AreaFile
import org.openwebmap.app.core.offline.AreaRanges
import org.openwebmap.app.core.offline.COPY_BUFFER_BYTES
import org.openwebmap.app.core.offline.LocalBytesLost
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.available
import org.openwebmap.app.core.offline.sha256
import org.openwebmap.app.core.offline.validParts
import java.io.File
import java.io.IOException

/** Only the selected build's map and packed routing file. The region stamps
 * differ even for two extracts from the very same archive (offline-layout.ts). */
@Serializable
internal data class RegionLayout(val name: String, val source: String, val parts: List<Long>) {
    fun valid(region: OfflineRegion, packed: Boolean): Boolean {
        if (!SOURCE.matches(source)) return false
        if (packed) return name == "${region.files}.routing.tar.gz" &&
            validParts(parts, region.routingBytes, region.routingGzBytes, true)
        // A map resumes from its length alone. Check each local block in full before
        // writing any of it, even if the process dies in the middle of the copy.
        return name == "${region.files}.pmtiles" && validParts(parts, region.mapBytes, region.mapBytes, false, 8192) &&
            (4 until parts.size step 3).all { parts[it] <= COPY_BUFFER_BYTES }
    }

    companion object {
        private val SOURCE = Regex("[0-9a-f]{64}")

        fun read(layouts: JsonArray?, region: OfflineRegion): List<RegionLayout> {
            if (layouts == null || layouts.size > 2) return emptyList()
            return layouts.mapNotNull { item ->
                runCatching { Json.decodeFromJsonElement(serializer(), item) }.getOrNull()
                    ?.takeIf { it.valid(region, it.name.endsWith(".gz")) }
            }
        }
    }
}

internal fun regionIndex(file: File) = File(file.path + ".parts")

/** Optional and local to this installation. A lost index costs a normal download.
 * Bind it to the full server URL and the installed file, separately from its contents. */
@Serializable
internal data class RegionIndex(val layout: RegionLayout, val checksums: List<Long>) {
    /** Beside the part as soon as the file is complete (`OfflineStore.commit` takes it along):
     * a later file that is cut off doesn't cost this one its index. */
    fun save(file: File, part: File, server: String) {
        runCatching {
            val text = Json.encodeToString(serializer(), this)
            val digest = sha256("$server/${file.name}:$text")
            regionIndex(part).writeText("$digest\n$text")
        }
    }

    companion object {
        fun read(file: File, server: String, region: OfflineRegion, packed: Boolean): RegionIndex? = runCatching {
            val index = regionIndex(file)
            if (index.length() !in 1..512 * 1024L || file.length() != (if (packed) region.routingBytes else region.mapBytes)) return null
            val saved = index.readText()
            val text = saved.substringAfter('\n')
            if (sha256("$server/${file.name}:$text") != saved.substringBefore('\n')) return null
            Json.decodeFromString(serializer(), text).takeIf {
                it.layout.valid(region, packed) && it.checksums.size == it.layout.parts.size / 3
            }
        }.getOrNull()
    }
}

/** Only installed regions with overlapping boxes are worth consulting. Keep one
 * candidate index in memory at a time. The actual match is on source and ranges. */
private fun OfflineRegion.overlaps(other: OfflineRegion): Boolean {
    val a = bounds ?: return false
    val b = other.bounds ?: return false
    return a.west < b.east && b.west < a.east && a.south < b.north && b.south < a.north
}

/** A tap authorises the full region. If an installed file disappears or fails its
 * checksum, AreaFile drops it and can fetch the rest from the last checked byte.
 * Null leaves the file, and what is there of it, to the ordinary downloader: also when a
 * range is refused (a proxy that drops a header must not cost anyone the region). */
internal suspend fun OfflineStore.downloadWithLayout(
    layout: RegionLayout,
    region: OfflineRegion,
    service: AreaRanges,
    server: String,
    part: File,
    allowed: () -> Boolean,
    progress: (Long) -> Unit,
): Boolean? {
    val packed = layout.name.endsWith(".gz")
    val sources = installed.value.asSequence().filter { it.files != region.files && it.overlaps(region) }.mapNotNull { old ->
        val file = if (packed) routingFile(old) else mapFile(old)
        val index = RegionIndex.read(file, server, old, packed) ?: return@mapNotNull null
        if (index.layout.source != layout.source) return@mapNotNull null
        available(file, index.layout.parts, index.checksums)
    }
    val note = resumeNote(part)
    val plan = AreaFile("${layout.name}:${layout.source}", layout.parts, packed, sources.asIterable()) { raw, wire ->
        writeResume(note, Unpacked(raw, wire))
    }
    // Opening the destination creates an empty file. Even a nonempty tar
    // has no usable prefix until its first complete gzip member.
    val size = part.length()
    val at = when {
        size == 0L -> null
        !packed -> Unpacked(size, size)
        else -> readResume(note)?.takeIf { it.bytes in 1..size && it.packed in 1..region.routingGzBytes }
    }
    if (at != null && !plan.resume(at.bytes, at.packed)) return null
    suspend fun receive() = plan.download(service, "/tiles/offline/${layout.name}", server, part, allowed, progress)
    if (at == null && note.exists() && !note.delete()) return false
    val ok = try {
        try {
            receive()
        } catch (_: LocalBytesLost) {
            // on from the last checked byte, without the copies
            receive()
        }
    } catch (_: IOException) {
        false
    }
    currentCoroutineContext().ensureActive()
    // A prefix that survived a restart has no installation checksums.
    if (ok && at == null) {
        RegionIndex(layout, plan.checksums.toList()).save(if (packed) routingFile(region) else mapFile(region), part, server)
    }
    return if (plan.refused && allowed()) null else ok
}
