package org.openwebmap.app.map

import kotlinx.coroutines.CompletableDeferred
import okhttp3.Call
import okhttp3.Request
import okhttp3.Response
import org.openwebmap.app.core.geo.COARSER_TILE
import org.openwebmap.app.core.geo.PmTile
import org.openwebmap.app.core.geo.PmTilesHeader
import org.openwebmap.app.core.geo.PmTilesReader
import org.openwebmap.app.data.ARCHIVE_TOKEN
import org.openwebmap.app.data.contentRange
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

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
    // expires is a System.nanoTime()
    private class Body(val bytes: ByteArray, val expires: Long) {
        fun fresh() = expires - System.nanoTime() > 0
    }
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
            val request = Request.Builder().url(url)
                .header("Range", "bytes=$offset-${offset + length - 1}").build()
            http.newCall(request).execute().use { response ->
                if (response.code != 206 || contentRange(response.header("Content-Range"))?.start != offset) return null
                val bytes = response.body?.source()?.readByteArray(length.toLong()) ?: return null
                val body = Body(bytes, System.nanoTime() + TimeUnit.SECONDS.toNanos(response.reusableS()))
                // A server or proxy that forbids reuse on the archive header likely
                // does so on its tiles too. Don't serialize those requests.
                if (offset == 0L) shareReads = body.fresh()
                return body
            }
        }
    }

    suspend fun header(name: String): PmTilesHeader? {
        if (!active()) return null
        return archives.computeIfAbsent(name, ::Archive).reader.header().takeIf { active() }
    }

    /**
     * What the 3D view's MapLibre gets: null is a 404, for which a `sparse` vector source enlarges
     * the coarser tile. Only a tile left out on purpose may do that. A place without a tile (open
     * sea) and one that couldn't be read are an empty vector tile, and ask for nothing more.
     */
    suspend fun answer(name: String, z: Int, x: Int, y: Int, terrain: Boolean): ByteArray? {
        val bytes = runCatching { tile(name, z, x, y) }.getOrNull()
            ?: return if (terrain) null else ByteArray(0)
        return bytes.takeUnless { it.contentEquals(COARSER_TILE) }
    }

    suspend fun tile(name: String, z: Int, x: Int, y: Int): ByteArray? {
        if (!active()) return null
        val archive = archives.computeIfAbsent(name, ::Archive)
        val tile = archive.reader.locate(z, x, y) ?: return null
        val key = Key(archive, tile)
        // Share only through recent. If the first read fails or isn't cacheable,
        // the waiter can still make its own request.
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

    private fun bytes(key: Key): ByteArray? {
        val cached = synchronized(recent) { recent[key] }
        if (cached != null && cached.fresh()) return cached.bytes
        val tile = key.tile
        val body = key.archive.read(tile.offset, tile.length) ?: return null
        if (!active()) return null
        val bytes = tile.decode(body.bytes)
        if (bytes.size <= maxBytes && body.fresh()) remember(key, Body(bytes, body.expires))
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

    // Only public data with a version. Even on a long look around, a repeat read
    // after a minute goes back through the map client's ETag check.
    private fun Response.reusableS(): Long {
        val policy = cacheControl
        if (!policy.isPublic || policy.noStore || policy.noCache || header("ETag") == null) return 0
        val age = header("Age")?.toLongOrNull() ?: 0
        return (policy.maxAgeSeconds - age).coerceIn(0, 60)
    }
}
