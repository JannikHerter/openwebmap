package org.openwebmap.app.core.importer

import kotlinx.coroutines.CancellationException
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.ZipInputStream

/**
 * ZipInputStream can't advance past an entry it can't unpack. Only then, find the next entries
 * by their offsets in the central directory (web: importer/zip.ts). Searching for a local header
 * in the data would mistake e.g. a ZIP inside a photo or Drive backup for files of this export.
 *
 * A picker stream may allow neither seeking nor reopening. Try a new stream for the directory
 * and one for the remaining entries. On failure the caller keeps the places it has, with a warning.
 */
internal fun recoverZip(
    open: () -> InputStream?,
    completed: Int,
    proceed: () -> Unit,
    read: (ZipInputStream, String) -> Unit,
) {
    val offsets = open()?.use { zipOffsets(it, proceed) } ?: return
    if (completed + 1 >= offsets.lastIndex) return
    open()?.buffered()?.use { input ->
        val part = ZipPart(input, proceed)
        for (i in completed + 1 until offsets.lastIndex) {
            part.moveTo(offsets[i], offsets[i + 1])
            try {
                ZipInputStream(part, Charsets.ISO_8859_1).use { zip ->
                    zip.nextEntry?.let { read(zip, it.name) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Already marked damaged. The next entry has a boundary of its own.
            }
        }
    }
}

/** At most this much directory and comment, even in a multi-gigabyte Takeout. */
private const val TAIL = 2 * 1024 * 1024

private fun zipOffsets(input: InputStream, proceed: () -> Unit): LongArray? {
    val bytes = ByteArray(2 * TAIL)
    var base = 0L
    var size = 0
    while (true) {
        proceed()
        if (size == bytes.size) {
            bytes.copyInto(bytes, 0, TAIL)
            base += TAIL
            size = TAIL
        }
        val n = input.read(bytes, size, minOf(65536, bytes.size - size))
        if (n <= 0) break
        size += n
    }

    val tail = ByteBuffer.wrap(bytes, 0, size).order(ByteOrder.LITTLE_ENDIAN)
    fun short(i: Int) = tail.getShort(i).toInt() and 0xffff
    fun uint(i: Int) = tail.getInt(i).toLong() and 0xffffffffL
    val end = (size - 22 downTo maxOf(0, size - 65557)).firstOrNull {
        tail.getInt(it) == 0x06054b50 && it + 22 + short(it + 20) == size
    } ?: return null
    val count = short(end + 10)
    val directory = uint(end + 16)
    if (uint(end + 4) != 0L || count != short(end + 8) || count == 0xffff ||
        directory + uint(end + 12) != base + end || directory < base + size - TAIL) return null
    var at = (directory - base).toInt()
    val offsets = LongArray(count + 1)
    for (i in 0 until count) {
        if (at + 46 > end || tail.getInt(at) != 0x02014b50) return null
        offsets[i] = uint(at + 42)
        at += 46 + short(at + 28) + short(at + 30) + short(at + 32)
    }
    // The directory needn't list the entries in physical order.
    offsets[count] = directory
    offsets.sort()
    if (at != end || offsets.first() != 0L || offsets.last() != directory ||
        (0 until count).any { offsets[it + 1] - offsets[it] < 30 }) return null
    return offsets
}

/** One local entry at a time. ZipInputStream can read ahead and closes its input. */
private class ZipPart(private val input: InputStream, private val proceed: () -> Unit) : InputStream() {
    private val discard = ByteArray(64 * 1024)
    private var position = 0L
    private var limit = 0L

    fun moveTo(start: Long, end: Long) {
        proceed()
        while (position < start) {
            val n = input.read(discard, 0, minOf(start - position, discard.size.toLong()).toInt())
            check(n > 0)
            position += n
            proceed()
        }
        limit = end
    }

    override fun read(): Int {
        if (position == limit) return -1
        val byte = input.read()
        if (byte >= 0) position++
        return byte
    }

    override fun read(bytes: ByteArray, off: Int, len: Int): Int {
        if (len == 0) return 0
        if (position == limit) return -1
        val n = input.read(bytes, off, minOf(len.toLong(), limit - position).toInt())
        if (n > 0) position += n
        return n
    }
}
