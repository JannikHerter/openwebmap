package org.openwebmap.app.core.offline

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.io.RandomAccessFile
import java.util.zip.CRC32

/** Replacing lost local bytes over mobile data needs a new offer. */
internal class LocalBytesLost : IOException()

internal const val COPY_BUFFER_BYTES = 256 * 1024

/**
 * One standalone file. Write it in order, either from the old file (checking each part
 * against its checksum from installation) or from one HTTP request for the entire gap.
 * The server sees only ranges of the new area. Never keep the compressed file on disk.
 */
internal class AreaFile(
    name: String,
    layout: List<Long>,
    private val packed: Boolean,
    sources: Iterable<Map<AreaPart, CopyFrom>>,
    /** A region survives restarts. Keep its ordinary packed resume note up to date. */
    private val onCheckpoint: (bytes: Long, wire: Long) -> Unit = { _, _ -> },
) {
    private val parts = parts(layout)
    private val tag = sha256("$name:${layout.joinToString(",")}")
    private val wire = parts.runningFold(0L) { at, part -> at + part.wire }
    private val bytes = parts.runningFold(0L) { at, part -> at + part.bytes }
    private var copies = sources.asSequence().map { copies(parts, it) }.maxByOrNull { run -> run.keys.sumOf { parts[it].wire } }.orEmpty()
    val checksums = LongArray(parts.size)

    // Like a region's resume note, but only for the life of this download (the app
    // discards unfinished route areas on startup). Never resume inside a gzip member.
    private data class Mark(val bytes: Long = 0, val wire: Long = 0, val index: Int = 0, val crc: Long = 0)
    private var start = Mark()
    private var saved = start
    val done: Long get() = saved.bytes

    /** The last download ended with an answer that wasn't the range asked for. */
    var refused = false
        private set
    val missing: Long get() = wire.last() - saved.wire - copies.keys.filter { it >= saved.index }.sumOf { parts[it].wire }

    /**
     * Continue a region from its ordinary on-disk checkpoint. Never index the
     * unchecked prefix or copy a partial tile. If nothing can be saved, let the
     * normal downloader resume it. Always get at least one tagged response.
     */
    fun resume(raw: Long, compressed: Long): Boolean {
        val i = bytes.indexOfLast { it <= raw }
        if (i !in parts.indices || compressed !in wire[i] until wire[i + 1] ||
            (raw == bytes[i]) != (compressed == wire[i]) || (!packed && raw != compressed)
        ) return false
        val first = if (raw == bytes[i]) i else i + 1
        copies = copies.filterKeys { it >= first }
        if (copies.size == parts.size - i) copies = copies - parts.lastIndex
        if (copies.isEmpty()) return false
        start = Mark(raw, compressed, i)
        saved = start
        return true
    }

    /** The old area may have been deleted while waiting for the user's answer. */
    fun dropMissingSource(): Boolean {
        val source = copies.values.firstOrNull() ?: return false
        if (copies.keys.none { it >= saved.index } || source.file.isFile) return false
        copies = emptyMap()
        return true
    }

    suspend fun download(
        service: AreaRanges,
        path: String,
        server: String,
        file: File,
        allowed: () -> Boolean,
        progress: (Long) -> Unit,
    ): Boolean = RandomAccessFile(file, "rw").use { out ->
        val context = currentCoroutineContext()
        refused = false
        val buffer = ByteArray(COPY_BUFFER_BYTES)
        val crc = CRC32()
        var index = start.index
        var position = start.bytes
        var lastReport = saved.bytes

        fun check(data: ByteArray, offset: Int, length: Int) {
            context.ensureActive()
            var at = offset
            while (at < offset + length) {
                val n = minOf(bytes[index + 1] - position, (offset + length - at).toLong()).toInt()
                crc.update(data, at, n)
                position += n
                at += n
                if (position == bytes[index + 1]) {
                    val expected = if (index < saved.index) checksums[index] else copies[index]?.checksum
                    if (expected != null && expected != crc.value) throw LocalBytesLost()
                    checksums[index++] = crc.value
                    crc.reset()
                }
            }
            if (position - lastReport >= 1024 * 1024) {
                lastReport = position
                progress(position)
            }
        }

        // A retry reads back only the committed prefix. Recreate the running checksum
        // of a part stopped halfway through and reject even same-size damage.
        try {
            if (out.length() < saved.bytes) throw LocalBytesLost()
            out.setLength(saved.bytes)
            out.seek(start.bytes)
            while (position < saved.bytes) {
                val n = minOf(saved.bytes - position, buffer.size.toLong()).toInt()
                out.readFully(buffer, 0, n)
                check(buffer, 0, n)
            }
            if (crc.value != saved.crc) throw LocalBytesLost()
        } catch (e: LocalBytesLost) {
            saved = start
            throw e
        }

        fun checkpoint(at: Long) {
            if (packed) onCheckpoint(position, at)
            saved = Mark(position, at, index, crc.value)
        }

        var source: RandomAccessFile? = null
        try {
            while (index < parts.size) {
                context.ensureActive()
                val copy = copies[index]
                if (copy != null) {
                    val end = bytes[index + 1]
                    while (position < end) {
                        val n = minOf(end - position, buffer.size.toLong()).toInt()
                        try {
                            // All copies for this file come from a single previous file.
                            val old = source ?: RandomAccessFile(copy.file, "r").also { source = it }
                            if (position == bytes[index]) old.seek(copy.offset)
                            old.readFully(buffer, 0, n)
                            check(buffer, 0, n)
                        } catch (_: IOException) {
                            copies = emptyMap()
                            throw LocalBytesLost()
                        }
                        // A write failure says nothing about the old area.
                        out.write(buffer, 0, n)
                    }
                    checkpoint(wire[index])
                    continue
                }
                if (!allowed()) return false
                var until = index + 1
                while (until < parts.size && until !in copies) until++
                val range = AreaRange(tag, wire.last(), packed, saved.wire, wire[until], position, bytes[until])
                val sink = object : OutputStream() {
                    override fun write(b: Int) = write(byteArrayOf(b.toByte()), 0, 1)

                    override fun write(b: ByteArray, off: Int, len: Int) {
                        if (len > range.endBytes - position) throw RangeRefused()
                        if (packed && (index != saved.index || len > bytes[index + 1] - position)) {
                            throw RangeRefused() // a gzip member across a tile's end
                        }
                        check(b, off, len)
                        out.write(b, off, len)
                        if (!packed && position < range.endBytes) checkpoint(position)
                    }
                }
                val ok = try {
                    service.downloadRange(path, server, range, sink) { raw, compressed ->
                        // (a member that ends elsewhere than the layout's tile)
                        if (raw != position || compressed < wire[index] ||
                            (position == bytes[index] && compressed != wire[index]) ||
                            (position > bytes[index] && compressed >= wire[index + 1])
                        ) throw RangeRefused()
                        if (position < range.endBytes) checkpoint(compressed)
                    }
                } catch (_: RangeRefused) {
                    refused = true
                    false
                }
                if (!ok || position != range.endBytes) return false
                checkpoint(range.end)
            }
            progress(position)
            out.length() == bytes.last()
        } finally {
            source?.close()
        }
    }
}
