package org.openwebmap.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import java.io.File

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class PlaceMediaDispatchTest : ViewModelTestBase() {
    override val worker = StandardTestDispatcher()

    @Test
    fun `a server switch cancels the next street photo and closes the old viewer`() {
        val first = "https://first.example"
        val second = "https://second.example/maps"
        val path = "/api/places/v1/street"
        val response = ok(fixture("places/street-koeln.json"))
        http.on(path) { response }
        container.settings.update { it.copy(serverUrl = first) }
        idle()
        vm.openStreetPhotos(LngLat(6.9583, 50.9413))
        idle()
        worker.scheduler.runCurrent()
        idle()
        val viewer = checkNotNull(vm.ui.value.street)
        assertEquals(first, viewer.server)
        assertEquals(first, http.to(path).single().server)
        val picture = checkNotNull(viewer.picture)
        val prev = checkNotNull(picture.prev)
        val step = "$path/${prev.collection}/${prev.id}"
        val reply = CompletableDeferred<Unit>()
        var cancelled = false
        http.on(step) {
            try {
                reply.await()
            } finally {
                cancelled = !reply.isCompleted
            }
            response
        }
        vm.streetStep(prev)
        idle()
        worker.scheduler.runCurrent()
        assertEquals(first, http.to(step).single().server)
        container.settings.update { it.copy(serverUrl = second) }
        idle()
        worker.scheduler.runCurrent()
        idle()
        assertTrue(cancelled)
        assertNull(vm.ui.value.street)
        vm.streetStep(prev)
        worker.scheduler.runCurrent()
        assertEquals(1, http.to(step).size)
    }

    @Test
    fun `a switch before the worker starts drops the map lookup and its place details`() {
        container.settings.update { it.copy(serverUrl = "https://first.example") }
        idle()
        vm.onPoiTapped("Tram Rudolfplatz", LngLat(6.9399482, 50.9361799))
        idle()
        assertTrue(checkNotNull(vm.ui.value.place).id.startsWith("poi:"))
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        worker.scheduler.runCurrent()
        idle()
        assertTrue(http.to("/api/search/api").isEmpty())
        assertTrue(http.to("/api/places/v1/media").isEmpty())
        assertTrue(http.to("/api/places/v1/forecast").isEmpty())
        assertNull(vm.ui.value.placeExtras.media)
    }

    @Test
    fun `a queued row and a paused list cannot send old tags to another server`() {
        val first = "https://first.example"
        val second = "https://second.example/maps"
        val place = Place("dom", "Dom", LngLat(6.9583, 50.9413), tags = mapOf("wikidata" to "Q4176"))
        val path = "/api/places/v1/media"
        http.on(path) { ok("""{"summary":"Cathedral"}""") }
        container.settings.update { it.copy(serverUrl = first) }
        idle()
        val queued = container.scope.launch(start = CoroutineStart.UNDISPATCHED) { vm.rowMedia(place, first) }
        assertTrue(queued.isActive)
        container.settings.update { it.copy(serverUrl = second) }
        worker.scheduler.runCurrent()
        idle()
        assertTrue(queued.isCancelled)
        assertTrue(http.to(path).isEmpty())

        val summaries = mutableListOf<String?>()
        container.scope.launch {
            for (server in listOf(first, second, second)) summaries += vm.rowMedia(place, server)?.summary
        }
        idle()
        worker.scheduler.runCurrent()
        idle()
        assertEquals(listOf(null, "Cathedral", "Cathedral"), summaries)
        val request = http.to(path).single()
        assertEquals(second, request.server)
        assertEquals("1", request.query.toMap()["brief"])
    }

    private fun tapWhileBusy(expectedRequests: Int = 1) {
        val answer = File("src/androidTest/assets/fixtures/search-tramstop.json").readText()
        http.on("/api/search/api") { ok(answer) }
        vm.onPoiTapped("Tram Rudolfplatz", LngLat(6.9399482, 50.9361799))
        idle()
        // Simulate the first sheet layout keeping the main looper busy. Run just
        // the worker's queued tasks on a separate thread, without a timing limit.
        runBlocking(Dispatchers.Default) { worker.scheduler.runCurrent() }
        assertTrue(checkNotNull(vm.ui.value.place).id.startsWith("poi:"))
        assertEquals(expectedRequests, http.to("/api/places/v1/media").size)
    }

    @Test
    fun `a preloaded photo reaches the resolved card and a new tap cancels the rest`() {
        val path = "/api/places/v1/media"
        val first = File("src/androidTest/assets/fixtures/place-media.json").readText()
        val gallery = CompletableDeferred<Unit>()
        var cancelled = false
        http.on(path) {
            if (it.preferAsync) return@on HttpResponse(202, first)
            try {
                gallery.await()
            } finally {
                cancelled = !gallery.isCompleted
            }
            ok("{}")
        }
        tapWhileBusy(expectedRequests = 2)
        assertNull(vm.ui.value.placeExtras.media)
        idle()
        val resolved = checkNotNull(vm.ui.value.place)
        assertNotNull(resolved.osmId)
        assertEquals("A. Author", vm.ui.value.placeExtras.media?.photos?.single()?.author)
        vm.showPlace(resolved)
        vm.onMapLongPress(LngLat(6.96, 50.94))
        idle()
        worker.scheduler.runCurrent()
        idle()
        assertTrue(cancelled)
        assertTrue(vm.ui.value.place!!.isPin)
        assertNull(vm.ui.value.placeExtras.media)
        assertEquals(2, http.to(path).size)
    }

    @Test
    fun `a search match requests the description while the UI still shows the provisional card`() {
        http.on("/api/places/v1/media") { ok("""{"summary":"Tram stop"}""") }
        tapWhileBusy()
        idle()
        assertNotNull(vm.ui.value.place?.osmId)
        assertEquals("Tram stop", vm.ui.value.placeExtras.media?.summary)
    }

    @Test
    fun `back before the UI accepts the match cancels its pending request and queued update`() {
        var cancelled = false
        val reply = CompletableDeferred<Unit>()
        http.on("/api/places/v1/media") {
            try {
                reply.await()
            } finally {
                cancelled = !reply.isCompleted
            }
            ok("{}")
        }
        tapWhileBusy()
        vm.back()
        idle()
        runBlocking(Dispatchers.Default) { worker.scheduler.runCurrent() }
        idle()
        assertTrue(cancelled)
        assertNull(vm.ui.value.place)
        assertNull(vm.ui.value.placeExtras.media)
    }
}
