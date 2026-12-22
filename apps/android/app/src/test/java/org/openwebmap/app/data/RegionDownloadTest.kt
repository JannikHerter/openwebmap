package org.openwebmap.app.data

import androidx.test.core.app.ApplicationProvider
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.rules.Timeout
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.FileDownloads
import org.openwebmap.app.core.offline.AreaRange
import org.openwebmap.app.core.offline.AreaRanges
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.RangeRefused
import org.openwebmap.app.core.offline.encodeRegions
import org.openwebmap.app.core.offline.sha256
import org.robolectric.RobolectricTestRunner
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.io.RandomAccessFile
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.zip.GZIPOutputStream
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlin.random.Random

/** Settings → Download, including its list refresh, two distinct build stamps,
 * the packed and unpacked positions of each gap, and a restart between taps. */
@RunWith(RobolectricTestRunner::class)
class RegionDownloadTest {
    private object WifiKey : CoroutineContext.Key<CoroutineContext.Element>

    @get:Rule val folder = TemporaryFolder()
    @get:Rule val timeout = Timeout.seconds(60)
    private val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private val requests = CopyOnWriteArrayList<String>()
    private val stalled = CompletableDeferred<Unit>()
    private val release = CountDownLatch(1)
    @Volatile private var base = "http://127.0.0.1:${server.address.port}"
    @Volatile private var fault = ""
    private val block = 256L * 1024
    private val shared = Random(37).nextBytes(4 * block.toInt())
    private val extra = "extra".toByteArray()
    private val packed = gzip(shared)
    private val member = gzip(extra)
    private val end = gzip(ByteArray(1024))
    private val old = OfflineRegion(
        "first", "First", listOf(1.0, 1.0, 3.0, 3.0), shared.size + 3L, shared.size + 1024L,
        "a01", routingGzBytes = packed.size + end.size.toLong(),
    )
    private val next = old.copy(
        id = "second", name = "Second", bbox = listOf(2.0, 2.0, 4.0, 4.0), built = "b02",
        mapBytes = old.mapBytes + extra.size, routingBytes = old.routingBytes + 3 * extra.size,
        routingGzBytes = old.routingGzBytes + 3 * member.size, poisBytes = 4, searchBytes = 6, searchFormat = 2,
    )
    private val outdated = next.copy(built = "a00", poisBytes = 0, searchBytes = 0)
    private val map = "new".toByteArray() + shared + extra
    private val graph = member + packed + member + member + end
    private val afterCopy = member.size + packed.size

    /** What `next` costs beside an installed `old`: its layout, then only what `old` lacks. */
    private val gapsOnly = listOf(
        "regions.json?layout=second all",
        "second.b02.pmtiles?layout=1 bytes=0-2",
        "second.b02.pmtiles?layout=1 bytes=${3 + shared.size}-${map.lastIndex}",
        "second.b02.pois.pmtiles all",
        "second.b02.routing.tar.gz?layout=1 bytes=0-${member.lastIndex}",
        "second.b02.routing.tar.gz?layout=1 bytes=$afterCopy-${graph.lastIndex}",
        "second.b02.search.sqlite all",
    )

    private fun gzip(bytes: ByteArray) = ByteArrayOutputStream().also { out ->
        GZIPOutputStream(out).use { it.write(bytes) }
    }.toByteArray()

    private fun layouts(r: OfflineRegion): List<RegionLayout> {
        val different = fault == "source"
        val map = listOf(-1L, 3, 3) + (1..4).flatMap { listOf(it * block, block, block) } +
            if (r == next) listOf(8 * block, 5L, 5L) else emptyList()
        val tiles = (if (r == next) listOf(9000000L, member.size.toLong(), 5L) else emptyList()) +
            listOf(0L, packed.size.toLong(), shared.size.toLong()) +
            (if (r == next) listOf(10000000L, 2L * member.size, 10L) else emptyList()) +
            listOf(-1L, end.size.toLong(), 1024L)
        return listOf(
            RegionLayout("${r.files}.pmtiles", sha256("map${different || fault == "map"}"), map),
            RegionLayout("${r.files}.routing.tar.gz", sha256("graph$different"), tiles),
        )
    }

