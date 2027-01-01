package org.openwebmap.app.data

import android.net.NetworkCapabilities
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.FileDownloads
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.offline.OfflineBox
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.encodeRegions
import org.openwebmap.app.core.offline.search.SEARCH_INDEX_FORMAT
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowNetwork
import org.robolectric.shadows.ShadowNetworkCapabilities
import java.io.File
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext

/** The regions on the phone: what a download leaves behind, and what a broken one does not. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class OfflineStoreTest {
    private val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    private val http = FakeHttp()
    private val koeln = OfflineRegion("koeln", "Köln", listOf(6.8, 50.85, 7.1, 51.05), mapBytes = 5, routingBytes = 7, built = "20261128T130623Z")

    /** A server whose files are these bytes; a download can be cut off after some of them. */
    private class FakeFiles : FileDownloads {
        val served = HashMap<String, ByteArray>()
        var cutAfter: Int? = null
        val asked = ArrayList<Pair<String, Long>>()

        /** While set, a transfer holds its file open until this completes, also when stopped. */
        var closing: CompletableDeferred<Unit>? = null

        /** Called when a file has arrived whole, before the store hears of it. */
        var onArrived: (String) -> Unit = {}

        /** The server each transfer was asked for. */
        val servers = ArrayList<String?>()

        override suspend fun download(path: String, to: File, bytes: Long, server: String?, onProgress: (Long) -> Unit): Boolean =
            run { servers += server; fetch(path, to, onProgress) }.also { if (it) onArrived(path) }

        /** (Here `served` holds the unpacked bytes of a packed path: unpacking is `DownloadTest`'s.) */
        override suspend fun downloadPacked(path: String, to: File, bytes: Long, packedBytes: Long, server: String?, onProgress: (Long) -> Unit): Boolean =
            download(path, to, bytes, server, onProgress)

        private suspend fun fetch(path: String, to: File, onProgress: (Long) -> Unit): Boolean {
            val bytes = served[path] ?: return false
            val have = if (to.exists()) to.length().toInt() else 0
            asked += path to have.toLong()
            closing?.let {
                withContext(NonCancellable) { it.await() }
                // … and a transfer that was stopped meanwhile ends like one: without an answer
                currentCoroutineContext().ensureActive()
            }
            val end = cutAfter?.let { minOf(bytes.size, have + it) } ?: bytes.size
            to.appendBytes(bytes.copyOfRange(minOf(have, end), end))
            onProgress(to.length())
            return cutAfter == null
        }
    }

    private val files = FakeFiles().apply {
        served["/tiles/offline/koeln.20261128T130623Z.pmtiles"] = "map!!".toByteArray()
        served["/tiles/offline/koeln.20261128T130623Z.routing.tar"] = "routing".toByteArray()
    }

    /** The next build of the region on the server: other files, here of the same sizes. */
    private val rebuilt = koeln.copy(built = "20261205T100000Z")

    private fun serveRebuilt() {
        files.served["/tiles/offline/koeln.20261205T100000Z.pmtiles"] = "MAP??".toByteArray()
        files.served["/tiles/offline/koeln.20261205T100000Z.routing.tar"] = "ROUTING".toByteArray()
    }

    /** The folder of this test's regions (Robolectric gives every test a fresh one). */
    private val dir = File(context.cacheDir, "offline-store-test").apply { mkdirs() }

    /** What was still there of the region's routing files each time the store said "files removed". */
    private val removals = ArrayList<List<String>>()

    private fun TestScope.store(downloadContext: () -> CoroutineContext? = { EmptyCoroutineContext }) = OfflineStore(
        context, http, files, TestScope(StandardTestDispatcher(testScheduler)), dir,
        // on the test's clock, like everything else
        io = EmptyCoroutineContext,
        onRemoved = { removals += dir.list().orEmpty().filter { it.endsWith(".routing.tar") }.sorted() },
        downloadContext = downloadContext,
    )

    @Test
    fun `Wi-Fi only excludes metered hotspots and even unmetered mobile data`() {
        val caps = ShadowNetworkCapabilities.newInstance()
        shadowOf(caps).addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
        assertFalse(caps.unmeteredWifi())
        shadowOf(caps).addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
        assertTrue(caps.unmeteredWifi())
        shadowOf(caps).addTransportType(NetworkCapabilities.TRANSPORT_CELLULAR)
        assertFalse(caps.unmeteredWifi()) // a VPN with both transports
        shadowOf(caps).removeTransportType(NetworkCapabilities.TRANSPORT_WIFI)
        assertFalse(caps.unmeteredWifi())
    }

    @Test
    fun `a partial map waits on metered Wi-Fi and resumes from its last byte after reconnect`() = runTest {
        val caps = ShadowNetworkCapabilities.newInstance()
        shadowOf(caps).addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
        shadowOf(caps).addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
        val store = store { if (caps.unmeteredWifi()) EmptyCoroutineContext else null }
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        assertEquals(3L, store.begun.value[koeln.id])
        files.cutAfter = null
        shadowOf(caps).removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
        store.start(koeln)
        advanceUntilIdle()
        assertEquals(OfflineDownload.Problem.WIFI_REQUIRED, store.download.value?.problem)
        assertEquals(1, files.asked.size)
        assertTrue(store.installed.value.isEmpty())
        shadowOf(caps).addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
        store.start(koeln)
        advanceUntilIdle()
        val map = "/tiles/offline/koeln.${koeln.built}.pmtiles"
        assertEquals(listOf(map to 0L, map to 3L, "/tiles/offline/koeln.${koeln.built}.routing.tar" to 0L), files.asked)
        assertEquals(listOf(koeln), store.installed.value)
    }

    @Test
    fun `blocked taps ask for nothing and losing Wi-Fi keeps the map for retry`() = runTest {
        var wifi = false
        val store = store { if (wifi) EmptyCoroutineContext else null }
        store.startNewest(koeln)
        advanceUntilIdle()
        assertEquals(OfflineDownload.Problem.WIFI_REQUIRED, store.download.value?.problem)
        assertTrue(http.requests.isEmpty() && files.asked.isEmpty())

        wifi = true
        files.onArrived = { wifi = false }
        store.startNewest(koeln)
        advanceUntilIdle()
        assertEquals(OfflineDownload.Problem.WIFI_REQUIRED, store.download.value?.problem)
        assertEquals(1, files.asked.size)
        assertEquals(koeln.mapBytes, store.begun.value[koeln.id])

        wifi = true
        store.startNewest(koeln)
        advanceUntilIdle()
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals(2, files.asked.size)
    }

    @Test
    fun `enabling Wi-Fi only after joining Wi-Fi stops a file still on the old connection`() = runTest {
        var network: CoroutineContext = EmptyCoroutineContext
        val store = store { network }
        val closing = CompletableDeferred<Unit>()
        files.closing = closing
        store.start(koeln)
        runCurrent()
        assertEquals(1, files.asked.size)
        network = DownloadNetwork(ShadowNetwork.newInstance(42))
        store.checkDownloadNetwork()
        closing.complete(Unit)
        advanceUntilIdle()
        assertEquals(OfflineDownload.Problem.FAILED, store.download.value?.problem)
        assertTrue(store.installed.value.isEmpty())
    }

    @Test
    fun `picked area resumes from corridor files even after the catalogue is refreshed and stays until deleted`() = runTest {
        val box = OfflineBox.around(LngLat(11.57, 48.14))
        http.on("/tiles/offline/corridor/h1xa.json") {
            ok("""{"built":"b1","bbox":[11.5,48,11.75,48.25],"mapBytes":5,"routingBytes":7,"routingGzBytes":4}""")
        }
        http.on("/tiles/offline/regions.json") { ok("""{"regions":[]}""") }
        val base = "/tiles/offline/corridor/b1/h1xa"
        files.served["$base.pmtiles"] = "map!!".toByteArray()
        files.served["$base.routing.tar.gz"] = "routing".toByteArray()
        val store = store()
        val region = store.estimate(box, "Munich", "")!!
        files.cutAfter = 2
        store.start(region)
        advanceUntilIdle()
        store.available()
        advanceUntilIdle()
        assertEquals(2L, store.begun.value[region.id])
        files.cutAfter = null
        store.start(region)
        advanceUntilIdle()
        assertEquals(listOf("$base.pmtiles" to 0L, "$base.pmtiles" to 2L, "$base.routing.tar.gz" to 0L), files.asked)
        val restarted = store()
        assertEquals(listOf(region), restarted.installed.value)
        assertEquals("routing", restarted.routingFile(region).readText())
        // it is in no catalogue: nothing for an automatic check to ask
        val asked = http.requests.size
        restarted.updateInstalled { true }
        assertEquals(asked, http.requests.size)
        assertTrue(restarted.rename(region.id, "Weekend"))
        assertEquals(listOf(region.copy(localName = "Weekend")), store().installed.value)
        restarted.delete(region.id)
        advanceUntilIdle()
        assertFalse(restarted.mapFile(region).exists())
        assertFalse(restarted.routingFile(region).exists())
    }

    @Test
    fun `automatic updates obey Wi-Fi only, without a request or an error`() = runTest {
        var network: CoroutineContext? = EmptyCoroutineContext
        val store = store { network }
        serveRebuilt()
        store.start(koeln)
        advanceUntilIdle()
        http.on("/tiles/offline/regions.json") { ok(encodeRegions(listOf(rebuilt))) }
        network = null
        store.updateInstalled { true }
        assertTrue(http.requests.isEmpty())
        assertNull(store.download.value)

        network = EmptyCoroutineContext
        val closing = CompletableDeferred<Unit>()
        files.closing = closing
        val check = async { store.updateInstalled { true } }
        runCurrent()
        assertTrue(store.download.value?.automatic == true)
        network = null
        store.checkDownloadNetwork()
        closing.complete(Unit)
        advanceUntilIdle()
        assertTrue(check.isCompleted)
        assertNull(store.download.value)
        assertEquals(listOf(koeln), store.installed.value)
    }

    @Test
    fun `automatic checks need consent and an installation, and update only that region once`() = runTest {
        val store = store()
        serveRebuilt()
        http.on("/tiles/offline/regions.json") { ok(encodeRegions(listOf(rebuilt, koeln.copy(id = "another")))) }
        store.updateInstalled { true }
        store.start(koeln)
        advanceUntilIdle()
        files.asked.clear()
        store.updateInstalled { false }
        assertTrue(http.requests.isEmpty())

        store.updateInstalled { true }
        store.updateInstalled { true }
        assertEquals(listOf(rebuilt), store.installed.value)
        assertEquals(2, files.asked.size)
        assertEquals("MAP??", store.mapFile(rebuilt).readText())
        assertNull(store.download.value)
    }

    @Test
    fun `a stopped automatic transfer leaves the region usable and the next check can resume`() = runTest {
        val store = store()
        serveRebuilt()
        store.start(koeln)
        advanceUntilIdle()
        http.on("/tiles/offline/regions.json") { ok(encodeRegions(listOf(rebuilt))) }
        val closing = CompletableDeferred<Unit>()
        files.closing = closing
        val check = async { store.updateInstalled { true } }
        runCurrent()
        assertTrue(store.download.value?.automatic == true)
        assertFalse(store.download.value!!.showsNotification)
        check.cancel()
        runCurrent()
        assertNull(store.download.value)
        closing.complete(Unit)
        advanceUntilIdle()
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals("map!!", store.mapFile(koeln).readText())
        store.updateInstalled { true }
        assertEquals(listOf(rebuilt), store.installed.value)
    }

    @Test
    fun `automatic checks skip a build too large to stage and respect delete during the list request`() = runTest {
        val store = store()
        serveRebuilt()
        store.start(koeln)
        advanceUntilIdle()
        files.asked.clear()
        http.on("/tiles/offline/regions.json") { ok(encodeRegions(listOf(rebuilt.copy(mapBytes = Long.MAX_VALUE / 2)))) }
        store.updateInstalled { true }
        assertEquals(listOf(koeln), store.installed.value)
        assertNull(store.download.value)
        http.on("/tiles/offline/regions.json") {
            store.delete(koeln.id)
            ok(encodeRegions(listOf(rebuilt)))
        }
        store.updateInstalled { true }
        advanceUntilIdle()
        assertTrue(files.asked.isEmpty())
        assertTrue(store.installed.value.isEmpty())
    }

    @Test
    fun `lists what the server offers`() = runTest {
        http.on("/tiles/offline/regions.json") {
            ok("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261128T130623Z"}]}""")
        }
        val store = store()
        assertEquals(listOf(koeln), store.available())
        // a server without regions, and no answer at all
        http.on("/tiles/offline/regions.json") { HttpResponse(404, "") }
        assertNull(store.available())
        http.on("/tiles/offline/regions.json") { throw ApiException("no connection") }
        assertNull(store.available())
    }

    @Test
    fun `a downloaded region is on the phone with both files, and stays after a restart`() = runTest {
        val store = store()
        store.start(koeln)
        assertEquals(koeln, store.download.value?.region)
        advanceUntilIdle()
        assertNull(store.download.value)
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals("map!!", store.mapFile(koeln).readText())
        assertEquals("routing", store.routingFile(koeln).readText())
        // a new start of the app reads the same list
        assertEquals(listOf(koeln), store().installed.value)
        // a file that went missing: the region is not there any more, nor what is left of it
        store.routingFile(koeln).delete()
        val restarted = store()
        assertEquals(emptyList<OfflineRegion>(), restarted.installed.value)
        advanceUntilIdle()
        assertFalse(store.mapFile(koeln).exists())
    }

    @Test
    fun `the latest local name survives an update and restart but not deletion`() = runTest {
        val store = store()
        store.start(koeln)
        advanceUntilIdle()
        serveRebuilt()
        files.closing = CompletableDeferred()
        store.start(rebuilt)
        runCurrent()
        assertTrue(store.rename(koeln.id, "  Family / Köln  "))
        files.closing!!.complete(Unit)
        advanceUntilIdle()
        val again = store()
        assertEquals(rebuilt.copy(localName = "Family / Köln"), again.installed.value.single())
        again.delete(koeln.id)?.join()
        again.start(rebuilt)
        advanceUntilIdle()
        assertEquals(rebuilt, again.installed.value.single())
    }

    @Test
    fun `a region with a search index has three files, and an index of a newer app is left out`() = runTest {
        val withSearch = koeln.copy(searchBytes = 6, searchFormat = SEARCH_INDEX_FORMAT)
        files.served["/tiles/offline/koeln.20261128T130623Z.search.sqlite"] = "search".toByteArray()
        val store = store()
        store.start(withSearch)
        advanceUntilIdle()
        assertEquals(listOf(withSearch), store.installed.value)
        assertEquals("search", store.searchFile(withSearch).readText())
        assertEquals(listOf(withSearch), store().installed.value)

        // an index of a format only a newer app reads: map and routing, and no index on the phone
        files.asked.clear()
        serveRebuilt()
        val newer = rebuilt.copy(searchBytes = 6, searchFormat = SEARCH_INDEX_FORMAT + 1)
        store.start(newer)
        advanceUntilIdle()
        assertEquals(listOf("/tiles/offline/koeln.20261205T100000Z.pmtiles", "/tiles/offline/koeln.20261205T100000Z.routing.tar"), files.asked.map { it.first })
        assertEquals(listOf(newer.copy(searchBytes = 0)), store.installed.value)
        assertFalse(store.searchFile(newer).exists())
    }

    @Test
    fun `a region with extra POIs has them beside its map, and one that lost them keeps the rest`() = runTest {
        val withPois = koeln.copy(poisBytes = 4)
        files.served["/tiles/offline/koeln.20261128T130623Z.pois.pmtiles"] = "pois".toByteArray()
        val store = store()
        store.start(withPois)
        advanceUntilIdle()
        assertEquals(listOf(withPois), store.installed.value)
        assertEquals("pois", store.poisFile(withPois).readText())
        assertEquals(File(dir, "koeln.20261128T130623Z.pois.pmtiles"), store.poisFile(withPois))
        assertEquals(listOf(withPois), store().installed.value)
        // cut short: the map and routes stay, without the extra POIs (the map draws without them)
        store.poisFile(withPois).writeText("po")
        val restarted = store()
        assertEquals(listOf(koeln), restarted.installed.value)
        advanceUntilIdle()
        assertTrue(restarted.mapFile(koeln).exists())
        assertFalse(restarted.poisFile(koeln).exists())
        // deleting the region takes them along
        files.asked.clear()
        serveRebuilt()
        files.served["/tiles/offline/koeln.20261205T100000Z.pois.pmtiles"] = "POIS".toByteArray()
        restarted.start(rebuilt.copy(poisBytes = 4))
        advanceUntilIdle()
        assertEquals("/tiles/offline/koeln.20261205T100000Z.pois.pmtiles", files.asked[1].first)
        restarted.delete("koeln")
        advanceUntilIdle()
        assertEquals(emptyList<String>(), dir.list().orEmpty().filter { it.endsWith(".pmtiles") })
    }

    @Test
    fun `the index of a region on the phone without one comes as an update of only that file`() = runTest {
        val store = store()
        store.start(koeln)
        advanceUntilIdle()
        files.asked.clear()
        val withSearch = koeln.copy(searchBytes = 6, searchFormat = SEARCH_INDEX_FORMAT)
        assertTrue(koeln.updatedBy(withSearch))
        files.served["/tiles/offline/koeln.20261128T130623Z.search.sqlite"] = "search".toByteArray()
        store.start(withSearch)
        advanceUntilIdle()
        assertEquals(listOf("/tiles/offline/koeln.20261128T130623Z.search.sqlite"), files.asked.map { it.first })
        assertEquals(listOf(withSearch), store.installed.value)
        assertEquals("map!!", store.mapFile(koeln).readText())
        // the same build: nothing was replaced, nothing removed
        assertEquals(emptyList<List<String>>(), removals)
    }

    @Test
    fun `a start clears away files no region of the list owns, and keeps a download that was begun`() = runTest {
        val first = store()
        first.start(koeln)
        advanceUntilIdle()
        // left behind by an update that the app's end cut short, and by a download that was stopped
        File(dir, "koeln.20251101T000000Z.pmtiles").writeText("old map")
        File(dir, "koeln.20251101T000000Z.routing.tar").writeText("old routing")
        File(dir, "nrw.20261128T130000Z.routing.tar.part").writeText("half")
        val store = store()
        advanceUntilIdle()
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals(
            listOf("installed.json", "koeln.20261128T130623Z.pmtiles", "koeln.20261128T130623Z.routing.tar", "nrw.20261128T130000Z.routing.tar.part"),
            dir.list().orEmpty().sorted(),
        )
    }

    @Test
    fun `a download that was cut off goes on where it stopped`() = runTest {
        val store = store()
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        assertEquals(OfflineDownload.Problem.FAILED, store.download.value?.problem)
        assertEquals(emptyList<OfflineRegion>(), store.installed.value)
        assertFalse(store.mapFile(koeln).exists())
        // again, with the connection back
        files.cutAfter = null
        store.start(koeln)
        advanceUntilIdle()
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals("map!!", store.mapFile(koeln).readText())
        // the second try asked for the rest of the map only
        assertEquals("/tiles/offline/koeln.20261128T130623Z.pmtiles" to 3L, files.asked[1])
    }

    @Test
    fun `what was begun of a download is told, and can be thrown away`() = runTest {
        http.on("/tiles/offline/regions.json") {
            ok("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261128T130623Z"}]}""")
        }
        val store = store()
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        assertEquals(mapOf("koeln" to 3L), store.begun.value)
        // stopped: still there, also for the app's next start
        store.cancel()
        advanceUntilIdle()
        assertEquals(mapOf("koeln" to 3L), store.begun.value)
        val restarted = store()
        advanceUntilIdle()
        assertEquals(mapOf("koeln" to 3L), restarted.begun.value)
        // … of a region the server still has: asking for its list leaves it
        store.available()
        advanceUntilIdle()
        assertEquals(mapOf("koeln" to 3L), store.begun.value)
        // thrown away
        store.delete("koeln")
        advanceUntilIdle()
        assertEquals(emptyMap<String, Long>(), store.begun.value)
        assertTrue(dir.list().orEmpty().none { it.endsWith(".part") })
    }

    @Test
    fun `a download is of the build the server has now, and not begun behind a delete`() = runTest {
        val store = store()
        store.start(koeln)
        advanceUntilIdle()
        // the screen still shows the old list; the server has built the region anew
        serveRebuilt()
        val list = CompletableDeferred<String>()
        http.on("/tiles/offline/regions.json") { ok(list.await()) }
        val seen = ArrayList<List<OfflineRegion>>()
        // "Update" is tapped, and "Delete" while the list is still on its way
        store.startNewest(koeln) { seen += it }
        runCurrent()
        store.delete("koeln")
        list.complete("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261205T100000Z"}]}""")
        advanceUntilIdle()
        // (taken back: its list is not published either, a newer one may be on the screen)
        assertEquals(emptyList<List<OfflineRegion>>(), seen)
        assertNull(store.download.value)
        assertEquals(emptyList<OfflineRegion>(), store.installed.value)
        assertEquals(2, files.asked.size)
        assertTrue(dir.list().orEmpty().none { it.startsWith("koeln.") })

        // without anything in between: the build of the list just read, not the one tapped
        store.startNewest(koeln)
        advanceUntilIdle()
        assertEquals(listOf(rebuilt), store.installed.value)
        assertEquals("MAP??", store.mapFile(rebuilt).readText())
        // no list to be had now: the newest one there was (the build on the screen), not the
        // older one that was tapped
        http.on("/tiles/offline/regions.json") { throw ApiException("no connection") }
        store.delete("koeln")
        advanceUntilIdle()
        store.startNewest(koeln)
        advanceUntilIdle()
        assertEquals(listOf(rebuilt), store.installed.value)
        // … and never any list: the one that was tapped
        val fresh = OfflineStore(context, http, files, TestScope(StandardTestDispatcher(testScheduler)), File(context.cacheDir, "offline-other"), io = EmptyCoroutineContext)
        fresh.startNewest(koeln)
        advanceUntilIdle()
        assertEquals(listOf(koeln), fresh.installed.value)
    }

    @Test
    fun `reading the list leaves the download that is running, whatever its build`() = runTest {
        val store = store()
        val closing = CompletableDeferred<Unit>()
        files.closing = closing
        files.cutAfter = 3
        store.start(koeln)
        runCurrent()
        // the server builds the region anew while its old build is on its way
        http.on("/tiles/offline/regions.json") {
            ok("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261205T100000Z"}]}""")
        }
        File(dir, "koeln.20261128T130623Z.pmtiles.part").writeText("ma")
        assertEquals(listOf(rebuilt), store.available())
        runCurrent()
        assertTrue(File(dir, "koeln.20261128T130623Z.pmtiles.part").exists())
        files.closing = null
        closing.complete(Unit)
        advanceUntilIdle()
    }

    @Test
    fun `a list that comes back after a newer one prunes nothing`() = runTest {
        val store = store()
        // a download of the new build was begun and stopped
        serveRebuilt()
        files.cutAfter = 3
        store.start(rebuilt)
        advanceUntilIdle()
        store.cancel()
        advanceUntilIdle()
        // two lists asked for: the first, slow one is of before the new build
        val slow = CompletableDeferred<String>()
        var calls = 0
        http.on("/tiles/offline/regions.json") {
            calls++
            if (calls == 1) ok(slow.await())
            else ok("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261205T100000Z"}]}""")
        }
        val first = async { store.available() }
        runCurrent()
        assertEquals(listOf(rebuilt), store.available())
        slow.complete("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261128T130623Z"}]}""")
        assertEquals(listOf(koeln), first.await())
        advanceUntilIdle()
        // what was begun of the new build is still there
        assertEquals(mapOf("koeln" to 3L), store.begun.value)
        assertTrue(File(store.mapFile(rebuilt).path + ".part").exists())
    }

    @Test
    fun `taps during lookup queue once, refresh in turn and skip a deleted region`() = runTest {
        val store = store()
        val second = koeln.copy(id = "bonn", built = "next")
        val removed = koeln.copy(id = "aachen")
        files.served["/tiles/offline/bonn.next.pmtiles"] = "map!!".toByteArray()
        files.served["/tiles/offline/bonn.next.routing.tar"] = "routing".toByteArray()
        val first = CompletableDeferred<Unit>()
        var lists = 0
        http.on("/tiles/offline/regions.json") {
            if (++lists == 1) first.await()
            ok(encodeRegions(listOf(koeln, second, removed)))
        }
        store.startNewest(koeln)
        runCurrent()
        store.startNewest(removed)
        store.startNewest(second.copy(built = "old"))
        store.startNewest(second)
        store.startNewest(koeln)
        store.delete(removed.id)
        runCurrent()
        assertEquals(1, lists)
        assertEquals(listOf("bonn"), store.download.value!!.queued.map { it.id })
        first.complete(Unit)
        advanceUntilIdle()
        assertEquals(2, lists)
        assertEquals(listOf(koeln, second), store.installed.value)
        assertNull(store.download.value)
    }

    @Test
    fun `a lost connection preserves the whole queue and another tap resumes it`() = runTest {
        val store = store()
        val second = koeln.copy(id = "bonn")
        val third = koeln.copy(id = "aachen")
        val fourth = koeln.copy(id = "berlin")
        val all = listOf(koeln, second, third, fourth)
        http.on("/tiles/offline/regions.json") { ok(encodeRegions(all)) }
        files.cutAfter = 2
        store.startNewest(all.take(3)) {}
        advanceUntilIdle()
        assertEquals(OfflineDownload.Problem.FAILED, store.download.value?.problem)
        assertEquals(listOf(second, third), store.download.value?.queued)
        assertEquals(1, http.requests.size)
        files.cutAfter = null
        for (region in all.drop(1)) {
            files.served["/tiles/offline/${region.files}.pmtiles"] = "map!!".toByteArray()
            files.served["/tiles/offline/${region.files}.routing.tar"] = "routing".toByteArray()
        }
        store.startNewest(fourth)
        advanceUntilIdle()
        assertEquals(all, store.installed.value)
        assertEquals(2L, files.asked[1].second)
        assertNull(store.download.value)
    }

    @Test
    fun `Wi-Fi pauses a country before any lookup and retry keeps the queue`() = runTest {
        var wifi = false
        val store = store { if (wifi) EmptyCoroutineContext else null }
        val other = koeln.copy(id = "bonn")
        val regions = listOf(koeln, other)
        http.on("/tiles/offline/regions.json") { ok(encodeRegions(regions)) }
        store.startNewest(regions) {}
        assertEquals(OfflineDownload.Problem.WIFI_REQUIRED, store.download.value?.problem)
        assertEquals(listOf(other), store.download.value?.queued)
        wifi = true
        store.checkDownloadNetwork()
        runCurrent()
        assertTrue(http.requests.isEmpty())
        val closing = CompletableDeferred<Unit>()
        files.closing = closing
        store.startNewest(koeln)
        runCurrent()
        assertEquals(listOf(other), store.download.value?.queued)
        store.cancelAll()
        closing.complete(Unit)
        advanceUntilIdle()
        assertNull(store.download.value)
        assertTrue(store.installed.value.isEmpty())
        assertEquals(1, http.requests.size)
    }

    @Test
    fun `a download that waits for the list is shown at once, and is the only one`() = runTest {
        val store = store()
        val list = CompletableDeferred<String>()
        http.on("/tiles/offline/regions.json") { ok(list.await()) }
        store.startNewest(koeln)
        runCurrent()
        assertEquals(koeln, store.download.value?.region)
        // a second tap meanwhile: not a second download
        store.startNewest(rebuilt)
        list.complete("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261128T130623Z"}]}""")
        advanceUntilIdle()
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals(2, files.asked.size)
        // stopped while it waits: nothing is shown and nothing downloaded
        store.delete("koeln")
        advanceUntilIdle()
        val again = CompletableDeferred<String>()
        http.on("/tiles/offline/regions.json") { ok(again.await()) }
        store.startNewest(koeln)
        runCurrent()
        store.cancel()
        assertNull(store.download.value)
        again.complete("""{"regions":[]}""")
        advanceUntilIdle()
        assertNull(store.download.value)
        assertEquals(2, files.asked.size)
    }

    @Test
    fun `an overtaken list prunes nothing even when its answer came first, and the newest picks the build`() = runTest {
        val store = store()
        serveRebuilt()
        files.cutAfter = 3
        store.start(rebuilt)
        advanceUntilIdle()
        store.cancel()
        advanceUntilIdle()
        val old = """{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261128T130623Z"}]}"""
        val new = """{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261205T100000Z"}]}"""
        val later = CompletableDeferred<String>()
        var calls = 0
        http.on("/tiles/offline/regions.json") {
            calls++
            if (calls == 1) ok(old) else ok(later.await())
        }
        // the first answer is back, its pruning not yet done, when the list is asked again
        val first = async { store.available() }
        val second = async { store.available() }
        runCurrent()
        assertEquals(listOf(koeln), first.await())
        later.complete(new)
        assertEquals(listOf(rebuilt), second.await())
        advanceUntilIdle()
        assertEquals(mapOf("koeln" to 3L), store.begun.value)
        // a download takes the build of the newest list
        files.cutAfter = null
        http.on("/tiles/offline/regions.json") { ok(old) }
        store.cancel()
        store.startNewest(koeln)
        advanceUntilIdle()
        assertEquals(listOf(koeln), store.installed.value)
    }

    @Test
    fun `download, stop and download again while the list is on its way makes one download`() = runTest {
        val store = store()
        val list = CompletableDeferred<String>()
        http.on("/tiles/offline/regions.json") { ok(list.await()) }
        store.startNewest(koeln)
        runCurrent()
        store.cancel()
        store.startNewest(koeln)
        runCurrent()
        assertEquals(koeln, store.download.value?.region)
        list.complete("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261128T130623Z"}]}""")
        advanceUntilIdle()
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals(2, files.asked.size)
        assertNull(store.download.value)
    }

    @Test
    fun `a later tap keeps its row while an earlier tap's list comes back`() = runTest {
        val store = store()
        val first = CompletableDeferred<String>()
        val second = CompletableDeferred<String>()
        var calls = 0
        http.on("/tiles/offline/regions.json") { calls++; ok(if (calls == 1) first.await() else second.await()) }
        val list = """{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261128T130623Z"}]}"""
        store.startNewest(koeln)
        runCurrent()
        store.cancel()
        store.startNewest(koeln)
        runCurrent()
        // the first tap's list answers: the second tap's row stays
        first.complete(list)
        runCurrent()
        assertEquals(koeln, store.download.value?.region)
        second.complete(list)
        advanceUntilIdle()
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals(2, files.asked.size)
    }

    @Test
    fun `a failed list leaves the newest one in charge, and a region it lacks is not touched`() = runTest {
        val store = store()
        // a download of the new build was begun and stopped; the list said so
        serveRebuilt()
        files.cutAfter = 3
        store.start(rebuilt)
        advanceUntilIdle()
        store.cancel()
        http.on("/tiles/offline/regions.json") {
            ok("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261205T100000Z"}]}""")
        }
        store.available()
        advanceUntilIdle()
        // "Continue" on the old row of the screen while the server can't be reached
        http.on("/tiles/offline/regions.json") { throw ApiException("no connection") }
        files.cutAfter = null
        store.startNewest(koeln)
        advanceUntilIdle()
        // the new build is continued, not thrown away for the old one
        assertEquals(listOf(rebuilt), store.installed.value)
        assertEquals("/tiles/offline/koeln.20261205T100000Z.pmtiles" to 3L, files.asked[1])

        // a region the newest list doesn't have: nothing downloaded, nothing begun of it removed
        val other = koeln.copy(id = "bonn")
        File(dir, "bonn.20261128T130623Z.pmtiles.part").writeText("ma")
        store.startNewest(other)
        advanceUntilIdle()
        assertNull(store.download.value)
        assertTrue(File(dir, "bonn.20261128T130623Z.pmtiles.part").exists())
    }

    @Test
    fun `another server's list is not taken for this server's`() = runTest {
        var server = "http://one"
        val store = OfflineStore(
            context, http, files, TestScope(StandardTestDispatcher(testScheduler)), dir, io = EmptyCoroutineContext,
        ) { server }
        // server one has the new build, and a download of it was begun
        serveRebuilt()
        http.on("/tiles/offline/regions.json") {
            ok("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261205T100000Z"}]}""")
        }
        store.available()
        advanceUntilIdle()
        // another server is set, and it can't be reached: the tapped region, not server one's build
        server = "http://two"
        http.on("/tiles/offline/regions.json") { throw ApiException("no connection") }
        store.startNewest(koeln)
        advanceUntilIdle()
        assertEquals(listOf(koeln), store.installed.value)
    }

    @Test
    fun `what was begun from one server stays while another is set`() = runTest {
        var server = "http://one"
        val store = OfflineStore(
            context, http, files, TestScope(StandardTestDispatcher(testScheduler)), dir, io = EmptyCoroutineContext,
        ) { server }
        // begun from server one
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        store.cancel()
        advanceUntilIdle()
        // server two has no regions; its list removes nothing of server one's
        server = "http://two"
        http.on("/tiles/offline/regions.json") { ok("""{"regions":[]}""") }
        store.available()
        advanceUntilIdle()
        assertEquals(3L, File(store.mapFile(koeln).path + ".part").length())
        // … nor does a late answer of server one count while two is set
        server = "http://one"
        files.cutAfter = null
        http.on("/tiles/offline/regions.json") {
            ok("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261128T130623Z"}]}""")
        }
        // back on server one: the download goes on where it stopped
        store.startNewest(koeln)
        advanceUntilIdle()
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals("/tiles/offline/koeln.20261128T130623Z.pmtiles" to 3L, files.asked.last { it.first.endsWith(".pmtiles") })
        assertTrue(dir.list().orEmpty().none { it.endsWith(".server") || it.endsWith(".part") })
    }

    @Test
    fun `what was begun of a build goes on under another address of its server`() = runTest {
        var server = "http://192.168.1.2:8080"
        val store = OfflineStore(
            context, http, files, TestScope(StandardTestDispatcher(testScheduler)), dir, io = EmptyCoroutineContext,
        ) { server }
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        store.cancel()
        advanceUntilIdle()
        // the box under its domain now: a build's name is its own (no other server has one
        // of that name), so the bytes there are this build's
        server = "https://maps.example.org"
        files.cutAfter = null
        // (its list names the build: read before every download)
        http.on("/tiles/offline/regions.json") {
            ok("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261128T130623Z"}]}""")
        }
        store.startNewest(koeln)
        advanceUntilIdle()
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals("/tiles/offline/koeln.20261128T130623Z.pmtiles" to 3L, files.asked.last { it.first.endsWith(".pmtiles") })
        assertEquals("map!!", store.mapFile(koeln).readText())
        assertTrue(dir.list().orEmpty().none { it.endsWith(".server") || it.endsWith(".part") })
    }

    @Test
    fun `a download of another build without a list of the server leaves what was begun of this one`() = runTest {
        val store = store()
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        store.cancel()
        advanceUntilIdle()
        // the build tapped is another (of a list on the screen before); the server's list
        // can't be read now: the build begun here may be the one it has, and stays
        http.on("/tiles/offline/regions.json") { throw ApiException("no connection") }
        store.startNewest(rebuilt)
        advanceUntilIdle()
        assertEquals(3L, File(store.mapFile(koeln).path + ".part").length())
    }

    @Test
    fun `a retry on another server whose list can't be read leaves the first server's begun download`() = runTest {
        var server = "http://one"
        val store = OfflineStore(
            context, http, files, TestScope(StandardTestDispatcher(testScheduler)), dir, io = EmptyCoroutineContext,
        ) { server }
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        store.cancel()
        advanceUntilIdle()
        // server two set; its list can't be read, and the retry goes for the build tapped
        server = "http://two"
        http.on("/tiles/offline/regions.json") { throw ApiException("no connection") }
        files.cutAfter = null
        store.startNewest(koeln)
        advanceUntilIdle()
        assertEquals(emptyList<OfflineRegion>(), store.installed.value)
        assertEquals(OfflineDownload.Problem.FAILED, store.download.value?.problem)
        // … then a list of server two without it: server one's begun download is not its to remove
        http.on("/tiles/offline/regions.json") { ok("""{"regions":[]}""") }
        assertEquals(emptyList<OfflineRegion>(), store.available())
        advanceUntilIdle()
        assertEquals(3L, File(store.mapFile(koeln).path + ".part").length())
        assertEquals(mapOf("koeln" to 3L), store.begunElsewhere.value)
    }

    @Test
    fun `what was begun under another address of the server is its once its list names the build`() = runTest {
        var server = "http://192.168.1.2:8080"
        val store = OfflineStore(
            context, http, files, TestScope(StandardTestDispatcher(testScheduler)), dir, io = EmptyCoroutineContext,
        ) { server }
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        store.cancel()
        advanceUntilIdle()
        server = "https://maps.example.org"
        store.refreshBegun()
        advanceUntilIdle()
        // not known yet: another server's, for all the phone can tell
        assertEquals(mapOf("koeln" to 3L), store.begunElsewhere.value)
        // the list names that build: a begun download of this server, to continue
        http.on("/tiles/offline/regions.json") {
            ok("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261128T130623Z"}]}""")
        }
        assertEquals(listOf(koeln), store.available())
        advanceUntilIdle()
        assertEquals(mapOf("koeln" to 3L), store.begun.value)
        assertEquals(emptyMap<String, Long>(), store.begunElsewhere.value)
    }

    @Test
    fun `a server changed while the list is on its way takes nothing of the old server`() = runTest {
        var server = "http://one"
        val store = OfflineStore(
            context, http, files, TestScope(StandardTestDispatcher(testScheduler)), dir, io = EmptyCoroutineContext,
        ) { server }
        val answer = CompletableDeferred<String>()
        http.on("/tiles/offline/regions.json") { ok(answer.await()) }
        store.startNewest(koeln)
        runCurrent()
        server = "http://two"
        answer.complete("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261128T130623Z"}]}""")
        advanceUntilIdle()
        // a download tapped on server one: not started on server two (nothing of it touched)
        assertEquals(emptyList<OfflineRegion>(), store.installed.value)
        assertTrue(files.asked.isEmpty())
        assertNull(store.download.value)
    }

    @Test
    fun `a download tapped on one server touches nothing of the next one set`() = runTest {
        var server = "http://two"
        val store = OfflineStore(
            context, http, files, TestScope(StandardTestDispatcher(testScheduler)), dir, io = EmptyCoroutineContext,
        ) { server }
        // begun from server two: the new build
        serveRebuilt()
        files.cutAfter = 3
        store.start(rebuilt)
        advanceUntilIdle()
        store.cancel()
        advanceUntilIdle()
        val asked = files.asked.size
        // "Download" of the old build on server one's screen; server two set while its list loads
        server = "http://one"
        val list = CompletableDeferred<String>()
        http.on("/tiles/offline/regions.json") { ok(list.await()) }
        store.startNewest(koeln)
        runCurrent()
        server = "http://two"
        list.complete("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261128T130623Z"}]}""")
        advanceUntilIdle()
        // nothing downloaded, and server two's begun download is there as it was
        assertEquals(asked, files.asked.size)
        assertNull(store.download.value)
        assertEquals(3L, File(store.mapFile(rebuilt).path + ".part").length())
    }

    @Test
    fun `each file is asked for from the server of the tap`() = runTest {
        val store = OfflineStore(
            context, http, files, TestScope(StandardTestDispatcher(testScheduler)), dir, io = EmptyCoroutineContext,
        ) { "http://one" }
        store.start(koeln)
        advanceUntilIdle()
        assertEquals(listOf<String?>("http://one", "http://one"), files.servers)
    }

    @Test
    fun `a server changed between the two files makes no region of both`() = runTest {
        var server = "http://one"
        val store = OfflineStore(
            context, http, files, TestScope(StandardTestDispatcher(testScheduler)), dir, io = EmptyCoroutineContext,
        ) { server }
        files.onArrived = { path -> if (path.endsWith(".pmtiles")) server = "http://two" }
        store.start(koeln)
        advanceUntilIdle()
        assertEquals(OfflineDownload.Problem.FAILED, store.download.value?.problem)
        assertEquals(emptyList<OfflineRegion>(), store.installed.value)
        assertEquals(1, files.asked.size)
    }

    @Test
    fun `begun downloads of another server are not listed while this one is set`() = runTest {
        var server = "http://one"
        val store = OfflineStore(
            context, http, files, TestScope(StandardTestDispatcher(testScheduler)), dir, io = EmptyCoroutineContext,
        ) { server }
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        store.cancel()
        advanceUntilIdle()
        assertEquals(mapOf("koeln" to 3L), store.begun.value)
        server = "http://two"
        store.refreshBegun()
        advanceUntilIdle()
        assertEquals(emptyMap<String, Long>(), store.begun.value)
        // … but shown as another server's, to be thrown away
        assertEquals(mapOf("koeln" to 3L), store.begunElsewhere.value)
        server = "http://one"
        store.refreshBegun()
        advanceUntilIdle()
        assertEquals(mapOf("koeln" to 3L), store.begun.value)
        assertEquals(emptyMap<String, Long>(), store.begunElsewhere.value)
    }

    @Test
    fun `throwing away one server's begun download leaves the other server's`() = runTest {
        var server = "http://one"
        val store = OfflineStore(
            context, http, files, TestScope(StandardTestDispatcher(testScheduler)), dir, io = EmptyCoroutineContext,
        ) { server }
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        store.cancel()
        // a different build of Köln begun from server two
        server = "http://two"
        serveRebuilt()
        store.start(rebuilt)
        advanceUntilIdle()
        store.cancel()
        advanceUntilIdle()
        assertEquals(mapOf("koeln" to 3L), store.begun.value)
        assertEquals(mapOf("koeln" to 3L), store.begunElsewhere.value)
        // discarding the one of server two: server one's stays
        store.discard("koeln")
        advanceUntilIdle()
        assertEquals(emptyMap<String, Long>(), store.begun.value)
        assertEquals(mapOf("koeln" to 3L), store.begunElsewhere.value)
        assertTrue(File(store.mapFile(koeln).path + ".part").exists())
        // and that one, from here, as another server's
        store.discard("koeln", elsewhere = true)
        advanceUntilIdle()
        assertEquals(emptyMap<String, Long>(), store.begunElsewhere.value)
        assertTrue(dir.list().orEmpty().none { it.endsWith(".part") || it.endsWith(".server") })
    }

    @Test
    fun `deleting an installed region leaves another server's begun download of it`() = runTest {
        var server = "http://one"
        val store = OfflineStore(
            context, http, files, TestScope(StandardTestDispatcher(testScheduler)), dir, io = EmptyCoroutineContext,
        ) { server }
        store.start(koeln)
        advanceUntilIdle()
        // another build of Köln begun from server two
        server = "http://two"
        serveRebuilt()
        files.cutAfter = 3
        store.start(rebuilt)
        advanceUntilIdle()
        store.cancel()
        advanceUntilIdle()
        // back on server one: its region deleted, server two's begun download stays (own row)
        server = "http://one"
        store.delete("koeln")
        advanceUntilIdle()
        assertEquals(emptyList<OfflineRegion>(), store.installed.value)
        assertTrue(File(store.mapFile(rebuilt).path + ".part").exists())
        assertEquals(mapOf("koeln" to 3L), store.begunElsewhere.value)
    }

    @Test
    fun `another server's begun download thrown away while a list notes it as this one's is gone`() = runTest {
        var server = "http://192.168.1.2:8080"
        val store = OfflineStore(
            context, http, files, TestScope(StandardTestDispatcher(testScheduler)), dir, io = EmptyCoroutineContext,
        ) { server }
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        store.cancel()
        advanceUntilIdle()
        server = "https://maps.example.org"
        store.refreshBegun()
        advanceUntilIdle()
        assertEquals(mapOf("koeln" to 3L), store.begunElsewhere.value)
        // its row's trash tapped; before that runs, a list of the server names the build
        store.discard("koeln", elsewhere = true)
        http.on("/tiles/offline/regions.json") {
            ok("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261128T130623Z"}]}""")
        }
        store.available()
        advanceUntilIdle()
        assertTrue(dir.list().orEmpty().none { it.endsWith(".part") })
        assertEquals(emptyMap<String, Long>(), store.begun.value)
    }

    @Test
    fun `a discard tapped before the server changed throws away the parts its row showed`() = runTest {
        var server = "http://one"
        val store = OfflineStore(
            context, http, files, TestScope(StandardTestDispatcher(testScheduler)), dir, io = EmptyCoroutineContext,
        ) { server }
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        store.cancel()
        server = "http://two"
        serveRebuilt()
        store.start(rebuilt)
        advanceUntilIdle()
        store.cancel()
        advanceUntilIdle()
        // server two's begun download discarded; the setting goes back to one before that runs
        store.discard("koeln")
        server = "http://one"
        advanceUntilIdle()
        assertFalse(File(store.mapFile(rebuilt).path + ".part").exists())
        assertTrue(File(store.mapFile(koeln).path + ".part").exists())
    }

    @Test
    fun `deleting another region takes no waiting download back`() = runTest {
        val store = store()
        val list = CompletableDeferred<String>()
        http.on("/tiles/offline/regions.json") { ok(list.await()) }
        store.startNewest(koeln)
        runCurrent()
        store.delete("bonn")
        store.discard("bonn")
        list.complete("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261128T130623Z"}]}""")
        advanceUntilIdle()
        assertEquals(listOf(koeln), store.installed.value)
    }

    @Test
    fun `the same build listed by the same server under another address is not downloaded again`() = runTest {
        var server = "http://192.168.1.2:8080"
        val store = OfflineStore(
            context, http, files, TestScope(StandardTestDispatcher(testScheduler)), dir, io = EmptyCoroutineContext,
        ) { server }
        store.start(koeln)
        advanceUntilIdle()
        val asked = files.asked.size
        // the same box, now under its domain: a build's name is its own (time and a random
        // part, scripts/data/build-offline.sh), so the files there are this build's
        server = "https://maps.example.org"
        store.start(koeln)
        advanceUntilIdle()
        assertEquals(asked, files.asked.size)
        assertEquals(listOf(koeln), store.installed.value)
    }

    @Test
    fun `an answer that is no list of regions leaves what was begun`() = runTest {
        val store = store()
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        store.cancel()
        // a Wi-Fi's login page, answered with "200 OK"
        http.on("/tiles/offline/regions.json") { ok("<html>Please log in</html>") }
        assertNull(store.available())
        http.on("/tiles/offline/regions.json") { ok("{}") }
        assertNull(store.available())
        advanceUntilIdle()
        assertEquals(mapOf("koeln" to 3L), store.begun.value)
        assertEquals(3L, File(store.mapFile(koeln).path + ".part").length())
    }

    @Test
    fun `what was begun of a build the server replaced goes when its list is read`() = runTest {
        val store = store()
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        store.cancel()
        // the server has built the region anew: nothing of the old build can be continued
        http.on("/tiles/offline/regions.json") {
            ok("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261205T100000Z"}]}""")
        }
        assertEquals(listOf(rebuilt), store.available())
        advanceUntilIdle()
        assertEquals(emptyMap<String, Long>(), store.begun.value)
        assertFalse(File(store.mapFile(koeln).path + ".part").exists())
    }

    @Test
    fun `a failed update shows no progress for a replacement listed before Stop`() = runTest {
        val store = store()
        store.start(koeln)
        advanceUntilIdle()
        serveRebuilt()
        files.cutAfter = 3
        http.on("/tiles/offline/regions.json") { ok(encodeRegions(listOf(rebuilt))) }
        store.startNewest(rebuilt)
        advanceUntilIdle()
        assertEquals(OfflineDownload.Problem.FAILED, store.download.value?.problem)
        assertEquals(3L, store.begun.value[koeln.id])

        // Reopen Offline maps with the error still showing, then dismiss it.
        val replacement = rebuilt.copy(built = "20261212T100000Z")
        http.on("/tiles/offline/regions.json") { ok(encodeRegions(listOf(replacement))) }
        assertEquals(listOf(replacement), store.available())
        advanceUntilIdle()
        store.cancel()
        advanceUntilIdle()
        assertNull(store.begun.value[koeln.id])
        assertFalse(File(store.mapFile(rebuilt).path + ".part").exists())
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals("map!!", store.mapFile(koeln).readText())
    }

    @Test
    fun `an update that was begun can be thrown away without the region that is there`() = runTest {
        val store = store()
        store.start(koeln)
        advanceUntilIdle()
        serveRebuilt()
        files.cutAfter = 3
        store.start(rebuilt)
        advanceUntilIdle()
        // also while its "failed" is still on the screen
        assertEquals(OfflineDownload.Problem.FAILED, store.download.value?.problem)
        assertEquals(mapOf("koeln" to 3L), store.begun.value)
        store.discard("koeln")
        advanceUntilIdle()
        assertNull(store.download.value)
        assertEquals(emptyMap<String, Long>(), store.begun.value)
        assertTrue(dir.list().orEmpty().none { it.endsWith(".part") })
        // the region in use is untouched
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals("routing", store.routingFile(koeln).readText())
        assertTrue(removals.isEmpty())
        store.discard("../x")
        advanceUntilIdle()
        assertEquals(listOf(koeln), store.installed.value)
    }

    @Test
    fun `what was begun of a region the server no longer has goes when its list is read`() = runTest {
        val store = store()
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        store.cancel()
        http.on("/tiles/offline/regions.json") { ok("""{"regions":[]}""") }
        assertEquals(emptyList<OfflineRegion>(), store.available())
        advanceUntilIdle()
        assertEquals(emptyMap<String, Long>(), store.begun.value)
        assertFalse(File(store.mapFile(koeln).path + ".part").exists())
    }

    @Test
    fun `stopped when the last file has just arrived, a download does not become a region`() = runTest {
        val store = store()
        // the tap on "Cancel" comes when everything is there, before the files are made the region
        files.onArrived = { path -> if (path.endsWith(".routing.tar")) store.cancel() }
        store.start(koeln)
        advanceUntilIdle()
        assertNull(store.download.value)
        assertEquals(emptyList<OfflineRegion>(), store.installed.value)
        assertFalse(store.routingFile(koeln).exists())
        // what arrived is there to go on from: nothing is asked of the server again
        assertEquals(mapOf("koeln" to 12L), store.begun.value)
        files.onArrived = {}
        store.start(koeln)
        advanceUntilIdle()
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals(2, files.asked.size)
        // … and stopping when it is done changes nothing
        store.cancel()
        advanceUntilIdle()
        assertEquals(listOf(koeln), store.installed.value)
    }

    @Test
    fun `what was begun of one build is not continued with another`() = runTest {
        val store = store()
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        // the server builds the region anew, with files of the same sizes
        serveRebuilt()
        files.cutAfter = null
        store.start(rebuilt)
        advanceUntilIdle()
        assertEquals(listOf(rebuilt), store.installed.value)
        // nothing of the old build in it, and nothing of it left on the phone
        assertEquals("MAP??", store.mapFile(rebuilt).readText())
        assertEquals("ROUTING", store.routingFile(rebuilt).readText())
        assertEquals("/tiles/offline/koeln.20261205T100000Z.pmtiles" to 0L, files.asked[1])
        assertFalse(File(store.mapFile(koeln).path + ".part").exists())
    }

    @Test
    fun `a build that is not named like one is not downloaded`() = runTest {
        val store = store()
        store.start(koeln.copy(built = "../../x"))
        advanceUntilIdle()
        assertNull(store.download.value)
        assertTrue(files.asked.isEmpty())
    }

    @Test
    fun `a file of another size than the list says is not kept`() = runTest {
        files.served["/tiles/offline/koeln.20261128T130623Z.routing.tar"] = "another build".toByteArray()
        val store = store()
        store.start(koeln)
        advanceUntilIdle()
        assertEquals(OfflineDownload.Problem.FAILED, store.download.value?.problem)
        assertEquals(emptyList<OfflineRegion>(), store.installed.value)
        assertFalse(File(store.routingFile(koeln).path + ".part").exists())
    }

    @Test
    fun `a newer build replaces the region when it is complete, not before`() = runTest {
        val store = store()
        store.start(koeln)
        advanceUntilIdle()
        // the update is cut off: the region that was there is still the one to use
        serveRebuilt()
        files.cutAfter = 3
        store.start(rebuilt)
        advanceUntilIdle()
        assertEquals(OfflineDownload.Problem.FAILED, store.download.value?.problem)
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals("map!!", store.mapFile(koeln).readText())
        assertEquals("routing", store.routingFile(koeln).readText())
        assertEquals(listOf(koeln), store().installed.value)
        // … and with the rest of it, the new one takes its place and the old files go
        files.cutAfter = null
        store.start(rebuilt)
        advanceUntilIdle()
        assertEquals(listOf(rebuilt), store.installed.value)
        assertEquals("MAP??", store.mapFile(rebuilt).readText())
        assertFalse(store.mapFile(koeln).exists())
        assertFalse(store.routingFile(koeln).exists())
        // whoever had the old routing file open was told, once it was gone
        assertEquals(listOf(listOf("koeln.20261205T100000Z.routing.tar")), removals)
        assertEquals(listOf(rebuilt), store().installed.value)
    }

    @Test
    fun `an update whose list can't be written leaves the region that was there`() = runTest {
        val store = store()
        store.start(koeln)
        advanceUntilIdle()
        serveRebuilt()
        // the storage refuses the new list (here: a folder is in its way)
        File(dir, "installed.json.tmp").mkdirs()
        store.start(rebuilt)
        advanceUntilIdle()
        assertEquals(OfflineDownload.Problem.FAILED, store.download.value?.problem)
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals("routing", store.routingFile(koeln).readText())
        assertFalse(store.routingFile(rebuilt).exists())
        assertTrue(removals.isEmpty())
        // … and it is the region after a restart too
        File(dir, "installed.json.tmp").delete()
        assertEquals(listOf(koeln), store().installed.value)
    }

    @Test
    fun `adding the search index whose list can't be written keeps the region's map and routes`() = runTest {
        val store = store()
        store.start(koeln)
        advanceUntilIdle()
        val withSearch = koeln.copy(searchBytes = 6, searchFormat = SEARCH_INDEX_FORMAT)
        files.served["/tiles/offline/koeln.20261128T130623Z.search.sqlite"] = "search".toByteArray()
        File(dir, "installed.json.tmp").mkdirs()
        store.start(withSearch)
        advanceUntilIdle()
        assertEquals(OfflineDownload.Problem.FAILED, store.download.value?.problem)
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals("map!!", store.mapFile(koeln).readText())
        assertEquals("routing", store.routingFile(koeln).readText())
        assertFalse(store.searchFile(koeln).exists())
        File(dir, "installed.json.tmp").delete()
        assertEquals(listOf(koeln), store().installed.value)
    }

    @Test
    fun `a search index that went missing takes only itself away`() = runTest {
        val withSearch = koeln.copy(searchBytes = 6, searchFormat = SEARCH_INDEX_FORMAT)
        files.served["/tiles/offline/koeln.20261128T130623Z.search.sqlite"] = "search".toByteArray()
        val store = store()
        store.start(withSearch)
        advanceUntilIdle()
        // cut short (a full storage, a user's file manager): the region stays, without its index
        store.searchFile(withSearch).writeText("sea")
        val restarted = store()
        assertEquals(listOf(withSearch.copy(searchBytes = 0)), restarted.installed.value)
        advanceUntilIdle()
        assertTrue(restarted.mapFile(koeln).exists())
        assertFalse(restarted.searchFile(koeln).exists())
        // … and the index comes back as an update of only that file
        assertTrue(restarted.installed.value.single().updatedBy(withSearch))
    }

    @Test
    fun `a damaged search index is dropped, and comes back as an update of only that file`() = runTest {
        val withSearch = koeln.copy(searchBytes = 6, searchFormat = SEARCH_INDEX_FORMAT)
        files.served["/tiles/offline/koeln.20261128T130623Z.search.sqlite"] = "search".toByteArray()
        val store = store()
        store.start(withSearch)
        advanceUntilIdle()
        // the right size, but it can't be read (search found it out)
        store.dropSearch(withSearch)
        advanceUntilIdle()
        assertEquals(listOf(withSearch.copy(searchBytes = 0)), store.installed.value)
        assertFalse(store.searchFile(koeln).exists())
        assertEquals("map!!", store.mapFile(koeln).readText())
        assertEquals(listOf(withSearch.copy(searchBytes = 0)), store().installed.value)
        assertTrue(store.installed.value.single().updatedBy(withSearch))
        store.start(withSearch)
        advanceUntilIdle()
        assertEquals(listOf(withSearch), store.installed.value)
        assertEquals("search", store.searchFile(koeln).readText())
    }

    @Test
    fun `deleting removes the files, also of a download that was begun`() = runTest {
        val store = store()
        store.start(koeln)
        advanceUntilIdle()
        serveRebuilt()
        files.cutAfter = 3
        store.start(rebuilt)
        advanceUntilIdle()
        store.delete("koeln")
        advanceUntilIdle()
        assertEquals(emptyList<OfflineRegion>(), store.installed.value)
        assertNull(store.download.value)
        assertFalse(store.mapFile(koeln).exists())
        assertFalse(store.routingFile(koeln).exists())
        assertFalse(File(store.mapFile(rebuilt).path + ".part").exists())
        // told when the routing file was gone (the engine can only let go of it then)
        assertEquals(listOf(emptyList<String>()), removals)
        assertEquals(emptyList<OfflineRegion>(), store().installed.value)
        // an id that is no file name of ours touches nothing
        store.delete("../installed")
        advanceUntilIdle()
        assertTrue(store.installed.value.isEmpty())
        assertTrue(File(dir, "installed.json").exists())
    }

    @Test
    fun `a download begun right after stopping one waits until that has let go of its file`() = runTest {
        val store = store()
        val closing = CompletableDeferred<Unit>()
        files.closing = closing
        store.start(koeln)
        runCurrent()
        assertEquals(1, files.asked.size)
        store.cancel()
        assertNull(store.download.value)
        store.start(koeln)
        runCurrent()
        // the first transfer still has the file: no second one beside it
        assertEquals(1, files.asked.size)
        assertEquals(koeln, store.download.value?.region)
        // stopped again and begun a third time, while the first still has not let go
        store.cancel()
        store.start(koeln)
        runCurrent()
        assertEquals(1, files.asked.size)
        files.closing = null
        closing.complete(Unit)
        advanceUntilIdle()
        // one more transfer per file, not two
        assertEquals(3, files.asked.size)
        assertEquals(listOf(koeln), store.installed.value)
        assertEquals("map!!", store.mapFile(koeln).readText())
    }

    @Test
    fun `stopping a download keeps what arrived`() = runTest {
        val store = store()
        files.cutAfter = 3
        store.start(koeln)
        advanceUntilIdle()
        store.cancel()
        assertNull(store.download.value)
        assertEquals(3L, File(store.mapFile(koeln).path + ".part").length())
    }

    @Test
    fun `routing tiles the server has packed are downloaded packed, into the same file`() = runTest {
        val packed = koeln.copy(routingGzBytes = 3)
        files.served["/tiles/offline/koeln.20261128T130623Z.routing.tar.gz"] = "routing".toByteArray()
        val store = store()
        store.start(packed)
        advanceUntilIdle()
        assertEquals(listOf(packed), store.installed.value)
        assertEquals("routing", store.routingFile(packed).readText())
        assertEquals(
            listOf("/tiles/offline/koeln.20261128T130623Z.pmtiles", "/tiles/offline/koeln.20261128T130623Z.routing.tar.gz"),
            files.asked.map { it.first },
        )
        assertFalse(resumeNote(File(dir, "koeln.20261128T130623Z.routing.tar.part")).exists())
    }

    @Test
    fun `a packed part of full length is not taken for complete without its note`() = runTest {
        // cut in the last member's checksum: all of the tar's bytes, the note of the member before
        val part = File(dir, "koeln.20261128T130623Z.routing.tar.part").apply { writeText("routing") }
        writeResume(resumeNote(part), Unpacked(4, 2))
        val packed = koeln.copy(routingGzBytes = 3)
        files.served["/tiles/offline/koeln.20261128T130623Z.routing.tar.gz"] = "routing".toByteArray()
        val store = store()
        store.start(packed)
        advanceUntilIdle()
        // asked of the server (which checks it), not installed as it was
        assertTrue("/tiles/offline/koeln.20261128T130623Z.routing.tar.gz" to 7L in files.asked)
        assertEquals(listOf(packed), store.installed.value)
        assertFalse(resumeNote(part).exists())
    }

    @Test
    fun `the note of a packed part goes with the part`() = runTest {
        // a begun packed download of a build the server no longer has, and a note whose part is gone
        val part = File(dir, "koeln.20261101T000000Z.routing.tar.part").apply { writeText("rout") }
        writeResume(resumeNote(part), Unpacked(4, 2))
        val orphan = resumeNote(File(dir, "koeln.20261102T000000Z.routing.tar.part"))
        writeResume(orphan, Unpacked(4, 2))
        val store = store()
        advanceUntilIdle()
        // a start of the app keeps the part and its note, not a note without a part
        assertTrue(resumeNote(part).exists())
        assertFalse(orphan.exists())
        http.on("/tiles/offline/regions.json") {
            ok("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"20261128T130623Z","routingGzBytes":3}]}""")
        }
        assertEquals(listOf(koeln.copy(routingGzBytes = 3)), store.available())
        advanceUntilIdle()
        assertFalse(part.exists())
        assertFalse(resumeNote(part).exists())
    }
}
