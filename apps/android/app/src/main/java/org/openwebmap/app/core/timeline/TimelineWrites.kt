package org.openwebmap.app.core.timeline

/**
 * The recorder can deliver a batch late, and a server lookup can finish after the visit is
 * gone. Keep the final check and the write under the same lock as deletion. Only the times
 * are needed, and only for this process (the lifetime of the pending work).
 */
class TimelineWrites(private val now: () -> Long) {
    private data class Deletion(val times: LongRange, val atMs: Long)
    private val deletions = mutableListOf<Deletion>()

    /** Read before loading the positions a visit is computed from. */
    @get:Synchronized
    val deletionCount: Int get() = deletions.size

    @Synchronized
    fun add(points: List<TimelinePoint>, write: (List<TimelinePoint>) -> Unit) {
        val kept = if (deletions.isEmpty()) points else points.filterNot { point ->
            deletions.any { point.timeMs <= it.atMs && point.timeMs in it.times }
        }
        if (kept.isNotEmpty()) write(kept)
    }

    /** A fresh visit can also start at midnight (clip). Only deletions since the read count. */
    @Synchronized
    fun addName(name: LookedUpName, since: Int, write: (LookedUpName) -> Unit): Boolean {
        for (i in since until deletions.size) if (name.timeMs in deletions[i].times) return false
        write(name)
        return true
    }

    @Synchronized
    fun <T> delete(times: LongRange, remove: () -> T): T {
        val deletion = Deletion(times, now())
        val result = remove()
        deletions.add(deletion)
        return result
    }
}
