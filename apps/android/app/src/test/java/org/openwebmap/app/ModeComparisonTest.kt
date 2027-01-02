package org.openwebmap.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.openwebmap.app.car.FakeLocation
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.testing.at
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import org.openwebmap.app.testing.text
import org.openwebmap.app.ui.RouteLoad
import org.robolectric.RuntimeEnvironment
import org.robolectric.shadows.ShadowSystemClock
import java.time.Duration

class ModeComparisonTest : ViewModelTestBase() {
    private val route = "/api/route/route"
    private val labels = "/api/route/trace_attributes"
    private val warnings = "/api/places/v1/warnings"
    private val to = Place("park", "Rheinpark", LngLat(6.9745, 50.948))

    @Before
    fun openWalk() {
        val answer = ok(fixture("route/koeln-walk-de.json"))
        http.on(route) { answer }
        http.on(labels) { ok("""{"edges":[{"names":["B 55"],"length":1.0}]}""") }
        container.settings.update { it.copy(mode = TravelMode.WALK) }
        vm.directionsTo(to)
        idle()
        assertEquals(3, vm.ui.value.routes.size)
    }

    private fun switch(mode: TravelMode) {
        http.requests.clear()
        vm.setMode(mode)
        idle()
        assertEquals(RouteLoad.READY, vm.ui.value.routeLoad)
        assertEquals(mode, vm.ui.value.route?.mode)
    }

    @Test
    fun `returning restores all labelled choices but asks for today's warnings and honours refresh`() {
        val walks = vm.ui.value.routes
        vm.selectRoute(1)
        switch(TravelMode.BIKE)
        assertEquals(3, http.to(labels).size)
        http.on(warnings) { ok(fixture("places/warnings.json")) }
        switch(TravelMode.WALK)
        assertSame(walks, vm.ui.value.routes)
        assertEquals(0, vm.ui.value.selectedRoute)
        assertTrue(http.to(route).isEmpty() && http.to(labels).isEmpty())
        assertTrue(vm.ui.value.routeWarnings?.warnings?.isNotEmpty() == true)

        vm.loadRoutes(keepShown = true, refreshLocation = true)
        idle()
        assertEquals(3, http.to(labels).size)
        switch(TravelMode.BIKE)
        assertEquals(3, http.to(labels).size)
    }

    @Test
    fun `switching does not renew a preview and the thirty seconds include deep sleep`() {
        switch(TravelMode.BIKE)
        ShadowSystemClock.simulateDeepSleep(Duration.ofSeconds(20))
        switch(TravelMode.WALK)
        assertTrue(http.to(route).isEmpty())
        ShadowSystemClock.simulateDeepSleep(Duration.ofSeconds(10))
        switch(TravelMode.BIKE)
        switch(TravelMode.WALK)
        assertEquals(3, http.to(labels).size)
    }

    @Test
    fun `a different fix or server and going offline end the comparison`() {
        switch(TravelMode.BIKE)
        (container.location as FakeLocation).emit(Fix(LngLat(6.958301, 50.9413)))
        switch(TravelMode.WALK)
        assertEquals(3, http.to(labels).size)
        switch(TravelMode.BIKE)
        vm.setOfflineMode(true)
        idle()
        vm.setOfflineMode(false)
        idle()
        switch(TravelMode.WALK)
        assertEquals(3, http.to(labels).size)
        switch(TravelMode.BIKE)
        container.settings.update { it.copy(serverUrl = "https://second.example") }
        idle()
        switch(TravelMode.WALK)
        assertEquals(3, http.to(labels).size)
        assertEquals("https://second.example", vm.ui.value.routeServer)
    }

    @Test
    fun `a language or speed change applies to a previously visited tab`() {
        switch(TravelMode.BIKE)
        RuntimeEnvironment.setQualifiers("+fr")
        switch(TravelMode.WALK)
        assertEquals("fr-FR", http.to(route).single().json.at("directions_options", "language").text)
        switch(TravelMode.BIKE)
        container.settings.update { it.copy(routeOptions = it.routeOptions.copy(speeds = mapOf(TravelMode.WALK to 6.0))) }
        switch(TravelMode.WALK)
        val walk = http.to(route).single { it.json["alternates"] != null }
        assertEquals("6.0", walk.json.at("costing_options", "pedestrian", "walking_speed").text)
    }

    @Test
    fun `late labels keep the chosen route and only the labelled choice is reused`() {
        val held = CompletableDeferred<Unit>()
        http.on(labels) {
            held.await()
            ok("""{"edges":[{"names":["B 55"],"length":1.0}]}""")
        }
        switch(TravelMode.BIKE)
        vm.selectRoute(1)
        val chosen = vm.ui.value.route!!
        assertTrue("B55" !in chosen.via)
        held.complete(Unit)
        idle()
        val rides = vm.ui.value.routes
        assertEquals(1, vm.ui.value.selectedRoute)
        assertSame(chosen.shape, vm.ui.value.route?.shape)
        assertTrue(rides.all { "B55" in it.via })
        switch(TravelMode.WALK)
        switch(TravelMode.BIKE)
        assertSame(rides, vm.ui.value.routes)
        assertTrue(http.to(route).isEmpty() && http.to(labels).isEmpty())
    }

    @Test
    fun `guidance started from the car meanwhile ends the comparison`() {
        switch(TravelMode.BIKE)
        val ride = vm.ui.value.route!!
        container.navigation.start(ride, listOf(Place("dom", "Dom", ride.shape.first()), to), RouteOptions())
        idle()
        container.navigation.stop()
        idle()
        switch(TravelMode.WALK)
        assertEquals(3, http.to(labels).size)
    }

    @Test
    fun `a lone route looks for alternatives again on return`() {
        http.on(route) { ok(fixture("route/koeln-bike.json")) }
        switch(TravelMode.BIKE)
        switch(TravelMode.WALK)
        assertTrue(http.to(route).isEmpty())
        switch(TravelMode.BIKE)
        assertTrue(http.to(route).isNotEmpty() && http.to(labels).isNotEmpty())
    }

    @Test
    fun `cancelling while labels load keeps neither the provisional routes nor late labels`() {
        val held = CompletableDeferred<Unit>()
        http.on(labels) {
            if (held.isCompleted) return@on null
            withContext(NonCancellable) { held.await() }
            ok("""{"edges":[{"names":["Old road"],"length":1.0}]}""")
        }
        switch(TravelMode.BIKE)
        assertTrue(http.to(labels).isNotEmpty())
        switch(TravelMode.WALK)
        held.complete(Unit)
        idle()
        switch(TravelMode.BIKE)
        assertEquals(3, http.to(labels).size)
        assertEquals(listOf("B55"), vm.ui.value.route?.via)
    }
}
