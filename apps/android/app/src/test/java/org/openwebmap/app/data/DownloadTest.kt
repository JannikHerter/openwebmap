package org.openwebmap.app.data

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.fail
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.openwebmap.app.core.api.ApiException
import java.io.File
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * A region's file on its way from a real (local) HTTP server: the whole of it, the rest of it
 * after a cut, and the answers of servers that do something else than was asked.
 */
class DownloadTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val content = ByteArray(300_000) { (it % 251).toByte() }
    private val size = content.size.toLong()
    private val path = "/tiles/offline/koeln.20261128T130623Z.routing.tar"
    private lateinit var server: HttpServer
    private val pool = Executors.newCachedThreadPool()

    /** How the server treats a request: "range" (as asked), "whole" (ignores `Range`), "wrong" (another part than asked), "stall". */
    @Volatile
    private var behaviour = "range"
    private val ranges = CopyOnWriteArrayList<String?>()
    private val stalled = CountDownLatch(1)
    private lateinit var api: OkHttpApi

    @Before
    fun startServer() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.executor = pool
        server.createContext("/") { exchange ->
            exchange.use {
                // a photo of the image proxy, on a server under a path of its own
                if (it.requestURI.path == "/maps/api/places/v1/image/abc") {
                    it.sendResponseHeaders(200, 3)
                    it.responseBody.write(byteArrayOf(1, 2, 3))
                    return@createContext
                }
                if (it.requestURI.path != path) {
                    it.sendResponseHeaders(404, -1)
                    return@createContext
                }
                val range = it.requestHeaders.getFirst("Range")
                ranges += range
                val from = range?.removePrefix("bytes=")?.removeSuffix("-")?.toIntOrNull() ?: 0
                val last = content.size - 1
                when {
                    behaviour == "stall" -> {
                        it.sendResponseHeaders(200, content.size.toLong())
                        it.responseBody.write(content, 0, 100_000)
                        it.responseBody.flush()
                        // … and nothing more, as in a dead zone
                        stalled.await(30, TimeUnit.SECONDS)
                    }
                    behaviour == "short" -> {
                        it.responseHeaders.add("Content-Range", "bytes $from-$from/${content.size}")
                        it.sendResponseHeaders(206, (content.size - from).toLong())
                        it.responseBody.write(content, from, content.size - from)
                    }
                    behaviour == "later" -> {
                        it.responseHeaders.add("Content-Range", "bytes 100000-$last/${content.size}")
                        it.sendResponseHeaders(206, 200_000)
                        it.responseBody.write(content, 100_000, 200_000)
                    }
                    behaviour == "unsized" -> {
                        // chunked: no Content-Length
                        it.sendResponseHeaders(200, 0)
                        it.responseBody.write(content)
                    }
                    behaviour == "whole" || range == null -> {
                        it.sendResponseHeaders(200, content.size.toLong())
                        it.responseBody.write(content)
                    }
                    behaviour == "wrong" -> {
                        it.responseHeaders.add("Content-Range", "bytes 0-$last/${content.size}")
                        it.sendResponseHeaders(206, content.size.toLong())
                        it.responseBody.write(content)
                    }
                    from > last -> {
                        it.responseHeaders.add("Content-Range", "bytes */${content.size}")
                        it.sendResponseHeaders(416, -1)
                    }
                    else -> {
                        it.responseHeaders.add("Content-Range", "bytes $from-$last/${content.size}")
                        it.sendResponseHeaders(206, (content.size - from).toLong())
                        it.responseBody.write(content, from, content.size - from)
                    }
                }
            }
        }
        server.start()
        api = OkHttpApi { "http://127.0.0.1:${server.address.port}" }
    }

    @After
    fun stopServer() {
        stalled.countDown()
        server.stop(0)
        pool.shutdownNow()
    }

    private fun part(have: Int = 0, of: ByteArray = content): File =
        folder.newFile().apply { writeBytes(of.copyOfRange(0, have)) }

    @Test
    fun `the whole file, and the rest of one that was cut off`() = runBlocking {
        val fresh = part()
        val progress = ArrayList<Long>()
        assertTrue(api.download(path, fresh, size, null) { progress += it })
        assertArrayEquals(content, fresh.readBytes())
        assertEquals(content.size.toLong(), progress.last())
        assertEquals(listOf<String?>(null), ranges.toList())

        val cut = part(have = 100_000)
        assertTrue(api.download(path, cut, size, null) { progress += it })
        assertArrayEquals(content, cut.readBytes())
        assertEquals("bytes=100000-", ranges.last())
        // the length so far counts what was there
        assertEquals(content.size.toLong(), progress.last())
    }

    @Test
    fun `a file that was complete already stays as it is`() = runBlocking {
        val whole = part(have = content.size)
        assertTrue(api.download(path, whole, size) {})
        assertArrayEquals(content, whole.readBytes())
        assertEquals("bytes=${content.size}-", ranges.single())
    }

    @Test
    fun `a server that sends the whole file again starts the file over`() = runBlocking {
        behaviour = "whole"
        // what is there is not the beginning of this file
        val other = part(have = 100_000, of = ByteArray(100_000) { 7 })
        assertTrue(api.download(path, other, size) {})
        assertArrayEquals(content, other.readBytes())
    }

    @Test
    fun `another part than the one asked for is not put behind what is there`() = runBlocking {
        behaviour = "wrong"
        val cut = part(have = 100_000)
        assertFalse(api.download(path, cut, size, null) {})
        // … and what is there goes: the next try starts from the beginning
        assertFalse(cut.exists())
    }

    @Test
    fun `a larger file than the list says is not written to the end of the storage`() = runBlocking {
        // the list says 200 kB, the server has 300 kB (another build, or not our server's file)
        val fresh = part()
        assertFalse(api.download(path, fresh, 200_000) {})
        assertFalse(fresh.exists())
        // … also when it doesn't say how much is coming
        behaviour = "unsized"
        val again = part()
        assertFalse(api.download(path, again, 200_000) {})
        assertFalse(again.exists())
        // and the rest of a file of another size is not put behind what is there
        behaviour = "range"
        val cut = part(have = 100_000)
        assertFalse(api.download(path, cut, 200_000) {})
        assertFalse(cut.exists())
        // "nothing from there on" for a file that should have more: not complete, another file
        val long = part(have = content.size)
        assertFalse(api.download(path, long, 400_000) {})
        assertFalse(long.exists())
    }

    @Test
    fun `a part that says it ends early is not taken for the rest of the file`() = runBlocking {
        // the right start and total, but the server says it sends one byte of the rest
        behaviour = "short"
        val cut = part(have = 100_000)
        assertFalse(api.download(path, cut, size) {})
        assertFalse(cut.exists())
    }

    @Test
    fun `a part nobody asked for is not taken for the file`() = runBlocking {
        // a new download, and the server answers with "bytes 100000-…" of the file: as many
        // bytes as the list says would be a file with the wrong beginning
        behaviour = "later"
        val fresh = part()
        assertFalse(api.download(path, fresh, 200_000) {})
        assertFalse(fresh.exists())
    }

    @Test
    fun `photo bytes only from the image proxy, also once the address is read as a URL`() = runBlocking {
        val asked = ranges.size
        // the address OkHttp makes of these is not the image endpoint any more
        assertNull(api.getBytes("/api/places/v1/image/../../route/route"))
        assertNull(api.getBytes("/api/places/v1/image/%2e%2e/%2e%2e/route/route"))
        assertNull(api.getBytes("/api/places/v1/image/\t../x"))
        assertNull(api.getBytes("/api/search/api?q=x"))
        assertEquals(asked, ranges.size)
    }

    @Test
    fun `photos come from the image proxy also on a server under a path`() = runBlocking {
        val prefixed = OkHttpApi { "http://127.0.0.1:${server.address.port}/maps" }
        assertArrayEquals(byteArrayOf(1, 2, 3), prefixed.getBytes("/api/places/v1/image/abc"))
        // … and still nothing outside it
        assertNull(prefixed.getBytes("/api/places/v1/image/../../route/route"))
        assertNull(prefixed.getBytes("/api/search/api?q=x"))
    }

    @Test
    fun `a file is not asked of another server than the one it is of`() = runBlocking {
        // the setting changed between the store's look and the request: nothing asked
        val to = part()
        assertFalse(api.download(path, to, size, server = "http://elsewhere") {})
        assertTrue(ranges.isEmpty())
        assertTrue(api.download(path, to, size, server = "http://127.0.0.1:${server.address.port}") {})
    }

    @Test
    fun `a public transport plan may take longer than the others`() = runBlocking {
        // the transit service answers after 12 s (walks, MOTIS's 20 s, step checks): more than
        // OkHttp's 10 s for a read and the 15 s of a call of everything else
        val slow = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        slow.executor = pool
        slow.createContext("/") { exchange ->
            exchange.use {
                Thread.sleep(12_000)
                val body = "{}".toByteArray()
                it.sendResponseHeaders(200, body.size.toLong())
                it.responseBody.write(body)
            }
        }
        slow.start()
        try {
            val transit = OkHttpApi { "http://127.0.0.1:${slow.address.port}" }
            assertEquals(200, transit.get("/api/transit/v6/plan", emptyList()).status)
            // … and anything else still gives up
            try {
                transit.get("/api/search/api", emptyList())
                fail("expected a timeout")
            } catch (_: ApiException) {
            }
        } finally {
            slow.stop(0)
        }
    }

    @Test
    fun `only the offline files of the server are downloaded`() = runBlocking {
        val to = part()
        assertFalse(api.download("/tiles/offline/missing.pmtiles", to, size) {})
        assertFalse(api.download("/api/search/api", to, size) {})
        assertFalse(api.download("/tiles/offline/../../api/search/api", to, size) {})
        assertFalse(api.download("/tiles/offline/%2e%2e/x", to, size) {})
        assertEquals(0L, to.length())
        // only the first of them was asked of the server at all
        assertTrue(ranges.isEmpty())
        assertFalse(OkHttpApi { "" }.download(path, to, size) {})
    }

    @Test
    fun `stopping ends the transfer at once and keeps what arrived`() = runBlocking {
        behaviour = "stall"
        val to = part()
        var answer: Boolean? = null
        val job = CoroutineScope(Dispatchers.Default).launch { answer = api.download(path, to, size) {} }
        // the first 100 kB arrive, then the server goes quiet
        withTimeout(10_000) { while (to.length() < 100_000) Thread.sleep(10) }
        // well before the 30 s after which a quiet connection would be given up
        withTimeout(5_000) { job.cancelAndJoin() }
        // no "failed" for the store to show: the download was stopped
        assertEquals(null, answer)
        assertEquals(100_000L, to.length())
        assertArrayEquals(content.copyOfRange(0, 100_000), to.readBytes())
    }
}
