package org.openwebmap.app.car

import android.app.NotificationManager
import android.content.Intent
import android.net.Uri
import androidx.car.app.CarContext
import androidx.car.app.model.MessageTemplate
import androidx.car.app.navigation.model.NavigationTemplate
import androidx.car.app.navigation.model.RoutingInfo
import androidx.car.app.notification.CarAppExtender
import androidx.car.app.testing.SessionController
import androidx.car.app.testing.navigation.TestNavigationManager
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.nav.KeptTrip
import org.openwebmap.app.core.nav.Simulation
import org.openwebmap.app.core.nav.TripWriter
import org.openwebmap.app.data.TripPrefs
import org.openwebmap.app.nav.NavigationService
import org.openwebmap.app.testing.routeFixture
import org.robolectric.Robolectric
import androidx.car.app.navigation.model.Maneuver as CarManeuver

/** The session as the host runs it: screens, intents, and what the host is told about the trip. */
class OwmCarSessionTest : CarTest() {
    private val session = OwmCarSession { renderer }
    private val nav get() = carContext.getCarService(TestNavigationManager::class.java)

    /**
     * Connects the session to the test host. SessionController gives it the test's car context;
     * the lifecycle is then driven as the library's own binder drives it, through the registry
     * the screen manager listens to (SessionController only moves the session's public one,
     * which leaves every pushed screen uncreated, and popping such a screen throws).
     */
    private fun connect(intent: Intent = Intent(CarContext.ACTION_NAVIGATE)): LifecycleRegistry {
        SessionController(session, carContext, intent)
        val lifecycle = carContext.lifecycleOwner.registry
        lifecycle.handleLifecycleEvent(Lifecycle.Event.ON_CREATE)
        screens.push(session.onCreateScreen(intent))
        lifecycle.handleLifecycleEvent(Lifecycle.Event.ON_START)
        lifecycle.handleLifecycleEvent(Lifecycle.Event.ON_RESUME)
        idle()
        renderer.ready()
        return lifecycle
    }

    private fun navigate(uri: String) = Intent(CarContext.ACTION_NAVIGATE, Uri.parse(uri))

    @Test
    fun `it opens on the map, with the position on it`() {
        connect()
        assertTrue(screens.top is MainScreen)
        assertEquals(1, screens.stackSize)
        assertEquals(COLOGNE, renderer.me?.at)
        assertEquals(Triple(false, container.settings.serverUrl, "en"), renderer.style)
        assertNotNull(nav.navigationManagerCallback)
        assertEquals(0, nav.navigationStartedCount)

        location.emit(Fix(LngLat(6.96, 50.94)))
        idle()
        assertEquals(LngLat(6.96, 50.94), renderer.me?.at)
    }

    @Test
    fun `the car receives the offline state for new styles even without a downloaded region`() {
        connect()
        assertNull(renderer.offlineMap)
        assertFalse(renderer.offline)
        container.settings.update { it.copy(offline = true) }
        idle()
        assertNull(renderer.offlineMap)
        assertTrue(renderer.offline)
        container.settings.update { it.copy(offline = false) }
        idle()
        assertNull(renderer.offlineMap)
        assertFalse(renderer.offline)
    }

    @Test
    fun `the position is only asked for while the car shows the app`() {
        val lifecycle = connect()
        lifecycle.currentState = Lifecycle.State.CREATED
        location.emit(Fix(LngLat(6.96, 50.94)))
        idle()
        assertEquals(COLOGNE, renderer.me?.at)
    }

    @Test
    fun `arriving ends navigation for the host, and the arrival stays on the screen`() {
        connect()
        val route = routes().first()
        startTrip(route)
        assertEquals(1, nav.navigationStartedCount)
        // by way of the route's middle: a position is looked for near the last one on the route
        driveTo(route.shape[route.shape.size / 2])
        driveTo(route.shape.last())
        val state = container.navigation.state.value!!
        assertTrue(state.arrived)
        // the host may hand navigation to another app now
        assertEquals(1, nav.navigationEndedCount)
        assertTrue(screens.top is NavigationScreen)
        // closing the arrival does not report an end a second time
        container.navigation.stop()
        idle()
        assertEquals(1, nav.navigationEndedCount)
        assertTrue(screens.top is MainScreen)
    }

    @Test
    fun `a trip started on the phone shows in the car and is reported to the host`() {
        connect()
        startTrip()
        assertTrue(screens.top is NavigationScreen)
        assertEquals(2, screens.stackSize)
        assertEquals(1, nav.navigationStartedCount)
        assertEquals(1, renderer.routes.size)
        // the step is known with the first fix, and the host hears of it at once
        val first = nav.tripsSent.last()
        assertEquals(CarManeuver.TYPE_TURN_SLIGHT_LEFT, first.steps.first().maneuver?.type)
        assertEquals("Rudolfplatz", first.destinations.single().name.toString())

        // ended on the phone: back on the map, and the host knows
        container.navigation.stop()
        idle()
        assertTrue(screens.top is MainScreen)
        assertEquals(1, nav.navigationEndedCount)
        assertTrue(renderer.routes.isEmpty())
    }