    @Before
    fun serve() {
        server.createContext("/") { exchange ->
            exchange.use {
                val uri = it.requestURI
                val name = uri.path.substringAfterLast('/')
                val range = it.requestHeaders.getFirst("Range")
                requests += "${uri.toString().substringAfterLast('/')} ${range ?: "all"}"
                if (name == "regions.json") {
                    val r = listOf(old, next).find { region -> uri.query == "layout=${region.id}" }
                    if (r != null && fault == "unavailable") {
                        it.sendResponseHeaders(503, -1)
                        return@createContext
                    }
                    val offered = if (fault == "full") next.copy(searchBytes = Long.MAX_VALUE - next.bytes) else next
                    val data = buildJsonObject {
                        put("regions", Json.encodeToJsonElement(listOf(old, offered)))
                        if (r != null && fault != "legacy") {
                            val answer = if (fault == "stale") layouts(old) else layouts(r)
                            put("layouts", Json.encodeToJsonElement(answer))
                        }
                    }.toString().toByteArray()
                    it.sendResponseHeaders(200, data.size.toLong())
                    it.responseBody.write(data)
                    return@createContext
                }
                val r = if (name.startsWith(old.files)) old else next
                val data = when (name) {
                    "${old.files}.pmtiles" -> "old".toByteArray() + shared
                    "${old.files}.routing.tar.gz" -> packed + end
                    "${next.files}.pmtiles" -> map
                    "${next.files}.routing.tar.gz" -> graph
                    "${next.files}.pois.pmtiles" -> "pois".toByteArray()
                    "${next.files}.search.sqlite" -> "search".toByteArray()
                    else -> error(name)
                }
                if (uri.query == "layout=1") {
                    val layout = layouts(r).single { l -> l.name == name }
                    val tag = sha256("$name:${layout.source}:${layout.parts.joinToString(",")}")
                    if (fault != "no tag") it.responseHeaders.add("X-Corridor-Layout", if (fault == "tag") "wrong" else tag)
                }
                val start = range?.substringAfter('=')?.substringBefore('-')?.toInt() ?: 0
                val last = range?.substringAfter('-')?.toIntOrNull() ?: data.lastIndex
                if (range != null) it.responseHeaders.add("Content-Range", "bytes $start-$last/${data.size}")
                val length = last + 1 - start
                it.sendResponseHeaders(if (range == null) 200 else 206, length.toLong())
                if (data === graph && start == afterCopy && fault == "stall" ||
                    data === map && start == 0 && fault == "delete"
                ) {
                    stalled.complete(Unit)
                    release.await()
                }
                val n = when {
                    data === graph && start == afterCopy && fault == "cut" -> member.size + 8
                    data === graph && fault == "drop" -> 0
                    else -> length
                }
                it.responseBody.write(data, start, n)
                if (n != length) it.responseBody.flush()
            }
        }
        server.start()
    }

    @After
    fun close() {
        release.countDown()
        server.stop(0)
    }

    private fun CoroutineScope.store(): OfflineStore {
        val api = OkHttpApi { base }
        return OfflineStore(context, api, api, this, folder.root, serverOf = { base })
    }

    private suspend fun install(r: OfflineRegion) = coroutineScope {
        requests.clear()
        val store = store()
        store.startNewest(r)
        assertNull(store.download.first { it == null || it.problem != null })
        assertTrue(r in store.installed.value)
    }

    private fun verify(store: OfflineStore) {
        assertArrayEquals(map, store.mapFile(next).readBytes())
        assertArrayEquals(extra + shared + extra + extra + ByteArray(1024), store.routingFile(next).readBytes())
        assertEquals("pois", store.poisFile(next).readText())
        assertEquals("search", store.searchFile(next).readText())
    }

    @Test
    fun `one list request per tap and only gaps of the new files, then delete the source`() = runBlocking {
        install(old)
        assertEquals(listOf("regions.json?layout=first all", "first.a01.pmtiles?layout=1 all", "first.a01.routing.tar.gz?layout=1 all"), requests.toList())
        install(next)
        assertEquals(gapsOnly, requests.toList())
        val store = store()
        assertArrayEquals("old".toByteArray() + shared, store.mapFile(old).readBytes())
        store.delete(old.id)!!.join()
        assertFalse(folder.root.list()!!.any { it.startsWith(old.files) })
        verify(store())
    }

