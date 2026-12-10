package org.openwebmap.app.data

import java.io.EOFException
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.io.RandomAccessFile
import java.util.zip.CRC32
import java.util.zip.DataFormatException
import java.util.zip.Inflater

/*
 * A region's routing tiles as the server sends them: `<files>.routing.tar.gz`, gzip members one
 * after the other, each of a few MB of the tar (scripts/data/pack-routing.py). The phone unpacks
 * them as they arrive and keeps only the tar, the same bytes as the server's `.routing.tar`.
 * After each whole member it notes how far it is in both files: a download that was cut off goes
 * on from the end of the last whole member, with the rest of the packed file from there
 * (`Range`). What arrived of the member after it is unpacked again.
 */

/** How far a packed download is: this many bytes of the file, from this many of the packed one. */
data class Unpacked(val bytes: Long, val packed: Long)

/** What arrived is no packed file of ours, or a damaged one: nothing of it is to be kept. */
class BadPack(message: String) : Exception(message)

/** The note of how far a packed download's part is: `<part>.resume` beside it. */
fun resumeNote(part: File) = File(part.path + ".resume")

/** What the note says; null if there is none, or one that can't be read. */
fun readResume(note: File): Unpacked? = runCatching {
    val (bytes, packed) = note.readText().trim().split(' ').map(String::toLong)
    Unpacked(bytes, packed)
}.getOrNull()

/** Writes the note beside the old one and puts it in its place: never half a note. */
fun writeResume(note: File, at: Unpacked) {
    val next = File(note.path + ".tmp")
    next.writeText("${at.bytes} ${at.packed}")
    if (!next.renameTo(note)) throw IOException("could not write $note")
}

/** Cuts a file to `bytes` (none there: nothing to cut). */
fun cutTo(file: File, bytes: Long) {
    if (file.exists()) RandomAccessFile(file, "rw").use { it.setLength(bytes) }
}

/** The input, read in blocks, and how much of it was taken. */
private class Blocks(private val input: InputStream) {
    val buf = ByteArray(256 * 1024)
    var pos = 0
    var end = 0

    /** Bytes read from the input so far (taken or still in the buffer). */
    var read = 0L

    /** Bytes of the input that were taken. */
    val taken: Long get() = read - (end - pos)

    /** Something in the buffer; false at the end of the input. */
    fun fill(): Boolean {
        if (pos < end) return true
        while (true) {
            val n = input.read(buf)
            if (n < 0) return false
            if (n > 0) {
                pos = 0
                end = n
                read += n
                return true
            }
        }
    }

    /** The next byte; the input ends inside a member: a cut-off transfer. */
    fun byte(): Int {
        if (!fill()) throw EOFException("cut off inside a member")
        return buf[pos++].toInt() and 0xff
    }

    fun skip(n: Int) = repeat(n) { byte() }

    fun le16(): Int = byte() or (byte() shl 8)
    fun le32(): Long = (le16().toLong()) or (le16().toLong() shl 16)
}

/** A name or comment of the header: up to its zero byte. */
private fun skipName(blocks: Blocks) {
    while (true) if (blocks.byte() == 0) return
}

private const val FHCRC = 2
private const val FEXTRA = 4
private const val FNAME = 8
private const val FCOMMENT = 16

/**
 * Unpacks the gzip members of `input` into `out`, as many as come, and says after each whole one
 * how far it is (`onMember`; counted on from `from`). Each member's check sum and length are
 * checked before it counts. `limit`: how large the file and the packed file are; more than that
 * of either is no file of ours. Returns where the input ended, which is the end of a member.
 *
 * Throws `BadPack` for what is not such members (damaged ones among them), and an
 * `IOException` when the input ends inside a member or can't be read (a cut-off transfer: what
 * the note says is still true).
 */
fun unpackMembers(
    input: InputStream,
    out: OutputStream,
    from: Unpacked,
    limit: Unpacked,
    onMember: (Unpacked) -> Unit = {},
    onOutput: (Long) -> Unit = {},
): Unpacked {
    val blocks = Blocks(input)
    val inflater = Inflater(true)
    val crc = CRC32()
    val chunk = ByteArray(256 * 1024)
    var bytes = from.bytes
    try {
        while (blocks.fill()) {
            // the header (RFC 1952): what `gzip` and Python write, with or without a name
            if (blocks.byte() != 0x1f || blocks.byte() != 0x8b) throw BadPack("not a gzip member")
            if (blocks.byte() != 8) throw BadPack("not deflate")
            val flags = blocks.byte()
            if (flags and 0xe0 != 0) throw BadPack("unknown gzip flags")
            blocks.skip(6)
            if (flags and FEXTRA != 0) blocks.skip(blocks.le16())
            if (flags and FNAME != 0) skipName(blocks)
            if (flags and FCOMMENT != 0) skipName(blocks)
            if (flags and FHCRC != 0) blocks.skip(2)
            inflater.reset()
            crc.reset()
            var size = 0L
            while (!inflater.finished()) {
                if (inflater.needsInput()) {
                    if (!blocks.fill()) throw EOFException("cut off inside a member")
                    inflater.setInput(blocks.buf, blocks.pos, blocks.end - blocks.pos)
                    // (all of it given to the inflater: what it leaves is given back below)
                    blocks.pos = blocks.end
                }
                val n = try {
                    inflater.inflate(chunk)
                } catch (e: DataFormatException) {
                    throw BadPack("damaged member: ${e.message}")
                }
                if (n == 0 && inflater.needsDictionary()) throw BadPack("member needs a dictionary")
                if (n > 0) {
                    if (bytes + n > limit.bytes) throw BadPack("more than the file has")
                    out.write(chunk, 0, n)
                    crc.update(chunk, 0, n)
                    size += n
                    bytes += n
                    onOutput(bytes)
                }
            }
            // what the inflater didn't need is the member's trailer and what follows it
            blocks.pos = blocks.end - inflater.remaining
            if (blocks.le32() != crc.value) throw BadPack("check sum of a member wrong")
            if (blocks.le32() != (size and 0xffffffffL)) throw BadPack("length of a member wrong")
            val packed = from.packed + blocks.taken
            if (packed > limit.packed) throw BadPack("more than the packed file has")
            onMember(Unpacked(bytes, packed))
        }
    } finally {
        inflater.end()
    }
    return Unpacked(bytes, from.packed + blocks.taken)
}
