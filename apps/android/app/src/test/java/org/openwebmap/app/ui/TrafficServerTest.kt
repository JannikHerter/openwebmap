package org.openwebmap.app.ui

import android.os.Looper
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.AppContainer
import org.openwebmap.app.OwmApp
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.live.LiveLink
import org.openwebmap.app.core.live.LivePosition
import org.openwebmap.app.core.live.encryptPosition
import org.openwebmap.app.core.live.newLiveKey
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TrafficSummary
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.trafficSummary
import org.openwebmap.app.testing.FakeHttp
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
class TrafficServerTest {
    private val app: OwmApp get() = ApplicationProvider.getApplicationContext()
    private val http = FakeHttp()
    private lateinit var vm: AppViewModel
    private val a = "https://a.example.org"
    private val b = "https://b.example.org"
    private val sources = "/api/traffic/v1/sources"
    private val events = "/api/traffic/v1/events"
    private val working = ok("""{"sources":[{"country":"DE","lastSuccessAt":"2026-12-01T10:00:00Z"}]}""")
    private val down = ok("""{"sources":[{"country":"DE","lastSuccessAt":"2026-12-01T10:00:00Z","lastError":"timeout"}]}""")

    @Before
    fun setUp() {
        app.containerOverride = AppContainer(app, http, onlineOverride = true, compute = Dispatchers.Main.immediate)
        vm = AppViewModel(app)
        assertTrue(vm.setServerUrl(a))
    }

    @After
    fun tearDown() {
        vm.viewModelScope.cancel()
        app.container.scope.cancel()
        app.containerOverride = null
    }

    private fun serveMapTraffic() {
        fun mapAnswer(file: String) =
            if (app.container.settings.serverUrl == a) ok(fixture("traffic/$file-utrecht.json")) else throw ApiException("offline")
        http.on(events) { mapAnswer("events-brief") }
        http.on("/api/traffic/v1/flow/shapes") { mapAnswer("flow-shapes") }
        http.on("/api/traffic/v1/flow/speeds") { mapAnswer("flow-speeds") }
    }

    private fun showUtrecht() = vm.onViewChanged(LngLat(5.1, 52.1), 11.0, BBox(4.92, 52.03, 5.27, 52.2))
    private fun showCologne() = vm.onViewChanged(LngLat(6.9583, 50.9413), 13.0, BBox(6.93, 50.92, 6.99, 50.96))

    private fun assertNoTraffic() {
        val requests = http.requests.filter { it.path.startsWith("/api/traffic/") }
        assertTrue(requests.toString(), requests.isEmpty())
    }

    @Test
    fun `offline mode stops map traffic and going online refreshes the current view`() {
        serveMapTraffic()
        val looper = shadowOf(Looper.getMainLooper())
        vm.setOfflineMode(true)
        showCologne()
        looper.idleFor(61, TimeUnit.SECONDS)
        showUtrecht()
        vm.setShowTraffic(false)
        vm.setShowTraffic(true)
        looper.idleFor(1, TimeUnit.SECONDS)
        assertNoTraffic()

        vm.setOfflineMode(false)
        looper.idle()
        assertEquals("4.5703,51.6797,5.2734,52.3828", http.to(events).single().param("bbox"))
        assertTrue(vm.events.value.isNotEmpty() && vm.flow.value.isNotEmpty())

        // The next minute's refresh is still waiting for the server when we go offline.
        var cancelled = false
        http.on(events) {
            try {
                awaitCancellation()
            } finally {
                cancelled = true
            }
        }
        looper.idleFor(1, TimeUnit.MINUTES)
        vm.setOfflineMode(true)
        looper.idle()
        assertTrue(cancelled)
        assertTrue(vm.events.value.isEmpty() && vm.flow.value.isEmpty())
    }

    @Test
    fun `traffic waits for both the end of a shared view and the end of offline mode`() {
        val looper = shadowOf(Looper.getMainLooper())
        vm.setOfflineMode(true)
        showUtrecht()
        vm.watchLive(null)
        showCologne()
        vm.setOfflineMode(false)
        looper.idleFor(1, TimeUnit.SECONDS)
        vm.setOfflineMode(true)
        vm.closeLive()
        looper.idleFor(1, TimeUnit.SECONDS)
        assertNoTraffic()

        vm.setOfflineMode(false)
        looper.idle()
        assertEquals("4.5703,51.6797,5.2734,52.3828", http.to(events).single().param("bbox"))
    }

