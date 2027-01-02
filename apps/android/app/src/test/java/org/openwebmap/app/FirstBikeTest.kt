package org.openwebmap.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.openwebmap.app.car.FakeLocation
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.offline.requestPoints
import org.openwebmap.app.testing.at
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import org.openwebmap.app.testing.text
import org.openwebmap.app.testing.withTripTime
import org.openwebmap.app.ui.RouteLoad
import org.robolectric.RuntimeEnvironment
import org.robolectric.shadows.ShadowSystemClock
import java.time.Duration

class FirstBikeTest : ViewModelTestBase() {
    private val route = "/api/route/route"
    private val labels = "/api/route/trace_attributes"
    private val from = Place("start", "Köln", LngLat(6.9583, 50.9413))
    private val to = Place("test", "Düsseldorf", LngLat(6.7735, 51.2277))
    private val choices = fixture("route/koeln-walk-de.json")

    @Before
    fun routes() {
        http.on(route) { ok(choices) }
        http.on(labels) { ok("""{"edges":[{"names":["B 55"],"length":2.0}]}""") }
    }

    private fun rides() = http.to(route).filter { it.json["costing"].text == "bicycle" }

    private fun fixedStart(destination: Place = to) {
        vm.openDirections(from, destination)
        vm.loadRoutes()
        idle()
    }

    private fun drive() {
        container.settings.update { it.copy(mode = TravelMode.CAR) }
        http.requests.clear()
        fixedStart()
        assertEquals(TravelMode.CAR, vm.ui.value.route?.mode)
        assertNotNull(rides().single().json["alternates"])
        assertTrue(http.to(labels).none { it.json["costing"].text == "bicycle" })
    }

    private fun openBike() {
        http.requests.clear()
        vm.setMode(TravelMode.BIKE)
        idle()
        assertEquals(RouteLoad.READY, vm.ui.value.routeLoad)
        assertEquals(TravelMode.BIKE, vm.ui.value.route?.mode)
    }

    @Test
    fun `the first tap shows all choices before labels and preserves the selected one`() {
        container.settings.update { it.copy(routeOptions = it.routeOptions.copy(evRangeKm = 35)) }
        http.on(route) {
            if (it.json["costing"].text == "auto") ok(fixture("route/koeln-duesseldorf-alternatives.json")) else null
        }
        val chargers = CompletableDeferred<Unit>()
        var cancelled = false
        http.on("/api/places/v1/charging/along") {
            try {
                chargers.await()
            } finally {
                cancelled = !chargers.isCompleted
            }
            null
        }
        drive()
        val time = vm.ui.value.modeTimes["BIKE"]?.seconds
        assertTrue(vm.ui.value.ev?.needed == true)
        val held = CompletableDeferred<Unit>()
        http.on(labels) {
            held.await()
            ok("""{"edges":[{"names":["B 42"],"length":2.0}]}""")
        }
        openBike()
        assertTrue(rides().isEmpty())
        assertEquals(time, vm.ui.value.route?.timeS)
        assertEquals(3, vm.ui.value.routes.size)
        assertTrue(vm.ui.value.routes.all { it.elevation != null && it.maneuvers.last().isArrival })
        assertTrue(cancelled)
        assertNull(vm.ui.value.ev)
        assertEquals(3, http.to(labels).size)
        assertEquals(1, http.to("/api/places/v1/warnings").size)
        vm.selectRoute(1)
        val shape = vm.ui.value.route?.shape
        held.complete(Unit)
        idle()
        assertEquals(1, vm.ui.value.selectedRoute)
        assertTrue(shape === vm.ui.value.route?.shape)
        assertEquals(listOf("B42"), vm.ui.value.route?.via)
        val opened = vm.ui.value.routes
        openBike() // a second tap on the active tab is a retry
        assertEquals(1, rides().size)
        assertEquals(opened, vm.ui.value.routes)
    }

    @Test
    fun `late road names of the kept ride stay out of the ride that replaced it`() {
        drive()
        val held = CompletableDeferred<Unit>()
        var answered = 0
        http.on(labels) {
            // A reply that is already being read arrives even though its search was cancelled.
            withContext(NonCancellable) { held.await() }
            answered++
            ok("""{"edges":[{"names":["B 42"],"length":2.0}]}""")
        }
        openBike()
        assertTrue(rides().isEmpty())
        val asked = http.to(labels).size
        assertEquals(3, asked)
        http.on(labels) { ok("""{"edges":[{"names":["B 8"],"length":2.0}]}""") }
        openBike()
        assertEquals(1, rides().size)
        val shown = vm.ui.value.routes
        assertEquals(listOf("B8"), shown.first().via)
        held.complete(Unit)
        idle()
        assertEquals(asked, answered)
        assertEquals(shown, vm.ui.value.routes)
    }

