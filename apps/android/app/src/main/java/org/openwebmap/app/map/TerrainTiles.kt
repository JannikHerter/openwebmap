package org.openwebmap.app.map

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import okhttp3.Call
import okhttp3.Request
import okhttp3.Response
import org.openwebmap.app.core.geo.PmTile
import org.openwebmap.app.core.geo.PmTilesHeader
import org.openwebmap.app.core.geo.PmTilesReader
import org.openwebmap.app.data.ARCHIVE_TOKEN
import org.openwebmap.app.data.contentRange
import java.util.concurrent.ConcurrentHashMap

/**
 * One terrain viewer. Hillshade and elevation ask for the same DEM, and zooming can
 * ask for an overzoomed vector tile again. Share the read and keep the bytes we gave
 * the WebView, with a single budget across all of this view's archives.
 */
internal class TerrainTiles(
    private val server: String,
    private val versions: ArchiveVersions,
    private val http: Call.Factory,
    private val maxBytes: Int = 4 * 1024 * 1024,
    private val currentServer: () -> String,
) {
    private val generation = versions.generation
    private val archives = ConcurrentHashMap<String, Archive>()
    private data class Key(val archive: Archive, val tile: PmTile)
    private class Body(val bytes: ByteArray, val expires: Long)
    private val reading = ConcurrentHashMap<Key, CompletableDeferred<Unit>>()
    private val recent = LinkedHashMap<Key, Body>(16, 0.75f, true)
    private var size = 0
    @Volatile private var closed = false

    // ArchiveVersions can reject a replacement on another thread before Compose
    // releases this WebView. A hit (and a late reply) must respect that change too.
    private fun active() = !closed && generation == versions.generation && server == currentServer()

    fun close() = synchronized(recent) {
        closed = true
        recent.clear()
        size = 0
    }

    private inner class Archive(name: String) {
        private val url = "$server/tiles/$name".let { "$it?$ARCHIVE_TOKEN=${versions.token(it)}" }
        @Volatile var shareReads = false
            private set
        val reader = PmTilesReader { offset, length -> read(offset, length)?.bytes }

        fun read(offset: Long, length: Int): Body? {
            if (!active() || length !in 1..16 * 1024 * 1024) return null
            val last = offset + length - 1
            val request = Request.Builder().url(url).header("Range", "bytes=$offset-$last").build()
            http.newCall(request).execute().use { response ->
                val range = contentRange(response.header("Content-Range"))
                if (response.code != 206 || range == null || range.start != offset) return null
                val body = response.body ?: return null
                val bytes = body.source().readByteArray(length.toLong())
                val exact = range.end == last && range.total != null && range.total > last && body.contentLength() == length.toLong()
                val expires = if (exact) response.expiry() else 0
                // A server or proxy that forbids reuse on the archive header likely
                // does so on its tiles too. Don't serialize those requests.
                if (offset == 0L) shareReads = expires > System.currentTimeMillis()
                return Body(bytes, expires)
            }
        }
    }

    suspend fun header(name: String): PmTilesHeader? {
        if (!active()) return null
        return archives.computeIfAbsent(name, ::Archive).reader.header().takeIf { active() }
    }

    suspend fun tile(name: String, z: Int, x: Int, y: Int): ByteArray? {
        if (!active()) return null
        val archive = archives.computeIfAbsent(name, ::Archive)
        val tile = archive.reader.locate(z, x, y) ?: return null
        val key = Key(archive, tile)
        // Share only through recent. If the first read fails, is cancelled or isn't
        // cacheable, the waiter can still make its own request.
        val done = if (archive.shareReads) CompletableDeferred<Unit>() else null
        val other = done?.let { reading.putIfAbsent(key, it) }
        try {
            other?.await()
            return bytes(key)?.takeIf { active() }
        } finally {
            if (done != null && other == null) {
                reading.remove(key)
                done.complete(Unit)
            }
        }
    }

    private suspend fun bytes(key: Key): ByteArray? {
        currentCoroutineContext().ensureActive()
        val cached = synchronized(recent) { recent[key] }
        if (cached != null && cached.expires > System.currentTimeMillis()) return cached.bytes
        val tile = key.tile
        val body = key.archive.read(tile.offset, tile.length) ?: return null
        currentCoroutineContext().ensureActive()
        if (!active()) return null
        val bytes = tile.decode(body.bytes)
        if (bytes.size in 1..maxBytes && body.expires > System.currentTimeMillis()) {
            remember(key, Body(bytes, body.expires))
        }
        return bytes
    }

    private fun remember(key: Key, body: Body) = synchronized(recent) {
        if (closed) return@synchronized
        size -= recent.put(key, body)?.bytes?.size ?: 0
        size += body.bytes.size
        val entries = recent.values.iterator()
        while (size > maxBytes || recent.size > 64) {
            size -= entries.next().bytes.size
            entries.remove()
        }
    }

    // Only public, versioned data from the gateway. Even on a long look around,
    // a repeat read after a minute goes back through the map client's ETag check.
    private fun Response.expiry(): Long {
        if (!PUBLIC.matches(headers("Cache-Control").singleOrNull().orEmpty()) ||
            !STRONG.matches(headers("ETag").singleOrNull().orEmpty()) ||
            headers("Content-Encoding").any { !it.equals("identity", true) } ||
            headers("Vary").any { !it.equals("Accept-Encoding", true) } ||
            header("Pragma") != null || header("Age") != null || header("Set-Cookie") != null
        ) return 0
        val now = System.currentTimeMillis()
        val received = receivedResponseAtMillis.takeIf { it > 0 } ?: now
        val start = minOf(received, headers.getDate("Date")?.time ?: received)
        return minOf(now + 60_000, start + cacheControl.maxAgeSeconds * 1000L)
    }

    private companion object {
        val PUBLIC = Regex("public,\\s*max-age=\\d+", RegexOption.IGNORE_CASE)
        val STRONG = Regex("\"[^\" ]+\"")
    }
}