    @Test
    fun `an automatic update asks for the layout of the new build only and copies from a neighbour`() = runBlocking {
        val store = storeWithOutdated()
        store.updateInstalled { true }
        assertEquals(listOf("regions.json all") + gapsOnly, requests.toList())
        assertEquals(listOf(old, next), store.installed.value)
        assertNull(store.download.value)
        assertFalse(folder.root.list()!!.any { it.startsWith(outdated.files) })
        // … and has its own index: the next region can copy from it in turn
        assertTrue(regionIndex(store.mapFile(next)).isFile && regionIndex(store.routingFile(next)).isFile)
        verify(store())
    }

    @Test
    fun `an automatic update without room for it never names the region to the server`() = runBlocking {
        val store = storeWithOutdated()
        fault = "full"
        store.updateInstalled { true }
        assertEquals(listOf("regions.json all"), requests.toList())
        assertEquals(listOf(old, outdated), store.installed.value)
        assertNull(store.download.value)
    }

    /** `old` as downloaded, and an earlier build of `next` beside it. */
    private suspend fun CoroutineScope.storeWithOutdated(): OfflineStore {
        install(old)
        for ((ending, bytes) in listOf("pmtiles" to outdated.mapBytes, "routing.tar" to outdated.routingBytes)) {
            RandomAccessFile(File(folder.root, "${outdated.files}.$ending"), "rw").use { it.setLength(bytes) }
        }
        File(folder.root, "installed.json").writeText(encodeRegions(listOf(old, outdated)))
        requests.clear()
        return store().also { assertEquals(listOf(old, outdated), it.installed.value) }
    }

    @Test
    fun `another server or archive, stale layouts, an old server or damaged indexes cost a normal download`() = runBlocking {
        install(old)
        val url = base
        for (change in listOf("server", "source", "legacy", "stale", "index")) {
            fault = change
            base = if (change == "server") "$url/other" else url
            if (change == "index") folder.root.listFiles()!!.filter { it.name.endsWith(".parts") }.forEach { it.writeText("bad") }
            install(next)
            assertTrue(requests.toString(), requests.size == 5 && requests.all { it.endsWith(" all") })
            val store = store()
            verify(store)
            store.delete(next.id)!!.join()
        }
    }

    @Test
    fun `a different map archive still allows the same packed tiles`() = runBlocking {
        install(old)
        fault = "map"
        install(next)
        assertTrue(requests.contains("second.b02.pmtiles?layout=1 all"))
        assertTrue(requests.contains("second.b02.routing.tar.gz?layout=1 bytes=$afterCopy-${graph.lastIndex}"))
        verify(store())
    }

    @Test
    fun `a gateway without the optional handler falls back to the static list`() = runBlocking {
        install(old)
        fault = "unavailable"
        install(next)
        assertEquals(listOf("regions.json?layout=second all", "regions.json all"), requests.take(2))
        assertTrue(requests.drop(2).all { it.endsWith(" all") && !it.contains('?') })
        verify(store())
    }

    @Test
    fun `reserve the full installed size plus spare space before requesting any gaps`() = runBlocking {
        install(old)
        requests.clear()
        fault = "full"
        val store = store()
        store.startNewest(next)
        assertEquals(OfflineDownload.Problem.NO_SPACE, store.download.first { it == null || it.problem != null }?.problem)
        assertEquals(listOf("regions.json?layout=second all"), requests.toList())
        assertEquals(listOf(old), store.installed.value)
    }

    @Test
    fun `same length damage in installed files fetches only the unchecked remainder`() = runBlocking {
        install(old)
        val store = store()
        RandomAccessFile(store.mapFile(old), "rw").use { it.seek(3 + 2 * block); it.write(shared[(2 * block).toInt()].toInt() xor 1) }
        RandomAccessFile(store.routingFile(old), "rw").use { it.seek(block); it.write(shared[block.toInt()].toInt() xor 1) }
        install(next)
        assertTrue(requests.contains("second.b02.pmtiles?layout=1 bytes=${3 + 2 * block}-${map.lastIndex}"))
        assertTrue(requests.contains("second.b02.routing.tar.gz?layout=1 bytes=${member.size}-${graph.lastIndex}"))
        verify(store())
    }

