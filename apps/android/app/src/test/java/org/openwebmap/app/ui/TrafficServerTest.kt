package org.openwebmap.app.ui

import android.os.Looper
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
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

    @Test
    fun `a car route and the map use only the new server's traffic`() {
        http.on(sources) { if (app.container.settings.serverUrl == a) working else down }
        fun mapAnswer(file: String) =
            if (app.container.settings.serverUrl == a) ok(fixture("traffic/$file-utrecht.json")) else throw ApiException("offline")
        http.on("/api/traffic/v1/events") { mapAnswer("events-brief") }
        http.on("/api/traffic/v1/flow/shapes") { mapAnswer("flow-shapes") }
        http.on("/api/traffic/v1/flow/speeds") { mapAnswer("flow-speeds") }
        runBlocking { vm.refreshTrafficSources() }
        vm.onViewChanged(LngLat(5.1, 52.1), 11.0, BBox(4.92, 52.03, 5.27, 52.2))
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
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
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
