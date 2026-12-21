package org.openwebmap.app.data

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.rules.Timeout
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.offline.AreaInfo
import org.openwebmap.app.core.offline.AreaLayout
import org.openwebmap.app.core.offline.RouteAreaStore
import org.openwebmap.app.core.offline.cellsAlong
import org.openwebmap.app.core.offline.cellsName
import org.openwebmap.app.core.offline.sha256
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.RandomAccessFile
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.zip.GZIPOutputStream
import kotlin.random.Random

/** Two trips on the same roads, but the second goes farther. Real HTTP ranges and gzip members. */
class CorridorDownloadTest {
    @get:Rule val folder = TemporaryFolder()
    @get:Rule val timeout = Timeout.seconds(60)
    private val first = listOf(LngLat(9.6, 48.33), LngLat(9.8, 48.33))
    private val next = first + LngLat(10.3, 48.33)
    private val name = cellsName(cellsAlong(next))
    private val shared = Random(23).nextBytes(1_100_000)
    private val extra = Random(37).nextBytes(30_000)
    private val packed = gzip(shared)
    private val member = gzip(extra)
    private val tail = gzip(ByteArray(1024))
    private val header = "new map".toByteArray()
    private val full = (header.size + shared.size + extra.size + packed.size + 2 * member.size + tail.size).toLong()
    private val missing = full - shared.size - packed.size
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private val requests = CopyOnWriteArrayList<String>()
    private val stalled = CompletableDeferred<Unit>()
    private val release = CountDownLatch(1)
    private val infoStalled = CompletableDeferred<Unit>()
    private val infoRelease = CountDownLatch(1)
    private val threads = Executors.newCachedThreadPool()
    @Volatile private var base = "http://127.0.0.1:${server.address.port}"
    @Volatile private var built = "0123456789abcdef"
    @Volatile private var fault = ""
    @Volatile private var wifi = true
    private var reserved = 0L

    private fun gzip(bytes: ByteArray) = ByteArrayOutputStream().also { out ->
        GZIPOutputStream(out).use { it.write(bytes) }
    }.toByteArray()

    @Before
    fun serve() {
        server.createContext("/") { exchange ->
            exchange.use {
                val file = it.requestURI.path.substringAfterLast('/')
                val ranged = it.requestURI.query == "layout=1"
                val range = it.requestHeaders.getFirst("Range")
                requests += "$file ${range ?: "all"}"
                val cells = file.substringBefore('.')
                val more = cells == name
                val prefix = if (more) header else "old".toByteArray()
                val map = prefix + shared + if (more) extra else byteArrayOf()
                val graph = packed + (if (more) member + member else byteArrayOf()) + tail
                val layout = AreaLayout(
                    listOf(-1L, prefix.size.toLong(), prefix.size.toLong(), 4000, shared.size.toLong(), shared.size.toLong()) +
                        if (more) listOf(8000000L, extra.size.toLong(), extra.size.toLong()) else emptyList(),
                    listOf(5000L, packed.size.toLong(), shared.size.toLong()) +
                        (if (more) listOf(8000000L, 2L * member.size, 2L * extra.size) else emptyList()) +
                        listOf(-1L, tail.size.toLong(), 1024L),
                )
                if (file.endsWith(".json")) {
                    if (fault == "stall info") {
                        infoStalled.complete(Unit)
                        infoRelease.await()
                    }
                    val info = AreaInfo(built, listOf(9.5, 48.0, 10.5, 48.5), map.size.toLong(),
                        shared.size + 1024L + (if (more) 2L * extra.size else 0), graph.size.toLong(), layout.takeUnless { fault == "legacy" || !ranged })
                    val body = Json.encodeToString(AreaInfo.serializer(), info).toByteArray()
                    it.sendResponseHeaders(200, body.size.toLong())
                    it.responseBody.write(body)
                    return@createContext
                }
                val isMap = file.endsWith(".pmtiles")
                val data = if (isMap) map else graph
                val parts = if (isMap) layout.map else layout.routing
                val tag = sha256("$cells.$built.${file.substringAfter('.')}:${parts.joinToString(",")}")
                if (ranged && fault != "no tag") it.responseHeaders.add("X-Corridor-Layout", if (fault == "tag") "different" else tag)
                val partial = range != null && fault != "whole"
                val start = if (partial) range.substringAfter('=').substringBefore('-').toInt() else 0
                val end = if (partial) range.substringAfter('-').toInt() else data.lastIndex
                val total = if (fault == "total") "*" else data.size.toString()
                if (partial) it.responseHeaders.add("Content-Range", "bytes $start-$end/$total")
                val length = end - start + 1
                it.sendResponseHeaders(if (partial) 206 else 200, length.toLong())
                if ((!isMap && fault == "stall") || (isMap && start == 0 && fault == "stall map")) {
                    stalled.complete(Unit)
                    release.await()
                }
                if (ranged && !isMap && fault == "crc") data[end - 5] = (data[end - 5].toInt() xor 1).toByte()
                // A download can stop in the middle of a tile made of several members.
                val n = when {
                    fault == "cut" && !isMap -> member.size + 127
                    fault == "map cut" && isMap && start > 0 -> 1234
                    else -> length
                }
                it.responseBody.write(data, start, n)
                if (n < length) {
                    it.responseBody.flush()
                    throw java.io.IOException("cut")
                }
            }
        }
        server.executor = threads
        server.start()
    }

