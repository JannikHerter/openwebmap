package org.openwebmap.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.testing.ok
import java.io.File

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class PlaceMediaDispatchTest : ViewModelTestBase() {
    override val worker = StandardTestDispatcher()

    private fun tapWhileBusy() {
        val answer = File("src/androidTest/assets/fixtures/search-tramstop.json").readText()
        http.on("/api/search/api") { ok(answer) }
        vm.onPoiTapped("Tram Rudolfplatz", LngLat(6.9399482, 50.9361799))
        idle()
        // Simulate the first sheet layout keeping the main looper busy. Run just
        // the worker's queued tasks on a separate thread, without a timing limit.
        runBlocking(Dispatchers.Default) { worker.scheduler.runCurrent() }
        assertTrue(checkNotNull(vm.ui.value.place).id.startsWith("poi:"))
        assertEquals(1, http.to("/api/places/v1/media").size)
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
