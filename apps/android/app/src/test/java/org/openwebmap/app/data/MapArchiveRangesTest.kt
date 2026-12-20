package org.openwebmap.app.data

import kotlinx.coroutines.runBlocking
import okhttp3.Call
import okhttp3.Interceptor
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.map.ArchiveVersions
import java.io.IOException
import java.net.ProtocolException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class MapArchiveRangesTest {
    private val versions = ArchiveVersions(object : ArchiveVersions.Store {
        override fun load() = emptyMap<String, String>()
        override fun save(archive: String, value: String) = Unit
    })
    private var server = "https://maps.example.org/one"
    private val file = ByteArray(64 * 1024) { (it % 251).toByte() }.apply { "PMTiles\u0003".toByteArray().copyInto(this) }
    private val requests = CopyOnWriteArrayList<String>()
    private var etag = "\"first\""
    private var adjust: Response.Builder.() -> Unit = {}
    private val client = mapHttpClient({ server }, versions).newBuilder().addInterceptor { chain ->
        val request = chain.request()
        val range = request.header("Range")!!.removePrefix("bytes=")
        requests += range
        val (start, end) = range.split("-").map(String::toInt)
        Response.Builder().code(206).request(request).protocol(Protocol.HTTP_2).message("Partial Content")
            .header("Content-Range", "bytes $range/${file.size}").header("Content-Length", (end - start + 1).toString())
            .header("ETag", etag).header("Cache-Control", "public, max-age=86400").header("Vary", "Accept-Encoding")
            .receivedResponseAtMillis(System.currentTimeMillis())
            .body(file.copyOfRange(start, end + 1).toResponseBody()).apply(adjust).build()
    }.build()

    private fun request(range: String, name: String = "basemap"): Request {
        val url = "$server/tiles/$name.pmtiles"
        return Request.Builder().url("$url?v=${versions.token(url)}").header("Range", "bytes=$range").build()
    }

    private fun read(request: Request): ByteArray = client.newCall(request).execute().use {
        assertEquals(206, it.code)
        val range = request.header("Range")!!.removePrefix("bytes=")
        assertEquals(request, it.request)
        assertEquals("bytes $range/${file.size}", it.header("Content-Range"))
        assertEquals(etag, it.header("ETag"))
        val (start, end) = range.split("-").map(String::toInt)
        assertEquals((end - start + 1).toString(), it.header("Content-Length"))
        it.body!!.bytes().also { data -> assertArrayEquals(file.copyOfRange(start, end + 1), data) }
    }

    @Test
    fun `initial headers overlap view setup once and later probes still notice a replacement`() {
        runBlocking { startMapHeaders(server, versions, client) }
        assertEquals(listOf("0-18431", "0-2047", "0-2047", "0-4095"), requests.sorted())
        for (name in listOf("basemap", "world-low", "shields", "overlays")) read(request("0-126", name))
        read(request("1550-2728"))
        read(request("127-1549"))
        runBlocking { startMapHeaders(server, versions, client) }
        assertEquals(4, requests.size)
        etag = "\"next\""
        assertThrows(IOException::class.java) { read(request("0-126")) }
        assertEquals(5, requests.size)
        assertEquals(1, versions.generation)
    }

    @Test
    fun `no early reads of known builds and a failed early request never hides shields`() {
        request("0-126")
        adjust = { code(503).header("ETag", "\"busy\"") }
        runBlocking { startMapHeaders(server, versions, client) }
        assertEquals(listOf("0-18431", "0-2047", "0-2047"), requests.sorted())
        assertFalse(versions.useLocalShields(server))
        adjust = {}
        read(request("0-126", "shields"))
        assertFalse(versions.useLocalShields(server))
        assertEquals(0, versions.generation)
    }

    @Test
    fun `the Cologne header metadata and root cost one request and keep their exact bytes`() {
        read(request("0-126"))
        read(request("1550-2728"))
        read(request("127-1549")).fill(0)
        read(request("127-1549"))
        read(request("4095-4095"))
        read(request("2729-13779"))
        assertEquals(listOf("0-4095", "2729-13779"), requests)
        read(request("0-126", "overlays"))
        read(request("1041-16570", "overlays"))
        assertEquals(3, requests.size)
    }

    @Test
    fun `a replacement refuses the old prefix and another server cannot read it either`() {
        read(request("0-126"))
        val old = request("127-1549")
        etag = "\"next\""
        file[127]++
        assertThrows(IOException::class.java) { read(request("20000-20009")) }
        assertThrows(IOException::class.java) { read(old) }
        assertEquals(1, versions.generation)
        assertNotEquals(old.url, request("127-1549").url)
        read(request("0-126"))
        read(request("127-1549"))
        val current = request("127-1549")
        server = "https://maps.example.org/two"
        assertThrows(IOException::class.java) { read(current) }
        read(request("127-1549"))
        assertEquals(listOf("0-4095", "20000-20009", "0-4095", "127-1549"), requests)
    }

    @Test
    fun `only fresh public ranges with a strong ETag are reused`() {
        val policies = listOf<Response.Builder.() -> Unit>(
            { header("Cache-Control", "public, max-age=86400, no-store") },
            { header("Cache-Control", "no-cache") },
            { header("Cache-Control", "private, max-age=86400") },
            { header("Cache-Control", "public, max-age=0") },
            { header("Age", "86401") },
            { header("Vary", "Range") },
            { removeHeader("ETag") },
            { header("ETag", "W/\"weak\"") },
        )
        for ((i, policy) in policies.withIndex()) {
            val name = "example-$i"
            adjust = policy
            client.newCall(request("0-126", name)).execute().use { assertEquals(127, it.body!!.bytes().size) }
            client.newCall(request("127-150", name)).execute().close()
            assertEquals("127-150", requests.last())
        }
    }

    @Test
    fun `validators and forced refreshes still reach the server with the original range`() {
        read(request("0-126"))
        val root = request("127-1549")
        read(root.newBuilder().header("Cache-Control", "no-cache").build())
        read(root.newBuilder().url(root.url.newBuilder().query(null).build()).build())
        adjust = { code(304).body(byteArrayOf().toResponseBody()) }
        val conditional = root.newBuilder().header("If-None-Match", etag).build()
        client.newCall(conditional).execute().use { assertEquals(304, it.code) }
        assertEquals(listOf("0-4095", "127-1549", "127-1549", "127-1549"), requests)
    }

    @Test
    fun `a broken larger range falls back exactly once and never publishes bytes or its error ETag`() {
        val first = request("0-126", "shields")
        adjust = {
            if (requests.last() == "0-2047") {
                header("ETag", "\"partial\"")
                body(file.copyOf(500).toResponseBody())
            }
        }
        read(first)
        read(request("127-150", "shields"))
        assertEquals(listOf("0-2047", "0-126", "127-150"), requests)
        assertFalse(versions.useLocalShields(server))
        assertEquals(0, versions.generation)
        adjust = { header("Content-Range", "bytes 128-151/65536") }
        assertThrows(IOException::class.java) { read(request("127-150")) }
        adjust = { body(file.copyOf(12).toResponseBody()) }
        assertThrows(ProtocolException::class.java) { read(request("127-150")) }
    }

    @Test
    fun `a smaller archive clipping a leaf at EOF replaces the build but never supplies half a leaf`() {
        read(request("0-126"))
        val old = request("20000-29999")
        etag = "\"smaller\""
        adjust = {
            header("Content-Range", "bytes 20000-20999/21000")
            header("Content-Length", "1000")
            body(file.copyOfRange(20000, 21000).toResponseBody())
        }
        assertThrows(IOException::class.java) { client.newCall(old).execute().close() }
        assertEquals(1, versions.generation)
        assertNotEquals(old.url, request("20000-29999").url)
    }

    @Test
    fun `a server ignoring an exact shield range still switches to local shields`() {
        read(request("0-126", "shields"))
        adjust = { code(200).header("ETag", "\"app-shell\"") }
        assertThrows(IOException::class.java) { client.newCall(request("3000-4095", "shields")).execute().close() }
        assertTrue(versions.useLocalShields(server))
        assertEquals(0, versions.generation)
    }

    @Test
    fun `panning can cancel either reader of a shared directory without losing the other tiles`() {
        val pool = Executors.newFixedThreadPool(3)
        try {
            for (cancelReader in listOf(false, true)) {
                requests.clear()
                val entered = CountDownLatch(1)
                val release = CountDownLatch(1)
                val joined = CountDownLatch(2)
                val part = if (cancelReader) request("0-126", "shields") else request("20000-29999")
                adjust = {
                    entered.countDown()
                    release.await()
                }
                // Observe the two calls checking for cancellation before waiting. The reader
                // stays in the server until both have joined, even on a busy machine.
                val waiting = client.newBuilder().apply {
                    val ranges = interceptors().filterIsInstance<MapArchiveRanges>().single()
                    interceptors()[interceptors().indexOf(ranges)] = Interceptor { chain ->
                        val call = object : Call by chain.call() {
                            override fun isCanceled(): Boolean {
                                joined.countDown()
                                return chain.call().isCanceled()
                            }
                        }
                        ranges.intercept(object : Interceptor.Chain by chain { override fun call() = call })
                    }
                }.build()
                fun start(call: Call) = pool.submit<ByteArray?> {
                    try {
                        call.execute().use { it.body!!.bytes() }
                    } catch (e: IOException) {
                        if (!call.isCanceled()) throw e
                        null
                    }
                }
                val reader = client.newCall(part)
                val first = start(reader)
                try {
                    assertTrue(entered.await(30, TimeUnit.SECONDS))
                    val retired = waiting.newCall(part)
                    val second = start(retired)
                    val third = start(waiting.newCall(part))
                    assertTrue(joined.await(30, TimeUnit.SECONDS))
                    retired.cancel()
                    assertEquals(null, second.get(30, TimeUnit.SECONDS))
                    if (cancelReader) reader.cancel()
                    release.countDown()
                    val expected = if (cancelReader) file.copyOf(127) else file.copyOfRange(20000, 30000)
                    assertArrayEquals(if (cancelReader) null else expected, first.get(30, TimeUnit.SECONDS))
                    assertArrayEquals(expected, third.get(30, TimeUnit.SECONDS))
                    assertEquals(if (cancelReader) 2 else 1, requests.size)
                    assertFalse(versions.useLocalShields(server))
                } finally {
                    release.countDown()
                }
            }
        } finally {
            pool.shutdownNow()
        }
    }
}
