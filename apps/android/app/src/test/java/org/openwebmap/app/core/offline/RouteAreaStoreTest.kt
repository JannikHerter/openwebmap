package org.openwebmap.app.core.offline

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.FileDownloads
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok
import java.io.File
import java.nio.file.Files
import kotlin.coroutines.EmptyCoroutineContext

/** The areas around routes on the phone: when one is downloaded, asked about, kept and deleted. */
@OptIn(ExperimentalCoroutinesApi::class)
class RouteAreaStoreTest {
    private val dir: File = Files.createTempDirectory("route-areas").toFile()
    private val http = FakeHttp()
    private val day = 24 * 60 * 60 * 1000L
    private var clock = 100 * day
    private var unmetered = true

    /** Ehingen → Blaubeuren and three other trips, each a few cells of its own. */
    private val ehingen = listOf(LngLat(9.72, 48.28), LngLat(9.80, 48.40))
    private val trips = listOf(ehingen, listOf(LngLat(7.0, 50.9), LngLat(7.1, 50.95)), listOf(LngLat(11.5, 48.1), LngLat(11.6, 48.15)), listOf(LngLat(13.4, 52.5), LngLat(13.45, 52.52)))

    /** A server with areas: the files of each are these bytes. */
    private class FakeFiles : FileDownloads {
        val served = HashMap<String, ByteArray>()
        val asked = ArrayList<Pair<String, Long>>()
        var cutAfter: Int? = null

        override suspend fun download(path: String, to: File, bytes: Long, server: String?, onProgress: (Long) -> Unit): Boolean {
            val data = served[path] ?: return false
            val have = to.length().toInt()
            asked += path to have.toLong()
            val end = cutAfter?.let { minOf(data.size, have + it) } ?: data.size
            to.appendBytes(data.copyOfRange(minOf(have, end), end))
            onProgress(to.length())
            return cutAfter == null
        }

        /** (`served` holds the unpacked bytes: unpacking is `DownloadTest`'s.) */
        override suspend fun downloadPacked(path: String, to: File, bytes: Long, packedBytes: Long, server: String?, onProgress: (Long) -> Unit): Boolean =
            download(path, to, bytes, server, onProgress)
    }

    private val files = FakeFiles()

    /** The server knows the area of every trip: its cells' map and routing tiles. */
    private fun serve(shape: List<LngLat>, built: String = "0123456789abcdef") {
        val name = cellsName(cellsAlong(shape))
        http.on("/tiles/offline/corridor/$name.json") {
            ok("""{"built":"$built","bbox":[9.5,48.0,10.0,48.5],"cells":2,"mapBytes":5,"routingBytes":7,"routingGzBytes":4}""")
        }
        files.served["/tiles/offline/corridor/$built/$name.pmtiles"] = "map!!".toByteArray()
        files.served["/tiles/offline/corridor/$built/$name.routing.tar.gz"] = "routing".toByteArray()
    }

    private fun TestScope.store() = RouteAreaStore(
        http, files, TestScope(StandardTestDispatcher(testScheduler)), dir,
        io = EmptyCoroutineContext,
        unmetered = { unmetered },
        now = { clock },
    )

    @After
    fun cleanUp() {
        dir.deleteRecursively()
    }

    @Test
    fun `on Wi-Fi the area of a trip no region holds is downloaded`() = runTest {
        trips.forEach { serve(it) }
        val store = store()
        store.prepare(ehingen, emptyList())
        advanceUntilIdle()
        val area = store.areas.value.single()
        assertEquals(cellsAlong(ehingen), area.region.cells)
        assertEquals(clock, area.usedAtMs)
        assertEquals("map!!", store.mapFile(area.region).readText())
        assertEquals("routing", store.routingFile(area.region).readText())
        assertNull(store.download.value)
        // the phone's router and map find the route in it
        assertEquals(area.region, coveredBy(store.areas.value.map { it.region }, ehingen))
        // … and a store opened again (the app's next start) has it
        val again = store()
        advanceUntilIdle()
        assertEquals(store.areas.value, again.areas.value)
    }

    @Test
    fun `a local name follows its area across trips but expires with it`() = runTest {
        serve(ehingen)
        serve(trips[1])
        val store = store()
        store.prepare(ehingen, emptyList())
        val first = store.areas.value.single()
        clock += day
        store.prepare(trips[1], emptyList())
        assertTrue(store.rename(first.region, "  Back roads  "))
        assertEquals(first.usedAtMs, store.areas.value.last().usedAtMs)
        assertEquals("", store.areas.value.first().region.localName)

        val again = store()
        clock += day
        again.prepare(ehingen.reversed(), emptyList())
        assertEquals("Back roads", again.areas.value.first().region.localName)
        clock += AREA_KEEP_MS + day
        again.prepare(ehingen, emptyList())
        assertEquals("", again.areas.value.single().region.localName)
    }

