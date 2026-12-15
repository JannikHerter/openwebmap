package org.openwebmap.app

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.testTag
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.EventGeometry
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TrafficEventKind
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.nav.GpsProblem
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.Progress
import org.openwebmap.app.core.nav.RouteStatus
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.core.text.tidyInstruction
import org.openwebmap.app.core.text.withOneLanguage
import org.openwebmap.app.data.ThemeChoice
import org.openwebmap.app.ui.ArrivalRating
import org.openwebmap.app.ui.Load
import org.openwebmap.app.ui.NavEventCard
import org.openwebmap.app.ui.NavigationOverlay
import org.openwebmap.app.ui.OwmTheme
import org.openwebmap.app.ui.PaneLayout
import java.text.DateFormat
import java.util.Date
import java.util.Locale

/**
 * What the phone's navigation banner shows of the next turn: with its distance only while
 * positions come and the route is the one being driven (`NavState.turnShown`, the rule the car
 * screen and the notification follow too).
 */
@RunWith(AndroidJUnit4::class)
class NavigationBannerTest {
    @get:Rule
    val compose = createComposeRule()

    private val app: OwmApp get() = ApplicationProvider.getApplicationContext()
    private val container = AppContainer(
        app,
        httpOverride = FakeHttp(InstrumentationRegistry.getInstrumentation().context),
        locationOverride = FakeLocation(COLOGNE),
        onlineOverride = true,
    )
    // the recorded route is the answer whatever is asked for
    private val goal = Place(id = "goal", name = "Rudolfplatz", lngLat = LngLat(6.9389, 50.9366))
    private val route = runBlocking {
        container.router.routes(listOf(COLOGNE, goal.lngLat), TravelMode.CAR, RouteOptions()).first()
    }

    /** 120 m before the first turn of the route. */
    private val driving = NavState(
        route = route,
        waypoints = listOf(Place(id = "start", name = "Start", lngLat = COLOGNE), goal),
        options = RouteOptions(),
        fix = Fix(route.shape.first(), speedMps = 10.0, accuracyM = 5.0),
        progress = Progress(
            snap = Snap(index = 0, point = route.shape.first(), distanceM = 0.0, alongM = 0.0),
            next = route.maneuvers[1],
            nextIndex = 1,
            after = route.maneuvers.getOrNull(2),
            distanceToNextM = 120.0,
            remainingM = route.lengthM,
            remainingS = route.timeS,
            bearingDeg = 0.0,
        ),
    )
    private val turn = route.maneuvers[1].let {
        tidyInstruction(withOneLanguage(it.instruction, it.streetNames, container.strings.language), container.strings.language)
    }

    private var state by mutableStateOf(driving)

    private fun show(card: @Composable (Modifier) -> Unit = {}, arrival: @Composable () -> Unit = {}) = compose.setContent {
        OwmTheme(ThemeChoice.LIGHT) {
            Box(Modifier.fillMaxSize()) {
                NavigationOverlay(
                    state = state,
                    following = true,
                    voiceUnavailable = false,
                    satellite = false,
                    layout = PaneLayout.Sheet,
                    strings = container.strings,
                    onRecenter = {},
                    onMute = {},
                    onStop = {},
                    onTopHeight = {},
                    onBottomHeight = {},
                    card = card,
                    arrival = arrival,
                )
            }
        }
    }