    @Test
    fun `deleting the source after planning fetches only what is left`() = runBlocking {
        install(old)
        fault = "delete"
        val store = store()
        store.startNewest(next)
        stalled.await()
        store.delete(old.id)!!.join()
        release.countDown()
        assertNull(store.download.first { it == null || it.problem != null })
        assertEquals(listOf(next), store.installed.value)
        assertTrue(requests.contains("second.b02.pmtiles?layout=1 bytes=3-${map.lastIndex}"))
        assertTrue(requests.contains("second.b02.routing.tar.gz?layout=1 all"))
        verify(store)
    }

    @Test
    fun `resume an older app's files and still copy whole blocks and tiles after the checkpoint`() = runBlocking {
        install(old)
        val original = coroutineScope { store() }
        File(original.mapFile(next).path + ".part").writeText("ne")
        val part = File(original.routingFile(next).path + ".part")
        part.writeBytes(extra + "unchecked".toByteArray())
        writeResume(resumeNote(part), Unpacked(extra.size.toLong(), member.size.toLong()))
        File(folder.root, "${next.files}.server").writeText(base)
        install(next)
        assertTrue(requests.contains("second.b02.pmtiles?layout=1 bytes=2-2"))
        assertEquals(listOf("second.b02.routing.tar.gz?layout=1 bytes=$afterCopy-${graph.lastIndex}"), requests.filter { it.contains("routing") })
        assertFalse(folder.root.list()!!.any { it.startsWith(next.files) && it.endsWith(".parts") })
        verify(store())
    }

    @Test
    fun `an interrupted gap resumes at the last gzip member after a restart`() = runBlocking {
        install(old)
        fault = "cut"
        coroutineScope {
            val store = store()
            store.startNewest(next)
            assertEquals(OfflineDownload.Problem.FAILED, store.download.first { it == null || it.problem != null }?.problem)
            assertEquals(listOf(old), store.installed.value)
            val note = resumeNote(File(store.routingFile(next).path + ".part"))
            assertEquals(Unpacked(shared.size + 10L, afterCopy + member.size.toLong()), readResume(note))
        }
        fault = ""
        install(next)
        assertTrue(requests.contains("second.b02.routing.tar.gz bytes=${afterCopy + member.size}-"))
        assertFalse(requests.any { it.contains("pmtiles") })
        verify(store())
    }

    @Test
    fun `stopping during a gap keeps copied tiles without publishing a partial region`() = runBlocking {
        install(old)
        fault = "stall"
        coroutineScope {
            val store = store()
            store.startNewest(next)
            stalled.await()
            assertTrue(store.download.value!!.doneBytes in next.mapBytes + shared.size..next.bytes)
            store.cancel()
            release.countDown()
        }
        assertEquals(listOf(old), store().installed.value)
        fault = ""
        install(next)
        assertTrue(requests.contains("second.b02.routing.tar.gz bytes=$afterCopy-"))
        verify(store())
    }

    @Test
    fun `changing servers during a gap stops before the next request or installation`() = runBlocking {
        install(old)
        fault = "stall"
        val store = store()
        store.startNewest(next)
        stalled.await()
        base += "/other"
        release.countDown()
        assertEquals(OfflineDownload.Problem.FAILED, store.download.first { it == null || it.problem != null }?.problem)
        assertEquals(listOf(old), store.installed.value)
        assertFalse(requests.any { it.contains("search.sqlite") || it.contains("other") })
    }

    @Test
    fun `ranges with another layout or none are not used, and the files come whole in the same tap`() = runBlocking {
        install(old)
        for (error in listOf("tag", "no tag")) {
            fault = error
            install(next)
            assertEquals(listOf(
                "regions.json?layout=second all",
                "second.b02.pmtiles?layout=1 bytes=0-2",
                "second.b02.pmtiles all",
                "second.b02.pois.pmtiles all",
                "second.b02.routing.tar.gz?layout=1 bytes=0-${member.lastIndex}",
                "second.b02.routing.tar.gz all",
                "second.b02.search.sqlite all",
            ), requests.toList())
            val store = store()
            verify(store)
            store.delete(next.id)!!.join()
        }
    }

