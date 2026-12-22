package org.openwebmap.app

import android.os.Looper
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.car.FakeLocation
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.encodeRegions
import org.openwebmap.app.core.offline.search.SEARCH_INDEX_FORMAT
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.ok
import org.openwebmap.app.ui.AppViewModel
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import java.io.File
import java.util.concurrent.TimeUnit

/** The downloaded Wikipedia text of a card whose request is slow, fails or comes in parts. */
@RunWith(RobolectricTestRunner::class)
class DownloadedDescriptionTest {
    private val path = "/api/places/v1/media"
    private val photo = """"photos":[{"url":"/api/places/v1/image/a","author":"A. Author","license":"CC BY-SA 4.0","sourceUrl":"https://commons.wikimedia.org/a"}]"""
    private val live = """"description":{"text":"The live article","source":"Wikipedia","url":"https://en.wikipedia.org/wiki/A","license":"CC BY-SA 4.0","lang":"en"}"""
    private val church = Place(
        "W29274390", "Stiftskirche St. Georg", LngLat(9.056, 48.5201),
        osmType = "way", osmId = 29274390, tags = mapOf("wikidata" to "Q875952"),
    )
    private val index = File("src/test/resources/fixtures/offline/tuebingen-mitte.search.sqlite")
    private val region = OfflineRegion(
        "tuebingen", "Tübingen", listOf(9.045, 48.515, 9.065, 48.525), 5, 7, "20261202T095029Zee59f09b",
        searchBytes = index.length(), searchFormat = SEARCH_INDEX_FORMAT,
    )
    private val main = shadowOf(Looper.getMainLooper())
    private val replies = Channel<HttpResponse>(Channel.UNLIMITED)
    private val http = FakeHttp()
    private lateinit var app: OwmApp
    private lateinit var container: AppContainer
    private lateinit var vm: AppViewModel

    @Before
    fun openTheCard() {
        app = ApplicationProvider.getApplicationContext()
        val dir = File(app.cacheDir, "downloaded-description").apply { mkdirs() }
        File(dir, "${region.files}.pmtiles").writeBytes(ByteArray(5))
        File(dir, "${region.files}.routing.tar").writeBytes(ByteArray(7))
        index.copyTo(File(dir, "${region.files}.search.sqlite"), overwrite = true)
        File(dir, "installed.json").writeText(encodeRegions(listOf(region)))
        container = AppContainer(
            app, http, FakeLocation(), onlineOverride = true, offlineDirOverride = dir, compute = Dispatchers.Main.immediate,
        )
        app.containerOverride = container
        vm = AppViewModel(app)
        http.on(path) { replies.receive() }
        main.idle()
        vm.choose(church)
        main.idle()
    }

    @After
    fun close() {
        vm.viewModelScope.cancel()
        container.scope.cancel()
        app.containerOverride = null
    }

    private val card get() = vm.ui.value.placeExtras

    /** Which requests asked for an early answer, in order. */
    private val asked get() = http.to(path).map { it.preferAsync }

    private fun reply(response: HttpResponse) {
        replies.trySend(response).getOrThrow()
        main.idle()
    }

    /** Past the wait for a fast answer, until the file (read on another thread) has the text. */
    private fun showDownloaded() {
        main.idleFor(280, TimeUnit.MILLISECONDS)
        pump("no downloaded text") { card.downloaded != null }
    }

    /** Runs the main thread until work on another one has arrived. */
    private fun pump(problem: String, ready: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(60)
        main.idle()
        while (!ready()) {
            check(System.nanoTime() < deadline) { "$problem: $card" }
            Thread.sleep(5)
            main.idle()
        }
    }

    private fun assertDownloadedTextStays() {
        assertNotNull(card.downloaded)
        assertEquals(card.downloaded, card.media?.description)
    }

    @Test
    fun `the text shows while the request runs, and the live article replaces it`() {
        assertNull(card.media)
        showDownloaded()
        assertTrue(checkNotNull(card.media?.description).text.contains("Tübingen"))
        assertNull(card.onlineMedia)
        assertEquals(listOf(true), asked)
        reply(ok("{$photo,$live}"))
        assertNull(card.downloaded)
        assertEquals("The live article", card.media?.description?.text)
        assertEquals(listOf(true), asked)
    }

    @Test
    fun `a card with a fast full answer without an article stays without text`() {
        reply(ok("{$photo}"))
        main.idleFor(1, TimeUnit.SECONDS)
        assertNull(card.downloaded)
        assertNull(card.media?.description)
    }

    @Test
    fun `a full answer without an article takes the text away`() {
        showDownloaded()
        reply(ok("{$photo}"))
        assertNull(card.downloaded)
        assertNull(card.media?.description)
        assertEquals("A. Author", card.media?.photos?.single()?.author)
    }

    @Test
    fun `deleting the region takes its text away`() {
        showDownloaded()
        container.offline.delete(region.id)
        pump("the text of a deleted region stays") { card.downloaded == null }
        assertNull(card.media)
    }

    @Test
    fun `a closed card gets no text`() {
        showDownloaded()
        vm.back()
        main.idle()
        assertNull(card.downloaded)
        reply(ok("{$photo,$live}"))
        assertNull(card.media)
    }

    @Test
    fun `an answer that lacks a source keeps the text`() {
        showDownloaded()
        reply(ok("""{$photo,"incomplete":true}"""))
        assertDownloadedTextStays()
        assertEquals("A. Author", card.media?.photos?.single()?.author)
    }

    @Test
    fun `a request that fails keeps the text`() {
        showDownloaded()
        reply(HttpResponse(503, ""))
        assertDownloadedTextStays()
    }

    @Test
    fun `a first photo and two failed requests for the rest keep the text`() {
        showDownloaded()
        reply(HttpResponse(202, """{"pending":true,$photo}"""))
        assertDownloadedTextStays()
        reply(HttpResponse(503, ""))
        assertDownloadedTextStays()
        main.idleFor(2, TimeUnit.SECONDS)
        reply(HttpResponse(503, ""))
        assertEquals(listOf(true, false, false), asked)
        assertDownloadedTextStays()
        assertEquals("A. Author", card.media?.photos?.single()?.author)
    }

    @Test
    fun `the retry's full answer without an article takes the text away`() {
        showDownloaded()
        reply(HttpResponse(202, """{"pending":true,$photo}"""))
        reply(HttpResponse(503, ""))
        main.idleFor(2, TimeUnit.SECONDS)
        assertDownloadedTextStays()
        reply(ok("{$photo}"))
        assertEquals(listOf(true, false, false), asked)
        assertNull(card.downloaded)
        assertNull(card.media?.description)
    }

    @Test
    fun `a first photo before the text doesn't stop it`() {
        reply(HttpResponse(202, """{"pending":true,$photo}"""))
        assertNull(card.media?.description)
        showDownloaded()
        assertDownloadedTextStays()
        assertEquals("A. Author", card.media?.photos?.single()?.author)
        reply(ok("{$photo,$live}"))
        assertEquals("The live article", card.media?.description?.text)
    }
}
