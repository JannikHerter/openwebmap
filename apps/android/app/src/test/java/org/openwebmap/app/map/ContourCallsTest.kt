package org.openwebmap.app.map

import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.contours.ContourTiles
import org.openwebmap.app.core.contours.DemSource
import org.openwebmap.app.core.contours.DemTile
import org.openwebmap.app.core.contours.contourVectorTile
import org.openwebmap.app.core.geo.BUILT_IN_REGION
import org.openwebmap.app.core.geo.NamedTiles
import org.openwebmap.app.core.geo.setServedRegion
import java.io.IOException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/** The contour tiles the map's HTTP client computes instead of asking a server. */
class ContourCallsTest {
    private val slope = DemSource { _, x, _ -> DemTile(64, 64, FloatArray(64 * 64) { (x * 64 + it % 64) % 1000f }) }
    private fun request(x: Int) = Request.Builder().url(
        contourTilesUrl("https://example.org/maps").replace("{z}", "13").replace("{x}", "$x").replace("{y}", "2742"),
    ).build()
    private val request = request(4254)

    private fun Call.start() = CompletableFuture<Response>().also { answer ->
        enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) { answer.completeExceptionally(e) }
            override fun onResponse(call: Call, response: Response) { answer.complete(response) }
        })
    }

    @Test
    fun `a contour tile is computed, everything else goes to the client`() {
        val client = OkHttpClient()
        var other: Request? = null
        val calls = ContourCalls({ other = it; client.newCall(it) }) { slope }
        val response = calls.newCall(request).start().get(10, TimeUnit.SECONDS)
        assertEquals(200, response.code)
        val expected = runBlocking { contourVectorTile(ContourTiles(slope).lines(13, 4254, 2742)) }
        assertTrue(expected.isNotEmpty())
        assertArrayEquals(expected, response.body!!.bytes())
        assertEquals(null, other)

        val tile = Request.Builder().url("https://example.org/tiles/basemap.pmtiles").build()
        calls.newCall(tile)
        assertSame(tile, other)
    }

    @Test
    fun `a tile whose terrain can't be read fails, one without terrain is empty`() {
        val failed = ContourCalls(OkHttpClient()) { DemSource { _, _, _ -> throw IOException("offline") } }.newCall(request).start()
        assertTrue(assertThrows(ExecutionException::class.java) { failed.get(10, TimeUnit.SECONDS) }.cause is IOException)
        val none = ContourCalls(OkHttpClient()) { DemSource { _, _, _ -> null } }.newCall(request).start().get(10, TimeUnit.SECONDS)
        assertEquals(204, none.code)
        assertEquals(0, none.body!!.bytes().size)
    }

    @Test
    fun `another build of the terrain is read anew`() {
        val builds = mutableListOf<String?>()
        val calls = ContourCalls(OkHttpClient()) { named -> builds += named?.path; slope }
        try {
            for (path in listOf(null, null, "/tiles/terrain/1", "/tiles/terrain/2")) {
                setServedRegion(BUILT_IN_REGION.copy(tiles = path?.let { mapOf("terrain" to NamedTiles(it, 0, 12)) }.orEmpty()))
                assertEquals(200, calls.newCall(request).start().get(10, TimeUnit.SECONDS).code)
            }
        } finally {
            setServedRegion(BUILT_IN_REGION)
        }
        assertEquals(listOf(null, "/tiles/terrain/1", "/tiles/terrain/2"), builds)
    }

    @Test
    fun `a cancelled tile ends its terrain reads and makes room for the next`() {
        // Four tiles far enough apart to share no terrain tile: requests for the same tile share
        // their reads, so only different tiles fill all four places.
        val tiles = List(4) { request(4254 + 10 * it) }
        val reached = ConcurrentHashMap.newKeySet<Int>()
        val reading = CountDownLatch(tiles.size)
        val began = AtomicInteger()
        val ended = AtomicInteger()
        val held = AtomicBoolean(true)
        val calls = ContourCalls(OkHttpClient()) {
            DemSource { z, x, y ->
                if (!held.get()) return@DemSource slope.dem(z, x, y)
                began.incrementAndGet()
                if (reached.add(x / 5)) reading.countDown()
                try { awaitCancellation() } finally { ended.incrementAndGet() }
            }
        }
        val started = tiles.map { calls.newCall(it) }
        val answers = started.map { it.start() }
        assertTrue(reading.await(10, TimeUnit.SECONDS))
        held.set(false)
        started.forEach(Call::cancel)
        for (answer in answers) {
            val e = runCatching { answer.get(10, TimeUnit.SECONDS) }.exceptionOrNull()
            assertTrue((e as ExecutionException).cause is IOException)
        }
        // a call fails only once its coroutine is done, terrain reads included
        assertTrue(began.get() >= tiles.size)
        assertEquals(began.get(), ended.get())
        assertEquals(200, calls.newCall(request).start().get(10, TimeUnit.SECONDS).code)
    }
}
