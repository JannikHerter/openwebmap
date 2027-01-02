package org.openwebmap.app

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.testTag
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.FontScale
import androidx.compose.ui.test.ForcedSize
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.click
import androidx.compose.ui.test.then
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.text.TextLayoutResult
import androidx.test.espresso.Espresso
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.SpeedLimit
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Lane
import org.openwebmap.app.core.model.ManeuverSign
import org.openwebmap.app.core.model.EventGeometry
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TrafficEventKind
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.nav.GpsProblem
import org.openwebmap.app.core.nav.NavNotice
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.OldRoute
import org.openwebmap.app.core.nav.Progress
import org.openwebmap.app.core.nav.RouteStatus
import org.openwebmap.app.core.nav.VoiceMode
import org.openwebmap.app.core.text.DistanceUnits
import org.openwebmap.app.core.text.formatDistance
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.core.text.tidyInstruction
import org.openwebmap.app.core.text.withOneLanguage
import org.openwebmap.app.data.Prefs
import org.openwebmap.app.data.ThemeChoice
import org.openwebmap.app.ui.ArrivalRating
import org.openwebmap.app.ui.Load
import org.openwebmap.app.ui.LocalDistanceUnits
import org.openwebmap.app.ui.NavEventCard
import org.openwebmap.app.ui.NavigationMapButtons
import org.openwebmap.app.ui.NavigationOverlay
import org.openwebmap.app.ui.OwmTheme
import org.openwebmap.app.ui.PaneLayout
import org.openwebmap.app.ui.chooseLayout
import org.openwebmap.app.uitest.keepPicture
import java.text.DateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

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
    private var answer: Boolean? = null
    private var units by mutableStateOf(DistanceUnits.KILOMETRES)

    private val deviceZone = TimeZone.getDefault()

    @After
    fun resetZone() = TimeZone.setDefault(deviceZone)

    private val layersAndCredits: @Composable () -> Unit = {
        NavigationMapButtons(
            Prefs(serverUrl = ""), offline = false, tilted = true, imageryNote = null,
            onTraffic = {}, onBaseLayer = {}, onLayers = {}, on3d = {},
        )
    }

    private var wentBack = 0

    private fun show(card: @Composable (Modifier) -> Unit = {}, arrival: @Composable () -> Unit = {}) = compose.setContent {
        OwmTheme(ThemeChoice.LIGHT) {
            CompositionLocalProvider(LocalDistanceUnits provides units) {
                Box(Modifier.fillMaxSize()) {
                    NavigationOverlay(
                        state = state,
                        following = true,
                        voiceUnavailable = false,
                        layersAndCredits = layersAndCredits,
                        layout = PaneLayout.Sheet,
                        strings = container.strings,
                        onToggleCamera = {},
                        onVoiceMode = { state = state.copy(voiceMode = it) },
                        onStop = {},
                        onAnswerStop = { _, visited -> answer = visited; state = state.copy(question = null) },
                        onTopHeight = {},
                        onBottomHeight = {},
                        onBackToOldRoute = { wentBack++ },
                        card = card,
                        arrival = arrival,
                    )
                }
            }
        }
    }

    private fun shown(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().size

    @Test
    fun theSpeakerShowsTheCurrentModeAndLetsTheDriverChooseAnyOfTheThree() {
        show()
        for (choice in listOf(VoiceMode.ALERTS_ONLY, VoiceMode.MUTED, VoiceMode.FULL)) {
            compose.onNodeWithTag("navVoice").performTouchInput { click() }
            compose.onNodeWithTag("voice:${state.voiceMode.name}").assertIsSelected()
            compose.onNodeWithTag("voice:${choice.name}").assertIsDisplayed().performTouchInput { click() }
            compose.onNodeWithTag("voice:${choice.name}").assertDoesNotExist()
            assertEquals(choice, state.voiceMode)
            compose.onNodeWithTag("navInstruction").assertIsDisplayed()
        }
    }

    @Test
    fun theFasterRouteCanBeTurnedDownWhileTheOldOneIsStillAhead() {
        val notice = NavNotice.Faster(savingS = 360.0)
        val along = driving.progress!!.snap.alongM
        // the same line: the two haven't parted yet
        val old = OldRoute(route, driving.waypoints, reached = 0, alongM = 0.0, savingS = 360.0)
        state = driving.copy(notice = notice, oldRoute = old)
        show()
        compose.onNodeWithTag("navBackToOldRoute").assertIsDisplayed().performTouchInput { click() }
        assertEquals(1, wentBack)
        compose.onNodeWithTag("navBanner").keepPicture("NavigationBannerTest/back-to-old-route")
        // another place along the old one: not the road the car is on
        state = driving.copy(notice = notice, oldRoute = OldRoute(route, driving.waypoints, reached = 0, alongM = along + 500, savingS = 360.0))
        compose.onNodeWithTag("navBackToOldRoute").assertDoesNotExist()
    }

    @Test
    fun stepsFollowTheDriveAndBackReturnsToTheCurrentTurn() {
        show()
        val progress = driving.progress!!
        val locale = Locale.forLanguageTag(container.strings.locale)
        val list = compose.onNodeWithTag("navStepsList")
        fun step(text: String) = compose.onNode(hasText(text) and hasAnyAncestor(hasTestTag("navStepsList")))
        fun eta(tag: String) = compose.onNodeWithTag(tag).fetchSemanticsNode().config[SemanticsProperties.Text].single()

        compose.onNodeWithTag("navSteps").performTouchInput { click() }
        step(route.maneuvers.first().instruction).assertDoesNotExist()
        step(turn).assertIsDisplayed()
        step(formatDistance(progress.distanceToNextM, locale)).assertIsDisplayed()
        step(formatDistance(route.maneuvers[1].lengthM, locale)).assertIsDisplayed()
        assertEquals(eta("navEta"), eta("navStepsEta"))
        compose.onNodeWithTag("navItinerary").keepPicture("NavigationBannerTest/drive-steps")
        units = DistanceUnits.MILES
        step(formatDistance(progress.distanceToNextM, locale, units)).assertIsDisplayed()
        step(formatDistance(route.maneuvers[1].lengthM, locale, units)).assertIsDisplayed()
        units = DistanceUnits.KILOMETRES

        // Pass a turn while reading. The next one now uses the live distance.
        state = driving.copy(progress = progress.copy(
            nextIndex = 2, next = route.maneuvers[2], after = route.maneuvers[3], distanceToNextM = 8.0, remainingS = 60.0,
        ))
        step(turn).assertDoesNotExist()
        step(formatDistance(8.0, locale)).assertIsDisplayed()
        list.performScrollToNode(hasText(route.maneuvers.last().instruction))
        step(route.maneuvers.last().instruction).assertIsDisplayed()
        compose.onNodeWithTag("navStepsEta").assertIsDisplayed()
        assertEquals(eta("navEta"), eta("navStepsEta"))
        Espresso.pressBack()
        list.assertDoesNotExist()
        compose.onNodeWithTag("navInstruction").assertTextContains(route.maneuvers[2].instruction)

        compose.onNodeWithTag("navSteps").performClick()
        compose.onNodeWithContentDescription(app.getString(R.string.back)).performClick()
        list.assertDoesNotExist()
        compose.onNodeWithTag("navSteps").performClick()
        state = state.copy(status = RouteStatus.REROUTING)
        list.assertDoesNotExist()
        compose.onNodeWithTag("navSteps").assertDoesNotExist()
        compose.onNodeWithTag("navStatus").assertIsDisplayed()
    }

    @Test
    fun aStopTheCarMayHaveBeenAtIsAskedAboutAboveTheTurn() {
        show()
        for ((text, visited) in listOf(R.string.stopVisitedYes to true, R.string.stopVisitedNo to false)) {
            state = driving.copy(question = goal)
            compose.onNodeWithText(app.getString(R.string.stopVisited, goal.name)).assertIsDisplayed()
            compose.onNodeWithTag("navInstruction").assertIsDisplayed()
            if (visited) compose.onNodeWithTag("navBanner").keepPicture("NavigationBannerTest/stop-question")
            compose.onNodeWithText(app.getString(text)).performTouchInput { click() }
            compose.onNodeWithTag("navQuestion").assertDoesNotExist()
            assertEquals(visited, answer)
        }
    }

    @Test
    fun theFooterIncludesOnlyChargesStillAhead() {
        val drive = 28_480.0
        val total = drive + 58 * 60
        // on the clock of the destination
        val clock = DateFormat.getTimeInstance(DateFormat.SHORT, Locale.forLanguageTag(container.strings.locale))
            .apply { timeZone = TimeZone.getTimeZone("Europe/Berlin") }
        fun eta() = clock.format(Date(System.currentTimeMillis() + (total * 1000).toLong()))
        fun charger(minutes: Int) = goal.copy(id = "charger$minutes", plannedChargingMinutes = minutes)
        state = driving.copy(
            route = route.copy(timeS = drive, legTimesS = List(3) { drive / 3 }),
            progress = driving.progress!!.copy(remainingS = drive),
            waypoints = listOf(driving.waypoints.first(), charger(49), charger(9), goal),
            options = RouteOptions(evRangeKm = 140),
            stopsAhead = 2,
        )
        val before = eta()
        show()
        compose.onNodeWithText(formatDuration(total, container.strings), substring = true).assertIsDisplayed()
        // The minute may have changed while the footer was drawn.
        compose.onNodeWithTag("navEta").assert(hasText(before, substring = true) or hasText(eta(), substring = true))
        state = state.copy(stopsAhead = 1)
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
        state = driving.copy(progress = driving.progress!!.copy(snap = driving.progress.snap.copy(distanceM = 80.0)))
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
    fun whenTheRouteEndsShortItShowsTheDistanceInsteadOfAskingForARating() {
        val summit = goal.copy(lngLat = LngLat(10.9853, 47.4211))
        state = driving.copy(
            route = route.copy(shape = listOf(LngLat(11.0447, 47.4577), LngLat(11.0, 47.43))),
            waypoints = listOf(driving.waypoints.first(), summit),
            arrived = true,
            progress = null,
        )
        show { ArrivalRating(summit.name, onPublish = { true }, onTurnOff = {}) }
        val distance = formatDistance(1500.0, Locale.forLanguageTag(container.strings.locale))
        compose.onNodeWithText(app.getString(R.string.routeEndsShort, distance)).assertIsDisplayed()
        assertEquals(0, shown("arrivalRating"))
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
        compose.runOnIdle { event = closure("b") }
        compose.waitForIdle()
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

    private fun speed(text: String) = compose.onNode(hasText(text) and hasAnyAncestor(hasTestTag("navSpeed")))

    @Test
    fun losingGpsHidesTheLastSpeedUntilANewPositionArrives() {
        show()
        speed("36").assertIsDisplayed()
        for (problem in GpsProblem.entries) {
            state = driving.copy(gps = problem)
            compose.onNodeWithTag("navSpeed").assertDoesNotExist()
        }
        state = driving.copy(fix = driving.fix!!.copy(speedMps = 0.0))
        speed("0").assertIsDisplayed()
    }

    @Test
    fun theSpeedLimitAndTheSpeedAreInTheUnitOfTheSignsAtTheRoad() {
        state = driving.copy(
            route = route.copy(mph = listOf(0 until 1)),
            fix = driving.fix!!.copy(speedMps = 13.5),
            speedLimit = SpeedLimit(known = true, kph = 48),
        )
        show()
        compose.onNodeWithContentDescription("Speed limit 30 mph").assertIsDisplayed()
        speed("mph").assertIsDisplayed()
        speed("49").assertDoesNotExist()
        compose.onNodeWithTag("navSpeed").keepPicture("NavigationBannerTest/speed-mph")

        // over the border into Ireland, with no turn there
        compose.runOnIdle {
            state = state.copy(
                progress = state.progress!!.let { it.copy(snap = it.snap.copy(index = 1)) },
                speedLimit = SpeedLimit(known = true, kph = 50),
            )
        }
        compose.onNodeWithContentDescription("Speed limit 50 km/h").assertIsDisplayed()
        speed("49").assertIsDisplayed()
        speed("km/h").assertIsDisplayed()
    }

    @Test
    fun resizingDuringATurnKeepsTheControlsAndLanesVisible() {
        // Force a different clock from the destination in Cologne, even on a German test machine.
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
        val turn = route.maneuvers[1].copy(type = 10, instruction = "Turn right onto Spandauer Straße.", sign = null)
        state = driving.copy(
            simulated = true,
            progress = driving.progress!!.copy(next = turn, distanceToNextM = 750.0),
            speedLimit = SpeedLimit(known = true, kph = 50),
            lanes = listOf("left", "straight", "straight", "straight", "right").map { Lane(listOf(it), valid = it == "right") },
        )
        var size by mutableStateOf(DpSize(673.dp, 841.dp))
        var scale by mutableStateOf(1f)
        var following by mutableStateOf(true)
        var voiceUnavailable by mutableStateOf(false)
        var stopped = false
        compose.setContent {
            DeviceConfigurationOverride(DeviceConfigurationOverride.FontScale(scale) then DeviceConfigurationOverride.ForcedSize(size)) {
                OwmTheme(ThemeChoice.LIGHT) {
                    // Same space as a status bar and three-button navigation on both CI devices.
                    Box(Modifier.fillMaxSize().consumeWindowInsets(WindowInsets.safeDrawing).padding(top = 24.dp, bottom = 48.dp).testTag("window")) {
                        NavigationOverlay(
                            state = state, following = following, voiceUnavailable = voiceUnavailable, layersAndCredits = layersAndCredits,
                            layout = chooseLayout(size.width.value, size.height.value, null, navigating = true),
                            strings = container.strings, onToggleCamera = { following = !following }, onVoiceMode = { state = state.copy(voiceMode = it) }, onStop = { stopped = true },
                            onTopHeight = {}, onBottomHeight = {},
                        )
                    }
                }
            }
        }
        fun bounds(tag: String) = compose.onNodeWithTag(tag).assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        fun checkWindow(width: Int, height: Int, fontScale: Float) {
            size = DpSize(width.dp, height.dp)
            scale = fontScale
            compose.waitForIdle()
            val window = bounds("window")
            val dp = window.width / width
            val banner = bounds("navBanner")
            val footer = bounds("navFooter")
            val speed = bounds("navSpeed")
            for (tag in listOf("navLayers", "mapCredits")) {
                val button = bounds(tag)
                assertTrue("$tag clipped at $size", button.width >= 47 * dp && !button.overlaps(speed) && !button.overlaps(footer))
            }
            assertTrue("Speed clipped at $size", speed.height >= 51 * dp)
            assertTrue("Overlapping panels at $size", banner.bottom <= footer.top && !speed.overlaps(banner) && !speed.overlaps(footer))
            assertTrue("Lanes clipped at $size", bounds("navLanes").height >= 27 * dp)
            bounds("navInstruction")
            val eta = bounds("navEta")
            if (width > height) {
                // Semantics still include "local" when it has been ellipsized on screen.
                val node = compose.onNodeWithTag("navEta").assertTextContains("local", substring = true).fetchSemanticsNode()
                val layouts = mutableListOf<TextLayoutResult>()
                node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
                val line = layouts.single()
                assertEquals(1, line.lineCount)
                assertTrue("Arrival clipped at $size", eta.width + 1 >= line.multiParagraph.intrinsics.maxIntrinsicWidth)
            }
            for (tag in listOf("navOverview", "navSearch", "navVoice", "navStop")) {
                val button = bounds(tag)
                assertTrue("$tag clipped at $size", button.width >= 39 * dp && !button.overlaps(speed))
                assertTrue("$tag at $size: $button of $window", button.height >= 39 * dp && button.bottom <= window.bottom + 1)
            }
            compose.onNodeWithTag("window").keepPicture("NavigationBannerTest/drive-$width-$fontScale")
        }
        checkWindow(673, 841, 1f)
        checkWindow(600, 380, 1f)
        checkWindow(600, 380, 1.5f)
        checkWindow(640, 390, 1.5f)
        checkWindow(568, 320, 1.5f)
        // A sign and the voice warning must not push the lanes out of view. Switching
        // to overview brings back Recenter without taking width from the arrival time.
        val eta = bounds("navEta")
        compose.onNodeWithTag("navOverview").performTouchInput { click() }
        voiceUnavailable = true
        val exit = turn.copy(type = 18, sign = ManeuverSign("16", listOf("A 3", "A 4"), listOf("Oberhausen", "Frankfurt")))
        state = state.copy(progress = state.progress!!.copy(next = exit))
        assertTrue(bounds("navLanes").height >= 27 * bounds("window").width / 568)
        assertEquals(eta.width, bounds("navEta").width, 1f)
        compose.onNodeWithTag("navRecenter").performTouchInput { click() }
        compose.onNodeWithTag("navRecenter").assertDoesNotExist()
        voiceUnavailable = false
        state = state.copy(progress = state.progress!!.copy(next = turn))
        compose.onNodeWithTag("navVoice").performTouchInput { click() }
        compose.onNodeWithTag("voice:MUTED").performClick()
        compose.onNodeWithTag("navStop").performTouchInput { click() }
        compose.waitForIdle()
        assertTrue(state.muted && stopped)
        checkWindow(320, 560, 1.5f)
    }

    @Test
    fun aLongReportLeavesTheTurnAndEndOnALowWindow() {
        val long = closure("long").copy(description = List(8) { "Line $it of a long report from the road authority, with details on the detour." })
        var layout by mutableStateOf<PaneLayout>(PaneLayout.Sheet)
        compose.setContent {
            OwmTheme(ThemeChoice.LIGHT) {
                // a landscape phone's height
                Box(Modifier.width(720.dp).height(380.dp).testTag("window")) {
                    NavigationOverlay(
                        state = state, following = true, voiceUnavailable = false, layersAndCredits = layersAndCredits,
                        layout = layout, strings = container.strings,
                        onToggleCamera = {}, onVoiceMode = {}, onStop = {}, onTopHeight = {}, onBottomHeight = {},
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
            val banner = compose.onNodeWithTag("navBanner").fetchSemanticsNode().boundsInRoot
            val card = compose.onNodeWithTag("navEventCard").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
            assertTrue("Report covers the turn in $l: $card over $banner", card.top >= banner.bottom)
            if (l == PaneLayout.Sheet) compose.onNodeWithTag("navEventCard").assertHeightIsAtLeast(64.dp)
            compose.onNodeWithText(long.description.last()).performScrollTo().assertIsDisplayed()
            compose.onNodeWithTag("navEventClose").assertIsDisplayed()
        }
    }
}
