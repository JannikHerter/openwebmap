package org.openwebmap.app

import android.os.Looper
import androidx.lifecycle.viewModelScope
import java.time.Duration
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.api.TripUse
import org.openwebmap.app.core.api.battery
import org.openwebmap.app.core.api.chargePlan
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.OwnVehicle
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.fixtureJson
import org.openwebmap.app.testing.ok
import org.openwebmap.app.testing.withTripTime
import org.openwebmap.app.ui.Load
import org.openwebmap.app.ui.RouteLoad
import org.openwebmap.app.ui.visits
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowChoreographer

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class QueuedRouteServerTest : ViewModelTestBase() {
    override val worker = StandardTestDispatcher()
    private val to = Place("test", "Rudolfplatz", LngLat(6.940605, 50.936596))
    private val transit = "/api/transit/v6/plan"

    private fun finishPreview(load: RouteLoad = RouteLoad.READY) {
        // The worker publishes the preview on Main before asking for the optional details.
        repeat(4) {
            worker.scheduler.advanceUntilIdle()
            idle()
        }
        assertEquals(load, vm.ui.value.routeLoad)
    }

    @Test
    fun `a switch drops queued weather traffic and along-route searches for a retained route`() {
        val warnings = "/api/places/v1/warnings"
        val events = "/api/traffic/v1/events/along"
        http.on("/api/route/route") { ok(fixture("route/koeln-car.json")) }
        http.on(warnings) { ok(fixture("places/warnings.json")) }
        vm.directionsTo(to)
        finishPreview()
        val preview = checkNotNull(vm.ui.value.route)
        assertTrue(vm.ui.value.routeWarnings?.warnings?.isNotEmpty() == true)
        assertTrue(http.to(events).isNotEmpty())
        http.requests.clear()
        vm.selectRoute(0)
        vm.searchAlong(Category.CAFE)
        idle()
        assertEquals(Load.LOADING, vm.ui.value.along?.load)
        assertTrue(http.to(warnings).isEmpty())
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        idle()
        finishPreview()
        assertSame(preview, vm.ui.value.route)
        assertNull(vm.ui.value.routeServer)
        assertNull(vm.ui.value.routeWarnings)
        assertNull(vm.ui.value.along)
        assertTrue(http.to(warnings).isEmpty())
        assertTrue(http.to(events).isEmpty())
        assertTrue(http.to("/api/search/reverse").isEmpty())
        // Showing the same preview again must not implicitly retry on the new gateway.
        vm.selectRoute(0)
        finishPreview()
        assertTrue(http.to(warnings).isEmpty())
        assertTrue(http.to(events).isEmpty())
        vm.loadRoutes()
        finishPreview()
        assertEquals("https://second.example", vm.ui.value.routeServer)
        assertTrue(vm.ui.value.routeWarnings?.warnings?.isNotEmpty() == true)
    }

    @Test
    fun `the new server never receives a transit trip waiting on the worker`() {
        container.settings.update { it.copy(transit = true) }
        idle()
        vm.directionsTo(to)
        idle()
        assertEquals(RouteLoad.LOADING, vm.ui.value.routeLoad)
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        worker.scheduler.advanceUntilIdle()
        idle()
        assertTrue(http.to(transit).isEmpty())
        assertEquals(RouteLoad.ERROR, vm.ui.value.routeLoad)
    }

    @Test
    fun `a server with too many trips to plan is busy, not broken`() {
        container.settings.update { it.copy(transit = true) }
        idle()
        http.on(transit) { HttpResponse(503, "") }
        vm.directionsTo(to)
        finishPreview(RouteLoad.BUSY)
        http.on(transit) { ok(fixture("transit/plan-koeln-duesseldorf.json")) }
        vm.loadRoutes()
        finishPreview()
    }

    @Test
    fun `switching during paging keeps the timetable but invalidates both old cursors`() {
        container.settings.update { it.copy(transit = true) }
        idle()
        http.on(transit) { ok(fixture("transit/plan-koeln-duesseldorf.json")) }
        vm.directionsTo(to)
        finishPreview()
        val original = checkNotNull(vm.ui.value.transit)
        assertTrue(original.itineraries.isNotEmpty())
        val sent = http.to(transit).size
        vm.moreTransit(earlier = false)
        idle()
        assertTrue(vm.ui.value.transitPaging)
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        idle()
        finishPreview()
        assertEquals(false, vm.ui.value.transitPaging)
        assertEquals(original.copy(earlierCursor = null, laterCursor = null), vm.ui.value.transit)
        vm.moreTransit(earlier = true)
        finishPreview()
        assertEquals(sent, http.to(transit).size)
    }

    @Test
    fun `a switch before the worker starts drops queued directions and mode estimates`() {
        container.settings.update { it.copy(serverUrl = "https://first.example") }
        idle()
        vm.directionsTo(to)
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
    private val stations = "/api/places/v1/charging/along"

    @Test
    fun `the first route is drawn before the app looks for others`() {
        ShadowChoreographer.setPaused(true)
        ShadowChoreographer.setFrameDelay(Duration.ofMillis(16))
        val recorded = fixtureJson("route/geisingen-reutlingen-alternatives.json")
        http.on(route) { ok((if ("exclude_locations" in it.json) recorded.getValue("holzelfingen") else recorded).toString()) }
        fun probes() = http.to(route).count { "exclude_locations" in it.json }
        vm.directionsTo(to)
        idle()
        assertEquals(1, vm.ui.value.routes.size)
        assertEquals(1, http.to(labels).size)
        assertEquals(0, probes())
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(60))
        assertEquals(3, probes())
        assertEquals(2, vm.ui.value.routes.size)
    }

    @Test
    fun `the app looks for others after a second without a frame`() {
        ShadowChoreographer.setPaused(true)
        ShadowChoreographer.setFrameDelay(Duration.ofMinutes(1))
        val recorded = fixtureJson("route/geisingen-reutlingen-alternatives.json")
        http.on(route) { ok((if ("exclude_locations" in it.json) recorded.getValue("holzelfingen") else recorded).toString()) }
        vm.directionsTo(to)
        idle()
        assertEquals(1, vm.ui.value.routes.size)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(1_000))
        assertEquals(2, vm.ui.value.routes.size)
    }

    @Test
    fun `a faster route found later is selected until the driver picks another`() {
        val recorded = fixtureJson("route/geisingen-reutlingen-alternatives.json")
        http.on(route) {
            ok(if ("exclude_locations" in it.json) recorded.getValue("holzelfingen").toString() else withTripTime(recorded.toString(), 3_600.0))
        }
        val primary = CompletableDeferred<Unit>()
        http.on(labels) {
            if (http.to(labels).size == 1) primary.await()
            ok("""{"edges":[{"names":["B 312"],"length":36}]}""")
        }
        vm.directionsTo(to)
        idle()
        val shown = vm.ui.value
        assertEquals(2, shown.routes.size)
        assertEquals(1, shown.selectedRoute)
        assertEquals(shown.routes[1].timeS, shown.modeTimes["CAR"]?.seconds)
        vm.selectRoute(0)
        primary.complete(Unit)
        idle()
        assertEquals(listOf("B312"), vm.ui.value.routes.first().via)
        assertEquals(0, vm.ui.value.selectedRoute)
    }

    @Test
    fun `choosing an alternative while the primary roads load keeps that trip and its charging plan`() {
        container.settings.update { it.copy(routeOptions = it.routeOptions.copy(evRangeKm = 200)) }
        idle()
        val recorded = fixtureJson("route/geisingen-reutlingen-alternatives.json")
        http.on(route) {
            val answer = if ("exclude_locations" in it.json) recorded.getValue("holzelfingen") else recorded
            ok(answer.toString())
        }
        val primary = CompletableDeferred<Unit>()
        var named = 0
        http.on(labels) {
            if ("mean_elevation" in it.json.toString()) ok("""{"edges":[]}""")
            else if (++named == 1) {
                primary.await()
                ok("""{"edges":[{"names":["B 312"],"length":36}]}""")
            } else ok("""{"edges":[{"names":["B 312"],"length":35},{"names":["L 387"],"length":3}]}""")
        }
        vm.directionsTo(to)
        idle()
        assertEquals(2, vm.ui.value.routes.size)
        vm.selectRoute(1)
        val chosen = checkNotNull(vm.ui.value.route)
        assertEquals(listOf("B312"), chosen.via)
        assertNull(vm.ui.value.routes.first().baselineTimeS)
        primary.complete(Unit)
        idle()
        val shown = vm.ui.value
        assertEquals(listOf("B312"), shown.routes.first().via)
        assertEquals(shown.routes.first().timeS, shown.routes.first().baselineTimeS)
        assertEquals(1, shown.selectedRoute)
        assertEquals(listOf("L387", "B312"), shown.route?.via)
        assertSame(chosen.shape, shown.route?.shape)
        assertSame(shown.route, shown.ev?.route)
    }

    @Test
    fun `comparing the same choices traces each once until a refresh`() {
        http.on(labels) {
            if ("edge.surface" in it.body.orEmpty()) ok("""{"edges":[{"length":1,"surface":"paved"}]}""") else null
        }
        fun requests() = http.to(labels).count { "edge.surface" in it.body.orEmpty() }
        fun chart(index: Int) = runBlocking {
            vm.selectRoute(index)
            val chosen = checkNotNull(vm.ui.value.route)
            checkNotNull(vm.roadBreakdown(chosen, container.settings.serverUrl))
        }
        vm.openDirections(to = to)
        for ((mode, file) in listOf(TravelMode.CAR to "koeln-duesseldorf-alternatives", TravelMode.WALK to "koeln-walk-de")) {
            http.on(route) { ok(fixture("route/$file.json")) }
            vm.setMode(mode)
            idle()
            val before = requests()
            val first = chart(0)
            val second = chart(1)
            assertSame(first, chart(0))
            assertSame(second, chart(1))
            assertEquals(before + 2, requests())
            vm.loadRoutes()
            idle()
            chart(0)
            assertEquals(before + 3, requests())
        }
    }

    @Test
    fun `a shared trace stops with its last reader and a missing answer can be retried`() {
        http.on(route) { ok(fixture("route/koeln-car.json")) }
        vm.directionsTo(to)
        idle()
        val chosen = checkNotNull(vm.ui.value.route)
        val server = container.settings.serverUrl
        var requests = 0
        var cancelled = false
        http.on(labels) {
            if ("edge.surface" !in it.body.orEmpty()) return@on null
            when (++requests) {
                1 -> try {
                    awaitCancellation()
                } finally {
                    cancelled = true
                }
                2 -> HttpResponse(500, "")
                else -> ok("""{"edges":[{"length":7.736}]}""")
            }
        }
        val chart = vm.viewModelScope.launch { vm.roadBreakdown(chosen, server) }
        val plan = vm.viewModelScope.launch { vm.roadBreakdown(chosen, server) }
        idle()
        chart.cancel()
        idle()
        assertEquals(1, requests)
        assertTrue(!cancelled)
        plan.cancel()
        idle()
        assertTrue(cancelled)
        runBlocking {
            assertNull(vm.roadBreakdown(chosen, server))
            checkNotNull(vm.roadBreakdown(chosen, server))
        }
        assertEquals(3, requests)
    }

    @Test
    fun `an electric car's plan has the hills and the cold on the way, and asks for them once`() {
        container.settings.update { it.copy(routeOptions = it.routeOptions.copy(evRangeKm = 200)) }
        val forecast = "/api/places/v1/forecast"
        http.on(route) { ok(fixture("route/koeln-car.json")) }
        http.on(forecast) { ok("""{"source":"metno","hours":[{"time":"${java.time.Instant.now()}","tempC":-5}]}""") }
        http.on(labels) {
            if ("mean_elevation" !in it.json.toString()) null
            else ok("""{"edges":[{"length":3,"mean_elevation":50},{"length":3,"mean_elevation":250}]}""")
        }
        vm.directionsTo(to)
        idle()
        val plan = checkNotNull(vm.ui.value.ev)
        assertTrue(plan.ready && !plan.needed)
        assertEquals(listOf(50.0, 250.0), plan.trip.heights.map { it.heightM })
        assertEquals(listOf(-5.0 to "metno"), plan.trip.warmth.map { it.tempC to it.source })
        assertTrue(plan.trip.use.low.last() > TripUse(plan.route).use.high.last())
        // the chart of its road types takes the same answer, and another charge changes nothing on the way
        runBlocking { assertEquals(plan.trip.heights, vm.roadBreakdown(plan.route, container.settings.serverUrl)?.heights) }
        vm.setOptions { copy(evStartPct = 10) }
        idle()
        assertTrue(vm.ui.value.ev?.trip === plan.trip)
        assertEquals(true, vm.ui.value.ev?.needed)
        assertEquals(1, http.to(labels).count { "mean_elevation" in it.json.toString() })
        assertEquals(1, http.to(forecast).size)
    }

    @Test
    fun `a switch clears weather already shown and ignores a late warning for the same route`() {
        val warnings = "/api/places/v1/warnings"
        http.on(route) { ok(fixture("route/koeln-car.json")) }
        http.on(warnings) { ok(fixture("places/warnings.json")) }
        vm.directionsTo(to)
        idle()
        assertTrue(vm.ui.value.routeWarnings?.warnings?.isNotEmpty() == true)
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        idle()
        assertNull(vm.ui.value.routeWarnings)
        val held = CompletableDeferred<Unit>()
        http.on(warnings) {
            withContext(NonCancellable) { held.await() }
            ok(fixture("places/warnings.json"))
        }
        vm.loadRoutes()
        idle()
        val preview = checkNotNull(vm.ui.value.route)
        assertEquals(2, http.to(warnings).size)
        container.settings.update { it.copy(serverUrl = "https://third.example") }
        idle()
        held.complete(Unit)
        idle()
        assertSame(preview, vm.ui.value.route)
        assertNull(vm.ui.value.routeWarnings)
    }

    private fun suggestCharger() {
        container.settings.update { it.copy(routeOptions = it.routeOptions.copy(evRangeKm = 10)) }
        http.on(route) { ok(fixture("route/koeln-car.json")) }
        http.on(stations) {
            val end = decodePolyline(checkNotNull(it.param("line")), 5).last()
            ok("""{"locations":[{"id":"old","lngLat":[${end.lon},${end.lat}],"connectors":[{"plug":"ccs","powerKw":150,"dc":true,"total":4}]}]}""")
        }
        vm.directionsTo(to)
        idle()
    }

    @Test
    fun `changing cars updates an accepted stop even without the station service`() {
        suggestCharger()
        val plan = checkNotNull(vm.ui.value.ev)
        val shown = chargePlan(checkNotNull(plan.stops), plan.trip.use, vm.prefs.value.routing.battery).minutes.single()
        val heights = CompletableDeferred<Unit>()
        http.on(labels) {
            if ("mean_elevation" in it.json.toString()) heights.await()
            null
        }
        http.on(route) { ok(fixture("route/koeln-car-stop.json")) }
        vm.addEvStops()
        idle()
        assertEquals(false, vm.ui.value.ev?.ready)
        assertEquals(shown, vm.ui.value.via.single().chargingMinutes)
        heights.complete(Unit)
        idle()
        val accepted = vm.ui.value.via.single()
        assertTrue(accepted.chargingMinutes > 0)

        // The route stays on screen after a server switch, without further requests.
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        idle()
        assertNull(vm.ui.value.routeServer)
        val preview = vm.ui.value.route
        val slower = OwnVehicle("own", fuel = null, rangeKm = 10, batteryKwh = 77.0, maxKw = 50.0)
        vm.chooseVehicle(slower)
        idle()
        val minutes = vm.ui.value.via.single().chargingMinutes
        assertTrue(minutes > accepted.chargingMinutes)
        assertEquals(minutes, vm.ui.value.visits(vm.prefs.value)[1]?.stayMin)
        vm.setOptions { copy(evRangeKm = 200) }
        idle()
        assertSame(preview, vm.ui.value.route)
        assertEquals(0, vm.ui.value.via.single().chargingMinutes)
        assertNull(vm.ui.value.visits(vm.prefs.value)[1])
    }

    @Test
    fun `a switch keeps the range warning and drops the old charging suggestions`() {
        suggestCharger()
        val preview = checkNotNull(vm.ui.value.route)
        assertEquals("old", vm.ui.value.ev?.stops?.single()?.location?.id)
        val requests = http.to(stations).size
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        idle()
        val plan = checkNotNull(vm.ui.value.ev)
        assertSame(preview, vm.ui.value.route)
        assertSame(preview, plan.route)
        assertTrue(plan.needed)
        assertEquals(Load.ERROR, plan.load)
        assertNull(plan.stops)
        assertEquals(requests, http.to(stations).size)
    }

    @Test
    fun `a late station response cannot replace the unavailable warning after a switch`() {
        container.settings.update { it.copy(routeOptions = it.routeOptions.copy(evRangeKm = 10)) }
        val held = CompletableDeferred<Unit>()
        http.on(route) { ok(fixture("route/koeln-car.json")) }
        http.on(stations) {
            withContext(NonCancellable) { held.await() }
            ok("""{"locations":[]}""")
        }
        vm.directionsTo(to)
        idle()
        assertTrue(http.to(stations).isNotEmpty())
        assertEquals(Load.LOADING, vm.ui.value.ev?.load)
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        idle()
        assertEquals(Load.ERROR, vm.ui.value.ev?.load)
        held.complete(Unit)
        idle()
        assertEquals(Load.ERROR, vm.ui.value.ev?.load)
    }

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