    @Test
    fun `a simulated walk stays on the phone and the next drive takes over the car`() {
        connect()
        val walk = routeFixture("route/koeln-walk-de.json", mode = TravelMode.WALK)
        val stops = listOf(env.myLocation(walk.shape.first()), RUDOLFPLATZ)
        container.navigation.start(walk, stops, RouteOptions(), simulation = Simulation())
        idle(4_000)
        assertEquals("Links auf Fußweg abbiegen.", container.navigation.state.value!!.progress?.next?.instruction)
        assertNull((screens.top.onGetTemplate() as NavigationTemplate).navigationInfo)
        assertTrue(screens.top is MainScreen)
        assertTrue(renderer.routes.isEmpty())
        assertEquals(0, nav.navigationStartedCount)
        assertTrue(nav.tripsSent.isEmpty())

        val route = routes().first()
        startTrip(route)
        assertTrue((screens.top.onGetTemplate() as NavigationTemplate).navigationInfo is RoutingInfo)
        assertEquals(1, nav.navigationStartedCount)
        assertEquals(listOf(route), renderer.routes)
        container.navigation.stop()
    }

    private fun interruptedTrip(mode: TravelMode = TravelMode.CAR) {
        val route = routes().first()
        TripWriter(TripPrefs(app)) { container.clock() }
            .keep(KeptTrip(mode, RouteOptions(), listOf(env.myLocation(route.shape.first()), RUDOLFPLATZ), 0, route = route))
    }

    private fun answers() = (screens.top.onGetTemplate() as MessageTemplate).actions

    @Test
    fun `a trip that never ended is asked about in the car and goes on there`() {
        interruptedTrip()
        connect()
        assertTrue(screens.top is ContinueTripScreen)
        assertEquals("Continue to Rudolfplatz", (screens.top.onGetTemplate() as MessageTemplate).message.toString())
        assertNull(container.navigation.state.value)
        answers().first().click()
        idle(5_000)
        assertEquals("Rudolfplatz", container.navigation.state.value!!.destination!!.name)
        assertTrue(screens.top is NavigationScreen)
        assertEquals(2, screens.stackSize)
        container.navigation.stop()
        idle()
        assertNull(TripPrefs(app).trip())
        assertTrue(screens.top is MainScreen)
    }

    @Test
    fun `no in the car ends it, and an answer on the phone closes the question`() {
        interruptedTrip()
        connect()
        answers().last().click()
        idle()
        assertTrue(screens.top is MainScreen)
        assertNull(TripPrefs(app).trip())

        interruptedTrip()
        container.tripKeeper.look()
        idle()
        assertTrue(screens.top is ContinueTripScreen)
        container.tripKeeper.end()
        idle()
        assertTrue(screens.top is MainScreen)
    }

    @Test
    fun `the car leaves the question about a walk to the phone`() {
        interruptedTrip(TravelMode.WALK)
        connect()
        assertTrue(screens.top is MainScreen)
        assertNotNull(TripPrefs(app).trip())
    }

    @Test
    fun `a destination handed to the car comes before the trip that never ended`() {
        interruptedTrip()
        connect(navigate("geo:0,0?q=50.9366,6.9406"))
        assertTrue(screens.top is RoutePreviewScreen)
        assertEquals(2, screens.stackSize)
        assertNotNull(TripPrefs(app).trip())
    }

    @Test
    fun `switching to a bike ends car guidance even with a trip update pending`() {
        connect()
        val route = routes().first()
        startTrip(route)
        driveTo(route.shape[1])
        val sent = nav.tripsSent.size
        val bike = routeFixture("route/koeln-bike.json", mode = TravelMode.BIKE)
        startTrip(bike)
        idle(1_500)
        assertTrue(screens.top is MainScreen)
        assertTrue(renderer.routes.isEmpty())
        assertEquals(1, nav.navigationEndedCount)
        assertEquals(sent, nav.tripsSent.size)
        assertSame(bike, container.navigation.state.value!!.route)
        container.navigation.stop()
    }

    @Test
    fun `connecting and car commands leave a GPS walk running on the phone`() {
        val walk = routeFixture("route/koeln-walk-de.json", mode = TravelMode.WALK)
        startTrip(walk)
        connect()
        session.onNewIntent(Intent(Intent.ACTION_VIEW))
        nav.onAutoDriveEnabled()
        nav.navigationManagerCallback!!.onStopNavigation()
        idle()
        assertTrue(screens.top is MainScreen)
        assertEquals(0, nav.navigationStartedCount)
        val trip = container.navigation.state.value!!
        assertSame(walk, trip.route)
        assertFalse(trip.simulated)
        container.navigation.stop()
    }

