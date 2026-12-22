package org.openwebmap.app.map

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Test
import org.openwebmap.app.data.mapHttpClient
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger

class TerrainTilesTest {
    // Two entries. At z1 the first three coordinates in Hilbert order share four bytes.
    private val root = byteArrayOf(2, 1, 3, 3, 1, 4, 4, 1, 0)
    private val dataOffset = 16 * 1024
    private val header = ByteBuffer.allocate(dataOffset).order(ByteOrder.LITTLE_ENDIAN)
        .put("PMTiles".toByteArray()).put(3).putLong(127).putLong(root.size.toLong())
        .putLong(56, dataOffset.toLong()).put(97, 1).put(98, 1).put(101, 1)
        .apply { position(127) }.put(root).array()
    private val terrain = "terrain.pmtiles"
    private val basemap = "basemap.pmtiles"
    private var server = "https://example.org/maps"
    private val versions = ArchiveVersions(object : ArchiveVersions.Store {
        override fun load() = emptyMap<String, String>()
        override fun save(archive: String, value: String) {}
    })
    private val reads = AtomicInteger()
    private var onTile: () -> Unit = {}
    private var code = 206
    private var policy = "public, max-age=86400"
    private var etag = "\"v1\""
    private val http = mapHttpClient({ server }, versions).newBuilder().addInterceptor { chain ->
        val request = chain.request()
        val archive = header + (if (request.url.encodedPath.endsWith(terrain)) "hillpeak" else "roadpath").toByteArray()
        val range = request.header("Range")!!.removePrefix("bytes=")
        val start = range.substringBefore('-').toInt()
        val bytes = archive.copyOfRange(start, range.substringAfter('-').toInt() + 1)
        if (start >= dataOffset) {
            reads.incrementAndGet()
            onTile()
        }
        Response.Builder().request(request).protocol(Protocol.HTTP_2).message("range")
            .code(if (start >= dataOffset) code else 206).header("ETag", etag)
            .header("Cache-Control", policy).header("Content-Range", "bytes $range/${archive.size}")
            .body(bytes.toResponseBody()).receivedResponseAtMillis(System.currentTimeMillis()).build()
    }.build()

    private fun viewer() = TerrainTiles(server, versions, http, maxBytes = 8) { server }

    @Test
    fun `one byte budget across archives, shared runs count once and a hit refreshes recency`() = runBlocking {
        val tiles = viewer()
        val hill = tiles.tile(terrain, 1, 0, 0)
        assertArrayEquals("hill".toByteArray(), hill)
        assertArrayEquals("road".toByteArray(), tiles.tile(basemap, 1, 0, 0))
        assertSame(hill, tiles.tile(terrain, 1, 1, 1))
        assertArrayEquals("peak".toByteArray(), tiles.tile(terrain, 1, 1, 0))
        assertSame(hill, tiles.tile(terrain, 1, 0, 0))
        assertEquals(3, reads.get())
        assertArrayEquals("road".toByteArray(), tiles.tile(basemap, 1, 0, 0))
        assertEquals(4, reads.get())
    }

    private suspend fun <T> CoroutineScope.whileReading(tiles: TerrainTiles, action: suspend (Deferred<ByteArray?>) -> T): T {
        val began = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        onTile = { if (began.complete(Unit)) release.await() }
        val first = async(Dispatchers.IO) { tiles.tile(terrain, 1, 0, 0) }
        try {
            began.await()
            return action(first)
        } finally {
            release.countDown()
        }
    }

    @Test
    fun `hillshade and elevation share a read even if another waiter leaves`() = runBlocking {
        val tiles = viewer()
        val (first, other) = whileReading(tiles) { first ->
            async(start = CoroutineStart.UNDISPATCHED) { tiles.tile(terrain, 1, 0, 0) }.cancelAndJoin()
            first to async(start = CoroutineStart.UNDISPATCHED) { tiles.tile(terrain, 1, 0, 0) }
        }
        assertSame(first.await(), other.await())
        assertEquals(1, reads.get())
    }

    @Test
    fun `a cancelled first request leaves its waiter a fresh read`() = runBlocking {
        val tiles = viewer()
        val other = whileReading(tiles) { first ->
            val waiting = async(start = CoroutineStart.UNDISPATCHED) { tiles.tile(terrain, 1, 0, 0) }
            first.cancel()
            waiting
        }
        assertArrayEquals("hill".toByteArray(), other.await())
        assertEquals(2, reads.get())
    }

    @Test
    fun `after an error even simultaneous requests respect no-store`() = runBlocking {
        val tiles = viewer()
        code = 503
        assertNull(tiles.tile(terrain, 1, 0, 0))
        code = 206
        policy = "no-store"
        val other = whileReading(tiles) {
            async(start = CoroutineStart.UNDISPATCHED) { tiles.tile(terrain, 1, 0, 0) }
        }
        assertArrayEquals("hill".toByteArray(), other.await())
        assertEquals(3, reads.get())
        assertArrayEquals("hill".toByteArray(), tiles.tile(terrain, 1, 0, 0))
        assertEquals(4, reads.get())
    }

    @Test
    fun `a replacement invalidates hits before Compose releases the old viewer`() {
        val tiles = viewer()
        runBlocking { tiles.tile(terrain, 1, 0, 0) }
        etag = "\"v2\""
        assertThrows(IOException::class.java) { runBlocking { tiles.tile(terrain, 1, 1, 0) } }
        runBlocking {
            assertNull(tiles.tile(terrain, 1, 0, 0))
            val fresh = viewer()
            assertArrayEquals("hill".toByteArray(), fresh.tile(terrain, 1, 0, 0))
            server += "/new"
            assertNull(fresh.tile(terrain, 1, 0, 0))
        }
        assertEquals(3, reads.get())
    }

    @Test
    fun `closing need not wait for a read and a late reply cannot supply the next viewer`() = runBlocking {
        val tiles = viewer()
        val first = whileReading(tiles) { first -> tiles.close(); first }
        assertNull(first.await())
        assertNull(tiles.tile(terrain, 1, 0, 0))
        onTile = {}
        assertArrayEquals("hill".toByteArray(), viewer().tile(terrain, 1, 0, 0))
        assertEquals(2, reads.get())
    }
}