    @Test
    fun `on mobile data it is offered with its size, and downloaded only on a yes`() = runTest {
        serve(ehingen)
        unmetered = false
        val store = store()
        val asked = async { store.prepare(ehingen, emptyList()) }
        advanceUntilIdle()
        val offer = store.offer.value!!
        assertEquals(5 + 4L, offer.bytes)
        assertTrue(files.asked.isEmpty())
        store.decline()
        assertFalse(asked.await())
        assertNull(store.offer.value)
        assertTrue(store.areas.value.isEmpty())
        // the connection comes back during the trip: not asked again
        assertFalse(store.prepare(ehingen, emptyList()))
        assertNull(store.offer.value)
        // the next trip is
        store.tripEnded()
        val again = async { store.prepare(ehingen, emptyList()) }
        advanceUntilIdle()
        store.accept()
        assertFalse(again.await())
        assertEquals(1, store.areas.value.size)
    }

    @Test
    fun `a download stopped is not started again in the same trip`() = runTest {
        serve(ehingen)
        val store = store()
        files.cutAfter = 3
        assertTrue(store.prepare(ehingen, emptyList()))
        store.cancel()
        files.cutAfter = null
        assertFalse(store.prepare(ehingen, emptyList()))
        assertNull(store.download.value)
        store.tripEnded()
        assertFalse(store.prepare(ehingen, emptyList()))
        assertEquals(1, store.areas.value.size)
    }

    @Test
    fun `a trip that a region or an area on the phone holds downloads nothing`() = runTest {
        serve(ehingen)
        val store = store()
        val bw = OfflineRegion("bw", "BW", listOf(7.5, 47.5, 10.5, 49.8), mapBytes = 1, routingBytes = 1, built = "b1")
        store.prepare(ehingen, listOf(bw))
        advanceUntilIdle()
        assertTrue(http.requests.isEmpty())
        store.prepare(ehingen, emptyList())
        advanceUntilIdle()
        val asked = http.requests.size
        // the way back two days later: no download, and the area counts as used now
        clock += 2 * day
        store.prepare(ehingen.reversed(), emptyList())
        advanceUntilIdle()
        assertEquals(asked, http.requests.size)
        assertEquals(clock, store.areas.value.single().usedAtMs)
    }

    @Test
    fun `three areas are kept, the least recently used goes`() = runTest {
        trips.forEach { serve(it) }
        val store = store()
        for (trip in trips) {
            clock += 60_000
            store.prepare(trip, emptyList())
            advanceUntilIdle()
        }
        assertEquals(trips.drop(1).reversed().map(::cellsAlong), store.areas.value.map { it.region.cells })
        // the first trip's files are gone with it
        assertEquals(6 + 1, dir.list()!!.size)
    }

    @Test
    fun `an area unused for 8 days is deleted`() = runTest {
        trips.forEach { serve(it) }
        val store = store()
        store.prepare(ehingen, emptyList())
        advanceUntilIdle()
        clock += 7 * day
        store.prepare(trips[1], emptyList())
        advanceUntilIdle()
        assertEquals(2, store.areas.value.size)
        clock += day + 1
        store.prepare(trips[2], emptyList())
        advanceUntilIdle()
        assertEquals(listOf(trips[2], trips[1]).map(::cellsAlong), store.areas.value.map { it.region.cells })
        assertFalse(dir.list()!!.any { it.startsWith(areaId(cellsAlong(ehingen))) })
    }

    @Test
    fun `a download cut off goes on from where it stopped when the trip asks again`() = runTest {
        serve(ehingen)
        val store = store()
        files.cutAfter = 3
        unmetered = false
        val first = async { store.prepare(ehingen, emptyList()) }
        advanceUntilIdle()
        store.accept()
        // worth trying again
        assertTrue(first.await())
        assertTrue(store.download.value!!.failed)
        assertTrue(store.areas.value.isEmpty())
        // the connection is back: the download the user wanted goes on without asking again
        files.cutAfter = null
        assertFalse(store.prepare(ehingen, emptyList()))
        assertNull(store.offer.value)
        assertEquals(1, store.areas.value.size)
        assertEquals(listOf(0L, 3L), files.asked.filter { it.first.endsWith(".pmtiles") }.map { it.second })
        assertEquals("map!!", store.mapFile(store.areas.value.single().region).readText())
    }

    @Test
    fun `a download begun on Wi-Fi asks for the rest on mobile data`() = runTest {
        serve(ehingen)
        val store = store()
        files.cutAfter = 3
        assertTrue(store.prepare(ehingen, emptyList()))
        // out of the Wi-Fi: the 2 bytes of map and all of the packed routing tiles left
        unmetered = false
        files.cutAfter = null
        val again = async { store.prepare(ehingen, emptyList()) }
        advanceUntilIdle()
        assertEquals(2 + 4L, store.offer.value!!.bytes)
        store.accept()
        assertFalse(again.await())
        assertEquals(1, store.areas.value.size)
    }

    @Test
    fun `a server without areas leaves everything as it is`() = runTest {
        val store = store()
        // (and isn't asked again: nothing will come)
        assertFalse(store.prepare(ehingen, emptyList()))
        assertNull(store.download.value)
        assertNull(store.offer.value)
        assertTrue(store.areas.value.isEmpty())
    }

    @Test
    fun `deleting an area takes its files`() = runTest {
        serve(ehingen)
        val store = store()
        store.prepare(ehingen, emptyList())
        advanceUntilIdle()
        store.delete(store.areas.value.single().region)
        advanceUntilIdle()
        assertTrue(store.areas.value.isEmpty())
        assertEquals(listOf("areas.json"), dir.list()!!.toList())
    }
}
