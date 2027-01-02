package org.openwebmap.app.data

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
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

    /** Half of it packs well, half doesn't (as routing tiles: a packed member is not a few bytes). */
    private val content = kotlin.random.Random(1).let { r -> ByteArray(300_000) { if (it % 1024 < 512) r.nextInt().toByte() else (it % 251).toByte() } }
    private val size = content.size.toLong()
    private val path = "/tiles/offline/koeln.20261128T130623Z.routing.tar"
    private lateinit var server: HttpServer
    private val pool = Executors.newCachedThreadPool()

    /** The same packed, as scripts/data/pack-routing.py does it: members (here of 64 kB). */
    private val packedPath = "$path.gz"
    /** Where each member begins in it. */
    private val members = ArrayList<Int>()
    private val packed: ByteArray = java.io.ByteArrayOutputStream().also { out ->
        for (at in content.indices step 65_536) {
            members += out.size()
            java.util.zip.GZIPOutputStream(out).let {
                it.write(content, at, minOf(65_536, content.size - at))
                it.finish()
            }
        }
    }.toByteArray()
    private val packedSize = packed.size.toLong()

    /** With "cut": how many bytes are sent before the connection ends (once; then "range"). */
    @Volatile
    private var cutAt = 0
    private val encodings = CopyOnWriteArrayList<String?>()

    /** How the server treats a request: "range" (as asked), "whole" (ignores `Range`), "wrong" (another part than asked), "stall", "cut". */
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
                // the file, or the same packed
                val body = when (it.requestURI.path) {
                    path -> content
                    packedPath -> packed
                    else -> {
                        it.sendResponseHeaders(404, -1)
                        return@createContext
                    }
                }
                val range = it.requestHeaders.getFirst("Range")
                ranges += range
                encodings += it.requestHeaders.getFirst("Accept-Encoding")
                val from = range?.removePrefix("bytes=")?.removeSuffix("-")?.toIntOrNull() ?: 0
                val last = body.size - 1
                when {
                    behaviour == "cut" -> {
                        // says all of it, sends some, and the connection ends
                        if (range != null) it.responseHeaders.add("Content-Range", "bytes $from-$last/${body.size}")
                        it.sendResponseHeaders(if (range != null) 206 else 200, (body.size - from).toLong())
                        it.responseBody.write(body, from, minOf(cutAt, body.size - from))
                        it.responseBody.flush()
                        behaviour = "range"
                        throw java.io.IOException("cut")
                    }
                    behaviour == "stall" -> {
                        it.sendResponseHeaders(200, body.size.toLong())
                        it.responseBody.write(body, 0, 100_000)
                        it.responseBody.flush()
                        // … and nothing more, as in a dead zone
                        stalled.await(30, TimeUnit.SECONDS)
                    }
                    behaviour == "short" -> {
                        it.responseHeaders.add("Content-Range", "bytes $from-$from/${body.size}")
                        it.sendResponseHeaders(206, (body.size - from).toLong())
                        it.responseBody.write(body, from, body.size - from)
                    }
                    behaviour == "later" -> {
                        it.responseHeaders.add("Content-Range", "bytes 100000-$last/${body.size}")
                        it.sendResponseHeaders(206, 200_000)
                        it.responseBody.write(body, 100_000, 200_000)
                    }
                    behaviour == "unsized" -> {
                        // chunked: no Content-Length
                        it.sendResponseHeaders(200, 0)
                        it.responseBody.write(body)
                    }
                    behaviour == "whole" || range == null -> {
                        it.sendResponseHeaders(200, body.size.toLong())
                        it.responseBody.write(body)
                    }
                    behaviour == "wrong" -> {
                        it.responseHeaders.add("Content-Range", "bytes 0-$last/${body.size}")
                        it.sendResponseHeaders(206, body.size.toLong())
                        it.responseBody.write(body)
                    }
                    from > last -> {
                        it.responseHeaders.add("Content-Range", "bytes */${body.size}")
                        it.sendResponseHeaders(416, -1)
                    }
                    else -> {
                        it.responseHeaders.add("Content-Range", "bytes $from-$last/${body.size}")
                        it.sendResponseHeaders(206, (body.size - from).toLong())
                        it.responseBody.write(body, from, body.size - from)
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
        assertNull(api.getBytes("/api/places/v1/weather-map/../../../route/route"))
        assertNull(api.getBytes("/api/search/api?q=x"))
        assertEquals(asked, ranges.size)
    }

    @Test
    fun `photos come from the image proxy also on a server under a path`() = runBlocking {
        val base = "http://127.0.0.1:${server.address.port}/maps"
        val prefixed = OkHttpApi { base }
        val path = "/api/places/v1/image/abc"
        assertNull(prefixed.getBytes(path, server = "$base/old"))
        assertTrue(ranges.isEmpty())
        assertArrayEquals(byteArrayOf(1, 2, 3), prefixed.getBytes(path, server = base))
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
            // both at once, so the test waits 12 s and not 22
            val plan = async { transit.get("/api/transit/v6/plan", emptyList()).status }
            // … and anything else still gives up
            try {
                transit.get("/api/search/api", emptyList())
                fail("expected a timeout")
            } catch (_: ApiException) {
            }
            assertEquals(200, plan.await())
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

    @Test
    fun `a packed file arrives unpacked, the same bytes`() = runBlocking {
        val to = part()
        val progress = ArrayList<Long>()
        assertTrue(api.downloadPacked(packedPath, to, size, packedSize, null) { progress += it })
        assertArrayEquals(content, to.readBytes())
        assertEquals(size, progress.last())
        assertEquals(listOf<String?>(null), ranges.toList())
        // the bytes as the server has them: nobody on the way unpacks them
        assertEquals("identity", encodings.single())
        assertEquals(Unpacked(size, packedSize), readResume(resumeNote(to)))
    }

    @Test
    fun `a packed download that was cut off goes on from the last whole member`() = runBlocking {
        behaviour = "cut"
        // two members and some of the third
        val third = members[2]
        cutAt = third + 500
        val to = part()
        assertFalse(api.downloadPacked(packedPath, to, size, packedSize) {})
        assertEquals(Unpacked(2 * 65_536L, third.toLong()), readResume(resumeNote(to)))
        // the next try asks for the rest from the third member on, and the file is the same
        assertTrue(api.downloadPacked(packedPath, to, size, packedSize) {})
        assertEquals("bytes=$third-", ranges.last())
        assertArrayEquals(content, to.readBytes())
        assertEquals(Unpacked(size, packedSize), readResume(resumeNote(to)))
    }

    @Test
    fun `a packed download cut in its last checksum is not taken for complete`() = runBlocking {
        behaviour = "cut"
        // all of the tar's bytes arrive, not the last member's CRC and length
        cutAt = packedSize.toInt() - 4
        val to = part()
        assertFalse(api.downloadPacked(packedPath, to, size, packedSize) {})
        assertEquals(Unpacked((members.size - 1) * 65_536L, members.last().toLong()), readResume(resumeNote(to)))
        // the last member comes again, checked; after that nothing is asked again
        assertTrue(api.downloadPacked(packedPath, to, size, packedSize) {})
        assertEquals("bytes=${members.last()}-", ranges.last())
        assertArrayEquals(content, to.readBytes())
        val asked = ranges.size
        assertTrue(api.downloadPacked(packedPath, to, size, packedSize) {})
        assertEquals(asked, ranges.size)
    }

    @Test
    fun `a packed download starts over where the note can't be trusted`() = runBlocking {
        // a part without a note (of the tar as it is, from an older app): from the beginning
        val plain = part(have = 100_000)
        assertTrue(api.downloadPacked(packedPath, plain, size, packedSize) {})
        assertArrayEquals(content, plain.readBytes())
        assertEquals(null, ranges.last())
        // a note of more than the part has
        val short = part(have = 1000)
        writeResume(resumeNote(short), Unpacked(65_536, 20_000))
        assertTrue(api.downloadPacked(packedPath, short, size, packedSize) {})
        assertArrayEquals(content, short.readBytes())
        assertEquals(null, ranges.last())
        // a server that ignores the range: the whole packed file, the file starts over
        behaviour = "whole"
        val cut = part(have = 65_536 + 1000)
        val second = members[1]
        writeResume(resumeNote(cut), Unpacked(65_536, second.toLong()))
        assertTrue(api.downloadPacked(packedPath, cut, size, packedSize) {})
        assertArrayEquals(content, cut.readBytes())
        assertEquals("bytes=$second-", ranges.last())
    }

    @Test
    fun `a packed file that is not the one listed, or damaged, is not kept`() = runBlocking {
        // another size than the list says
        val other = part()
        assertFalse(api.downloadPacked(packedPath, other, size, packedSize + 1) {})
        assertFalse(other.exists())
        // more unpacked than the list says
        val longer = part()
        assertFalse(api.downloadPacked(packedPath, longer, size - 1, packedSize) {})
        assertFalse(longer.exists())
        // another part than the one asked for
        behaviour = "wrong"
        val cut = part(have = 65_536)
        val second = members[1]
        writeResume(resumeNote(cut), Unpacked(65_536, second.toLong()))
        assertFalse(api.downloadPacked(packedPath, cut, size, packedSize) {})
        assertFalse(cut.exists())
        assertFalse(resumeNote(cut).exists())
        // the tar itself where the packed file was asked for: no gzip
        behaviour = "range"
        val tar = part()
        assertFalse(api.downloadPacked(path, tar, size, size) {})
        assertFalse(tar.exists())
    }

    @Test
    fun `a packed file is not asked of another server, nor outside the offline files`() = runBlocking {
        val to = part()
        assertFalse(api.downloadPacked(packedPath, to, size, packedSize, server = "http://elsewhere") {})
        assertFalse(api.downloadPacked("/tiles/offline/../../api/search/api", to, size, packedSize) {})
        assertTrue(ranges.isEmpty())
    }
}
