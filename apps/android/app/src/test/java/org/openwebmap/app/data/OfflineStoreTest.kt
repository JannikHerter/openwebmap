package org.openwebmap.app.data

import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.FileDownloads
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok
import org.robolectric.RobolectricTestRunner
import java.io.File

/** The regions on the phone: what a download leaves behind, and what a broken one does not. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class OfflineStoreTest {
    private val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    private val http = FakeHttp()
    private val koeln = OfflineRegion("koeln", "Köln", listOf(6.8, 50.85, 7.1, 51.05), mapBytes = 5, routingBytes = 7, built = "2026-11-28T13:06:23Z")

    /** A server whose files are these bytes; a download can be cut off after some of them. */
    private class FakeFiles : FileDownloads {
        val served = HashMap<String, ByteArray>()
        var cutAfter: Int? = null
        val asked = ArrayList<Pair<String, Long>>()

        override suspend fun download(path: String, to: File, onProgress: (Long) -> Unit): Boolean {
            val bytes = served[path] ?: return false
            val have = if (to.exists()) to.length().toInt() else 0
            asked += path to have.toLong()
            val end = cutAfter?.let { minOf(bytes.size, have + it) } ?: bytes.size
            to.appendBytes(bytes.copyOfRange(minOf(have, end), end))
            onProgress(to.length())
            return cutAfter == null
        }
    }

    private val files = FakeFiles().apply {
        served["/tiles/offline/koeln.pmtiles"] = "map!!".toByteArray()
        served["/tiles/offline/koeln.routing.tar"] = "routing".toByteArray()
    }

    private fun TestScope.store() = OfflineStore(context, http, files, TestScope(StandardTestDispatcher(testScheduler)))

    @Test
    fun `lists what the server offers`() = runTest {
        http.on("/tiles/offline/regions.json") {
            ok("""{"regions":[{"id":"koeln","name":"Köln","bbox":[6.8,50.85,7.1,51.05],"mapBytes":5,"routingBytes":7,"built":"2026-11-28T13:06:23Z"}]}""")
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
        // a file that went missing: the region is not there any more
        store.routingFile(koeln).delete()
        assertEquals(emptyList<OfflineRegion>(), store().installed.value)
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
        assertEquals("/tiles/offline/koeln.pmtiles" to 3L, files.asked[1])
    }

    @Test
    fun `a file of another size than the list says is not kept`() = runTest {
        // the server rebuilt the region between the list and the download
        files.served["/tiles/offline/koeln.routing.tar"] = "another build".toByteArray()
        val store = store()
        store.start(koeln)
        advanceUntilIdle()
        assertEquals(OfflineDownload.Problem.FAILED, store.download.value?.problem)
        assertEquals(emptyList<OfflineRegion>(), store.installed.value)
        assertFalse(File(store.routingFile(koeln).path + ".part").exists())
    }

    @Test
    fun `a newer build replaces the region, deleting removes its files`() = runTest {
        val store = store()
        store.start(koeln)
        advanceUntilIdle()
        val newer = koeln.copy(mapBytes = 6, built = "2026-12-05T10:00:00Z")
        files.served["/tiles/offline/koeln.pmtiles"] = "map!!!".toByteArray()
        store.start(newer)
        advanceUntilIdle()
        assertEquals(listOf(newer), store.installed.value)
        assertEquals("map!!!", store.mapFile(newer).readText())

        store.delete("koeln")
        assertEquals(emptyList<OfflineRegion>(), store.installed.value)
        assertFalse(store.mapFile(koeln).exists())
        assertFalse(store.routingFile(koeln).exists())
        // an id that is no file name of ours touches nothing
        store.delete("../installed")
        assertTrue(store.installed.value.isEmpty())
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
}