    private fun shown(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().size

    @Test
    fun theFooterIncludesOnlyChargesStillAhead() {
        val drive = 28_480.0
        val total = drive + 58 * 60
        val clock = DateFormat.getTimeInstance(DateFormat.SHORT, Locale.forLanguageTag(container.strings.locale))
        fun eta() = clock.format(Date(System.currentTimeMillis() + (total * 1000).toLong()))
        state = driving.copy(progress = driving.progress!!.copy(remainingS = drive), chargingMinutesLeft = 58)
        val before = eta()
        show()
        compose.onNodeWithText(formatDuration(total, container.strings), substring = true).assertIsDisplayed()
        // The minute may have changed while the footer was drawn.
        compose.onNodeWithTag("navEta").assert(hasText(before) or hasText(eta()))
        state = state.copy(chargingMinutesLeft = 9)
        compose.onNodeWithText(formatDuration(drive + 9 * 60, container.strings), substring = true).assertIsDisplayed()
    }

    @Test
    fun theNextTurnHasADistanceOnlyWhilePositionsComeAndTheRouteIsDriven() {
        show()
        compose.onNodeWithTag("navInstruction").assertTextContains(turn)
        assertEquals(1, shown("navDistance"))
        assertEquals(0, shown("navLastTurn"))

        // a tunnel: said so, with the turn of the last position as words, without a distance
        state = driving.copy(gps = GpsProblem.WAITING)
        compose.waitForIdle()
        assertEquals(1, shown("navGps"))
        compose.onNodeWithTag("navLastTurn").assertTextContains(turn, substring = true)
        assertEquals(0, shown("navDistance"))
        assertEquals(0, shown("navInstruction"))

        // the next position brings the turn back
        state = driving
        compose.waitForIdle()
        assertEquals(1, shown("navDistance"))
        assertEquals(0, shown("navGps"))

        // a good position beside the route (the start of a trip in a car park): where to go
        state = driving.copy(progress = driving.progress!!.copy(snap = driving.progress!!.snap.copy(distanceM = 80.0)))
        compose.waitForIdle()
        assertEquals(1, shown("navToRoute"))
        assertEquals(0, shown("navDistance") + shown("navInstruction") + shown("navLastTurn"))
        // … and when the signal goes there: not that road's turn as "the last position's"
        state = state.copy(gps = GpsProblem.WAITING)
        compose.waitForIdle()
        assertEquals(1, shown("navGps"))
        assertEquals(0, shown("navDistance") + shown("navInstruction") + shown("navLastTurn") + shown("navToRoute"))

        // no position to come by itself: nothing of the turn
        state = driving.copy(gps = GpsProblem.DENIED)
        compose.waitForIdle()
        assertEquals(1, shown("navGps"))
        assertEquals(0, shown("navDistance") + shown("navInstruction") + shown("navLastTurn"))

        // off the route, a new one on its way (or not to be had): the old turns are not this road's
        for (status in listOf(RouteStatus.REROUTING, RouteStatus.FAILED)) {
            state = driving.copy(status = status)
            compose.waitForIdle()
            assertEquals(1, shown("navStatus"))
            assertEquals(0, shown("navDistance") + shown("navInstruction") + shown("navLastTurn"))
        }
    }

    @Test
    fun onArrivalAStarOnlyPicksTheRatingAndPublishingTakesASecondTap() {
        val published = ArrayList<Int>()
        var turnedOff = false
        state = driving.copy(arrived = true, progress = null)
        show {
            ArrivalRating("Rudolfplatz", onPublish = { published += it; true }, onTurnOff = { turnedOff = true })
        }
        compose.onNodeWithText(app.getString(R.string.arrivalRate, "Rudolfplatz")).assertIsDisplayed()
        compose.onNodeWithTag("arrivalStar4").performClick()
        compose.waitForIdle()
        // picked, not sent: the notice that it's public, and the button to publish
        assertEquals(emptyList<Int>(), published)
        assertEquals(1, shown("arrivalPublish"))
        compose.onNodeWithTag("arrivalPublish").performClick()
        compose.waitUntil(5_000) { shown("arrivalThanks") == 1 }
        assertEquals(listOf(4), published)
        assertEquals(0, shown("arrivalRating"))
        assertEquals(false, turnedOff)
    }

    @Test
    fun theArrivalQuestionCanBeTurnedOff() {
        var turnedOff = false
        state = driving.copy(arrived = true, progress = null)
        show { ArrivalRating("Rudolfplatz", onPublish = { true }, onTurnOff = { turnedOff = true }) }
        compose.onNodeWithTag("arrivalPromptOff").performClick()
        compose.waitForIdle()
        assertEquals(true, turnedOff)
        assertEquals(0, shown("arrivalRating"))
        assertEquals(1, shown("navArrived"))
    }

    private fun closure(id: String) = TrafficEvent(
        id = id,
        source = "autobahn",
        kind = TrafficEventKind.CLOSURE,
        title = "Road closed",
        description = listOf("Bridge inspection, both directions"),
        geometry = EventGeometry.Point(COLOGNE),
    )

    @Test
    fun aClosuresCardClosesByItselfUnlessTouched() {
        var event by mutableStateOf<TrafficEvent?>(closure("a"))
        show(card = { modifier ->
            event?.let { NavEventCard(it, Load.DONE, container.strings, onClose = { event = null }, modifier = modifier) }
        })
        compose.onNodeWithText("Bridge inspection, both directions").assertIsDisplayed()
        compose.mainClock.autoAdvance = false
        // left alone: gone after ten seconds, so the driver need not reach for the ×
        compose.mainClock.advanceTimeBy(9_000)
        assertEquals(1, shown("navEventCard"))
        compose.mainClock.advanceTimeBy(2_000)
        assertEquals(0, shown("navEventCard"))
        assertEquals(null, event)

        // touched (to read on): it stays until closed
        event = closure("b")
        compose.mainClock.advanceTimeBy(100)
        compose.onNodeWithTag("navEventCard").performTouchInput {
            down(center)
            up()
        }
        compose.mainClock.advanceTimeBy(30_000)
        assertEquals(1, shown("navEventCard"))
        compose.onNodeWithTag("navEventClose").performClick()
        compose.mainClock.advanceTimeBy(100)
        assertEquals(0, shown("navEventCard"))
    }

    @Test
    fun aLongReportLeavesEndOnALowWindow() {
        val long = closure("long").copy(description = List(8) { "Line $it of a long report from the road authority, with details on the detour." })
        var layout by mutableStateOf<PaneLayout>(PaneLayout.Sheet)
        compose.setContent {
            OwmTheme(ThemeChoice.LIGHT) {
                // a landscape phone's height
                Box(Modifier.width(720.dp).height(380.dp).testTag("window")) {
                    NavigationOverlay(
                        state = state, following = true, voiceUnavailable = false, satellite = false,
                        layout = layout, strings = container.strings,
                        onRecenter = {}, onMute = {}, onStop = {}, onTopHeight = {}, onBottomHeight = {},
                        card = { m -> NavEventCard(long, Load.DONE, container.strings, onClose = {}, modifier = m) },
                    )
                }
            }
        }
        for (l in listOf(PaneLayout.Sheet, PaneLayout.Side(widthDp = 360f, mapStartDp = 360f))) {
            layout = l
            compose.waitForIdle()
            val window = compose.onNodeWithTag("window").fetchSemanticsNode().boundsInRoot
            val end = compose.onNodeWithTag("navStop").fetchSemanticsNode().boundsInRoot
            assertTrue("End inside the window in $l: $end of $window", end.bottom <= window.bottom + 0.5f && end.top >= window.top)
            assertEquals(1, shown("navEventCard"))
        }
    }
}
