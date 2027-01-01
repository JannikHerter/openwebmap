package org.openwebmap.app.car

import androidx.car.app.OnDoneCallback
import androidx.car.app.model.Alert
import androidx.car.app.model.AlertCallback
import androidx.car.app.navigation.model.MessageInfo
import androidx.car.app.navigation.model.NavigationTemplate
import androidx.car.app.navigation.model.RoutingInfo
import androidx.car.app.testing.TestAppManager
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.EventGeometry
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TrafficEventKind
import org.openwebmap.app.core.nav.EventAhead
import org.openwebmap.app.core.nav.GpsProblem
import org.openwebmap.app.core.nav.NavNotice
import org.openwebmap.app.core.nav.RouteStatus
import org.openwebmap.app.core.nav.VoiceMode
import org.openwebmap.app.data.Settings
import androidx.car.app.navigation.model.Maneuver as CarManeuver

class NavigationScreenTest : CarTest() {
    private fun NavigationScreen.template() = onGetTemplate() as NavigationTemplate
    private fun NavigationScreen.message() = template().navigationInfo as MessageInfo
    private fun NavigationScreen.routing() = template().navigationInfo as RoutingInfo
    private val state get() = container.navigation.state.value!!

    /** A trip under way, with the navigation screen on the car's display. */
    private fun navigating(): NavigationScreen {
        startTrip()
        return show(NavigationScreen(env))
    }

    @Test
    fun `a speed sign arriving on the phone does not send the same step to the car again`() {
        http.speedLimits = """{"edges":[{"length":1,"speed_limit":30}]}"""
        val screen = navigating()
        var updates = 0
        val job = container.scope.launch { env.drives.collect { updates++ } }
        idle()
        assertNull(state.speedLimit)
        assertEquals(1, updates)
        idle(30) // the gateway's answer on the test clock
        assertEquals(30, state.speedLimit?.kph)
        assertEquals(1, updates)
        driveTo(state.route.shape[36])
        assertTrue(updates > 1)
        assertEquals("Take the exit.", screen.routing().currentStep!!.cue.toString())
        job.cancel()
    }

    @Test
    fun `the maneuver coming up, how far it is, and the arrival`() {
        val screen = navigating()
        val template = screen.template()
        val info = screen.routing()
        assertEquals(CarManeuver.TYPE_TURN_SLIGHT_LEFT, info.currentStep!!.maneuver!!.type)
        assertEquals("Bear left onto Komödienstraße.", info.currentStep!!.cue.toString())
        assertEquals(carDistance(state.progress!!.distanceToNextM), info.currentDistance)
        // close to the turn: the one after it shows too
        assertEquals("Bear left onto Tunisstraße.", info.nextStep!!.cue.toString())
        val estimate = template.destinationTravelEstimate!!
        assertEquals(carDistance(state.progress!!.remainingM), estimate.remainingDistance)
        assertEquals(Math.round(state.progress!!.remainingS), estimate.remainingTimeSeconds)
        assertNull(estimate.tripText)
        assertNotNull(template.backgroundColor)
        // along the route, mute, End
        assertEquals(listOf("", "", "End"), template.actionStrip!!.titles)
        assertEquals(4, template.mapActionStrip!!.actions.size)
    }

    @Test
    fun `before the first position it says it is looking for it`() {
        location = FakeLocation(at = null)
        container = org.openwebmap.app.AppContainer(app, http, location)
        app.containerOverride = container
        env = CarEnv(carContext, container, env.map)
        container.navigation.start(routes().first(), listOf(env.myLocation(COLOGNE), RUDOLFPLATZ), org.openwebmap.app.core.model.RouteOptions())
        val screen = show(NavigationScreen(env))
        assertEquals("Finding your position…", screen.message().title.toString())
        assertNull(screen.template().destinationTravelEstimate)
        // no fix for a while
        idle(16_000)
        assertEquals(GpsProblem.WAITING, state.gps)
        assertEquals("Waiting for a GPS signal…", screen.message().title.toString())
        container.navigation.stop()
    }

    @Test
    fun `only the turn itself while the next one is far`() {
        val screen = navigating()
        // on Tunisstraße, with half a kilometre to the exit, and more than 600 m after it to the next
        driveTo(state.route.shape[36])
        val info = screen.routing()
        assertEquals("Take the exit.", info.currentStep!!.cue.toString())
        assertEquals(CarManeuver.TYPE_OFF_RAMP_SLIGHT_RIGHT, info.currentStep!!.maneuver!!.type)
        assertNotNull(info.nextStep)
        driveTo(state.route.shape[85])
        assertEquals("Turn right onto Pfeilstraße.", screen.routing().currentStep!!.cue.toString())
        assertNull(screen.routing().nextStep)
    }