    @Test
    fun `a hidden live viewer releases its wait and resumes without sending the shared view to traffic`() {
        val looper = shadowOf(Looper.getMainLooper())
        looper.idle()
        val (key, text) = newLiveKey()
        val link = LiveLink("AbCdEfGhIjKlMnOp", text)
        val path = "/api/places/v1/live/${link.id}"
        val blob = encryptPosition(key, LivePosition(50.9413, 6.9583, t = 1_795_000_000_000))
        var cancelled = 0
        http.on(path) {
            if (it.query.isEmpty()) return@on ok("""{"version":"updated01234","iv":"${blob.iv}","data":"${blob.data}"}""")
            try {
                awaitCancellation()
            } finally {
                cancelled++
            }
        }
        vm.watchLive(link)
        vm.onStarted()
        looper.idle()
        assertEquals(LiveViewStatus.LIVE, vm.ui.value.liveView?.status)
        showCologne()
        vm.onMapMovedByUser()
        vm.onStopped()
        looper.idleFor(1, TimeUnit.MINUTES)
        assertEquals(1, cancelled)
        assertEquals(2, http.to(path).size)

        vm.onStarted()
        looper.idle()
        assertEquals(listOf(null, "updated01234", null, "updated01234"), http.to(path).map { it.param("after") })
        assertEquals(false, vm.ui.value.liveView?.following)
        assertNoTraffic()
        vm.setServerUrl(b)
        looper.idle()
        assertEquals(2, cancelled)
        assertEquals(LiveViewStatus.OTHER_SERVER, vm.ui.value.liveView?.status)
        assertEquals(4, http.to(path).size)
    }

    @Test
    fun `a car route and the map use only the new server's traffic`() {
        http.on(sources) { if (app.container.settings.serverUrl == a) working else down }
        serveMapTraffic()
        runBlocking { vm.refreshTrafficSources() }
        showUtrecht()
        shadowOf(Looper.getMainLooper()).idleFor(1, TimeUnit.SECONDS)
        assertTrue(vm.events.value.isNotEmpty() && vm.flow.value.isNotEmpty())
        assertTrue(vm.setServerUrl("$a/"))
        assertEquals(setOf("de"), vm.ui.value.trafficCountries)

        vm.openEvent(vm.events.value.first().id)
        assertEquals(Panel.EVENT, vm.ui.value.panel)
        // A second activity saved the server in Settings.
        app.container.settings.update { it.copy(serverUrl = b) }
        shadowOf(Looper.getMainLooper()).idle()
        assertNull(vm.ui.value.event)
        assertFalse(Panel.EVENT in vm.ui.value.stack)
        assertNull(vm.ui.value.trafficSources)
        assertNull(vm.ui.value.trafficCountries)
        // (the recorded legs have no summary)
        val german = """"summary":{"admins":[{"country_code":"DE"}]},"maneuvers":"""
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json").replaceFirst(""""maneuvers":""", german)) }
        val trip = listOf(LngLat(6.96, 50.94), LngLat(6.94, 50.93))
        val route = runBlocking { app.container.router.routes(trip, TravelMode.CAR, RouteOptions()).first() }
        assertEquals(route.timeS, route.baselineTimeS)
        vm.loadTrafficCountries()
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(TrafficSummary.PartlyUnknown, trafficSummary(route, vm.ui.value.trafficCountries))
        assertTrue(vm.events.value.isEmpty() && vm.flow.value.isEmpty())
    }

    @Test
    fun `neither directions nor the traffic panel can put the old server's coverage back`() {
        val late = CompletableDeferred<Unit>()
        http.on(sources) {
            if (app.container.settings.serverUrl == b) return@on down
            // Deliver the old answer even if its caller cancelled the request.
            withContext(NonCancellable) { late.await() }
            working
        }
        vm.loadTrafficCountries()
        vm.viewModelScope.launch { vm.refreshTrafficSources() }
        val looper = shadowOf(Looper.getMainLooper())
        looper.idle()
        assertEquals(2, http.to(sources).size)

        assertTrue(vm.setServerUrl(b))
        vm.loadTrafficCountries()
        looper.idle()
        assertEquals(emptySet<String>(), vm.ui.value.trafficCountries)
        late.complete(Unit)
        looper.idle()
        assertEquals(emptySet<String>(), vm.ui.value.trafficCountries)
        assertNull(vm.ui.value.trafficSources)
        assertFalse(vm.ui.value.trafficSourcesFailed)
    }
}