    @Test
    fun `only driving turns are sent to the car from the phone notification`() {
        connect()
        val route = routes().first()
        val service = Robolectric.buildService(NavigationService::class.java).create().startCommand(0, 1)
        val manager = app.getSystemService(NotificationManager::class.java)
        for (mode in listOf(TravelMode.CAR, TravelMode.WALK, TravelMode.BIKE, TravelMode.CAR)) {
            startTrip(route.copy(mode = mode, costing = mode.costing))
            val notification = manager.activeNotifications.single().notification
            assertEquals(mode == TravelMode.CAR, CarAppExtender.isExtended(notification))
            assertEquals("End", notification.actions.single().title.toString())
        }
        container.navigation.stop()
        service.destroy()
    }

    @Test
    fun `the host gets the trip about once a second`() {
        connect()
        startTrip()
        val route = container.navigation.state.value!!.route
        val before = nav.tripsSent.size
        // five fixes within one second
        for (i in 1..5) {
            driveTo(route.shape[i])
            idle(100)
        }
        assertTrue(nav.tripsSent.size - before <= 1)
        idle(1_000)
        val latest = nav.tripsSent.last()
        assertEquals(
            carDistance(container.navigation.state.value!!.progress!!.remainingM),
            latest.destinationTravelEstimates.single().remainingDistance,
        )
        container.navigation.stop()
    }

    @Test
    fun `connecting during a trip opens on the navigation screen`() {
        startTrip()
        connect()
        assertTrue(screens.top is NavigationScreen)
        assertEquals(2, screens.stackSize)
        assertEquals(1, nav.navigationStartedCount)
        assertFalse(nav.tripsSent.isEmpty())
        container.navigation.stop()
    }

    @Test
    fun `the host ending navigation ends the trip`() {
        connect()
        startTrip()
        nav.onStopNavigation()
        idle()
        assertNull(container.navigation.state.value)
        assertTrue(screens.top is MainScreen)
    }

    @Test
    fun `the car going away leaves the trip running on the phone`() {
        val lifecycle = connect()
        startTrip()
        lifecycle.currentState = Lifecycle.State.DESTROYED
        idle()
        assertNotNull(container.navigation.state.value)
        assertEquals(1, nav.navigationEndedCount)
        assertNull(nav.navigationManagerCallback)
        assertTrue(renderer.destroyed)
        // the trip moving on must not reach for the car that is gone
        driveTo(container.navigation.state.value!!.route.shape[5])
        idle(2_000)
        container.navigation.stop()
    }

    @Test
    fun `auto drive turns the trip under way into a simulated one, and later trips too`() {
        connect()
        startTrip()
        val route = container.navigation.state.value!!.route
        nav.onAutoDriveEnabled()
        idle()
        val trip = container.navigation.state.value!!
        assertTrue(trip.simulated)
        assertSame(route, trip.route)
        assertTrue(screens.top is NavigationScreen)
        // the simulation drives by itself
        idle(3_000)
        assertNotNull(container.navigation.state.value!!.progress)
        container.navigation.stop()
        idle()

        session.onNewIntent(navigate("geo:50.936596,6.940605"))
        idle(500)
        (screens.top as RoutePreviewScreen).onGetTemplate()
            .let { it as androidx.car.app.navigation.model.RoutePreviewNavigationTemplate }.navigateAction!!.click()
        idle()
        assertTrue(container.navigation.state.value!!.simulated)
        container.navigation.stop()
    }

    @Test
    fun `a geo link opens the routes to that spot`() {
        connect(navigate("geo:0,0?q=50.936596,6.940605(Rudolfplatz)"))
        assertTrue(screens.top is RoutePreviewScreen)
        assertEquals(2, screens.stackSize)
        idle(500)
        assertEquals(2, renderer.routes.size)
        val marker = renderer.markers.single().first
        assertEquals("Rudolfplatz", marker.name)
        assertEquals(LngLat(6.940605, 50.936596), marker.lngLat)
    }

    @Test
    fun `navigate to words takes the best match, also while the app is open`() {
        connect()
        screens.push(DestinationsScreen(env))
        session.onNewIntent(navigate("google.navigation:q=Rudolfplatz+K%C3%B6ln&mode=d"))
        idle(2_500)
        assertTrue(screens.top is RoutePreviewScreen)
        // the list that was open is gone: the map is one step back
        assertEquals(2, screens.stackSize)
        assertEquals("Rudolfplatz", renderer.markers.single().first.name)
    }