    @Test
    fun `arriving says so, with the side of the road, and leaves only End`() {
        val screen = navigating()
        // by way of the route's middle: a position is looked for near the last one on the route
        driveTo(state.route.shape[state.route.shape.size / 2])
        driveTo(state.route.shape.last(), speedMps = 2.0)
        assertTrue(state.arrived)
        val message = screen.message()
        assertEquals("You have arrived", message.title.toString())
        assertEquals("Rudolfplatz · on the left", message.text.toString())
        assertNull(screen.template().destinationTravelEstimate)
        assertEquals(listOf("End"), screen.template().actionStrip!!.titles)
    }

    @Test
    fun `leaving the route recalculates, and says when that fails`() {
        val screen = navigating()
        http.offline = true
        val away = LngLat(COLOGNE.lon, COLOGNE.lat + 0.01)
        repeat(3) { driveTo(away) }
        assertEquals(RouteStatus.REROUTING, state.status)
        assertEquals("Recalculating…", screen.message().title.toString())
        idle(100)
        assertEquals(RouteStatus.FAILED, state.status)
        assertEquals("No new route yet: trying again…", screen.message().title.toString())
        // the connection is back: the next try brings a route and its first step
        http.offline = false
        idle(6_000)
        assertEquals(RouteStatus.READY, state.status)
        // (the recorded answer is the route from the start: on it, its first step shows)
        driveTo(state.route.shape.first())
        assertNotNull(screen.routing().currentStep)
    }

    @Test
    fun `location access taken away replaces the stale step`() {
        val screen = navigating()
        location.hasPermission = false
        idle(3_100)
        assertEquals(GpsProblem.DENIED, state.gps)
        assertEquals("Your position can't be found right now.", screen.message().title.toString())
        assertTrue(screen.message().text.toString().startsWith("Precise location access is off"))

        location.hasPermission = true
        location.isEnabled = false
        idle(3_100)
        assertEquals(GpsProblem.UNAVAILABLE, state.gps)
        assertTrue(screen.message().text.toString().startsWith("Location is switched off"))
    }

    @Test
    fun `no GPS signal for a while takes the stale step away and says so, on every host`() {
        val screen = navigating()
        idle(21_000)
        assertEquals(GpsProblem.WAITING, state.gps)
        // the last step is where the car was: a message instead, whatever the host can show,
        // with that step as words (a fork may follow the tunnel) and without a distance
        assertEquals("Waiting for a GPS signal…", screen.message().title.toString())
        assertEquals("At the last position, next: Bear left onto Komödienstraße.", screen.message().text.toString())
        apiLevel(2)
        assertEquals("Waiting for a GPS signal…", screen.message().title.toString())
        assertEquals("At the last position, next: Bear left onto Komödienstraße.", screen.message().text.toString())

        // the next position brings the step back
        driveTo(state.route.shape[3])
        assertNotNull(screen.routing().currentStep)
    }

    @Test
    fun `a traffic report ahead and a simulated drive are told beside the arrival`() {
        startTrip()
        val screen = NavigationScreen(env)
        val event = TrafficEvent(
            id = "e1", source = "autobahn", kind = TrafficEventKind.ROADWORKS, title = "A 3 Roadworks " + "x".repeat(300),
            delayMinutes = 4, geometry = EventGeometry.Point(COLOGNE),
        )
        val line = screen.tripLineFor(state.copy(ahead = EventAhead(event, 1_200.0)))!!
        assertTrue(line.startsWith("A 3 Roadworks x"))
        assertTrue(line.endsWith("… · Delay 4 min · 1.2 km"))
        assertEquals("Simulated drive", screen.tripLineFor(state.copy(simulated = true)))
        assertNull(screen.tripLineFor(state))
    }

    @Test
    fun `a good position beside the route says where to go, not a turn of a road the car is not on`() {
        val screen = navigating()
        // the square beside the road the route begins on (planned from there: no new route
        // is asked for from the same spot)
        driveTo(COLOGNE, speedMps = 0.0)
        assertEquals(RouteStatus.READY, state.status)
        assertEquals("Make your way to the route on the map.", screen.message().title.toString())
        // on the road, the first step
        driveTo(state.route.shape.first())
        assertNotNull(screen.routing().currentStep)
    }

    @Test
    fun `positions that will not come because Android refused the service are said to need the phone`() {
        val screen = navigating()
        // started from the car with the phone locked: no location service, so no positions
        container.navigation.onServiceRefused()
        idle(21_000)
        assertEquals(GpsProblem.WAITING, state.gps)
        // waiting would not help, and the toast that said so is long gone
        assertEquals("Waiting for a GPS signal…", screen.message().title.toString())
        assertEquals(carContext.getString(org.openwebmap.app.R.string.navServiceRefused), screen.message().text.toString())
    }