    @After
    fun close() {
        release.countDown()
        infoRelease.countDown()
        server.stop(0)
        threads.shutdownNow()
    }

    private fun CoroutineScope.store(): RouteAreaStore {
        val api = OkHttpApi { base }
        return RouteAreaStore(api, api, this, folder.root, serverOf = { base }, unmetered = { wifi }, reserve = { reserved = it; true })
    }

    private suspend fun CoroutineScope.installed(): RouteAreaStore {
        assertFalse(store().prepare(first, emptyList()))
        requests.clear()
        return store() // the app restarted between the two drives
    }

    private fun checkFiles(store: RouteAreaStore) {
        val area = store.areas.value.single { it.region.cells == cellsAlong(next) }.region
        assertArrayEquals(header + shared + extra, store.mapFile(area).readBytes())
        assertArrayEquals(shared + extra + extra + ByteArray(1024), store.routingFile(area).readBytes())
    }

    @Test
    fun `the offer counts only missing compressed bytes, storage and standalone files count all bytes`() = runBlocking {
        val store = installed()
        val old = store.areas.value.single().region
        wifi = false
        val job = async { store.prepare(next, emptyList()) }
        val offer = store.offer.filterNotNull().first()
        assertEquals(missing, offer.bytes)
        assertEquals(listOf("$name.json all"), requests.toList())
        store.accept()
        assertFalse(job.await())
        assertEquals(offer.area.bytes + 200L * 1024 * 1024, reserved)
        assertEquals(listOf(
            "$name.json all",
            "$name.pmtiles bytes=0-${header.lastIndex}",
            "$name.pmtiles bytes=${header.size + shared.size}-${header.size + shared.size + extra.lastIndex}",
            "$name.routing.tar.gz bytes=${packed.size}-${packed.size + 2 * member.size + tail.lastIndex}",
        ), requests.toList())
        assertArrayEquals("old".toByteArray() + shared, store.mapFile(old).readBytes())
        assertArrayEquals(shared + ByteArray(1024), store.routingFile(old).readBytes())
        store.delete(old).join()
        checkFiles(store())
        assertFalse(folder.root.list()!!.any { it.startsWith(old.files) })
    }

    @Test
    fun `resume at the last checked member and ask only for what is left on mobile`() = runBlocking {
        val store = installed()
        fault = "cut"
        assertTrue(store.prepare(next, emptyList()))
        assertEquals(1, store.areas.value.size)
        fault = ""
        wifi = false
        val job = async { store.prepare(next, emptyList()) }
        assertEquals((member.size + tail.size).toLong(), store.offer.filterNotNull().first().bytes)
        store.accept()
        assertFalse(job.await())
        assertTrue(requests.last().contains("bytes=${packed.size + member.size}-"))
        checkFiles(store)
    }

    @Test
    fun `a damaged local tile never enters the new tar and costs another yes before replacing it`() = runBlocking {
        val store = installed()
        val old = store.areas.value.single().region
        RandomAccessFile(store.routingFile(old), "rw").use { it.write(shared[0].toInt() xor 1) }
        wifi = false
        val job = async { store.prepare(next, emptyList()) }
        assertEquals(missing, store.offer.filterNotNull().first().bytes)
        store.accept()
        assertTrue(job.await())
        assertEquals(1, store.areas.value.size)
        val retry = async { store.prepare(next, emptyList()) }
        assertEquals(packed.size + 2L * member.size + tail.size, store.offer.filterNotNull().first().bytes)
        assertTrue(requests.none { it.contains(".tar.gz") })
        store.accept()
        assertFalse(retry.await())
        checkFiles(store)
    }