    @Test
    fun `every range and the whole file after a refused one keep to the network of the Wi-Fi setting`() = runBlocking {
        install(old)
        val wifi = object : AbstractCoroutineContextElement(WifiKey) {}
        val api = OkHttpApi { base }
        var ranges = 0
        val files = object : FileDownloads by api, AreaRanges by api {
            override suspend fun download(path: String, to: File, bytes: Long, server: String?, onProgress: (Long) -> Unit): Boolean {
                assertSame(wifi, currentCoroutineContext()[WifiKey])
                return api.download(path, to, bytes, server, onProgress)
            }

            override suspend fun downloadRange(
                path: String, server: String, range: AreaRange, out: OutputStream, onMember: (Long, Long) -> Unit,
            ): Boolean {
                assertSame(wifi, currentCoroutineContext()[WifiKey])
                ranges++
                if (path.endsWith(".pmtiles")) throw RangeRefused()
                return api.downloadRange(path, server, range, out, onMember)
            }
        }
        val store = OfflineStore(context, api, files, this, folder.root, serverOf = { base }, downloadContext = { wifi })
        store.startNewest(next)
        assertNull(store.download.first { it == null || it.problem != null })
        assertEquals(3, ranges) // one refused for the map, two gaps of the graph
        assertTrue(requests.contains("second.b02.pmtiles all"))
        verify(store)
    }

    @Test
    fun `a range refused after copied tiles goes on whole in the same tap`() = runBlocking {
        // (the first region's graph starts with a tile that is on the phone already)
        install(next)
        fault = "no tag"
        install(old)
        assertEquals(
            listOf("first.a01.routing.tar.gz?layout=1 bytes=${packed.size}-${packed.size + end.lastIndex}", "first.a01.routing.tar.gz bytes=${packed.size}-"),
            requests.filter { it.contains("routing") },
        )
        val store = store()
        assertArrayEquals("old".toByteArray() + shared, store.mapFile(old).readBytes())
        assertArrayEquals(shared + ByteArray(1024), store.routingFile(old).readBytes())
    }

    @Test
    fun `a lost connection keeps the reuse for the next tap, and the index of the finished map`() = runBlocking {
        install(old)
        fault = "drop"
        requests.clear()
        coroutineScope {
            val store = store()
            store.startNewest(next)
            assertEquals(OfflineDownload.Problem.FAILED, store.download.first { it == null || it.problem != null }?.problem)
        }
        // not the whole file at once after it
        assertEquals("second.b02.routing.tar.gz?layout=1 bytes=0-${member.lastIndex}", requests.last())
        fault = ""
        install(next)
        assertFalse(requests.any { it.contains("pmtiles") })
        assertTrue(requests.contains("second.b02.routing.tar.gz?layout=1 bytes=$afterCopy-${graph.lastIndex}"))
        val store = store()
        assertTrue(regionIndex(store.mapFile(next)).isFile && regionIndex(store.routingFile(next)).isFile)
        assertFalse(folder.root.list()!!.any { it.contains(".part.") || it.endsWith(".part") })
        verify(store)
    }

    @Test
    fun `still reuse data when an earlier try left no checked prefix`() = runBlocking {
        install(old)
        val store = store()
        File(store.mapFile(next).path + ".part").writeText("")
        // a packed file cut off inside its very first member, with no resume note
        File(store.routingFile(next).path + ".part").writeText("unchecked")
        File(folder.root, "${next.files}.server").writeText(base)
        install(next)
        assertTrue(requests.contains("second.b02.pmtiles?layout=1 bytes=0-2"))
        assertTrue(requests.contains("second.b02.routing.tar.gz?layout=1 bytes=$afterCopy-${graph.lastIndex}"))
        assertTrue(regionIndex(store.mapFile(next)).isFile)
        assertTrue(regionIndex(store.routingFile(next)).isFile)
        verify(store())
    }
}