    @Test
    fun `without a position that is said, not that a new route is on its way`() {
        val screen = navigating()
        // off the route, and no new one to be had
        http.offline = true
        val away = LngLat(COLOGNE.lon, COLOGNE.lat + 0.01)
        repeat(3) { driveTo(away) }
        idle(100)
        assertEquals(RouteStatus.FAILED, state.status)
        assertEquals("No new route yet: trying again…", screen.message().title.toString())
        // … and then no position either: the retries wait for one, and so does the driver.
        // No turn of the route that was left is told.
        idle(21_000)
        assertEquals(GpsProblem.WAITING, state.gps)
        assertEquals("Waiting for a GPS signal…", screen.message().title.toString())
        assertNull(screen.message().text)
    }

    @Test
    fun `a route over a road closed at this hour keeps a warning on the screen, on every host`() {
        startTrip(routes().first().copy(timeRestricted = true))
        val screen = show(NavigationScreen(env))
        // also on the oldest hosts, which show no line beside the arrival
        apiLevel(2)
        val strip = screen.template().actionStrip!!
        // the warning, along the route, mute, End: the first has only an icon and explains itself when tapped
        assertEquals(listOf("", "", "", "End"), strip.titles)
        strip.actions[0].click()
        val toasts = carContext.getCarService(TestAppManager::class.java).toastsShown
        assertTrue(toasts.last().toString().startsWith("Part of this route is closed to cars"))
        // not on a route without such a road
        container.navigation.stop()
        assertEquals(listOf("", "", "End"), navigating().template().actionStrip!!.titles)
    }

    @Test
    fun `notices of the trip make valid alerts`() {
        assertEquals("Faster route found: 6 min quicker", noticeAlert(carContext, NavNotice.Faster(350.0)).title.toString())
        assertEquals("Road closed ahead: new route", noticeAlert(carContext, NavNotice.ClosedAhead).title.toString())
        // with the way back to the old route, one tap away
        var back = 0
        val choice = noticeAlert(carContext, NavNotice.Faster(350.0)) { back++ }.actions.single()
        assertEquals("Back to the old route", choice.title.toString())
        choice.click()
        assertEquals(1, back)
    }

    @Test
    fun `the car asks about a stop until the driver answers`() {
        val answers = mutableListOf<Boolean>()
        val stop = Place(id = "N8", name = "Bäckerei", lngLat = LngLat(6.95, 50.94))
        var refused = 0
        val alert = questionAlert(carContext, 2, stop, { refused++ }) { answers += it }
        assertEquals("Were you at Bäckerei?", alert.title.toString())
        assertEquals(Alert.DURATION_SHOW_INDEFINITELY.toLong(), alert.durationMillis)
        assertEquals(listOf("Yes", "No"), alert.actions.map { it.title.toString() })
        alert.actions.forEach { it.click() }
        idle()
        assertEquals(listOf(true, false), answers)

        // closed by the driver, or there was no map to show it over
        for (reason in listOf(AlertCallback.REASON_USER_ACTION, AlertCallback.REASON_NOT_SUPPORTED)) {
            alert.callbackDelegate!!.sendCancel(reason, object : OnDoneCallback {})
        }
        idle()
        assertEquals(1, refused)
    }

    @Test
    fun `the car unmutes back to alerts only and remembers the choice`() {
        val screen = navigating()
        container.navigation.setVoiceMode(VoiceMode.ALERTS_ONLY)
        screen.template().actionStrip!!.actions[1].click()
        idle()
        assertTrue(state.muted)
        screen.template().actionStrip!!.actions[1].click()
        idle()
        assertEquals(VoiceMode.ALERTS_ONLY, state.voiceMode)
        assertEquals(VoiceMode.ALERTS_ONLY, Settings(app).prefs.value.voiceMode)
    }

    @Test
    fun `mute and End act on the shared trip, and the screen leaves with it`() {
        val root = show(MainScreen(env))
        val screen = navigating()
        assertFalse(container.settings.prefs.value.voiceMuted.not())
        screen.template().actionStrip!!.actions[1].click()
        idle()
        assertFalse(state.muted)
        assertFalse(container.settings.prefs.value.voiceMuted)
        screen.template().actionStrip!!.actions[1].click()
        idle()
        assertTrue(state.muted)

        val shown = carContext.getCarService(TestAppManager::class.java).templatesReturned.size
        driveTo(state.route.shape[5])
        assertTrue(carContext.getCarService(TestAppManager::class.java).templatesReturned.size > shown)

        screen.template().actionStrip!!.actions[2].click()
        idle()
        assertNull(container.navigation.state.value)
        assertEquals(root, screens.top)
        // asked for once more while it leaves
        assertNull(screen.template().navigationInfo)
    }
}