    @Test
    fun `a new destination during a trip is offered on top of it and replaces it on Start`() {
        connect()
        startTrip()
        session.onNewIntent(navigate("geo:50.936596,6.940605"))
        idle(500)
        assertTrue(screens.top is RoutePreviewScreen)
        assertEquals(3, screens.stackSize)
        // the trip goes on meanwhile and doesn't take the offer off the screen
        driveTo(container.navigation.state.value!!.route.shape[3])
        assertTrue(screens.top is RoutePreviewScreen)

        val old = container.navigation.state.value!!.route
        (screens.top as RoutePreviewScreen).onGetTemplate()
            .let { it as androidx.car.app.navigation.model.RoutePreviewNavigationTemplate }.navigateAction!!.click()
        idle()
        assertTrue(screens.top is NavigationScreen)
        assertEquals(2, screens.stackSize)
        assertTrue(container.navigation.state.value!!.route !== old)
        container.navigation.stop()
    }

    @Test
    fun `intents that are no destination change nothing`() {
        connect()
        session.onNewIntent(Intent(CarContext.ACTION_NAVIGATE))
        session.onNewIntent(navigate("https://example.org/"))
        session.onNewIntent(Intent(Intent.ACTION_VIEW, Uri.parse("geo:50.9,6.9")))
        idle()
        assertEquals(1, screens.stackSize)
    }

    @Test
    fun `the car's map shows the traffic of its view, as the phone's does, unless switched off or offline`() {
        http.liveTraffic = true
        connect()
        val utrecht = org.openwebmap.app.core.geo.BBox(4.9219, 52.0313, 5.2734, 52.2070)
        renderer.viewChanged(utrecht, 11.0)
        idle(1_000)
        assertEquals(7, renderer.flow.size)
        assertTrue(renderer.events.isNotEmpty())
        // every minute the speeds of the view again
        val asked = http.requests.count { it.startsWith("GET /api/traffic/v1/flow/speeds") }
        idle(60_000)
        assertTrue(http.requests.count { it.startsWith("GET /api/traffic/v1/flow/speeds") } > asked)

        container.settings.update { it.copy(showTraffic = false) }
        idle()
        assertEquals(emptyList<Any>(), renderer.flow)
        assertEquals(emptyList<Any>(), renderer.events)
        container.settings.update { it.copy(showTraffic = true) }
        idle(1_000)
        assertEquals(7, renderer.flow.size)
        // offline: what was known before is not of now
        container.settings.update { it.copy(offline = true) }
        idle()
        assertEquals(emptyList<Any>(), renderer.flow)
    }

    @Test
    fun `a car map in the background drops its pending view and refreshes on return`() {
        http.liveTraffic = true
        val lifecycle = connect()
        val box = org.openwebmap.app.core.geo.BBox(4.9219, 52.0313, 5.2734, 52.2070)
        renderer.viewChanged(box, 11.0)
        idle()
        lifecycle.currentState = Lifecycle.State.CREATED
        val before = http.requests.count { it.startsWith("GET /api/traffic/v1/") }
        container.settings.update { it.copy(serverUrl = "https://other.example.org") }
        renderer.viewChanged(box, 12.0)
        idle(1_000)
        assertEquals(before, http.requests.count { it.startsWith("GET /api/traffic/v1/") })
        lifecycle.currentState = Lifecycle.State.RESUMED
        idle(1_000)
        assertTrue(renderer.flow.isNotEmpty() && renderer.events.isNotEmpty())
    }

    @Test
    fun `a different server on the phone clears the car's traffic even if the new one fails`() {
        http.liveTraffic = true
        val lifecycle = connect()
        renderer.viewChanged(org.openwebmap.app.core.geo.BBox(4.9219, 52.0313, 5.2734, 52.2070), 11.0)
        idle(1_000)
        assertTrue(renderer.flow.isNotEmpty() && renderer.events.isNotEmpty())

        lifecycle.currentState = Lifecycle.State.CREATED
        http.offline = true
        container.settings.update { it.copy(serverUrl = "https://other.example.org") }
        lifecycle.currentState = Lifecycle.State.RESUMED
        idle(1_000)
        assertTrue(renderer.flow.isEmpty() && renderer.events.isEmpty())
    }

    @Test
    fun `night in the car makes the map dark`() {
        connect()
        assertEquals(false, renderer.style?.first)
        org.robolectric.RuntimeEnvironment.setQualifiers("+night")
        session.onCarConfigurationChanged(carContext.resources.configuration)
        assertEquals(true, renderer.style?.first)
    }

    @Test
    fun `the service hands out sessions and accepts hosts`() {
        val service = org.robolectric.Robolectric.setupService(OwmCarAppService::class.java)
        assertNotNull(service.createHostValidator())
        assertTrue(service.onCreateSession() is OwmCarSession)
    }
}
