package org.openwebmap.app.data

import org.openwebmap.app.core.nav.DriveLine
import org.openwebmap.app.core.nav.DriveStart
import org.openwebmap.app.core.nav.DriveSummary
import org.openwebmap.app.core.nav.decodeDriveLine
import org.openwebmap.app.core.nav.encodeDriveLine
import org.openwebmap.app.core.nav.summaryOf
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile

private const val SUFFIX = ".jsonl"

/** Enough for the longest line that is no route. */
private const val TAIL_BYTES = 4096

/**
 * The recorded drives, a file each, in the app's private storage: in no backup and no transfer to
 * a new phone. They leave it only as a file the user exports. Blocking: not for the main thread.
 */
class DriveStore(private val dir: File) {
    /** The drive being recorded: not in the list until it is over. */
    @Volatile
    private var open: String? = null

    /** Writes a drive, each line at once: what was recorded stays when the app is ended. */
    inner class Writer internal constructor(private val id: String, file: File) : Closeable {
        private val out = file.bufferedWriter()

        fun write(line: DriveLine) {
            out.write(encodeDriveLine(line))
            out.write("\n")
            out.flush()
        }

        override fun close() {
            if (open == id) open = null
            out.close()
        }
    }

    fun create(startedAt: Long): Writer {
        dir.mkdirs()
        val id = startedAt.toString()
        return Writer(id, file(id)).also { open = id }
    }

    fun file(id: String) = File(dir, id + SUFFIX)

    /** The newest first. */
    fun list(): List<DriveSummary> = dir.listFiles().orEmpty()
        .filter { it.name.endsWith(SUFFIX) && it.name.removeSuffix(SUFFIX) != open }
        .mapNotNull { file ->
            try {
                val start = file.useLines { it.firstOrNull() }?.let(::decodeDriveLine) as? DriveStart
                start?.let { summaryOf(file.name.removeSuffix(SUFFIX), it, lastLine(file)) }
            } catch (_: IOException) {
                null
            }
        }
        .sortedByDescending { it.startedAt }

    private fun lastLine(file: File): DriveLine? = RandomAccessFile(file, "r").use { f ->
        val tail = ByteArray(minOf(f.length(), TAIL_BYTES.toLong()).toInt())
        f.seek(f.length() - tail.size)
        f.readFully(tail)
        // (the last one may be cut off)
        tail.decodeToString().trimEnd().split('\n').asReversed().firstNotNullOfOrNull(::decodeDriveLine)
    }

    @Throws(IOException::class)
    fun read(id: String): List<DriveLine> = file(id).useLines { lines -> lines.mapNotNull(::decodeDriveLine).toList() }

    fun delete(id: String) {
        file(id).delete()
    }

    fun deleteAll() {
        for (file in dir.listFiles().orEmpty()) if (file.name.removeSuffix(SUFFIX) != open) file.delete()
    }
}
