package org.openwebmap.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import org.openwebmap.app.ui.RouteLoad

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class QueuedRouteServerTest : ViewModelTestBase() {
    override val worker = StandardTestDispatcher()

    @Test
    fun `a switch before the worker starts drops queued directions and mode estimates`() {
        container.settings.update { it.copy(serverUrl = "https://first.example") }
        idle()
        vm.directionsTo(Place("test", "Rudolfplatz", LngLat(6.940605, 50.936596)))
        idle()
        assertEquals(RouteLoad.LOADING, vm.ui.value.routeLoad)
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        worker.scheduler.advanceUntilIdle()
        idle()
        assertTrue(http.to("/api/route/route").isEmpty())
        assertTrue(http.to("/api/transit/v6/plan").isEmpty())
        assertEquals(RouteLoad.ERROR, vm.ui.value.routeLoad)
        assertTrue(vm.ui.value.modeTimes.isEmpty())
    }
}

class RouteServerTest : ViewModelTestBase() {
    private val to = Place("test", "Rudolfplatz", LngLat(6.940605, 50.936596))
    private val route = "/api/route/route"
    private val labels = "/api/route/trace_attributes"

    @Test
    fun `a switch after the preview keeps its geometry but cancels the old road details`() {
        val held = CompletableDeferred<Unit>()
        var cancelled = false
        http.on(route) { ok(fixture("route/koeln-car.json")) }
        http.on(labels) {
            try {
                held.await()
            } finally {
                cancelled = !held.isCompleted
            }
            ok("""{"edges":[{"names":["Old road"],"length":1.0}]}""")
        }
        vm.directionsTo(to)
        idle()
        val preview = checkNotNull(vm.ui.value.route)
        assertNull(preview.baselineTimeS)
        assertTrue(http.to(labels).isNotEmpty())
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        idle()
        assertTrue(cancelled)
        held.complete(Unit)
        idle()
        assertSame(preview, vm.ui.value.route)
        assertTrue(vm.ui.value.modeTimes.isEmpty())
        assertEquals(RouteLoad.READY, vm.ui.value.routeLoad)
    }

    @Test
    fun `a switch before the preview never retries the old waypoints on the new server`() {
        val held = CompletableDeferred<Unit>()
        http.on(route) {
            withContext(NonCancellable) { held.await() }
            // This error would normally cause another request, without the time.
            HttpResponse(400, """{"error_code":442}""")
        }
        vm.directionsTo(to)
        idle()
        assertEquals(RouteLoad.LOADING, vm.ui.value.routeLoad)
        val requests = http.to(route).size
        assertTrue(requests > 0)
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        idle()
        assertEquals(RouteLoad.ERROR, vm.ui.value.routeLoad)
        held.complete(Unit)
        idle()
        assertEquals(RouteLoad.ERROR, vm.ui.value.routeLoad)
        assertNull(vm.ui.value.route)
        assertEquals(requests, http.to(route).size)
        assertTrue(http.to(labels).isEmpty())
    }
}