    @Test
    fun `opening Bike does not restart the thirty seconds of the original request`() {
        drive()
        ShadowSystemClock.simulateDeepSleep(Duration.ofSeconds(20))
        openBike()
        assertTrue(rides().isEmpty())
        vm.setMode(TravelMode.WALK)
        idle()
        ShadowSystemClock.simulateDeepSleep(Duration.ofSeconds(10))
        openBike()
        assertEquals(1, rides().size)
        drive()
        ShadowSystemClock.simulateDeepSleep(Duration.ofSeconds(30))
        openBike()
        assertEquals(1, rides().size)
    }

    @Test
    fun `a pending estimate never holds up a tap or replaces the actual trip`() {
        val held = CompletableDeferred<Unit>()
        var first = true
        http.on(route) {
            if (it.json["costing"].text != "bicycle" || !first) return@on null
            first = false
            held.await()
            ok(withTripTime(choices, 7.0))
        }
        drive()
        assertFalse("BIKE" in vm.ui.value.modeTimes)
        openBike()
        assertEquals(1, rides().size)
        val actual = vm.ui.value.route?.timeS
        held.complete(Unit)
        idle()
        assertEquals(actual, vm.ui.value.modeTimes["BIKE"]?.seconds)
        vm.setMode(TravelMode.WALK)
        idle()
        openBike()
        assertEquals(actual, vm.ui.value.route?.timeS)
    }

    @Test
    fun `a timeout or a refresh gets a new foreground search`() {
        var timeout = true
        http.on(route) {
            if (timeout && it.json["costing"].text == "bicycle") throw ApiException("timeout")
            null
        }
        drive()
        assertNull(vm.ui.value.modeTimes["BIKE"])
        timeout = false
        openBike()
        assertEquals(1, rides().size)
        drive()
        vm.loadRoutes(keepShown = true)
        idle()
        openBike()
        assertEquals(1, rides().size)
    }

    @Test
    fun `from my location the estimate stays small and Bike uses even a slightly newer position`() {
        vm.directionsTo(to)
        idle()
        assertEquals("none", rides().single().json["directions_type"].text)
        val now = LngLat(6.95832, 50.9413)
        (container.location as FakeLocation).emit(Fix(now, speedMps = 0.0, accuracyM = 5.0))
        openBike()
        assertEquals(now, requestPoints(checkNotNull(rides().single().body)).first())
    }

    @Test
    fun `a new language, server or offline preference starts over`() {
        drive()
        RuntimeEnvironment.setQualifiers("+fr")
        openBike()
        assertEquals("fr-FR", rides().single().json.at("directions_options", "language").text)
        drive()
        container.settings.update { it.copy(serverUrl = "https://new.example") }
        idle()
        openBike()
        assertEquals(1, rides().size)
        drive()
        vm.setOfflineMode(true)
        idle()
        vm.setOfflineMode(false)
        idle()
        openBike()
        assertEquals(1, rides().size)
    }

    @Test
    fun `closing the planner cancels a late estimate even for the same trip next time`() {
        val held = CompletableDeferred<Unit>()
        var cancelled = false
        http.on(route) {
            if (it.json["costing"].text != "bicycle" || held.isCompleted) return@on null
            try {
                held.await()
            } finally {
                cancelled = !held.isCompleted
            }
            null
        }
        drive()
        vm.back()
        idle()
        assertTrue(cancelled)
        held.complete(Unit)
        drive()
        assertEquals(1, rides().size)
    }

    @Test
    fun `a short trip and comparisons from a walk or public transport only ask for the time`() {
        fun checkSmall(destination: Place = to) {
            fixedStart(destination)
            val sent = rides().single().json
            assertEquals("none", sent["directions_type"].text)
            assertNull(sent["alternates"])
            assertNull(sent["elevation_interval"])
            http.requests.clear()
        }
        checkSmall(Place("near", "Rheinpark", LngLat(6.9745, 50.948)))
        container.settings.update { it.copy(mode = TravelMode.WALK) }
        checkSmall()
        container.settings.update { it.copy(transit = true) }
        checkSmall()
    }
}
