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
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.contours.ContourTiles
import org.openwebmap.app.core.contours.DemSource
import org.openwebmap.app.core.contours.DemTile
import org.openwebmap.app.core.contours.contourVectorTile
import java.io.IOException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** The contour tiles the map's HTTP client computes instead of asking a server. */
class ContourCallsTest {
    private val slope = DemSource { _, x, _ -> DemTile(64, 64, FloatArray(64 * 64) { (x * 64 + it % 64) % 1000f }) }
    private val request = Request.Builder().url(
        contourTilesUrl("https://example.org/maps").replace("{z}", "13").replace("{x}", "4254").replace("{y}", "2742"),
    ).build()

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
    fun `a tile whose terrain can't be read is empty`() {
        val response = ContourCalls(OkHttpClient()) { DemSource { _, _, _ -> throw IOException("offline") } }.newCall(request).start().get(10, TimeUnit.SECONDS)
        assertEquals(204, response.code)
        assertEquals(0, response.body!!.bytes().size)
    }

    @Test
    fun `a cancelled tile ends its terrain reads and makes room for the next`() {
        val reading = CountDownLatch(4 * 9)
        val stopped = CountDownLatch(4 * 9)
        val held = AtomicBoolean(true)
        val calls = ContourCalls(OkHttpClient()) {
            DemSource { z, x, y ->
                if (!held.get()) return@DemSource slope.dem(z, x, y)
                reading.countDown()
                try { awaitCancellation() } finally { stopped.countDown() }
            }
        }
        val started = List(4) { calls.newCall(request) }
        val answers = started.map { it.start() }
        assertTrue(reading.await(10, TimeUnit.SECONDS))
        held.set(false)
        started.forEach(Call::cancel)
        assertTrue(stopped.await(10, TimeUnit.SECONDS))
        for (answer in answers) {
            val e = runCatching { answer.get(10, TimeUnit.SECONDS) }.exceptionOrNull()
            assertTrue((e as ExecutionException).cause is IOException)
        }
        assertEquals(200, calls.newCall(request).start().get(10, TimeUnit.SECONDS).code)
    }
}