    @Test
    fun `deleting the source during an offer cannot turn a small transfer into a large one`() = runBlocking {
        val store = installed()
        wifi = false
        val job = async { store.prepare(next, emptyList()) }
        assertEquals(missing, store.offer.filterNotNull().first().bytes)
        store.delete(store.areas.value.single().region).join()
        store.accept()
        assertTrue(job.await())
        val retry = async { store.prepare(next, emptyList()) }
        assertEquals(full, store.offer.filterNotNull().first().bytes)
        assertTrue(requests.all { it == "$name.json all" })
        store.decline()
        assertFalse(retry.await())
        assertTrue(store.areas.value.isEmpty())
    }

    @Test
    fun `ending navigation leaves an approved mobile download running through its remaining ranges`() = runBlocking {
        val store = installed()
        wifi = false
        fault = "stall map"
        val job = async { store.prepare(next, emptyList()) }
        store.offer.filterNotNull().first()
        store.accept()
        stalled.await()
        store.tripEnded()
        release.countDown()
        assertFalse(job.await())
        checkFiles(store)
    }

    @Test
    fun `stopping a transfer keeps the checked prefix for another trip, with fresh consent`() = runBlocking {
        val store = installed()
        fault = "stall"
        val job = async { store.prepare(next, emptyList()) }
        stalled.await()
        assertTrue(store.download.value!!.doneBytes >= header.size + shared.size + extra.size)
        store.cancel()
        release.countDown()
        assertFalse(job.await())
        assertFalse(store.prepare(next, emptyList()))
        assertEquals(1, store.areas.value.size)
        store.tripEnded()
        fault = ""
        wifi = false
        val later = async { store.prepare(next, emptyList()) }
        assertEquals(2L * member.size + tail.size, store.offer.filterNotNull().first().bytes)
        store.accept()
        assertFalse(later.await())
        checkFiles(store)
    }

    @Test
    fun `a bad final checksum is retried even when the tar already has all its bytes`() = runBlocking {
        val store = installed()
        fault = "crc"
        assertTrue(store.prepare(next, emptyList()))
        assertEquals(1, store.areas.value.size)
        fault = ""
        assertFalse(store.prepare(next, emptyList()))
        assertTrue(requests.last().contains("bytes=${packed.size + 2 * member.size}-"))
        checkFiles(store)
    }

    @Test
    fun `a truncated or changed partial map is never published even after a retry`() = runBlocking {
        installed()
        lateinit var store: RouteAreaStore
        for (truncate in listOf(true, false)) {
            store = store() // (or the ranges would be given up)
            fault = "map cut"
            assertTrue(store.prepare(next, emptyList()))
            val part = folder.root.listFiles()!!.single { it.name.endsWith(".pmtiles.part") }
            RandomAccessFile(part, "rw").use { if (truncate) it.setLength(1) else it.write(header[0].toInt() xor 1) }
            fault = ""
            assertTrue(store.prepare(next, emptyList()))
            assertEquals(1, store.areas.value.size)
        }
        assertFalse(store.prepare(next, emptyList()))
        checkFiles(store)
    }

    @Test
    fun `a whole response, unknown total or another layout is refused for a gap`() = runBlocking {
        installed()
        lateinit var store: RouteAreaStore
        for (error in listOf("whole", "total", "tag")) {
            store = store() // (or the ranges would be given up)
            fault = error
            assertTrue(store.prepare(next, emptyList()))
            assertEquals(1, store.areas.value.size)
        }
        fault = ""
        assertFalse(store.prepare(next, emptyList()))
        checkFiles(store)
    }

    @Test
    fun `an area whose ranges never work is downloaded whole after three tries`() = runBlocking {
        for (error in listOf("no tag", "crc")) {
            val store = installed()
            fault = error
            // (the graph's broken end: the first try still brings the map and the tiles before it)
            repeat(if (error == "crc") 4 else 3) { assertTrue(store.prepare(next, emptyList())) }
            assertEquals(1, store.areas.value.size)
            requests.clear()
            assertFalse(store.prepare(next, emptyList()))
            // from the start: nothing of the tries by ranges goes into the new files
            assertEquals(listOf("$name.json all", "$name.pmtiles all", "$name.routing.tar.gz all"), requests.toList())
            checkFiles(store)
            store.areas.value.forEach { store.delete(it.region).join() }
            fault = ""
        }
    }

    @Test
    fun `the whole files instead of the ranges need another yes on mobile data`() = runBlocking {
        val store = installed()
        wifi = false
        fault = "no tag"
        val asked = async { store.prepare(next, emptyList()) }
        assertEquals(missing, store.offer.filterNotNull().first().bytes)
        store.accept()
        assertTrue(asked.await())
        // the ranges are tried again without asking
        repeat(2) { assertTrue(store.prepare(next, emptyList())) }
        requests.clear()
        val whole = async { store.prepare(next, emptyList()) }
        assertEquals(full, store.offer.filterNotNull().first().bytes)
        assertEquals(listOf("$name.json all"), requests.toList())
        store.accept()
        assertFalse(whole.await())
        checkFiles(store)
    }

    @Test
    fun `tries that get farther never give up the ranges`() = runBlocking {
        val store = installed()
        fault = "map cut"
        repeat(6) { assertTrue(store.prepare(next, emptyList())) }
        fault = ""
        requests.clear()
        assertFalse(store.prepare(next, emptyList()))
        assertTrue(requests.none { it.endsWith(".pmtiles all") || it.endsWith(".gz all") })
        checkFiles(store)
    }

    @Test
    fun `a yes given while the connection flaps is not asked for again`() = runBlocking {
        val store = installed()
        wifi = false
        val before = async { store.prepare(next, emptyList()) }
        store.offer.filterNotNull().first()
        before.cancelAndJoin() // offline for a moment, the dialog stays
        assertNotNull(store.offer.value)
        fault = "stall info"
        val after = async { store.prepare(next, emptyList()) }
        infoStalled.await()
        fault = "stall"
        store.accept()
        stalled.await()
        infoRelease.countDown()
        release.countDown()
        assertFalse(after.await())
        assertNull(store.offer.value)
        // two requests for the area, but each range of its files once
        assertEquals(listOf("$name.json all") + requests.distinct(), requests.toList())
        checkFiles(store)
    }

    @Test
    fun `no copies from a different server, build, damaged index or truncated source`() = runBlocking {
        val store = installed()
        val old = store.areas.value.single().region
        wifi = false
        val original = base
        for (change in listOf("server", "build", "index", "length")) {
            base = if (change == "server") "$original/other" else original
            built = if (change == "build") "1234567890abcdef" else old.built
            val index = File(folder.root, "${old.files}.parts")
            val before = index.readBytes()
            if (change == "index") index.writeText("{}")
            if (change == "length") store.mapFile(old).writeText("short")
            val job = async { store.prepare(next, emptyList()) }
            assertEquals(change, full, store.offer.filterNotNull().first().bytes)
            store.decline()
            assertFalse(job.await())
            store.tripEnded()
            if (change == "index") index.writeBytes(before)
        }
        assertTrue(requests.all { it == "$name.json all" })
    }

    @Test
    fun `an offer cannot follow a server change or resume on a different build`() = runBlocking {
        val store = installed()
        fault = "map cut"
        assertTrue(store.prepare(next, emptyList()))
        wifi = false
        fault = ""
        val job = async { store.prepare(next, emptyList()) }
        assertEquals(missing - header.size - 1234, store.offer.filterNotNull().first().bytes)
        base += "/other"
        requests.clear()
        store.accept()
        job.await()
        assertTrue(requests.isEmpty())
        built = "1234567890abcdef"
        val retry = async { store.prepare(next, emptyList()) }
        assertEquals(full, store.offer.filterNotNull().first().bytes)
        store.accept()
        assertFalse(retry.await())
        assertTrue(requests.contains("$name.pmtiles all"))
        checkFiles(store)
    }

    @Test
    fun `a server without a layout still supplies the two ordinary files`() = runBlocking {
        val store = installed()
        fault = "legacy"
        assertFalse(store.prepare(next, emptyList()))
        assertEquals(listOf("$name.json all", "$name.pmtiles all", "$name.routing.tar.gz all"), requests.toList())
        checkFiles(store)
    }
}
