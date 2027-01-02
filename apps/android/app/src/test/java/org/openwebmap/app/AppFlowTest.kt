package org.openwebmap.app

import android.app.Activity
import android.app.DatePickerDialog
import android.app.Instrumentation
import android.app.TimePickerDialog
import android.content.DialogInterface
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.view.Choreographer
import android.view.MotionEvent
import android.view.ViewGroup
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.FontScale
import androidx.compose.ui.test.ForcedSize
import androidx.compose.ui.test.Locales
import androidx.compose.ui.test.WindowInsets
import androidx.compose.ui.test.then
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.graphics.Insets
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.captureToImage
import org.openwebmap.app.data.Accent
import org.openwebmap.app.data.BaseLayer
import org.openwebmap.app.data.Settings
import org.openwebmap.app.core.model.energyEstimate
import org.openwebmap.app.core.api.formatCost
import org.openwebmap.app.core.api.costOf
import org.openwebmap.app.core.api.Span
import org.openwebmap.app.core.api.TransitFilters
import org.openwebmap.app.core.api.usesSharing
import org.openwebmap.app.core.api.VehicleKind
import org.openwebmap.app.core.text.DistanceUnits
import org.openwebmap.app.core.text.formatDistance
import org.openwebmap.app.core.timeline.TimelinePoint
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onChildren
import org.openwebmap.app.core.importer.ImportReview
import org.openwebmap.app.core.importer.PickedFile
import org.openwebmap.app.core.importer.cellCenter
import org.openwebmap.app.core.importer.parseTracks
import org.openwebmap.app.core.model.EvPlug
import org.openwebmap.app.core.model.OwnVehicle
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.model.WalkType
import org.openwebmap.app.core.text.parseNavigationUri
import org.openwebmap.app.core.text.toGPX
import org.openwebmap.app.core.text.toGeoJSON
import org.openwebmap.app.core.outing.ApproachMode
import org.openwebmap.app.ui.clockTime
import org.openwebmap.app.ui.dayBounds
import org.openwebmap.app.ui.AppViewModel
import org.openwebmap.app.ui.routeShortcut
import org.openwebmap.app.core.text.directionsLink
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.angleDiff
import org.openwebmap.app.core.geo.bearingDeg
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.snapToLine
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.ui.Panel
import org.openwebmap.app.ui.SearchTarget
import org.openwebmap.app.ui.RouteLoad
import android.net.Uri
import android.util.Log
import androidx.compose.ui.test.assertHeightIsEqualTo
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpRect
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToKey
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.core.content.IntentCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updateLayoutParams
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.intent.IntentStubberRegistry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.FileDownloads
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.api.STREET_TILES_MIN_ZOOM
import org.openwebmap.app.core.api.StreetPicture
import org.openwebmap.app.core.api.StreetPictureRef
import org.openwebmap.app.core.model.MAX_SAVED
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceKind
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.model.WaymarkedRoute
import org.openwebmap.app.core.model.waymarkedRoutes
import org.openwebmap.app.core.model.kindWords
import org.openwebmap.app.core.model.lists
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.RouteArea
import org.openwebmap.app.core.offline.areaId
import org.openwebmap.app.core.offline.cellAt
import org.openwebmap.app.core.offline.encodeRegions
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.core.text.placeLink
import org.openwebmap.app.core.text.placeLinkIn
import org.openwebmap.app.ui.Fold
import org.openwebmap.app.ui.OwmScreen
import org.openwebmap.app.ui.OwmTheme
import org.openwebmap.app.ui.RoutesDialog
import org.openwebmap.app.ui.stopTimes
import org.openwebmap.app.data.ThemeChoice
import org.maplibre.geojson.Point
import org.openwebmap.app.map.VehicleView
import org.openwebmap.app.uitest.JvmComposeRule
import org.openwebmap.app.uitest.NoRenderer
import org.openwebmap.app.uitest.PICTURES
import org.openwebmap.app.uitest.ShadowGeoJsonSource
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowDialog
import org.robolectric.shadows.ShadowLog
import org.robolectric.util.ReflectionHelpers
import java.io.File
import java.util.TimeZone
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * The app's main journeys, on the JVM (Robolectric): its real screens, view models and services,
 * with the server's answers from recorded files (see `FakeHttp`) and a map that has a camera but
 * draws nothing (uitest/FakeMapLibre.kt). A test that needs what the map draws, a keyboard or
 * Android itself belongs in `AppDeviceTest` (docs/android.md#where-a-ui-test-runs).
 */
@RunWith(AndroidJUnit4::class)
open class AppFlowTest : AppTest() {
    @get:Rule(order = 2)
    override val compose = JvmComposeRule(createEmptyComposeRule())

    // on the app's clock, like everything else: a test sees the same on a busy computer
    override val compute = Dispatchers.Main

    // (the map is blank)
    override val screens = File(PICTURES, javaClass.simpleName)

    // the phone is in Cologne, its clock too: elsewhere every time would say "local time"
    private val machineZone = TimeZone.getDefault()

    @Before
    fun clockOfCologne() = TimeZone.setDefault(TimeZone.getTimeZone("Europe/Berlin"))

    @After
    fun clockOfTheMachine() = TimeZone.setDefault(machineZone)

    /** What the app's coroutines throw is only logged (OwmApp's `unexpected`): it fails the test. */
    @After
    fun nothingUnexpected() {
        val errors = ShadowLog.getLogsForTag("OpenWebMap").filter { it.type == Log.ERROR }
        errors.firstNotNullOfOrNull { it.throwable }?.let { throw AssertionError(errors.first().msg, it) }
        assertEquals(emptyList<String>(), errors.map { it.msg })
    }

    @Test
    fun settingsListTheAppsLibrariesWithTheirLicences() {
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("settingsPanel")
        tap("openLicences")
        waitForTag("licencesPanel")
        // (read from the APK off the main thread: the list fills a moment after the panel opens;
        // the licence with the most libraries comes first)
        waitForText("Apache License 2.0")
        // MapLibre's licence (BSD-2-Clause) wants its text shipped with the app
        compose.onNodeWithTag("licencesList").performScrollToNode(hasText("MapLibre Android 13", substring = true))
        // code of another project ported into ours (aboutlibraries/libraries), not a Maven library
        compose.onNodeWithTag("licencesList").performScrollToNode(hasText("Open Location Code", substring = true))
        // the names of the kinds of place: ISC wants its notice in every copy too
        compose.onNodeWithTag("licencesList").performScrollToNode(hasText("iD Tagging Schema", substring = true))
        compose.onNodeWithTag("licencesList").performScrollToNode(hasTestTag("licenceToggle:BSD-2-Clause"))
        compose.onNodeWithTag("licenceToggle:BSD-2-Clause").performClick()
        compose.onNodeWithTag("licencesList").performScrollToNode(hasTestTag("licenceText:BSD-2-Clause:0"))
        compose.onNodeWithTag("licenceText:BSD-2-Clause:0").assertTextContains("Copyright (c) 2018-2021 MapTiler.com", substring = true)
        saveScreen("maplibre-licence")
        compose.onNodeWithTag("licencesList").performScrollToNode(hasText("libmaplibre.so", substring = true))
        compose.onNodeWithContentDescription(app.getString(R.string.back)).performClick()
        waitForTag("settingsPanel")
    }

    @Test
    fun milesAreKeptAndUsedForTheRouteAndGuidance() {
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("settingsPanel")
        scrollToInSheet("distanceUnits:KILOMETRES").assertIsSelected()
        tap("distanceUnits:MILES")
        compose.onNodeWithTag("distanceUnits:MILES").assertIsSelected()
        assertEquals(DistanceUnits.MILES, Settings(app).prefs.value.distanceUnits)
        saveScreen("distance-units")
        pressBack()
        waitForTag("searchBar")
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("routeSummary")
        compose.onNodeWithTag("routeSummary").assert(hasText(" mi · ", substring = true))
        tap("startButton")
        waitForTag("navFooter")
        // The cathedral square is off the route. Turn distances appear on the road.
        val start = app.container.navigation.state.value!!.route.shape.first()
        runBlocking { (app.container.location as FakeLocation).moveTo(start) }
        waitForTag("navDistance")
        waitForTag("navEta")
        val progress = app.container.navigation.state.value!!.progress!!
        val locale = java.util.Locale.forLanguageTag(app.container.strings.locale)
        val remaining = formatDistance(progress.remainingM, locale, DistanceUnits.MILES)
        compose.onNode(hasAnyAncestor(hasTestTag("navFooter")) and hasText(remaining, substring = true)).assertIsDisplayed()
        compose.onNodeWithTag("navDistance").assertTextEquals(formatDistance(progress.distanceToNextM, locale, DistanceUnits.MILES))
        saveScreen("guidance-miles")
    }

    @Test
    fun mapScaleFollowsLatitudeZoomAndUnitsAboveADroppedPinCard() {
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        tap("alwaysShowScale")
        assertTrue(Settings(app).prefs.value.alwaysShowScale)
        pressBack()
        waitForTag("mapScale")

        fun move(latitude: Double, zoom: Double) = onMap { map, _ ->
            val target = org.maplibre.android.geometry.LatLng(latitude, 11.57543)
            map.moveCamera(org.maplibre.android.camera.CameraUpdateFactory.newLatLngZoom(target, zoom))
        }
        fun expectMark(label: String) = compose.waitUntil(20_000) {
            compose.onNodeWithText(label).isDisplayed()
        }
        move(0.0, 16.0)
        expectMark("100 m")
        move(48.137, 16.0)
        expectMark("50 m")
        // One unit at a time, the one chosen for distances.
        compose.onNodeWithText("200 ft").assertDoesNotExist()
        fun choose(units: DistanceUnits) = scenario!!.onActivity {
            ViewModelProvider(it)[AppViewModel::class.java].setDistanceUnits(units)
        }
        choose(DistanceUnits.MILES)
        expectMark("200 ft")
        compose.onNodeWithText("50 m").assertDoesNotExist()
        choose(DistanceUnits.KILOMETRES)
        move(48.137, 17.0)
        expectMark("20 m")
        scenario!!.onActivity {
            ViewModelProvider(it)[AppViewModel::class.java].onMapLongPress(LngLat(11.57543, 48.137))
        }
        waitForText(app.getString(R.string.droppedPin))
        compose.waitUntil(10_000) {
            val bar = compose.onNodeWithTag("mapScale").fetchSemanticsNode().boundsInRoot
            val panel = compose.onNodeWithTag("panel").fetchSemanticsNode().boundsInRoot
            !bar.overlaps(panel)
        }
        compose.onNodeWithText("20 m").assertIsDisplayed()
        saveScreen("map-scale")
    }

    @Test
    fun aDayAtOnePlaceShowsNoTravelTime() {
        val day = java.time.LocalDate.of(2026, 11, 20)
        val start = dayBounds(day).first + 8 * 3_600_000L
        app.container.timeline.positions.add((0..360 step 3).map { TimelinePoint(start + it * 60_000L, COLOGNE) })

        launch()
        val model = vm()
        compose.runOnIdle { model.openTimeline(day) }
        waitForTag("timelineSummary")
        compose.onNodeWithTag("timelineRow").assertTextContains("6 h", substring = true)
        compose.onNodeWithTag("timelineSummary").assertTextEquals("1 place · 0 m · 0 min")
    }

    @Test
    fun aRecordedDriveIsComparedWithItsPlan() {
        fakeHttp().routeFixture = "route/koeln-car.json"
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("settingsPanel")
        tap("openDrives")
        waitForTag("drivesEmpty")
        pressBack()
        tap("driveRecord")
        assertTrue(Settings(app).prefs.value.recordDrives)

        val navigation = app.container.navigation
        val phone = app.container.location as FakeLocation
        val stops = listOf(Place("start", "Ehrenfeld", LngLat(6.9183, 50.9512)), Place("goal", "Koelnmesse", LngLat(6.9805, 50.9423)))
        val drive = runBlocking { app.container.router.liveRoute(stops.map { it.lngLat }, TravelMode.CAR, RouteOptions(), id = "drive") }
        val along = cumulative(drive.shape)
        runBlocking { phone.moveTo(drive.shape.first()) }
        scenario!!.onActivity { navigation.start(drive, stops, RouteOptions()) }
        // at two thirds of the planned speed, and ended before the destination
        val ticks = (drive.timeS * 1.5 / 20).roundToInt()
        for (i in 1..ticks * 3 / 4) {
            shadowOf(android.os.Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(20))
            runBlocking { phone.moveTo(pointAlong(drive.shape, along, along.last() * i / ticks).point, speedMps = 5.0) }
        }
        compose.waitUntil(10_000) { navigation.state.value?.progress?.onRoute == true }
        scenario!!.onActivity { navigation.stop() }

        waitForTag("settingsPanel")
        tap("openDrives")
        // (the file is closed off the main thread: the list may have been read before)
        compose.waitUntil(20_000) {
            if (shown("drivesEmpty") > 0) {
                pressBack()
                tap("openDrives")
            }
            shown("driveRow") > 0
        }
        saveScreen("drives")
        compose.onNodeWithTag("driveRow").assertTextContains("Koelnmesse")
        tap("driveRow")
        waitForTag("driveOverview")
        compose.onNodeWithTag("driveLateness").assertTextContains("later than planned", substring = true)
        compose.onNodeWithText(app.getString(R.string.driveEndedEarly)).assertExists()
        saveScreen("drive")
        assertEquals(drive.timeS, app.container.drives.list().single().let { (it.plannedArrival - it.startedAt) / 1000.0 }, 2.0)
        val expand = compose.onNodeWithContentDescription(app.getString(R.string.expandPanel))
        if (expand.isDisplayed()) expand.performClick()
        settle(500)
        compose.onNodeWithTag("drivePanel").performScrollToNode(hasTestTag("driveStep"))
        saveScreen("drive-steps")
        compose.onNodeWithTag("drivePanel").performScrollToNode(hasTestTag("driveDelete"))
        tap("driveDelete")
        tap("timelineDeleteConfirm")
        waitForTag("drivesEmpty")
    }

    @Test
    fun settingsChangeTheAccentColour() {
        // the light scheme, whatever the device's: the colours below are its
        app.container.settings.update { it.copy(theme = ThemeChoice.LIGHT) }
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("settingsPanel")
        // (not clicked: on the JVM a click's ripple stays and tints the colours)
        val radio = "theme:LIGHT"
        scrollToInSheet(radio).assertShows(Color(0xFF15803D))

        // blue: chosen, kept, and the app's controls in blue at once
        scrollToInSheet("accent:BLUE").performClick()
        compose.waitUntil(5_000) { app.container.settings.prefs.value.accent == Accent.BLUE }
        compose.onNodeWithTag("accent:BLUE").assertIsSelected()
        compose.onNodeWithTag("accent:GREEN").assertIsNotSelected()
        scrollToInSheet(radio).assertShows(Color(0xFF1D4ED8))
        compose.onNodeWithTag(radio).assertShows(Color(0xFF15803D), not = true)

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            // no Material You before Android 12: no switch for it
            compose.onNodeWithTag("deviceColors").assertDoesNotExist()
            return
        }
        // the device's colours: the swatches go, the chosen one comes back when switched off
        scrollToInSheet("deviceColors").performClick()
        compose.waitUntil(5_000) { app.container.settings.prefs.value.deviceColors }
        compose.onNodeWithTag("accent:BLUE").assertDoesNotExist()
        val device = androidx.compose.material3.dynamicLightColorScheme(app).primary
        scrollToInSheet(radio).assertShows(device)
        scrollToInSheet("deviceColors").performClick()
        compose.waitUntil(5_000) { !app.container.settings.prefs.value.deviceColors }
        compose.onNodeWithTag("accent:BLUE").assertIsSelected()
        scrollToInSheet(radio).assertShows(Color(0xFF1D4ED8))
    }

    /** The colours a node draws, most used first (a radio button's dot: the scheme's primary). */
    private fun SemanticsNodeInteraction.colours(): List<Int> {
        val bitmap = captureToImage().asAndroidBitmap()
        val counts = HashMap<Int, Int>()
        for (y in 0 until bitmap.height) for (x in 0 until bitmap.width) {
            val p = bitmap.getPixel(x, y) or 0xFF000000.toInt()
            counts[p] = (counts[p] ?: 0) + 1
        }
        return counts.entries.sortedByDescending { it.value }.map { it.key }
    }

    /**
     * Waits until the node draws [color] (to within 3 per channel; a radio button's colour
     * changes with a short animation) or, with [not], asserts that it doesn't.
     */
    private fun SemanticsNodeInteraction.assertShows(color: Color, not: Boolean = false) {
        val want = color.toArgb()
        fun near(a: Int, b: Int) = abs(a - b) <= 3
        fun found(seen: List<Int>) = seen.any {
            near(android.graphics.Color.red(it), android.graphics.Color.red(want)) &&
                near(android.graphics.Color.green(it), android.graphics.Color.green(want)) &&
                near(android.graphics.Color.blue(it), android.graphics.Color.blue(want))
        }
        var seen = colours()
        if (!not && !found(seen)) {
            try {
                compose.waitUntil(5_000) { found(colours().also { seen = it }) }
            } catch (_: ComposeTimeoutException) {
                // said below, with the colours seen
            }
        }
        val top = seen.take(6).joinToString { "#%06X".format(it and 0xFFFFFF) }
        assertEquals("#%06X among $top".format(want and 0xFFFFFF), !not, found(seen))
    }

    // Text input through Compose alone also works when Android would reject the soft keyboard.
    private fun assertKeyboardAllowed() {
        scenario!!.onActivity {
            val flags = it.window.attributes.flags
            assertTrue("The editor must be able to use the keyboard", WindowManager.LayoutParams.mayUseInputMethod(flags))
        }
    }

    @Test
    fun searchReviewsBySubject() {
        fakeHttp().reviews = """
            {"count":4,"average":75,"source":"Mangrove Reviews","license":"CC BY 4.0","reviews":[
                {"rating":75,"opinion":"Quiet courtyard."},
                {"rating":50,"nickname":"Café Kim"},
                {"opinion":"Short queue."},
                {"rating":100,"opinion":"The café has a terrace.","license":"CC BY-SA 3.0","url":"https://mangrove.reviews/list?signature=terrace"}
            ]}
        """.trimIndent()
        launch()
        val model = vm()
        val museum = Place("museum", "Museum", COLOGNE, category = "tourism=museum")
        compose.runOnIdle { model.showPlace(museum, lookupAddress = false) }
        waitForTag("reviewSearch")
        val first = compose.onNodeWithText("Quiet courtyard.")
        val last = compose.onNodeWithText("The café has a terrace.")
        val nickname = compose.onNodeWithText("Café Kim", substring = true)
        first.assertExists()
        nickname.assertExists()
        last.assertDoesNotExist()
        enterText("reviewSearch", "cafe")
        first.assertDoesNotExist()
        nickname.assertDoesNotExist()
        last.assertExists()
        assertTrue("https://mangrove.reviews/list?signature=terrace" in licenceLinks("CC BY-SA 3.0"))
        scrollToInSheet("placeReviews")
        saveScreen("reviews-filtered")

        enterText("reviewSearch", "parking", replace = true)
        last.assertDoesNotExist()
        compose.onNodeWithText(app.getString(R.string.noMatchingReviews)).assertExists()
        tap(hasContentDescription(app.getString(R.string.clearSearch)))
        first.assertExists()
        last.assertDoesNotExist()
    }

    /** The places service's side of a signed review, edit or deletion, alongside other people's reviews. */
    private class ReviewDesk(private val http: FakeHttp) {
        val sent = java.util.concurrent.CopyOnWriteArrayList<org.json.JSONObject>()
        private var mine: org.json.JSONObject? = null

        @Volatile
        var refuses = false

        init {
            publish()
            http.onReview = ::take
        }

        private fun take(jwt: String): Boolean {
            if (refuses) return false
            val (header, payload) = jwt.split(".").take(2).map { org.json.JSONObject(String(java.util.Base64.getUrlDecoder().decode(it))) }
            sent += payload
            val id = payload.getString("sub").substringAfter("urn:maresi:", jwt.substringAfterLast('.'))
            mine = if (payload.optString("action") == "delete") null
            else org.json.JSONObject().put("id", id).put("kid", header.getString("kid")).put("rating", payload.getInt("rating"))
                .put("opinion", payload.getString("opinion").replace('\n', ' '))
            http.reviewOriginals[id] = payload.toString()
            publish()
            return true
        }

        private fun publish() {
            val other = """{"rating":100,"opinion":"Not mine.","id":"${"c".repeat(86)}","kid":"another","photos":[{"url":"/api/places/v1/image/panorama","label":"The nave"}]}"""
            // The phone's own review is outside the first three until the app puts it first.
            val all = listOfNotNull(other, """{"rating":50}""", """{"rating":75}""", mine?.toString())
            http.reviews = """{"count":${all.size},"source":"Mangrove Reviews","license":"CC BY 4.0","reviews":[${all.joinToString(",")}]}"""
        }
    }

    @Test
    fun yourReviewCanBeEditedAndDeletedAlsoWithTheKeyFromAnotherPhone() {
        val desk = ReviewDesk(fakeHttp())
        launch()
        val model = vm()
        compose.runOnIdle { model.showPlace(Place("museum", "Museum", COLOGNE, category = "tourism=museum"), lookupAddress = false) }
        // someone else's review: its photo, and nothing to change
        waitForTag("reviewPhotos")
        compose.waitUntil(20_000) { compose.onAllNodes(hasContentDescription("The nave")).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("reviewEdit").assertDoesNotExist()
        tap("writeReview")
        tap("reviewStar2")
        enterText("reviewOpinion", "Wort\nthe climb.")
        tap("reviewPublish")
        waitForText(app.getString(R.string.reviewThanks))
        val id = fakeHttp().reviewOriginals.keys.single()

        // the form has the review as it was signed, line break included
        waitForTag("reviewEdit")
        scrollToInSheet("placeReviews")
        saveScreen("review-own")
        tap("reviewEdit")
        waitForTag("reviewForm")
        compose.onNodeWithTag("reviewOpinion").assertTextContains("Wort\nthe climb.")
        enterText("reviewOpinion", "Worth\nthe climb.", replace = true)
        tap("reviewStar4")
        scrollToInSheet("reviewForm")
        saveScreen("review-edit")
        desk.refuses = true
        tap("reviewPublish")
        waitForText(app.getString(R.string.reviewChangeFailed))
        desk.refuses = false
        tap("reviewPublish")
        waitForText(app.getString(R.string.reviewChanged))
        desk.sent.last().let {
            assertEquals("urn:maresi:$id", it.getString("sub"))
            assertEquals(listOf("edit", 75, "Worth\nthe climb."), listOf(it.getString("action"), it.getInt("rating"), it.getString("opinion")))
        }
        waitForText("Worth the climb.")

        // the key in a file, after a warning
        val backup = checkNotNull(runBlocking { model.reviewKeyBackup() })
        compose.runOnIdle { model.openSettings() }
        tap("reviewKeyBackUp")
        waitForText(app.getString(R.string.reviewKeyWarning))
        saveScreen("review-key-warning")
        compose.onNodeWithText(app.getString(R.string.cancel)).performClick()
        // another phone: without the key, then with it
        app.getSharedPreferences("review-keys", 0).edit().clear().commit()
        assertEquals(R.string.reviewKeyInvalid, runBlocking { model.restoreReviewKeys("{}") })
        assertEquals(emptySet<String>(), runBlocking { model.ownReviewKeys() }.kids)
        assertEquals(R.string.reviewKeyRestored, runBlocking { model.restoreReviewKeys(backup) })

        compose.runOnIdle { model.showPlace(Place("museum", "Museum", COLOGNE, category = "tourism=museum"), lookupAddress = false) }
        tap("reviewDelete")
        waitForText(app.getString(R.string.reviewDeleteAsk))
        assertEquals("nothing is deleted before the second tap", 2, desk.sent.size)
        compose.onNodeWithTag("reviewDeleteConfirm").performClick()
        waitForText(app.getString(R.string.reviewDeleted))
        assertEquals("urn:maresi:$id" to "delete", desk.sent.last().let { it.getString("sub") to it.getString("action") })
        waitForText("Not mine.")
        compose.onNodeWithText("Worth the climb.").assertDoesNotExist()
    }

    @Test
    fun aReviewInFlightSurvivesActivityRecreation() {
        val http = fakeHttp()
        val desk = ReviewDesk(http)
        val accept = http.onReview
        var attempts = 0
        fun publishAcrossRecreation(success: Boolean) {
            val response = CompletableDeferred<Boolean>()
            val started = CompletableDeferred<Unit>()
            http.onReview = { jwt ->
                attempts++
                started.complete(Unit)
                response.await() && accept(jwt)
            }
            tap("reviewPublish")
            compose.waitUntil(10_000) { started.isCompleted }
            // Android recreates the activity on a system night mode change.
            scenario!!.recreate()
            waitForTag("reviewForm")
            scrollToInSheet("reviewPublish").assertIsNotEnabled()
            response.complete(success)
        }
        launch()
        val model = vm()
        compose.runOnIdle { model.showPlace(Place("museum", "Museum", COLOGNE, category = "tourism=museum"), lookupAddress = false) }
        tap("writeReview")
        tap("reviewStar4")
        enterText("reviewOpinion", "Quiet courtyard.")
        enterText("reviewNickname", "Kim")
        publishAcrossRecreation(success = false)
        waitForText(app.getString(R.string.reviewFailed))
        compose.onNodeWithTag("reviewStar4").assertIsSelected()
        compose.onNodeWithTag("reviewOpinion").assertTextContains("Quiet courtyard.")
        compose.onNodeWithTag("reviewNickname").assertTextContains("Kim")
        scrollToInSheet("reviewPublish").assertIsEnabled()
        assertEquals(1, attempts)
        publishAcrossRecreation(success = true)
        waitForText(app.getString(R.string.reviewThanks))
        waitForText("Quiet courtyard.")
        compose.onNodeWithTag("reviewForm").assertDoesNotExist()
        assertEquals(2, attempts)
        assertEquals("Quiet courtyard.", desk.sent.single().getString("opinion"))

        tap("reviewEdit")
        enterText("reviewOpinion", "Sunny courtyard.", replace = true)
        publishAcrossRecreation(success = true)
        waitForText(app.getString(R.string.reviewChanged))
        waitForText("Sunny courtyard.")
        compose.onNodeWithTag("reviewForm").assertDoesNotExist()
        assertEquals(3, attempts)
    }

    @Test
    fun aPublishedReviewIsConfirmedWithoutTheOldListWhileTheNewOneLoadsAndWhenItFails() {
        val http = fakeHttp()
        ReviewDesk(http)
        launch()
        val model = vm()
        compose.runOnIdle { model.showPlace(Place("museum", "Museum", COLOGNE, category = "tourism=museum"), lookupAddress = false) }
        tap("writeReview")
        tap("reviewStar2")
        enterText("reviewOpinion", "As it was.")
        tap("reviewPublish")
        waitForText("As it was.")

        tap("reviewEdit")
        waitForTag("reviewForm")
        enterText("reviewOpinion", "As it is.", replace = true)
        val slow = CompletableDeferred<Boolean>()
        http.reviewsHeld = slow
        tap("reviewPublish")
        // before the list has answered
        waitForText(app.getString(R.string.reviewChanged))
        compose.onNodeWithText("As it was.").assertDoesNotExist()
        scrollToInSheet("placeReviews")
        saveScreen("review-changed-list-loading")
        slow.complete(true)
        waitForText("As it is.")
        compose.onNodeWithText(app.getString(R.string.reviewChanged)).assertExists()

        http.reviewsHeld = CompletableDeferred(false)
        tap("reviewDelete")
        waitForText(app.getString(R.string.reviewDeleteAsk))
        compose.onNodeWithTag("reviewDeleteConfirm").performClick()
        waitForText(app.getString(R.string.reviewDeleted))
        compose.onNodeWithText("As it is.").assertDoesNotExist()

        // another place has nothing of it
        http.reviewsHeld = null
        compose.runOnIdle { model.showPlace(Place("tower", "Tower", COLOGNE, category = "tourism=attraction"), lookupAddress = false) }
        waitForText("Not mine.")
        compose.onNodeWithTag("reviewDone").assertDoesNotExist()
    }

    @Test
    fun homeSearchOnSmallTablets() {
        launch()
        fun checkPrompt(width: Int, height: Int, scale: Float, locale: String, prompt: String) {
            resizeMap(width, height, scale, locale = locale)
            val node = compose.onNodeWithText(prompt, useUnmergedTree = true).assertIsDisplayed().fetchSemanticsNode()
            val layouts = mutableListOf<TextLayoutResult>()
            node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
            assertFalse("$prompt cut short at $width dp, $scale×", layouts.single().isLineEllipsized(0))
            saveScreen("home-$width-$locale-$scale")
        }
        checkPrompt(600, 960, 1f, "en", "Search")
        checkPrompt(672, 840, 1f, "fr", "Rechercher")
        checkPrompt(600, 960, 1.5f, "de", "Suchen")
        checkPrompt(600, 960, 1.5f, "fr", "Rechercher")
        // Right-to-left layout with the English fallback strings.
        checkPrompt(600, 960, 1.5f, "ar", "Search")

        val bounds = listOf(R.string.savedPlaces, R.string.settings, R.string.directions).map {
            val node = compose.onNodeWithContentDescription(app.getString(it)).assertIsDisplayed().assertHasClickAction().fetchSemanticsNode()
            val min = 48 * node.layoutInfo.density.density - 1
            assertTrue("Touch target ${node.touchBoundsInRoot} needs $min", node.touchBoundsInRoot.width >= min && node.touchBoundsInRoot.height >= min)
            node.touchBoundsInRoot
        }
        val search = compose.onNodeWithTag("searchBar").fetchSemanticsNode().boundsInRoot
        assertTrue(bounds.none { it.overlaps(search) })
        assertTrue("Directions beside search in RTL: $bounds $search", bounds.last().right <= search.left && bounds.last().center.y in search.top..search.bottom)
        tap("searchBar")
        enterText("searchField", "Berlin")
        compose.onNodeWithTag("searchField").assertIsFocused().assertTextContains("Berlin")
        saveScreen("home-query")
    }

    @Test
    fun searchKeepsFocusWhenResultsArriveAndLetsYouClearTheField() {
        launch()
        compose.onNodeWithTag("searchBar").performClick()
        enterText("searchField", "tram")
        waitForText("Rudolfplatz")
        val field = compose.onNodeWithTag("searchField")
        field.assertIsFocused().assertTextContains("tram")
        compose.onNodeWithContentDescription(app.getString(R.string.clearSearch)).performClick()
        val state = vm().ui.value
        assertEquals("", state.query)
        assertTrue(state.results.isEmpty())
        enterText("searchField", "Tankstelle")
        waitForTag("searchCategory")
    }

    @Test
    fun aSavedLabelCountsAsASearchResult() {
        val saved = SavedPlace(Place("node/1", "Rudolfplatz", COLOGNE), ownLabel = "Granny")
        app.container.places.update { it.copy(saved = listOf(saved)) }
        launch()
        tap("searchBar")
        enterText("searchField", "Gran")
        waitForTag("addMissingPlace") // the search by name has finished
        compose.onNodeWithText("Granny").assertHasClickAction()
        compose.onNodeWithText(app.getString(R.string.noResults)).assertDoesNotExist()

        enterText("searchField", "Grandview", replace = true)
        waitForText(app.getString(R.string.noResults))
    }

    @Test
    fun aStreetOffersItsNumberWithTheCursorBeforeTheTown() {
        launch()
        compose.onNodeWithTag("searchBar").performClick()
        // one street alone
        enterText("searchField", "Marie")
        waitForTag("addStreetNumber")
        saveScreen("street-number")
        tap("addStreetNumber")
        val field = compose.onNodeWithTag("searchField")
        field.assertIsFocused().assertTextContains("Marie-Luise-Nikuta-Platz , 50667 Cologne")
        // typed where the cursor is
        field.performTextInput("5")
        assertEquals("Marie-Luise-Nikuta-Platz 5, 50667 Cologne", vm().ui.value.query)
        compose.onNodeWithTag("addStreetNumber").assertDoesNotExist()
    }

    @Test
    fun aBetterResultArrivingAboveTheOnesShownIsInSight() {
        launch()
        compose.onNodeWithTag("searchBar").performClick()
        enterText("searchField", "Marie")
        waitForText("Marie-Luise-Nikuta-Platz")
        enterText("searchField", "Rudolfplatz", replace = true)
        compose.waitUntil(20_000) { vm().ui.value.results.size > 1 }
        compose.waitForIdle()
        assertEquals("Rudolfplatz", vm().ui.value.results.first().name)
        // the first row, not only the field's text
        compose.onNodeWithTag("searchResults").onChildren().onFirst().assertTextContains("Rudolfplatz")
    }

    @Test
    fun placeTimeUsesOneRequestedRouteAndExpiresWhenThePhoneMoves() {
        launch()
        searchAndChoose("Rudolfplatz")
        waitForTag("placeTimeRequest")
        val requests = fakeHttp().routeRequests
        assertTrue(requests.isEmpty())
        tap("placeTimeRequest")
        waitForTag("placeTimeResult")
        compose.onNodeWithTag("placeTimeResult")
            .assertTextEquals("${app.getString(R.string.vehicleCar)} · 7 ${app.getString(R.string.minAbbr)}")
        assertEquals(Panel.PLACE, vm().ui.value.panel)
        saveScreen("place-time")

        val location = app.container.location as FakeLocation
        runBlocking { location.moveTo(TRAM_STOP) }
        waitForTag("placeTimeRequest")
        compose.onNodeWithTag("placeTimeResult").assertDoesNotExist()
        assertEquals(1, requests.size)
    }

    @Test
    fun translatedPlaceCardShowsTheLocalNameWithTheTitle() {
        launch()
        searchAndChoose("Berlin Zoo")
        waitForTag("placePanel")
        val onCard = hasAnyAncestor(hasTestTag("placePanel"))
        compose.onNode(hasText("Berlin Zoo") and onCard).assertIsDisplayed()
        compose.onNode(hasText("Zoo Berlin") and onCard).assertIsDisplayed()
    }

    @Test
    @RecordedOnly("holds the search reply until the finger is on a downloaded result")
    fun aDownloadedPlaceCanBeChosenAsTheServerReplies() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val dir = File(app.cacheDir, "region-search").apply { mkdirs() }
        val region = OfflineRegion("tuebingen", "Tübingen", listOf(9.0, 48.5, 9.1, 48.6), 5, 7, "1")
        val index = File(dir, "${region.files}.search.sqlite")
        File("src/test/resources/fixtures/offline/tuebingen-mitte.search.sqlite").copyTo(index)
        File(dir, "${region.files}.pmtiles").writeText("map!!")
        File(dir, "${region.files}.routing.tar").writeText("routing")
        File(dir, "installed.json").writeText(encodeRegions(listOf(region.copy(searchBytes = index.length(), searchFormat = 2))))

        val reply = CompletableDeferred<Unit>()
        val recorded = fakeHttp()
        val server = object : Http by recorded {
            override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse {
                if (path != "/api/search/api") return recorded.get(path, query)
                // Keep the gate even if the device takes longer than the search timeout to draw.
                withContext(NonCancellable) { reply.await() }
                return HttpResponse(200, """{"type":"FeatureCollection","features":[]}""")
            }
        }
        instrumentation.runOnMainSync {
            app.containerOverride = AppContainer(app, server, FakeLocation(LngLat(9.0536, 48.5203)), onlineOverride = true, offlineDirOverride = dir)
        }
        try {
            launch()
            compose.onNodeWithTag("searchBar").performClick()
            enterText("searchField", "Stiftskirche")
            waitForText(app.getString(R.string.searchRegionsPending))
            compose.onNodeWithText(app.getString(R.string.noResults)).assertDoesNotExist()
            // a letter deleted and typed again: the rows never go
            val model = vm()
            instrumentation.runOnMainSync {
                for (text in listOf("Stiftskirch", "Stiftskirche")) {
                    model.onQueryChange(text)
                    assertEquals(text, model.regionSuggestions.preview.value?.key?.text)
                }
            }
            val rows = checkNotNull(model.regionSuggestions.preview.value)
            assertEquals("W29274390", rows.places.first().id)
            val row = scrollToInSheet(hasText(rows.places.first().name))
            saveScreen("search-regions")
            row.performTouchInput { down(center) }
            reply.complete(Unit)
            compose.waitUntil("the reply is waiting for the touch to end", 10_000) { rows.touched.subscriptionCount.value > 0 }
            row.performTouchInput { up() }
            waitForTag("placePanel")
            assertEquals("W29274390", vm().ui.value.place?.id)
        } finally {
            reply.complete(Unit)
        }
    }

    @Test
    fun searchOpensThePlaceCardAndThePlaceCanBeSaved() {
        launch()
        searchAndChoose("Rudolfplatz")
        waitForTag("placePanel")
        compose.onNodeWithTag("directionsButton").assertIsDisplayed()
        // an empty star until it is saved, a filled one from then on
        assertEquals(1, shown("starEmpty"))
        tap("saveButton")
        compose.waitUntil(5_000) { app.container.places.places.value.saved.size == 1 }
        compose.waitUntil(5_000) { shown("starFilled") == 1 }
        assertEquals(0, shown("starEmpty"))
        // its note is folded into a chip until asked for
        assertEquals(0, shown("placeNote"))
        tap("addNote")
        waitForTag("placeNote")
        // looked at: first among the recent places too
        assertEquals("Rudolfplatz", app.container.places.places.value.recent.first().name)

        tap(hasText(app.getString(R.string.home)))
        compose.waitUntil(5_000) { app.container.places.places.value.saved.first().label == PlaceLabel.HOME }

        // The link spells the OSM id differently from search. Edits still go to the saved place.
        val places = app.container.places.places
        val saved = places.value.saved.single()
        val link = placeLink("https://maps.example.org", saved.place)
        pressBack()
        waitForTag("searchBar")
        scenario!!.onActivity { ViewModelProvider(it)[AppViewModel::class.java].onIncoming(checkNotNull(placeLinkIn(link))) }
        waitForTag("placePanel")
        assertEquals(1, shown("starFilled"))
        tap("addNote")
        enterText("placeNote", "Meet here")
        compose.waitUntil(5_000) { places.value.saved == listOf(saved.copy(note = "Meet here")) }
        tap("saveButton")
        compose.waitUntil(5_000) { places.value.saved.isEmpty() }
        waitForText(app.getString(R.string.placeRemoved, saved.place.name))
        tap("saveButton")
        waitForTag("addNote")
        compose.onNodeWithText(app.getString(R.string.undo)).performClick()
        compose.waitUntil(5_000) { places.value.saved.singleOrNull()?.note == "Meet here" }
        compose.onNodeWithTag("placeNote").assertTextContains("Meet here")
        pressBack()
        waitForTag("searchBar")
        assertEquals("Meet here", places.value.saved.single().note)
    }

    @Test
    fun aFullListTakesNoNewPlaceAndSaysSo() {
        val mine = List(MAX_SAVED) { i -> SavedPlace(Place(id = "saved$i", name = "P$i", lngLat = LngLat(6.9, 50.9))) }
        app.container.places.update { it.copy(saved = mine) }
        launch()
        searchAndChoose("Rudolfplatz")
        waitForTag("placePanel")
        tap("saveButton")
        waitForText(app.getString(R.string.savedFull, MAX_SAVED.toString()))
        assertEquals(1, shown("starEmpty"))
        assertEquals(mine, app.container.places.places.value.saved)
    }

    @Test
    fun anAttractionShowsItsAdmissionAndLinksToThePrices() {
        launch()
        val model = vm()
        val zoo = Place(
            "W9393789", "Berlin Zoo", LngLat(13.3392306, 52.5084494), address = "Hardenbergplatz 8, 10787 Berlin",
            category = "tourism=zoo", osmType = "way", osmId = 9393789,
            tags = mapOf("fee" to "yes", "website" to "https://www.zoo-berlin.de/"),
        )
        compose.runOnIdle { model.showPlace(zoo) }
        waitForTag("placePanel")
        scrollToInSheet(hasText(app.getString(R.string.checkPrices, "zoo-berlin.de"), substring = true))
            .assert(hasText(app.getString(R.string.admissionPaid), substring = true)).assertHasClickAction()
        saveScreen("admission")
    }

    @Test
    fun openingHoursChangeAtTheMinuteBoundaryAndOnReturn() {
        app.container.clock = { ofThatDay("17:00") - 1_000 } // 17:59:59 in Cologne
        launch()
        val model = vm()
        val shop = Place("N42", "Market", COLOGNE, category = "shop=supermarket", tags = mapOf("opening_hours" to "09:00-18:00"))
        compose.runOnIdle { model.showPlace(shop) }
        waitForTag("openState")
        val status = scrollToInSheet("openState")
        status.assertTextContains(app.getString(R.string.openNow), substring = true)
        clock("17:00")
        // The shared timer runs on the main looper, independently of Compose's frame clock.
        shadowOf(android.os.Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(1))
        status.assertTextContains(app.getString(R.string.closedNow), substring = true)

        scenario!!.moveToState(Lifecycle.State.CREATED)
        app.container.clock = { ofThatDay("08:01") + 86_400_000 } // 09:01 the following morning
        scenario!!.moveToState(Lifecycle.State.RESUMED)
        status.assertTextContains(app.getString(R.string.openNow), substring = true)
    }

    @Test
    fun seasonalHoursShowTheStatusAndOpenTheWeekOnThePlaceCard() {
        launch()
        val model = vm()
        val hours = "Oct 28-Feb 25 Mo-Su,PH 09:00-16:30; Feb 26-Mar 24 Mo-Su,PH 09:00-18:00; " +
            "Mar 26-Sep 22 Mo-Su,PH 09:00-18:30; Sep 23-Oct 27 Mo-Su,PH 09:00-18:00"
        val zoo = Place(
            "W9393789", "Berlin Zoo", LngLat(13.3392306, 52.5084494), address = "Hardenbergplatz 8, 10787 Berlin",
            category = "tourism=zoo", tags = mapOf("opening_hours" to hours),
        )
        compose.runOnIdle { model.showPlace(zoo) }
        waitForTag("openState")
        scrollToInSheet("openState").assert(hasText("·", substring = true))
        saveScreen("seasonal-hours")
        tap(hasText("Oct 28-Feb 25", substring = true))
        waitForTag("weekHours")
    }

    @Test
    fun castleCardShowsVisitorAccessAndItsSource() {
        launch()
        val model = vm()
        val castle = Place(
            "R1252853", "Vaduz Castle", LngLat(9.5245157, 47.1395686),
            address = "Fürst-Franz-Josef-Strasse 150, 9490 Vaduz, Liechtenstein",
            category = "historic=castle", tags = mapOf("access" to "private"),
        )
        compose.runOnIdle { model.showPlace(castle) }
        waitForTag("placePanel")
        scrollToInSheet(hasText(app.getString(R.string.accessPrivate))).assert(hasText("OpenStreetMap")).assertHasClickAction()
        saveScreen("visitor-access")
    }

    @Test
    @RecordedOnly("the museum directory")
    fun searchInsideAVenueKeepsItsFiltersWhenReturningFromAResult() {
        launch()
        val vm = vm()
        val museum = Place("W101", "City Museum", COLOGNE, category = "tourism=museum", osmType = "way", osmId = 101)
        compose.runOnIdle { vm.showPlace(museum) }
        tap("atThisPlaceAll")
        enterText("directorySearch", "garden")
        compose.onNodeWithText("The Terrace").assertDoesNotExist()
        saveScreen("venue-directory")
        tap("floorPlan")
        compose.waitUntil(15_000) { onMap { map, _ -> map.cameraPosition.zoom >= 17 } }
        saveScreen("venue-floor")
        if (!panelBesideMap()) {
            val panel = compose.onNodeWithTag("panel").fetchSemanticsNode().boundsInRoot
            val screen = compose.onNodeWithTag("root").fetchSemanticsNode().boundsInRoot
            assertTrue("Directory covers too much of the map: $panel on $screen", panel.top > screen.height / 2)
            compose.onNodeWithContentDescription(app.getString(R.string.expandPanel)).performClick()
        }
        compose.onNodeWithTag("directorySearch").assertIsDisplayed().assertIsNotFocused().assertTextContains("garden")
        tap(hasText(app.getString(R.string.addPlaceFood)))
        waitForText("Garden Café")
        compose.onNodeWithText("Garden 1").assertDoesNotExist()
        tap(hasText("Garden Café"))
        waitForTag("placePanel")
        assertEquals("Garden Café", vm.ui.value.place?.name)
        pressBack()
        compose.onNodeWithTag("directorySearch").assertTextContains("garden")
        compose.onNodeWithText("Garden 1").assertDoesNotExist()
        compose.onNodeWithText("Garden Café").assertIsDisplayed()
        assertTrue(fakeHttp().searchAsked.isEmpty())
        tap("floorPlan")
        pressBack()
        waitForTag("atThisPlaceAll")
        assertFalse(vm.ui.value.collapsed)
        assertEquals(museum.id, vm.ui.value.place?.id)
    }

    @Test
    fun pausingRecentPlacesKeepsEarlierEntriesAndStillLetsYouSave() {
        val dom = Place("node/2", "Kölner Dom", LngLat(6.9583, 50.9413))
        val places = app.container.places
        places.update { it.copy(recent = listOf(dom)) }
        app.container.settings.update { it.copy(simulate = true) }
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        tap(hasText(app.getString(R.string.rememberRecent)))
        assertFalse(Settings(app).prefs.value.rememberRecent)
        pressBack()
        waitForTag("searchBar")

        searchAndChoose("Rudolfplatz")
        tap("saveButton")
        compose.waitUntil(5_000) { places.places.value.saved.singleOrNull()?.place?.name == "Rudolfplatz" }
        tap("directionsButton")
        waitForTag("route-0")
        tap("startButton")
        waitForTag("navFooter")
        assertEquals(listOf(dom), places.places.value.recent)
    }

    @Test
    fun aPlusCodeInSearchIsASpotWhoseCardShowsTheCode() {
        launch()
        // a short code alone needs a spot to be near: the map's, once it has drawn
        waitForMapCenter()
        // a short code alone is found near the user, with no request; it runs every regex of
        // PlusCode.kt on the device's ICU engine, which differs from the JVM's (a crash once)
        searchAndChoose("F9VQ+93")
        waitForTag("placePanel")
        scrollToInSheet("plusCode").assert(hasText("F9VQ+93", substring = true))
    }

    @Test
    fun aRemovedSavedPlaceComesBackWithUndo() {
        val cafe = Place("node/1", "Café Reichard", LngLat(6.9566, 50.9413), address = "Unter Fettenhennen 11, Köln")
        val dom = Place("node/2", "Kölner Dom", LngLat(6.9583, 50.9413))
        app.container.places.update {
            it.copy(saved = listOf(SavedPlace(cafe, PlaceLabel.WORK), SavedPlace(dom)), recent = listOf(dom))
        }
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.savedPlaces)).performClick()
        waitForTag("savedList")
        compose.onNodeWithContentDescription(app.getString(R.string.removePlace, cafe.name)).performClick()
        compose.waitUntil(5_000) { app.container.places.places.value.saved.map { it.place.id } == listOf(dom.id) }
        waitForText(app.getString(R.string.placeRemoved, cafe.name))
        compose.onNodeWithText(app.getString(R.string.undo)).performClick()
        // back where it was, with its label
        compose.waitUntil(5_000) { app.container.places.places.value.saved == listOf(SavedPlace(cafe, PlaceLabel.WORK), SavedPlace(dom)) }

        tap(hasText(app.getString(R.string.clearRecent)))
        compose.waitUntil(5_000) { app.container.places.places.value.recent.isEmpty() }
        waitForText(app.getString(R.string.recentCleared))
        compose.onNodeWithText(app.getString(R.string.undo)).performClick()
        compose.waitUntil(5_000) { app.container.places.places.value.recent == listOf(dom) }
    }

    /** Resize just this activity's map, with a status bar and three-button navigation. */
    private fun resizeMap(width: Int, height: Int, fontScale: Float = 1f, fold: Fold? = null, locale: String? = null) {
        val vm = vm()
        scenario!!.onActivity { activity ->
            activity.setContent {
                val size = DeviceConfigurationOverride.ForcedSize(DpSize(width.dp, height.dp))
                DeviceConfigurationOverride(size then DeviceConfigurationOverride.FontScale(fontScale)) {
                    // ForcedSize can round 600 dp down to 599.79 dp and give us a bottom sheet.
                    // All these widths are multiples of 4 dp. Fit a whole number of pixels per 4 dp.
                    val density = Density((LocalDensity.current.density * 4).toInt() / 4f, fontScale)
                    val bars = with(density) {
                        WindowInsetsCompat.Builder()
                            .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, 24.dp.roundToPx(), 0, 0))
                            .setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(0, 0, 0, 48.dp.roundToPx()))
                            .build()
                    }
                    val insets = DeviceConfigurationOverride.WindowInsets(bars)
                    DeviceConfigurationOverride(if (locale == null) insets else insets then DeviceConfigurationOverride.Locales(LocaleList(locale))) {
                        // The inset override creates a new Android view with its own density.
                        CompositionLocalProvider(LocalDensity provides density) {
                            Box(Modifier.requiredSize(width.dp, height.dp)) {
                                OwmTheme(ThemeChoice.LIGHT) { OwmScreen(vm, fold = fold, requestLocation = {}) }
                            }
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        val root = compose.onNodeWithTag("root").fetchSemanticsNode()
        val density = root.layoutInfo.density
        assertEquals(width.toFloat(), root.size.width / density.density, 0f)
        assertEquals(height.toFloat(), root.size.height / density.density, 1f)
        assertEquals(fontScale, density.fontScale, 0.01f)
    }

    @Test
    @org.robolectric.annotation.Config(qualifiers = "+de")
    fun preTripFooterKeepsTheArrivalAndActionsReadable() {
        fakeHttp().routeFixture = "route/koeln-walk-de.json"
        val trip = "https://openwebmap.org/?dir=;6.9745,50.948&names=|Rheinpark&mode=pedestrian"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        waitForTag("routeSummary")

        // The semantics still contain the full text when only "Sta…" is drawn.
        fun readable(tag: String, text: String) {
            val label = hasAnyAncestor(hasTestTag(tag)) and hasText(text, substring = true)
            val node = compose.onNode(label, useUnmergedTree = true).assertIsDisplayed().fetchSemanticsNode()
            val layouts = mutableListOf<TextLayoutResult>()
            node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
            val layout = layouts.single()
            assertFalse("$tag truncated: ${layout.layoutInput.text}", layout.multiParagraph.didExceedMaxLines)
            assertTrue("$tag clipped", node.boundsInRoot.height + 1 >= layout.size.height)
        }
        resizeMap(600, 960, fontScale = 1.3f)
        readable("routeSummary", "Ankunft")
        readable("startButton", "Starten")
        readable("stepsButton", "Schritte")
        saveScreen("footer-walk")

        app.container.settings.update { it.copy(simulate = true) }
        TimeZone.setDefault(TimeZone.getTimeZone("Europe/London"))
        resizeMap(600, 960, fontScale = 2f)
        readable("routeSummary", "Ortszeit")
        readable("startButton", "Start (simuliert)")
        readable("stepsButton", "Schritte")
        saveScreen("footer-simulated")
    }

    @Test
    fun shortHomeKeepsMapButtonsBelowShortcutsEvenWithLayers() {
        launch()
        val layers = compose.onNodeWithContentDescription(app.getString(R.string.layers))
        val credits = compose.onNodeWithTag("mapCredits")
        val locate = compose.onNodeWithTag("locate")
        fun checkControls(name: String) {
            val root = compose.onNodeWithTag("root").fetchSemanticsNode()
            val dp = root.layoutInfo.density.density
            val chips = compose.onNodeWithText(app.getString(R.string.restaurant)).fetchSemanticsNode().boundsInRoot
            val buttons = listOf(credits, layers, locate).map {
                val bounds = it.assertIsDisplayed().assertHasClickAction().fetchSemanticsNode().boundsInRoot
                assertTrue("$name: clipped button $bounds", bounds.width >= 48 * dp - 1 && bounds.height >= 48 * dp - 1)
                assertTrue("$name: button over shortcuts or navigation", bounds.top >= chips.bottom && bounds.bottom <= root.boundsInRoot.bottom - 48 * dp + 1)
                bounds
            }
            assertTrue(buttons.zipWithNext().none { (a, b) -> a.overlaps(b) })
            saveScreen(name)
        }
        resizeMap(568, 320)
        checkControls("home-568x320")
        resizeMap(500, 280)
        checkControls("home-500x280")
        resizeMap(500, 264)
        checkControls("home-500x264")
        layers.performClick()
        tap("layerRadar")
        Espresso.pressBack()
        waitForTag("radarPlay")
        compose.onNodeWithTag("radarPlay").assertIsDisplayed().assertHasClickAction()
        checkControls("home-500x264-radar")
        credits.performClick()
        waitForText(app.getString(R.string.mapCredits))
        Espresso.pressBack()
        locate.performClick()
        assertTrue(vm().ui.value.following)

        layers.performClick()
        tap("layerAir")
        Espresso.pressBack()
        waitForTag("airLegend")
        for ((width, height) in listOf(800 to 360, 640 to 390)) {
            resizeMap(width, height)
            for (tag in listOf("airLegend", "radarBar")) scrollToInSheet(tag)
            compose.onNodeWithTag("radarPlay").assertIsDisplayed().assertHasClickAction()
            checkControls("home-${width}x$height-layers")
        }
        layers.performClick()
        tap("layerAir")
        tap("layerRadar")
        Espresso.pressBack()
        compose.onNodeWithTag("airLegend").assertDoesNotExist()
        compose.onNodeWithTag("radarBar").assertDoesNotExist()
    }

    @Test
    fun largeLegendsStayClearOfThePlacePanel() {
        app.container.settings.update { it.copy(radar = true, layers = it.layers.copy(air = true)) }
        launch()
        // Equal columns used to leave the last letter of “Moderate” on its own line.
        for (scale in listOf(1f, 1.5f)) {
            resizeMap(320, 640, fontScale = scale)
            val label = scrollToInSheet(hasText(app.getString(R.string.airModerate))).fetchSemanticsNode()
            val layouts = mutableListOf<TextLayoutResult>()
            label.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
            assertEquals(1, layouts.single().lineCount)
            assertFalse(layouts.single().hasVisualOverflow)
        }

        val vm = vm()
        scenario!!.onActivity { vm.onMapLongPress(COLOGNE) }
        waitForTag("placePanel")
        resizeMap(600, 960, fontScale = 1.5f)
        val panel = compose.onNodeWithTag("panel").assertIsDisplayed().assertHeightIsEqualTo(960.dp).fetchSemanticsNode().boundsInRoot
        for (tag in listOf("airLegend", "radarBar")) {
            val legend = compose.onNodeWithTag(tag).assertIsDisplayed().fetchSemanticsNode().boundsInRoot
            assertFalse("$tag covers the panel", legend.overlaps(panel))
        }
        saveScreen("place-600x960")
        resizeMap(320, 560, fontScale = 1.5f)
        compose.onNodeWithTag("locate").assertDoesNotExist()
        val directions = scrollToInSheet("directionsButton")
        saveScreen("place-320x560")
        directions.performClick()
        waitForTag("directionsPanel")
    }

    @Test
    fun hiddenMapButtonsLeaveTheDirectionsFooterReachable() {
        app.container.settings.update { it.copy(simulate = true) }
        val link = "https://openwebmap.org/?dir=13.3777,52.51627;13.428,52.509&names=Brandenburg%20Gate%7COstbahnhof&mode=auto"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        waitForTag("startButton")
        fun checkFooter(name: String) {
            val root = compose.onNodeWithTag("root").fetchSemanticsNode()
            val dp = root.layoutInfo.density.density
            compose.onNodeWithTag("locate").assertDoesNotExist()
            for (tag in listOf("startButton", "stepsButton")) {
                val bounds = compose.onNodeWithTag(tag).assertIsDisplayed().assertHasClickAction().fetchSemanticsNode().boundsInRoot
                assertTrue("$name: $tag cut off", bounds.height >= 48 * dp - 1 && bounds.bottom <= root.boundsInRoot.bottom - 48 * dp + 1)
            }
            saveScreen(name)
        }
        resizeMap(800, 360)
        checkFooter("route-800x360")
        resizeMap(568, 320, fontScale = 1.5f)
        checkFooter("route-568x320")
        compose.onNodeWithTag("stepsButton").performClick()
        waitForTag("steps")
        pressBack()
        compose.onNodeWithTag("startButton").performClick()
        waitForTag("navBanner")
    }

    @Test
    @RecordedOnly("the recorded drive ends at Rudolfplatz, 300 m east of the pin")
    fun theLastStepShowsTheGapToTheDestinationEvenWhenTheStartIsFartherAway() {
        val link = "https://openwebmap.org/?dir=6.95,50.9413;6.93654,50.936596&mode=auto"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        tap("stepsButton")
        waitForTag("steps")
        val end = app.getString(R.string.routeEndsShort, "300 m")
        compose.onNodeWithTag("steps").performScrollToNode(hasText(end))
        tap(hasText(end))
        waitForTag("stepPreview")
        compose.onNodeWithText(end).assertIsDisplayed()
    }

    @Test
    fun previewTurnsFromSteps() {
        val link = "https://openwebmap.org/?dir=6.9583,50.9413;6.940605,50.936596&mode=auto"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        tap("stepsButton")
        waitForTag("steps")
        val model = vm()
        val route = model.ui.value.route!!
        fun checkTurn(index: Int, road: String) {
            val at = route.shape[route.maneuvers[index].beginShapeIndex]
            compose.onNodeWithText(road, substring = true).assertIsDisplayed()
            compose.waitUntil(15_000) {
                onMap { map, _ ->
                    val target = map.cameraPosition.target ?: return@onMap false
                    map.cameraPosition.zoom >= 17 && distanceM(at, LngLat(target.longitude, target.latitude)) < 1
                }
            }
            // (that its marker is drawn there: AppDeviceTest.aTurnPreviewedFromStepsIsMarkedOnTheMap)
            val turn = onMap { map, _ -> map.projection.toScreenLocation(org.maplibre.android.geometry.LatLng(at.lat, at.lon)) }
            val panel = compose.onNodeWithTag("stepPreview").fetchSemanticsNode().boundsInWindow
            assertFalse("the panel covers the turn: $turn in $panel", panel.contains(Offset(turn.x, turn.y)))
        }
        tap(hasText("Komödienstraße", substring = true))
        waitForTag("stepPreview")
        checkTurn(1, "Komödienstraße")
        compose.onNodeWithText(app.getString(R.string.stepLength, "20 m")).assertIsDisplayed()
        saveScreen("turn-preview")
        tap(hasContentDescription(app.getString(R.string.nextStep)))
        checkTurn(2, "Tunisstraße")
        tap("streetChip")
        waitForTag("streetNone")
        assertEquals(route.shape[route.maneuvers[2].beginShapeIndex], model.ui.value.street?.at)
        // Not the back key: the viewer's window may not have the focus yet.
        compose.onNodeWithContentDescription(app.getString(R.string.close)).performClick()
        waitForTag("stepPreview")
        pressBack()
        waitForTag("steps")
        compose.onNodeWithText("Komödienstraße", substring = true).assertIsDisplayed()
        pressBack()
        waitForTag("startButton")
        compose.waitUntil(15_000) { onMap { map, _ -> map.cameraPosition.zoom <= 16 } }
    }

    private fun pickTripDate(day: java.time.ZonedDateTime) {
        tap("tripDate")
        compose.runOnIdle {
            val dialog = ShadowDialog.getLatestDialog() as DatePickerDialog
            dialog.updateDate(day.year, day.monthValue - 1, day.dayOfMonth)
            dialog.getButton(DialogInterface.BUTTON_POSITIVE).performClick()
        }
        compose.waitForIdle()
    }

    @Test
    @RecordedOnly("the recorded 402-second drive and its three estimates")
    fun leaveNowFollowsTheClockInDirectionsAndSteps() {
        clock("12:12")
        val trip = "https://openwebmap.org/?dir=;6.9399,50.9362&names=|Rudolfplatz&mode=auto"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        waitForTag("route-0")
        // As in the comparison rows below, the clock keeps AM/PM with the time.
        fun arrival(utc: String) = hasText(at(utc).replace(' ', '\u00a0'), substring = true)
        compose.onNodeWithTag("routeSummary").assert(arrival("12:18"))
        clock("12:13")
        shadowOf(android.os.Looper.getMainLooper()).idleFor(java.time.Duration.ofMinutes(1))
        for (tag in listOf("routeSummary", "routeClock")) {
            compose.onNodeWithTag(tag).assert(arrival("12:19"))
        }

        tap("stepsButton")
        fun compare() {
            tap("compareDepartures")
            val duration = "7 ${app.getString(R.string.minAbbr)}"
            compose.waitUntil(20_000) { compose.onAllNodesWithText(duration, useUnmergedTree = true).fetchSemanticsNodes().size == 4 }
        }
        fun rows() = compose.onAllNodesWithText(" – ", substring = true, useUnmergedTree = true).fetchSemanticsNodes()
            .map { it.config[SemanticsProperties.Text].single().text.replace('\u00a0', ' ') }
        fun resume(utc: String) {
            scenario!!.moveToState(Lifecycle.State.CREATED)
            clock(utc)
            scenario!!.moveToState(Lifecycle.State.RESUMED)
            compose.waitForIdle()
        }
        compare()
        val asked = fakeHttp().routeRequests.size
        val opened = rows()
        assertTrue(opened.first().endsWith("${at("12:13")} – ${at("12:19")}"))
        resume("12:32")
        assertTrue(rows().first().endsWith("${at("12:32")} – ${at("12:38")}"))
        assertEquals(opened.drop(1), rows().drop(1))

        // The first later departure is due. Only another tap asks for new estimates.
        resume("12:43")
        assertTrue(rows().isEmpty())
        assertEquals(asked, fakeHttp().routeRequests.size)
        compare()
        assertTrue(rows()[1].endsWith("${at("13:13")} – ${at("13:19")}"))
        assertEquals(asked + 3, fakeHttp().routeRequests.size)
    }

    @Test
    fun streetStepErrorLeavesBothArrowsClear() {
        org.robolectric.RuntimeEnvironment.setFontScale(1.3f)
        launch()
        val model = vm()
        // FakeHttp serves the picture but has no entry for either neighbour.
        val picture = StreetPicture(
            id = "2", collection = "sequence", lngLat = listOf(6.96, 50.94),
            url = "/api/places/v1/image/panorama", sourceUrl = "https://api.panoramax.xyz/",
            prev = StreetPictureRef("sequence", "1"), next = StreetPictureRef("sequence", "3"),
        )
        compose.runOnIdle { model.openViewpoint(picture, app.container.settings.serverUrl) }
        waitForTag("streetPhoto")
        compose.onNodeWithTag("streetNext").performClick()
        waitForTag("streetError")
        compose.onNodeWithTag("streetPhoto").assertIsDisplayed()
        val error = compose.onNodeWithTag("streetError").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        for (tag in listOf("streetPrev", "streetNext")) {
            val arrow = compose.onNodeWithTag(tag).assertIsEnabled().fetchSemanticsNode().boundsInRoot
            assertFalse("$tag covers the error", arrow.overlaps(error))
        }
    }

    @Test
    fun pickTheTripDateBeforeTheTime() {
        // Keep the app's clock inside the system date picker's range.
        val now = java.time.ZonedDateTime.now().withHour(10).withMinute(15).withSecond(0).withNano(0)
        app.container.clock = { now.toInstant().toEpochMilli() }
        launch()
        val model = vm()
        scenario!!.onActivity { model.directionsTo(Place("test", "Rudolfplatz", TRAM_STOP)) }
        waitForTag("route-0")
        saveScreen("route-leave-now")

        pickTripDate(now)
        assertNull(model.ui.value.tripTime)
        val tomorrow = now.plusDays(1)
        pickTripDate(tomorrow)
        assertEquals(tomorrow.toInstant().toEpochMilli(), model.ui.value.tripTime)
        assertFalse(model.ui.value.arriveBy)
        tap("whenChip")
        tap("timeNow")
        assertNull(model.ui.value.tripTime)
        compose.onNodeWithTag("tripDate").assertHasClickAction()
    }

    @Test
    @RecordedOnly("checks the time requested from the planner")
    fun switchingToArrivalKeepsTheDayChosenAtDeparture() {
        // At 23:30 in London it's already tomorrow in Paris.
        val today = java.time.LocalDate.now().atTime(23, 30).atZone(java.time.ZoneId.of("Europe/London"))
        app.container.clock = { today.toInstant().toEpochMilli() }
        val link = "https://openwebmap.org/?dir=-0.126,51.5314;2.3553,48.8809&mode=transit"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        val tomorrow = today.plusDays(1)
        pickTripDate(tomorrow)
        tap("whenChip")
        tap("timeArrive")
        compose.runOnIdle {
            val dialog = ShadowDialog.getLatestDialog() as TimePickerDialog
            dialog.updateTime(10, 35)
            dialog.getButton(DialogInterface.BUTTON_POSITIVE).performClick()
        }
        val plans = fakeHttp().planQueries
        compose.waitUntil(10_000) { plans.any { it["arriveBy"] == "true" } }
        val arrival = tomorrow.toLocalDate().atTime(10, 35).atZone(java.time.ZoneId.of("Europe/Paris"))
        assertEquals(arrival.toInstant().toString(), plans.last { it["arriveBy"] == "true" }["time"])
    }

    @Test
    @RecordedOnly("the recorded 402-second drive crosses midnight without a stay")
    fun overnightArrivalDayInTheRouteAndFooter() {
        // Tuesday 23:57 in Cologne to Wednesday 00:03, over New Year.
        val trip = "https://openwebmap.org/?dir=;6.9399,50.9362&names=|Rudolfplatz&mode=auto&at=2030-12-31T22:57:00Z"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        waitForTag("routeSummary")
        val day = java.time.DayOfWeek.WEDNESDAY.getDisplayName(java.time.format.TextStyle.SHORT, java.util.Locale.getDefault())
        compose.onNodeWithTag("routeClock", useUnmergedTree = true).assertTextContains(day, substring = true)
        compose.onNodeWithTag("routeSummary").assertTextContains(day, substring = true)
    }

    @Test
    @RecordedOnly("a scheduled report on the recorded drive")
    fun displayOnlyClosureKeepsTheWarningAndLetsYouTurnAvoidanceOff() {
        fakeHttp().plannedEvents = """{"type":"FeatureCollection","features":[{
            "geometry":{"type":"Point","coordinates":[6.957013,50.941748]},
            "properties":{"id":"notice","kind":"closure","source":"autobahn","title":"Hauptstraße",
            "active":false,"startsAt":"2026-11-27T16:00:00Z"}},{
            "geometry":{"type":"Point","coordinates":[6.952837,50.937787]},
            "properties":{"id":"later","kind":"closure","source":"autobahn","title":"Marktstraße",
            "active":false,"startsAt":"2026-11-27T17:00:00Z","routable":true}}]}"""
        val trip = "https://openwebmap.org/?dir=;6.9399,50.9362&mode=auto&at=2026-11-27T16:10:00Z&avoid=planned"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        waitForTag("plannedOnRoute")
        compose.onNodeWithTag("avoidPlanned").assertIsSelected()
        val model = vm()
        assertEquals(0, model.ui.value.route?.plannedAvoided)
        compose.onNodeWithTag("closuresInfoOnly").assertTextContains(app.getString(R.string.closuresInfoOnly))
        tap("avoidPlanned")
        compose.waitUntil(20_000) { model.ui.value.route?.plannedAvoided == null && model.ui.value.planned.isNotEmpty() }
        waitForTag("plannedOnRoute")
        compose.onNodeWithTag("avoidPlanned").assertDoesNotExist()
        scrollToInSheet(hasText("Hauptstraße"))
        saveScreen("planned-closure-info")

        // An hour later the route also meets a closure the router can use.
        scenario!!.onActivity { model.setTripTime(model.ui.value.tripTime!! + 3_600_000, arriveBy = false) }
        waitForTag("avoidPlanned")
        compose.onNodeWithTag("closuresInfoOnly").assertTextContains(app.getString(R.string.someClosuresInfoOnly))

        // The detour skips Marktstraße. The first report still applies.
        val line = encodePolyline(listOf(COLOGNE, LngLat(6.957013, 50.941748), TRAM_STOP), 6)
        fakeHttp().routeReply = { body ->
            if ("exclude_locations" in body && "6.952837" in body) {
                HttpResponse(200, """{"trip":{"summary":{"length":2,"time":450},"legs":[{"shape":${org.json.JSONObject.quote(line)}}]}}""")
            } else null
        }
        tap("avoidPlanned")
        waitForTag("plannedAvoided")
        waitForTag("closuresInfoOnly")
        assertEquals(listOf("notice"), model.ui.value.planned.map { it.id })
        compose.onNodeWithTag("closuresInfoOnly").assertTextContains(app.getString(R.string.someClosuresInfoOnly))
    }

    @Test
    @RecordedOnly("compares the recorded drive and counts requests to the fake router")
    fun compareDeparturesOnlyWhenAskedAndReuseTheTimes() {
        val trip = "https://openwebmap.org/?dir=;6.9399,50.9362&names=|Rudolfplatz&mode=auto"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        tap("stepsButton")
        waitForTag("compareDepartures")
        fun later(body: String) = "\"date_time\":{\"type\":1" in body
        val http = fakeHttp()
        fun planned() = http.routeRequests.count(::later)
        assertEquals(0, planned())
        // The same recorded 402-second drive for every time, including the selected one.
        val duration = "7 ${app.getString(R.string.minAbbr)}"
        fun rows(text: String) = compose.onAllNodesWithText(text, useUnmergedTree = true).fetchSemanticsNodes().size
        // Hold each answer until we have seen all the earlier ones on screen.
        val replies = List(3) { CompletableDeferred<Unit>() }
        http.routeReply = {
            if (later(it)) replies[planned() - 1].await()
            null
        }
        try {
            tap("compareDepartures")
            for ((i, reply) in replies.withIndex()) {
                compose.waitUntil(20_000) { planned() >= i + 1 }
                assertEquals(i + 1, planned())
                assertEquals(i + 1, rows(duration))
                assertEquals(3 - i, rows(app.getString(R.string.loading)))
                reply.complete(Unit)
            }
        } finally {
            replies.forEach { it.complete(Unit) }
            http.routeReply = null
        }
        fun checkTimes() {
            compose.waitUntil(20_000) { rows(duration) == 4 }
            assertEquals(3, planned())
        }
        checkTimes()
        saveScreen("compare-departures")
        tap("compareDepartures")
        tap("compareDepartures")
        checkTimes()
        // Nor does a look at a turn on the map ask again.
        val turn = SemanticsMatcher("previews a turn") {
            it.config.getOrNull(SemanticsActions.OnClick)?.label == app.getString(R.string.previewStep)
        }
        compose.onNodeWithTag("steps").performScrollToNode(turn)
        compose.onAllNodes(turn).onFirst().performClick()
        waitForTag("stepPreview")
        pressBack()
        waitForTag("steps")
        compose.onNodeWithTag("steps").performScrollToNode(hasTestTag("compareDepartures"))
        checkTimes()
    }

    @Test
    @RecordedOnly("the router finds a drive, fails to answer and confirms no path, in that order")
    fun retryOnlyFailedDepartureEstimates() {
        val trip = "https://openwebmap.org/?dir=;6.9399,50.9362&names=|Rudolfplatz&mode=auto"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        tap("stepsButton")
        val requests = java.util.concurrent.CopyOnWriteArrayList<String>()
        val held = CompletableDeferred<Unit>()
        fakeHttp().routeReply = { body ->
            if ("\"date_time\":{\"type\":1" !in body) null else {
                requests += body
                when (requests.size) {
                    2 -> HttpResponse(502, "")
                    3 -> HttpResponse(400, org.openwebmap.app.testing.fixture("route/error-442.json"))
                    4 -> {
                        held.await()
                        HttpResponse(502, "")
                    }
                    else -> null
                }
            }
        }
        val retry = app.getString(R.string.tryAgain)
        val missing = app.getString(R.string.noDepartureEstimate)
        try {
            tap("compareDepartures")
            waitForText(retry)
            waitForText(app.getString(R.string.stateFailed))
            waitForText(missing)
            assertEquals(3, requests.size)
            tap(hasText(retry))
            compose.waitUntil(20_000) { requests.size == 4 }
            // Reopening during a retry must not start another one.
            tap("compareDepartures")
            tap("compareDepartures")
            compose.onNodeWithText(retry).assertDoesNotExist()
        } finally {
            held.complete(Unit)
        }
        waitForText(retry)
        tap("compareDepartures")
        tap("compareDepartures")
        val duration = "7 ${app.getString(R.string.minAbbr)}"
        compose.waitUntil(20_000) {
            compose.onAllNodesWithText(duration, useUnmergedTree = true).fetchSemanticsNodes().size == 3
        }
        waitForText(missing)
        compose.onNodeWithText(retry).assertDoesNotExist()
        assertEquals(listOf(requests[1], requests[1]), requests.drop(3))
    }

    @Test
    fun internationalRouteShowsTheBorderBesideStartAndWithTheToll() {
        fakeHttp().routeFixture = "route/zuerich-bregenz.json"
        app.container.settings.update { it.copy(simulate = true) }
        val link = "https://openwebmap.org/?dir=8.5402,47.3782;9.7394332,47.5020688&names=Zürich%20HB%7CBregenz%20Bahnhof&mode=auto"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        waitForTag("footerWarning")
        val border = app.getString(R.string.routeCrossesBorder)
        compose.onNodeWithTag("footerWarning").assert(hasContentDescription(border)).assertIsDisplayed()
        compose.onNodeWithTag("startButton").assertIsEnabled()
        scrollToInSheet(hasText(border, substring = true)).assert(hasText(app.getString(R.string.routeHasToll), substring = true))
        saveScreen("route-border")

        // With the buttons on separate rows there may only be room for the warning.
        resizeMap(600, 380, fontScale = 2f)
        compose.onNodeWithTag("footerWarning").assertIsDisplayed()
        compose.onNodeWithTag("routeSummary").performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("startButton").assertIsDisplayed().assertIsEnabled()
        compose.onNodeWithTag("stepsButton").assertIsDisplayed().assertIsEnabled()
    }

    @Test
    fun aMotorwayDespiteThePreferenceIsVisibleBesideStart() {
        fakeHttp().routeFixture = "route/koeln-duesseldorf-alternatives.json"
        app.container.settings.update { it.copy(simulate = true) }
        val link = "https://openwebmap.org/?dir=6.918302,50.951226;6.773406,51.227679&mode=auto&avoid=highways"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        waitForTag("footerWarning")
        compose.onNodeWithTag("startButton").assertIsDisplayed().assertIsEnabled()
        val message = app.getString(R.string.routeUsesMotorway)
        compose.onNodeWithTag("footerWarning").assert(hasContentDescription(message)).assertIsDisplayed()
        saveScreen("route-motorway")
        scrollToInSheet("routeUsesMotorway").assert(hasText(message))
    }

    @Test
    @RecordedOnly("the first ride has a short stretch of alpine path, the next one has none")
    fun mountainPathWarningFollowsTheChosenRide() {
        val http = fakeHttp()
        http.routeFixture = "route/koeln-duesseldorf-alternatives.json"
        val checks = java.util.concurrent.atomic.AtomicInteger()
        http.roadBreakdown = {
            checks.incrementAndGet()
            """{"edges":[{"length":40.635,"sac_scale":1},{"length":0.012,"sac_scale":5,"use":"path"}]}"""
        }
        val link = "https://openwebmap.org/?dir=6.9603,50.9375;6.7735,51.2277&names=Köln%7CDüsseldorf&mode=bicycle"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        waitForTag("footerWarning")
        val warning = app.getString(R.string.bikeMountainPath, "T5 · " + app.getString(R.string.sac5))
        compose.onNodeWithTag("footerWarning").assert(hasContentDescription(warning)).assertIsDisplayed()
        compose.onNodeWithTag("startButton").assertIsEnabled()
        saveScreen("bike-mountain-path")
        scrollToInSheet(hasText(warning)).assertIsDisplayed()
        assertEquals(1, checks.get()) // One trace for the chart and the warning.
        // Losing signal keeps the known grade next to Start.
        app.container.settings.update { it.copy(offline = true) }
        compose.waitUntil(10_000) { vm().ui.value.offline }
        compose.waitForIdle()
        compose.onNodeWithTag("footerWarning").assert(hasContentDescription(warning)).assertIsDisplayed()
        assertEquals(1, shown("routeDifficulty"))
        http.roadBreakdown = {
            checks.incrementAndGet()
            """{"edges":[{"length":40.089,"sac_scale":1}]}"""
        }
        tap("route-1")
        compose.waitUntil(10_000) { shown("footerWarning") == 0 }
        tap("route-0")
        waitForTag("footerWarning")
        compose.onNodeWithTag("footerWarning").assert(hasContentDescription(warning))
        tap("route-1")
        compose.waitUntil(10_000) { shown("footerWarning") == 0 }
        assertEquals(1, checks.get()) // The other ride can only be checked back online.
        app.container.settings.update { it.copy(offline = false) }
        waitForTag("roadSurface")
        assertEquals(0, shown("routeDifficulty"))
        assertEquals(2, checks.get())
    }

    @Test
    fun aWheelchairWalkSaysBesideStartWhatIsNotChecked() {
        // (the same trip without steps: the recorded walk has some, and the footer would say those)
        fakeHttp().routeFixture = "route/koeln-bike.json"
        app.container.settings.update { it.copy(simulate = true) }
        val link = "https://openwebmap.org/?dir=6.9583,50.9413;6.9745,50.948&names=Dom%7CRheinpark&mode=pedestrian&wc=1"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        waitForTag("footerWarning")
        // (the panel's note is out of sight on a phone when the sheet is low: said in full here)
        val unchecked = app.getString(R.string.wheelchairUnchecked)
        compose.onNodeWithTag("footerWarning").assert(hasContentDescription(unchecked)).assertIsDisplayed()
        compose.onNodeWithTag("startButton").assertIsEnabled()
        scrollToInSheet(hasTestTag("wheelchairUnchecked")).assert(hasText(unchecked))
    }

    @Test
    fun foldingShortDirectionsLeavesMapAboveTheWarningAndStart() {
        // A walk planned from elsewhere has both the origin note and the step-free warning.
        fakeHttp().routeFixture = "route/koeln-bike.json"
        val link = "https://openwebmap.org/?dir=6.9583,50.9413;6.9745,50.948&names=Dom%7CRheinpark&mode=pedestrian&wc=1"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        waitForTag("footerWarning")
        resizeMap(500, 264, fontScale = 1.3f)
        val expand = compose.onNodeWithContentDescription(app.getString(R.string.expandPanel))
        if (expand.isDisplayed()) expand.performClick()
        compose.onNodeWithContentDescription(app.getString(R.string.collapsePanel)).performClick()
        expand.assertIsDisplayed()
        val map = boundsOf("panel").top - 24.dp // below the status bar
        assertTrue("Only $map of map left", map >= 48.dp)
        compose.onNodeWithTag("footerWarning").assert(hasContentDescription(app.getString(R.string.wheelchairUnchecked))).assertIsDisplayed()
        val start = boundsOf("startButton")
        assertTrue("Start cut off: $start", start.bottom - start.top >= 47.dp && start.bottom <= 216.dp)
        compose.onNodeWithTag("startsFromHere").performScrollTo().assertIsDisplayed()
        expand.performClick()
        tap("optionsChip")
        waitForTag("optionsCard")
    }

    @Test
    @RecordedOnly("the router fell back to the phone while Android still reports a connection")
    fun localDriveShowsMissingLiveDataBeforeAndAfterStart() {
        fakeHttp().localRoute = true
        launch()
        val model = vm()
        scenario!!.onActivity { model.directionsTo(Place("test", "Rudolfplatz", TRAM_STOP)) }
        waitForTag("startButton")
        compose.onNodeWithTag("offlineBadge").assertDoesNotExist()
        val message = app.getString(R.string.routeOnPhone)
        fun checkNote(parent: String) {
            val node = compose.onNode(hasAnyAncestor(hasTestTag(parent)) and hasText(message), useUnmergedTree = true)
                .assertIsDisplayed().fetchSemanticsNode()
            val layouts = mutableListOf<TextLayoutResult>()
            node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
            assertFalse("The end about closures is cut off in $parent", layouts.single().hasVisualOverflow)
            assertTrue("The warning is clipped in $parent", node.boundsInRoot.height + 1 >= node.size.height)
        }
        checkNote("footerWarning")
        resizeMap(320, 680)
        checkNote("footerWarning")
        compose.onNodeWithTag("startButton").assertIsEnabled().performClick()
        waitForTag("navBanner")
        checkNote("navBanner")
    }

    @Test
    fun planFromTheMapBeforeChoosingADestination() {
        launch()
        compose.onNodeWithTag("locate").performClick()
        assertTrue(vm().ui.value.following)
        val directions = compose.onNodeWithContentDescription(app.getString(R.string.directions))
        val button = directions.assertIsDisplayed().assertHasClickAction().fetchSemanticsNode().boundsInRoot
        val search = compose.onNodeWithTag("searchBar").fetchSemanticsNode().boundsInRoot
        assertTrue("Directions beside search", button.center.y in search.top..search.bottom && !button.overlaps(search))
        saveScreen("map-directions")
        directions.performClick()
        waitForTag("directionsPanel")
        assertFalse(vm().ui.value.following)
        compose.onNodeWithTag("fromField").assertIsDisplayed().assertHasClickAction().assertTextEquals(app.getString(R.string.myLocation))
        compose.onNodeWithTag("toField").assertIsDisplayed().assertTextEquals(app.getString(R.string.to))
        saveScreen("empty-directions")
        compose.onNodeWithTag("toField").performClick()
        waitForTag("searchField")
        assertKeyboardAllowed()
        searchAndChoose("Rudolfplatz", fromHome = false)
        waitForTag("route-0")
        compose.onNodeWithTag("startButton").assertIsDisplayed()

        pressBack()
        waitForTag("searchBar")
        directions.performClick()
        waitForTag("directionsPanel")
        compose.onNodeWithTag("toField").assertTextEquals(app.getString(R.string.to))
        compose.onNodeWithTag("startButton").assertDoesNotExist()
        assertTrue(vm().ui.value.modeTimes.isEmpty())
    }

    @Test
    fun theStartButtonHasItsFullHeightWhenTheRouteAppears() {
        val held = kotlinx.coroutines.CompletableDeferred<Unit>()
        fakeHttp().routesHeld = held
        try {
            launch()
            val vm = vm()
            scenario!!.onActivity { vm.directionsTo(Place("test", "Rudolfplatz", TRAM_STOP)) }
            waitForTag("directionsPanel")
            compose.onNodeWithTag("startButton").assertDoesNotExist()

            // Advance Compose one frame at a time. The network and worker threads
            // can take as long as they need without advancing the footer animation.
            compose.mainClock.autoAdvance = false
            held.complete(Unit)
            runBlocking { withTimeout(10_000) { vm.ui.first { it.routeLoad == RouteLoad.READY } } }
            compose.waitUntil(5_000) {
                compose.mainClock.advanceTimeByFrame()
                shown("route-0") == 1
            }
            val start = compose.onNodeWithTag("startButton").assertIsDisplayed().assertIsEnabled().fetchSemanticsNode()
            assertTrue("Start is clipped on arrival", start.boundsInRoot.height >= 48 * start.layoutInfo.density.density - 1)
        } finally {
            compose.mainClock.autoAdvance = true
            held.complete(Unit)
            fakeHttp().routesHeld = null
        }
    }

    @Test
    fun mapTimesShowBothChoicesAndSelectTheOtherRoute() {
        fakeHttp().routeFixture = "route/koeln-duesseldorf-alternatives.json"
        launch()
        val vm = vm()
        scenario!!.onActivity { vm.directionsTo(Place("test", "Düsseldorf", LngLat(6.775, 51.225))) }
        fun label(i: Int) = compose.onNodeWithTag("routeTime-$i")
        waitForTag("route-1")
        saveScreen("route-times-preview")
        compose.waitUntil("route times above the directions panel", 20_000) { label(0).isDisplayed() && label(1).isDisplayed() }
        val preview = vm.ui.value
        for (i in 0..1) label(i).assertTextEquals(formatDuration(preview.routes[i].timeS, vm.strings))
        val chosen = preview.selectedRoute
        val other = if (chosen == 0) 1 else 0
        label(chosen).assertIsSelected()
        label(other).assertIsNotSelected().performClick()
        label(other).assertIsSelected()
        assertEquals(other, vm.ui.value.selectedRoute)
        scenario!!.onActivity { vm.setCollapsed(true) }
        saveScreen("route-times")
    }

    @Test
    @RecordedOnly("the router is still waiting for the German traffic feed")
    fun incompleteTrafficWarnsThroughStartAndRulesOutDepartureComparisons() {
        fakeHttp().routeCountry = "DE"
        fakeHttp().missingTraffic = "de"
        val trip = "https://openwebmap.org/?dir=;6.9399,50.9362&names=|Rudolfplatz&mode=auto"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        val warning = app.getString(R.string.routeTrafficIncomplete)
        waitForText(warning)
        // The route card can be below the fold. Check the visible words, too:
        // the screen reader gets the full sentence even when Text ends with an ellipsis.
        fun checkWarning(text: Int) {
            compose.onNode(hasContentDescription(warning)).assertIsDisplayed()
            val node = compose.onNodeWithText(app.getString(text), useUnmergedTree = true).assertIsDisplayed().fetchSemanticsNode()
            val layouts = mutableListOf<TextLayoutResult>()
            node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
            val layout = layouts.single()
            assertEquals(app.getString(text).length, layout.getLineEnd(layout.lineCount - 1, visibleEnd = true))
            assertTrue(node.boundsInRoot.height >= node.size.height - 1)
        }
        resizeMap(320, 680)
        checkWarning(R.string.routeTrafficIncompleteShort)
        tap("stepsButton")
        waitForTag("steps")
        waitForText("Komödienstraße")
        compose.onNodeWithTag("compareDepartures").assertDoesNotExist()
        pressBack()
        compose.onNodeWithTag("startButton").performClick()
        waitForTag("navBanner")
        checkWarning(R.string.routeTrafficIncompleteNav)
    }

    @Test
    @RecordedOnly("compares the recorded drive with a closed road")
    fun directionsExplainAClosureEvenWhenTheDetourCostsNoTime() {
        val line = org.openwebmap.app.core.geo.encodePolyline(
            listOf(COLOGNE, LngLat(6.955, 50.945), LngLat(6.945, 50.945), TRAM_STOP), 6,
        )
        fakeHttp().withoutClosures = """{"trip":{"summary":{"length":2,"time":402},"legs":[{"shape":${org.json.JSONObject.quote(line)}}]}}"""
        fakeHttp().comparisonClosures = """{"features":[{"properties":{"id":"a","kind":"closure","active":true,
            "blocking":true,"road":"K1","cause":"constructionWork"},
            "geometry":{"type":"LineString","coordinates":[[6.954,50.945],[6.946,50.945]]}}]}"""
        launch()
        val vm = vm()
        scenario!!.onActivity { vm.directionsTo(Place("test", "Rudolfplatz", TRAM_STOP)) }
        val text = app.getString(R.string.avoidsClosure, "K1") + " · " + app.getString(R.string.causeConstruction)
        // The card's top can be visible while the phone sheet clips its last line.
        waitForTag("avoidedClosure")
        scrollToInSheet("avoidedClosure").assertTextEquals(text)
        compose.onNodeWithTag("noTrafficDelay", useUnmergedTree = true).assertDoesNotExist()
        saveScreen("avoided-closure")
    }

    @Test
    @RecordedOnly("a walk with an elevation profile and enough routes to scroll")
    fun elevationGestureFollowsTheFirstSidewaysMoveAndYieldsToScrolling() {
        fakeHttp().routeFixture = "route/koeln-walk-de.json"
        val link = "https://openwebmap.org/?dir=6.9583,50.9413;6.9745,50.948&names=Dom%7CRheinpark&mode=pedestrian"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        waitForTag("elevationChart")
        val model = vm()
        val readout = scrollToInSheet("elevationReadout")
        val plot = scrollToInSheet("elevationPlot")
        fun reading() = readout.fetchSemanticsNode().config[SemanticsProperties.Text].single().text
        val range = reading()
        plot.performTouchInput { down(center) }
        val middle = reading()
        val dot = model.sketch.value.getValue("elevation").single()
        plot.performTouchInput { up() }

        // Hold after just one move. A second move used to bring the missing reading back.
        plot.performTouchInput { down(Offset(width * 0.1f, center.y)) }
        assertNotEquals(middle, reading())
        plot.performTouchInput { moveTo(center) }
        readout.assertTextEquals(middle)
        assertEquals(dot, model.sketch.value["elevation"]?.single())
        plot.performTouchInput { up() }
        readout.assertTextEquals(range)
        assertNull(model.sketch.value["elevation"])

        val top = plot.fetchSemanticsNode().boundsInRoot.top
        plot.performTouchInput {
            down(center)
            moveBy(Offset(0f, 24.dp.toPx()))
        }
        assertTrue(plot.fetchSemanticsNode().boundsInRoot.top > top)
        readout.assertTextEquals(range)
        assertNull(model.sketch.value["elevation"])
        plot.performTouchInput { up() }
    }

    @Test
    @RecordedOnly("uses the recorded walk and its two alternatives")
    fun returningToAWalkLetsMeStartTheSecondRoute() {
        app.container.settings.update { it.copy(mode = TravelMode.WALK) }
        val http = fakeHttp()
        http.routeFixture = "route/koeln-walk-de.json"
        http.labelsHeld = kotlinx.coroutines.CompletableDeferred(Unit)
        launch()
        val model = vm()
        scenario!!.onActivity { model.directionsTo(Place("park", "Rheinpark", LngLat(6.9745, 50.948))) }
        fun waitForWalk() = compose.waitUntil(10_000) {
            val s = model.ui.value
            s.routeLoad == RouteLoad.READY && s.routes.size == 3 &&
                s.routes.all { it.mode == TravelMode.WALK && "Teststraße" in it.via }
        }
        waitForWalk()
        val walks = model.ui.value.routes
        http.routeFixture = "route/koeln-bike.json"
        tap("mode-BIKE")
        compose.waitUntil(10_000) { model.ui.value.route?.mode == TravelMode.BIKE }
        http.routeFixture = "route/koeln-walk-de.json"
        tap("mode-WALK")
        waitForWalk()
        tap("route-1")
        tap("startButton")
        waitForTag("navBanner")
        assertEquals(walks[1], model.nav.value?.route)
    }

    @Test
    fun compareDrivingEnergyAndSwitchToTheLowerEstimate() {
        app.container.settings.update {
            it.copy(routeOptions = RouteOptions(eco = true, avoidTolls = true, evRangeKm = 200), distanceUnits = DistanceUnits.MILES)
        }
        fakeHttp().routeFixture = "route/koeln-duesseldorf-alternatives.json"
        launch()
        val vm = vm()
        scenario!!.onActivity { vm.directionsTo(Place("test", "Düsseldorf", LngLat(6.775, 51.225))) }
        val locale = java.util.Locale.forLanguageTag(app.container.strings.locale)
        fun amount(value: Double) = String.format(locale, "%.1f", value)
        val less = app.getString(R.string.lessKwh, amount(0.4))
        waitForText(less)
        // Both routes read “25 mi”. The saving must belong to the card it selects.
        val distance = formatDistance(vm.ui.value.routes[0].lengthM, locale, DistanceUnits.MILES)
        val saving = hasText(less, substring = true)
        scrollToInSheet(saving)
            .assert(hasTestTag("route-1")).assertIsNotSelected().assertTextContains(distance)
            .assertTextContains(app.getString(R.string.driveSlower, 7), substring = true)
        compose.onNodeWithTag("route-0").assertIsSelected().assertTextContains(distance)
            .assertTextContains(app.getString(R.string.energyKwh, amount(7.1)), substring = true)
        saveScreen("route-energy")
        tap(saving)
        waitForText(app.getString(R.string.energyKwh, amount(6.8)))
        compose.onNodeWithTag("route-1").assertIsSelected().assertTextContains(app.getString(R.string.energyKwh, amount(6.8)), substring = true)
        compose.onNode(saving).assertDoesNotExist()
        assertTrue(vm.ui.value.ev?.route === vm.ui.value.route)
    }

    @Test
    fun directionsCanStartWhileLabelsLoadAndTheComparisonKeepsTheSelectedEvRoute() {
        app.container.settings.update { it.copy(routeOptions = it.routeOptions.copy(evRangeKm = 200)) }
        val labels = kotlinx.coroutines.CompletableDeferred<Unit>()
        fakeHttp().labelsHeld = labels
        fakeHttp().routeFixture = "route/koeln-duesseldorf-alternatives.json"
        launch()
        val vm = vm()
        scenario!!.onActivity {
            vm.directionsTo(Place("test", "Düsseldorf", LngLat(6.775, 51.225)))
        }
        try {
            // Select as soon as the routes are usable, before waiting for panel animations.
            runBlocking { withTimeout(10_000) { vm.ui.first { it.routes.size >= 2 } } }
            assertTrue(vm.ui.value.routes.first().baselineTimeS == null)
            scenario!!.onActivity { vm.selectRoute(1) }
            val ready = checkNotNull(vm.ui.value.route)
            assertEquals(1, vm.ui.value.selectedRoute)
            compose.waitUntil(10_000) { ready === vm.ui.value.ev?.route }
            labels.complete(Unit)
            compose.waitUntil(10_000) { vm.ui.value.routes.firstOrNull()?.baselineTimeS != null }
            assertEquals(1, vm.ui.value.selectedRoute)
            assertTrue(ready !== vm.ui.value.route)
            assertTrue(ready.shape === vm.ui.value.route?.shape)
            assertTrue(vm.ui.value.route === vm.ui.value.ev?.route)
            // The chosen route takes 2698 s, its own trace without traffic 400 s.
            waitForText(app.getString(R.string.trafficDelay, "38"))
            compose.onNodeWithTag("route-1").assertTextContains(app.getString(R.string.trafficDelay, "38"), substring = true)
            assertNotNull(vm.ui.value.route?.trafficDelayS)
            assertTrue(vm.ui.value.route === vm.ui.value.ev?.route)
            compose.onNodeWithTag("startButton").assertIsEnabled()
        } finally {
            labels.complete(Unit)
            fakeHttp().labelsHeld = null
        }
    }

    @Test
    fun aPhonePreviewKeepsItsDetailsWhenAndroidAutoStartsAndEndsAnotherTrip() {
        val options = RouteOptions()
        val stops = listOf(
            Place("start", "Köln", COLOGNE, isMyLocation = true),
            Place("auto", "Rudolfplatz", LngLat(6.940605, 50.936596)),
        )
        val drive = runBlocking {
            app.container.router.liveRoute(stops.map { it.lngLat }, TravelMode.CAR, options, id = "auto")
        }
        val http = fakeHttp()
        val labels = kotlinx.coroutines.CompletableDeferred<Unit>()
        http.labelsHeld = labels
        http.routeFixture = "route/koeln-duesseldorf-alternatives.json"
        try {
            launch()
            val vm = vm()
            val navigation = app.container.navigation
            scenario!!.onActivity {
                vm.directionsTo(Place("phone", "Düsseldorf", LngLat(6.775, 51.225)))
            }
            runBlocking { withTimeout(10_000) { http.labelsRequested.await() } }
            val preview = checkNotNull(vm.ui.value.route)
            assertNull(preview.baselineTimeS)
            // Auto uses the shared controller directly, leaving the phone's planner open.
            scenario!!.onActivity { navigation.start(drive, stops, options) }
            labels.complete(Unit)
            waitForTag("navBanner")
            compose.waitUntil(10_000) { vm.ui.value.route?.baselineTimeS != null }
            assertTrue(navigation.state.value?.route === drive)
            scenario!!.onActivity { navigation.stop() }
            waitForTag("directionsPanel")
            val restored = checkNotNull(vm.ui.value.route)
            assertTrue(preview.shape === restored.shape)
            assertEquals(listOf("Teststraße"), restored.via)
            assertNotNull(restored.baselineTimeS)
        } finally {
            labels.complete(Unit)
            http.labelsHeld = null
        }
    }

    @Test
    fun startingNavigationCancelsTheOutstandingRoadLabels() {
        app.container.settings.update { it.copy(simulate = true) }
        val http = fakeHttp()
        val labels = kotlinx.coroutines.CompletableDeferred<Unit>()
        http.labelsHeld = labels
        try {
            launch()
            val vm = vm()
            scenario!!.onActivity {
                vm.directionsTo(Place("test", "Rudolfplatz", LngLat(6.940605, 50.936596)))
            }
            runBlocking { withTimeout(10_000) { http.labelsRequested.await() } }
            assertFalse(http.labelsCancelled.isCompleted)
            scenario!!.onActivity { vm.startNavigation() }
            waitForTag("navBanner")
            compose.waitUntil(10_000) { http.labelsCancelled.isCompleted }
            assertNotNull(app.container.navigation.state.value)
            // The notification and Android Auto can stop the trip without
            // going through the phone's Stop button.
            scenario!!.onActivity { app.container.navigation.stop() }
            assertEquals(Panel.HOME, vm.ui.value.panel)
            assertTrue(vm.ui.value.routes.isEmpty())
        } finally {
            labels.complete(Unit)
            http.labelsHeld = null
        }
    }

    @Test
    fun theSignAppearsAfterStartWithoutWaitingForAnotherPosition() {
        val limits = kotlinx.coroutines.CompletableDeferred<Unit>()
        fakeHttp().routeFixture = "route/koeln-duesseldorf-alternatives.json"
        fakeHttp().limitsHeld = limits
        launch()
        val vm = vm()
        scenario!!.onActivity { vm.directionsTo(Place("test", "Düsseldorf", LngLat(6.775, 51.225))) }
        waitForTag("route-0")
        // 396 m along the recorded route, past the car park with no limit in the map.
        val at = checkNotNull(vm.ui.value.route).shape[30]
        runBlocking { (app.container.location as FakeLocation).moveTo(at) }
        tap("startButton")
        waitForTag("navSpeed")
        val sign = compose.onNodeWithContentDescription(app.getString(R.string.speedLimit, 50))
        sign.assertDoesNotExist()
        limits.complete(Unit)
        compose.waitUntil(10_000) { sign.isDisplayed() }
        assertEquals(at, app.container.navigation.state.value?.fix?.lngLat)
    }

    @Test
    fun searchingDuringGuidanceKeepsTheDriveUntilAddStopAndClosesWhenMoving() {
        launch()
        val navigation = app.container.navigation
        val phone = app.container.location as FakeLocation
        val stops = listOf(Place("start", "Ehrenfeld", LngLat(6.9183, 50.9512)), Place("goal", "Koelnmesse", LngLat(6.9805, 50.9423)))
        fakeHttp().routeFixture = "route/koeln-car.json"
        val drive = runBlocking {
            app.container.router.liveRoute(stops.map { it.lngLat }, TravelMode.CAR, RouteOptions(), id = "drive")
        }
        fakeHttp().routeFixture = "route/koeln-car-stop.json"
        runBlocking { phone.moveTo(drive.shape.first()) }
        scenario!!.onActivity { navigation.start(drive, stops, RouteOptions()) }
        fun search() {
            compose.waitUntil(10_000) { navigation.state.value?.canSearchStops == true }
            tap("navSearch")
            enterText("stopQuery", "Köln Hbf")
            compose.onNodeWithTag("stopQuery").performImeAction()
            waitForTag("addDriveStop-0")
            compose.onNodeWithTag("stopDetour-0").assertTextContains("+10", substring = true)
            assertTrue(navigation.state.value?.route === drive)
        }
        search()
        saveScreen("drive-stop-search")
        tap("cancelStopSearch")
        assertEquals(stops, navigation.state.value?.waypoints)
        tap("navSearch")
        waitForTag("stopQuery")
        runBlocking { phone.moveTo(drive.shape.first(), speedMps = 10.0) }
        compose.waitUntil(10_000) { shown("stopQuery") == 0 }
        compose.onNodeWithTag("navSearch").assertIsNotEnabled()
        runBlocking { phone.moveTo(drive.shape.first()) }
        search()
        tap("addDriveStop-0")
        compose.waitUntil(10_000) { shown("stopQuery") == 0 }
        assertEquals(listOf("Köln Hbf", "Koelnmesse"), navigation.state.value!!.waypoints.drop(1).map { it.name })
    }

    @Test
    fun endAndBackReturnToTheChosenRouteAndItsSettings() {
        fakeHttp().routeFixture = "route/koeln-duesseldorf-alternatives.json"
        fakeHttp().trafficEvents = """{"type":"FeatureCollection","features":[{
            "type":"Feature","geometry":{"type":"Point","coordinates":[6.9583,50.9413]},
            "properties":{"id":"closure","source":"autobahn","kind":"closure","title":"Road closed"}}]}"""
        val trip = "https://openwebmap.org/?dir=;6.775,51.225&names=|Düsseldorf&mode=auto&avoid=tolls"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        waitForTag("route-1")
        val vm = vm()
        val other = if (vm.ui.value.selectedRoute == 0) 1 else 0
        tap("route-$other")
        val plan = vm.ui.value
        assertTrue(plan.linkOptions!!.avoidTolls)
        tap("startButton")
        waitForTag("navBanner")
        compose.waitUntil(15_000) { onMap { map, _ -> map.cameraPosition.zoom >= 16.9 } }

        compose.onNodeWithTag("navStop").performClick()
        waitForTag("directionsPanel")
        assertNull(vm.nav.value)
        compose.onNodeWithTag("route-$other").assertIsSelected()
        assertSame(plan.route!!.shape, vm.ui.value.route!!.shape)
        assertEquals(panelBesideMap(), vm.ui.value.sidePanel)
        assertEquals(plan.linkOptions, vm.ui.value.linkOptions)
        if (!panelBesideMap()) assertTrue(vm.ui.value.collapsed)
        compose.waitUntil(15_000) { onMap { map, _ -> map.cameraPosition.zoom < 13 } }

        tap("startButton")
        waitForTag("navBanner")
        compose.waitUntil(15_000) { vm.events.value.any { it.id == "closure" } }
        compose.runOnIdle { vm.openEvent("closure") }
        waitForTag("navEventCard")
        pressBack()
        compose.onNodeWithTag("navEventCard").assertDoesNotExist()
        assertNotNull(vm.nav.value)
        pressBack()
        waitForTag("directionsPanel")
        assertNull(vm.nav.value)
        compose.onNodeWithTag("route-$other").assertIsSelected()
        assertEquals(plan.linkOptions, vm.ui.value.linkOptions)
        pressBack()
        waitForTag("searchBar")
    }

    @Test
    fun directionsThenASimulatedDriveToArrival() {
        app.container.settings.update { it.copy(simulate = true) }
        launch()
        startGuidanceFromSearch()

        waitForTag("navBanner")
        waitForTag("navInstruction")
        compose.onNodeWithTag("navFooter").assertIsDisplayed()
        assertNotNull(app.container.navigation.state.value)
        // 2 km at forty times the route's speed: about ten seconds
        waitForTag("navArrived", timeoutMs = 90_000)
        assertTrue(app.container.navigation.state.value!!.arrived)

        compose.onNodeWithTag("navStop").performClick()
        waitForTag("route-0")
        assertNull(app.container.navigation.state.value)
        assertKeyboardAllowed()
    }

    @Test
    fun northUpFollowsTheDriveAgainAfterRecentring() {
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        tap(hasText(app.getString(R.string.navigationNorthUp)))
        pressBack()
        waitForTag("searchBar")
        startGuidanceFromSearch()

        fun waitForNorthUp(at: LngLat) {
            compose.waitUntil(15_000) {
                onMap { map, _ ->
                    val camera = map.cameraPosition
                    val target = camera.target ?: return@onMap false
                    camera.zoom >= 16.9 && camera.tilt < 0.1 && (camera.bearing < 0.1 || camera.bearing > 359.9) &&
                        distanceM(at, LngLat(target.longitude, target.latitude)) < 2
                }
            }
        }
        val trip = app.container.navigation.state
        compose.waitUntil(15_000) { trip.value?.position != null }
        waitForNorthUp(trip.value!!.position!!)
        val vm = vm()
        // Put the map sideways while following is paused, then use the real recenter button.
        onMap { map, _ ->
            vm.onMapMovedByUser()
            map.moveCamera(org.maplibre.android.camera.CameraUpdateFactory.bearingTo(90.0))
        }
        waitForTag("navRecenter")
        compose.onNodeWithTag("navRecenter").performClick()
        waitForNorthUp(trip.value!!.position!!)
        val next = trip.value!!.route.shape[10]
        runBlocking { (app.container.location as FakeLocation).moveTo(next) }
        waitForNorthUp(next)
        // A fresh Settings instance should read the saved choice back.
        assertTrue(org.openwebmap.app.data.Settings(app).prefs.value.navigationNorthUp)
        saveScreen("navigation-north-up")
    }

    @Test
    @RecordedOnly("moves the phone along the recorded drive")
    fun theBannersHeightAndATapDontCutTheCamerasWayToTheNextPositionShort() {
        launch()
        startGuidanceFromSearch()
        val phone = app.container.location as FakeLocation
        val shape = app.container.navigation.state.value!!.route.shape
        fun isAt(point: LngLat) = onMap { map, _ -> map.cameraPosition.target!! }.let { distanceM(LngLat(it.longitude, it.latitude), point) < 5 }
        compose.waitUntil(15_000) { isAt(COLOGNE) }

        // The first position on the route brings the turn into the banner: it grows a moment later.
        val sentAt = SystemClock.uptimeMillis()
        runBlocking { phone.moveTo(shape.first()) }
        compose.waitUntil(15_000) { isAt(shape.first()) }
        assertTrue("the camera jumped", SystemClock.uptimeMillis() - sentAt >= 500)

        // From there on the car stands still on the screen, until the camera no longer follows it.
        fun rides() = onMap { _, view -> (0 until view.childCount).any { view.getChildAt(it).run { this is VehicleView && isShown } } }
        compose.waitUntil(15_000) { rides() }

        // A tap on the way: no other position comes to set the camera going again.
        val ahead = shape.first { distanceM(shape.first(), it) > 100 }
        val way = ArrayList<LngLat>()
        var tappedAt = 0
        onMap { map, view ->
            view.addOnCameraIsChangingListener {
                map.cameraPosition.target!!.let { way += LngLat(it.longitude, it.latitude) }
                // (all of the way passes before the test can look: each refresh of the screen comes at once here)
                if (way.size == 5) view.post {
                    tappedAt = way.size
                    val now = SystemClock.uptimeMillis()
                    for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
                        val event = MotionEvent.obtain(now, now, action, view.width / 2f, view.height / 2f, 0)
                        view.dispatchTouchEvent(event)
                        event.recycle()
                    }
                }
            }
        }
        runBlocking { phone.moveTo(ahead) }
        compose.waitUntil(15_000) { isAt(ahead) }
        assertTrue("tapped at $tappedAt of ${way.size}", tappedAt in 5 until way.size)
        val steps = way.zipWithNext { from, to -> distanceM(from, to) }
        assertTrue("the camera jumped ${steps.max()} m", steps.max() < 20)
        compose.onNodeWithTag("navOverview").performClick()
        compose.waitUntil(15_000) { !rides() }
        compose.onNodeWithTag("navRecenter").performClick()
        compose.waitUntil(15_000) { rides() }

        // A finger that drags the map gets it, though the camera is set anew in every frame. Android
        // hands out moves at the start of a frame, before the camera's turn.
        onMap { _, view ->
            var frames = 0
            val drag = object : Choreographer.FrameCallback {
                override fun doFrame(nanos: Long) {
                    val action = when (frames++) { 0 -> MotionEvent.ACTION_DOWN; 20 -> MotionEvent.ACTION_UP; else -> MotionEvent.ACTION_MOVE }
                    val now = SystemClock.uptimeMillis()
                    val event = MotionEvent.obtain(now, now, action, view.width / 2f, view.height / 2f + 15 * frames, 0)
                    view.dispatchTouchEvent(event)
                    event.recycle()
                    if (action != MotionEvent.ACTION_UP) Choreographer.getInstance().postFrameCallback(this)
                }
            }
            var started = false
            view.addOnCameraIsChangingListener {
                if (!started) Choreographer.getInstance().postFrameCallback(drag)
                started = true
            }
        }
        runBlocking { phone.moveTo(shape.first { distanceM(ahead, it) > 100 && distanceM(shape[1], it) > 200 }) }
        waitForTag("navRecenter")
        assertFalse(rides())
        compose.onNodeWithTag("navRecenter").performClick()
        compose.waitUntil(15_000) { rides() }

        // The trip ends on the way: neither the car nor the line it has driven stays behind.
        fun driven() = onMap { map, _ ->
            Shadow.extract<ShadowGeoJsonSource>(map.style!!.getSource("owm-route-traveled")).shown?.features().orEmpty().size
        }
        compose.waitUntil(15_000) { driven() == 1 }
        compose.onNodeWithTag("navStop").performClick()
        compose.waitUntil(15_000) { !rides() && driven() == 0 }
    }

    @Test
    fun aWarmPhoneDrawsHalfTheFramesWhileTheMapFollowsTheDrive() {
        launch()
        fun limit() = onMap { _, view -> ReflectionHelpers.getField<NoRenderer>(view, "mapRenderer").maximumFps }
        val power = shadowOf(app.getSystemService(PowerManager::class.java))
        fun thermal(status: Int) = onMap { _, _ -> power.setCurrentThermalStatus(status) }
        onMap { _, view -> shadowOf(view.renderView.display).setRefreshRate(120f) }
        thermal(PowerManager.THERMAL_STATUS_LIGHT)
        compose.waitForIdle()
        assertEquals(Int.MAX_VALUE, limit())
        startGuidanceFromSearch()
        compose.waitUntil(15_000) { limit() == 60 }

        // A finger on the map gets every frame.
        fun touch(action: Int) = onMap { _, view ->
            val now = SystemClock.uptimeMillis()
            val event = MotionEvent.obtain(now, now, action, view.width / 2f, view.height / 2f, 0)
            view.dispatchTouchEvent(event)
            event.recycle()
        }
        touch(MotionEvent.ACTION_DOWN)
        assertEquals(Int.MAX_VALUE, limit())
        touch(MotionEvent.ACTION_UP)
        assertEquals(60, limit())

        // So does a map that doesn't follow the drive.
        compose.onNodeWithTag("navOverview").performClick()
        compose.waitUntil(15_000) { limit() == Int.MAX_VALUE }
        compose.onNodeWithTag("navRecenter").performClick()
        compose.waitUntil(15_000) { limit() == 60 }

        // No longer warm isn't cool yet, that takes a while (FrameLimitTest).
        thermal(PowerManager.THERMAL_STATUS_NONE)
        assertEquals(60, limit())
        compose.onNodeWithTag("navStop").performClick()
        compose.waitUntil(15_000) { limit() == Int.MAX_VALUE }
    }

    @Test
    @RecordedOnly("moves the phone along the recorded drive")
    fun afterArrivingTheVehicleStaysWhereItArrived() {
        launch()
        startGuidanceFromSearch()
        val phone = app.container.location as FakeLocation
        val shape = app.container.navigation.state.value!!.route.shape
        fun rides() = onMap { _, view -> (0 until view.childCount).any { view.getChildAt(it).run { this is VehicleView && isShown } } }
        val end = shape.last()
        runBlocking { phone.moveTo(shape.last { distanceM(it, end) > 60 }, speedMps = 8.0) }
        compose.waitUntil(15_000) { rides() }
        runBlocking { phone.moveTo(end, speedMps = 8.0) }
        waitForTag("navArrived")
        // The banner has another height now: the camera isn't sent after the vehicle again.
        compose.waitForIdle()
        val seen = SystemClock.uptimeMillis()
        compose.waitUntil(15_000) { SystemClock.uptimeMillis() > seen + 1500 }
        assertFalse(rides())
        val symbol = onMap { map, _ -> Shadow.extract<ShadowGeoJsonSource>(map.style!!.getSource("owm-me")).shown!!.features()!!.single().geometry() as Point }
        assertEquals(0.0, distanceM(end, LngLat(symbol.longitude(), symbol.latitude())), 1.0)
    }

    @Test
    @RecordedOnly("moves the phone along the recorded drive")
    fun theVehicleRidesWithFastPositionsAndGoesStraightOnPastAMissedTurn() {
        // (its first corner is a right angle)
        fakeHttp().routeFixture = "route/koeln-car.json"
        launch()
        startGuidanceFromSearch()
        val phone = app.container.location as FakeLocation
        val shape = app.container.navigation.state.value!!.route.shape
        fun rides() = onMap { _, view -> (0 until view.childCount).any { view.getChildAt(it).run { this is VehicleView && isShown } } }
        fun camera() = onMap { map, _ -> map.cameraPosition.target!! }.let { LngLat(it.longitude, it.latitude) }
        fun along(meters: Double) = pointAlong(shape, cumulative(shape), meters).point
        // The next positions come while the camera is on its way back to the vehicle.
        compose.onNodeWithTag("navOverview").performClick()
        compose.waitUntil(15_000) { !rides() }
        compose.onNodeWithTag("navRecenter").performClick()
        var sent = 0
        var next = SystemClock.uptimeMillis()
        compose.waitUntil(15_000) {
            if (SystemClock.uptimeMillis() >= next) {
                runBlocking { phone.moveTo(along(5.0 + sent++), speedMps = 3.0) }
                next += 300
            }
            rides()
        }
        assertTrue("$sent positions", sent in 2..5)

        val corner = shape[1]
        val course = bearingDeg(shape[0], corner)
        assertEquals(90.0, angleDiff(course, bearingDeg(corner, shape[2])), 10.0)
        fun past(meters: Double) = Math.toRadians(course).let {
            LngLat(corner.lon + sin(it) * meters / (111_195 * cos(Math.toRadians(corner.lat))), corner.lat + cos(it) * meters / 111_195)
        }
        // Past it at 3 m/s. No other position comes, so it goes on for two seconds.
        runBlocking { phone.moveTo(past(20.0), speedMps = 3.0, bearingDeg = course) }
        compose.waitUntil(15_000) { distanceM(camera(), past(26.0)) < 2 }
        assertTrue(app.container.navigation.state.value!!.progress!!.onRoute)

        // Missed while the camera is elsewhere, and it stops there: recentring goes there, and not in a jump.
        fun moveTo(at: LngLat, speedMps: Double, bearingDeg: Double?) {
            runBlocking { phone.moveTo(at, speedMps = speedMps, bearingDeg = bearingDeg) }
            compose.waitUntil(15_000) { app.container.navigation.state.value!!.fix!!.lngLat == at }
            compose.waitForIdle()
        }
        moveTo(corner, 3.0, null)
        compose.onNodeWithTag("navOverview").performClick()
        compose.waitUntil(15_000) { !rides() }
        moveTo(past(20.0), 3.0, course)
        moveTo(past(25.0), 0.0, null)
        val tappedAt = SystemClock.uptimeMillis()
        compose.onNodeWithTag("navRecenter").performClick()
        compose.waitUntil(15_000) { rides() }
        assertTrue("the camera jumped", SystemClock.uptimeMillis() - tappedAt >= 500)
        compose.waitUntil(15_000) { distanceM(camera(), past(25.0)) < 2 }
    }

    @Test
    @RecordedOnly("moves the phone along the recorded drive")
    fun changingLayersKeepsGuidanceOnTheSameRoute() {
        app.container.settings.update { it.copy(layers = it.layers.copy(streetPhotos = true)) }
        launch()
        startGuidanceFromSearch()
        val navigation = app.container.navigation.state
        val route = navigation.value!!.route
        compose.waitUntil(15_000) {
            onMap { map, _ -> map.cameraPosition.tilt >= 49.9 && map.style?.getSource("owm-street-photos") != null }
        }

        tap("navLayers")
        tap("layerStreetPhotos")
        tap("layerTraffic")
        tap("layerSatellite")
        tap("layer3d")
        saveScreen("drive-layers")
        Espresso.pressBack()
        compose.waitUntil(15_000) {
            onMap { map, _ ->
                val style = map.style
                style?.getLayer("owm-imagery") != null && style.getSource("owm-street-photos") == null &&
                    style.getLayer("owm-route")?.visibility?.value == "visible" && map.cameraPosition.tilt < 0.1
            }
        }
        assertFalse(app.container.settings.prefs.value.showTraffic)

        // A new fix must move the camera without undoing the driver's choice of a flat map.
        val ahead = route.shape.first { distanceM(COLOGNE, it) > 100 }
        runBlocking { (app.container.location as FakeLocation).moveTo(ahead) }
        compose.waitUntil(15_000) {
            onMap { map, _ ->
                val target = map.cameraPosition.target
                target != null && distanceM(ahead, LngLat(target.longitude, target.latitude)) < 5
            }
        }
        assertTrue(onMap { map, _ -> map.cameraPosition.tilt < 0.1 })
        assertSame(route, navigation.value!!.route)
        compose.onNodeWithTag("navFooter").assertIsDisplayed()
    }

    @Test
    @RecordedOnly("switches the recorded route after a missed turn")
    fun reroutingInOverviewKeepsTheOverviewUntilRecenter() {
        launch()
        val navigation = app.container.navigation
        val phone = app.container.location as FakeLocation
        val stops = listOf(Place("start", "Ehrenfeld", LngLat(6.9183, 50.9512)), Place("goal", "Koelnmesse", LngLat(6.9805, 50.9423)))
        val http = fakeHttp()
        http.routeFixture = "route/koeln-car.json"
        val drive = runBlocking {
            app.container.router.liveRoute(stops.map { it.lngLat }, TravelMode.CAR, RouteOptions(), id = "drive")
        }
        runBlocking { phone.moveTo(drive.shape.first()) }
        scenario!!.onActivity { navigation.start(drive, stops, RouteOptions()) }
        waitForTag("navOverview")
        compose.onNodeWithTag("navOverview").performClick()
        waitForTag("navRecenter")
        http.routeFixture = "route/koeln-car-reroute.json"
        fun fits(shape: List<LngLat>) {
            val middle = (shape.minOf { it.lon } + shape.maxOf { it.lon }) / 2
            compose.waitUntil(15_000) {
                onMap { map, _ ->
                    val camera = map.cameraPosition
                    camera.tilt < 0.1 && camera.zoom <= 16.1 &&
                        camera.target?.let { abs(it.longitude - middle) < 0.0005 } == true
                }
            }
        }
        fits(drive.shape)
        val before = http.routeRequests.size
        val start = SystemClock.elapsedRealtime()
        val fixes = File("src/test/resources/fixtures/route/missed-turn.csv").readLines().map { row ->
            val (seconds, lon, lat) = row.split(",")
            val at = LngLat(lon.toDouble(), lat.toDouble())
            val time = start + seconds.toLong() * 1000
            compose.waitUntil(5_000) { SystemClock.elapsedRealtime() >= time }
            runBlocking { phone.moveTo(at, elapsedMs = time, speedMps = 10.0) }
            compose.waitUntil(10_000) { navigation.state.value?.fix?.lngLat == at }
            if (seconds.toInt() < 3) assertEquals(before, http.routeRequests.size)
            at
        }
        compose.waitUntil(15_000) { navigation.state.value?.route?.shape?.first() == fixes.last() }
        assertEquals(before + 1, http.routeRequests.size)
        assertEquals(stops.last(), navigation.state.value!!.destination)
        compose.onNodeWithTag("navRecenter").assertIsDisplayed()
        // The new route starts further east. A stale overview would still show the old centre.
        fits(navigation.state.value!!.route.shape)
        fun follows(at: LngLat) = compose.waitUntil(15_000) {
            onMap { map, _ ->
                val camera = map.cameraPosition
                camera.tilt >= 49.9 && camera.target?.let { distanceM(LngLat(it.longitude, it.latitude), at) < 10 } == true
            }
        }
        // A moving car is drawn ahead of its last fix. Stop on the new route before
        // checking the camera against an exact position.
        val changed = navigation.state.value!!.route
        val stopped = pointAlong(changed.shape, cumulative(changed.shape), 50.0).point
        runBlocking { phone.moveTo(stopped) }
        compose.waitUntil(10_000) { navigation.state.value?.fix?.lngLat == stopped }
        compose.onNodeWithTag("navRecenter").performClick()
        follows(stopped)

        // The activity stops. The same guidance session should keep taking new fixes.
        val ahead = pointAlong(changed.shape, cumulative(changed.shape), 200.0).point
        scenario!!.moveToState(Lifecycle.State.CREATED)
        runBlocking { phone.moveTo(ahead) }
        compose.waitUntil(10_000) { navigation.state.value?.fix?.lngLat == ahead }
        assertTrue(navigation.serviceWanted.value)
        scenario!!.moveToState(Lifecycle.State.RESUMED)
        waitForTag("navOverview")
        assertTrue(navigation.state.value!!.route === changed)
        follows(ahead)
    }

    @Test
    @RecordedOnly("moves the phone along the recorded drive")
    fun routeOverviewFitsOnlyTheWayAheadAndRecentersOnTheLatestPosition() {
        launch()
        startGuidanceFromSearch()
        val trip = app.container.navigation.state
        val shape = trip.value!!.route.shape
        val phone = app.container.location as FakeLocation
        fun driveTo(point: LngLat) {
            runBlocking { phone.moveTo(point) }
            compose.waitUntil(15_000) { trip.value?.position?.let { distanceM(it, point) < 5 } == true }
        }
        fun waitForFollow(point: LngLat) {
            compose.waitUntil(15_000) {
                onMap { map, _ ->
                    val camera = map.cameraPosition
                    camera.tilt >= 49.9 && camera.zoom >= 16.9 &&
                        camera.target?.let { distanceM(LngLat(it.longitude, it.latitude), point) < 10 } == true
                }
            }
        }

        val half = shape[shape.size / 2]
        driveTo(half)
        waitForFollow(half)
        compose.onNodeWithTag("navOverview").performClick()
        waitForTag("navRecenter")
        // The second half of this drive runs west. Including the start would put
        // the centre hundreds of metres east of the midpoint of the remaining leg.
        val middle = (half.lon + trip.value!!.destination!!.lngLat.lon) / 2
        compose.waitUntil(15_000) {
            onMap { map, _ ->
                val camera = map.cameraPosition
                camera.tilt < 0.1 && camera.zoom <= 16.1 &&
                    camera.target?.let { abs(it.longitude - middle) < 0.001 } == true
            }
        }
        saveScreen("route-overview")
        val later = shape[shape.size * 3 / 4]
        driveTo(later)
        compose.onNodeWithTag("navRecenter").performClick()
        waitForFollow(later)
        compose.onNodeWithTag("navOverview").assertIsDisplayed()
    }

    @Test
    fun resizingDuringGuidanceUpdatesTheCameraEvenWhenTheSidePanelStaysTheSame() {
        launch(Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=50.936596,6.940605")).setClass(app, MainActivity::class.java))
        val dp = compose.onNodeWithTag("root").fetchSemanticsNode().layoutInfo.density.density
        waitForTag("route-0")
        compose.onNodeWithTag("startButton").performClick()
        waitForTag("navFooter")
        compose.waitUntil(15_000) { onMap { map, _ -> map.cameraPosition.tilt > 0 } }

        // Resize the same Compose view, keeping the insets and the driver's position fixed.
        fun topPadding(heightDp: Int): Double {
            scenario!!.onActivity { activity ->
                val content = activity.findViewById<ViewGroup>(android.R.id.content)
                content.getChildAt(0).updateLayoutParams {
                    width = (560 * dp).roundToInt()
                    height = (heightDp * dp).roundToInt()
                }
            }
            compose.waitForIdle()
            val padding = onMap { map, _ -> map.cameraPosition.padding!! }
            assertEquals(320.0 * dp, padding[0] + padding[2], 1.0)
            return padding[1]
        }

        // Top padding takes 30% of the free height, so a 200 dp shorter window needs 60 dp less.
        assertEquals(60.0 * dp, topPadding(460) - topPadding(260), 1.0)
    }

    @Test
    fun directionsLinkAfterArrivalNeedsConfirmation() {
        app.container.settings.update { it.copy(simulate = true) }
        val first = "https://openwebmap.org/?dir=6.9583,50.9413;6.940605,50.936596&names=Dom%7CRudolfplatz&mode=auto"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(first)).setClass(app, MainActivity::class.java))
        waitForTag("route-0")
        compose.onNodeWithTag("startButton").performClick()
        fun openNextRoute() {
            val link = "https://openwebmap.org/?dir=6.0919%2C50.7679%3B5.7055%2C50.8501&names=Aachen+Hbf%7CMaastricht&mode=auto"
            scenario!!.onActivity { activity ->
                // ActivityScenario only tracks lifecycle events matching the original launch intent.
                val original = activity.intent
                val next = Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(activity, MainActivity::class.java)
                InstrumentationRegistry.getInstrumentation().callActivityOnNewIntent(activity, next)
                activity.intent = original
            }
        }

        waitForTag("navBanner")
        openNextRoute()
        waitForText(app.getString(R.string.tripRunning))
        waitForTag("navArrived", timeoutMs = 90_000)

        openNextRoute()
        waitForText("Maastricht")
        compose.onNodeWithText(app.getString(R.string.cancel)).performClick()
        compose.onNodeWithText(app.getString(R.string.endAndOpen)).assertDoesNotExist()
        compose.onNodeWithTag("navArrived").assertIsDisplayed()
        assertTrue(app.container.navigation.state.value!!.arrived)

        openNextRoute()
        waitForText("Maastricht")
        compose.onNodeWithText(app.getString(R.string.endAndOpen)).performClick()
        waitForTag("route-0")
        assertNull(app.container.navigation.state.value)
        compose.onNodeWithTag("fromField").assertTextEquals("Aachen Hbf")
        compose.onNodeWithTag("toField").assertTextEquals("Maastricht")
        compose.onNodeWithTag("startButton").assertIsDisplayed()
    }

    @Test
    fun backLeavesOnePanelAtATime() {
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("directionsPanel")
        pressBack()
        waitForTag("placePanel")
        pressBack()
        waitForTag("searchBar")
        assertEquals(0, compose.onAllNodesWithTag("placePanel").fetchSemanticsNodes().size)
        // Returning from categories around the place should reveal the first home shortcut.
        compose.onNodeWithText(app.getString(R.string.restaurant)).assertIsDisplayed()
    }

    /** A single row on the map or the place card, all shortcuts wrapped in the wide home panel. */
    private fun tapShortcut(match: SemanticsMatcher) {
        val rows = compose.onAllNodesWithTag("shortcutRow")
        val chips = compose.onAllNodes(match)
        compose.waitUntil(20_000) {
            rows.fetchSemanticsNodes().isNotEmpty() || chips.fetchSemanticsNodes().isNotEmpty()
        }
        if (rows.fetchSemanticsNodes().isNotEmpty()) {
            val row = rows.onFirst()
            if (!row.isDisplayed()) row.performScrollTo()
            row.performScrollToNode(match)
        }
        chips.onFirst().performScrollTo().assertIsDisplayed().performClick()
    }

    private fun returnToCard(utc: String) {
        scenario!!.moveToState(Lifecycle.State.CREATED)
        clock(utc)
        scenario!!.moveToState(Lifecycle.State.RESUMED)
    }

    @Test
    @RecordedOnly("mixed station with only Type 2 connectors free")
    fun theChargingListCountsOnlyTheSelectedPlugs() {
        fakeHttp().chargingReply = {
            HttpResponse(200, """{"locations":[{"id":"1","name":"Station","lngLat":[6.9583,50.9413],
                "source":"ocpdb","connectors":[{"plug":"type2","powerKw":22,"total":3,"available":2},
                {"plug":"ccs","powerKw":50,"dc":true,"total":1,"available":0}]}]}""")
        }
        launch()
        val model = vm()
        compose.runOnIdle { model.openCategory(org.openwebmap.app.core.model.Category.CHARGING, Place("center", "Dom", COLOGNE)) }
        waitForText(app.getString(R.string.chargingFree, "2", "4"))
        tap("charger_ccs")
        waitForText(app.getString(R.string.chargingBusy, "1"))
        tap("charger_ccs")
        waitForText(app.getString(R.string.chargingFree, "2", "4"))
    }

    @Test
    @RecordedOnly("holds the charging reply while returning to the station")
    fun returningToAChargerAgesTheCountBeforeTheReply() {
        val station = Place("N1", "Dom", COLOGNE, category = "amenity=charging_station")
        val http = fakeHttp()
        fun reply(free: Int, checked: String) = HttpResponse(200, """{"locations":[{"id":"1","name":"Dom","lngLat":[6.9583,50.9413],
            "source":"ocpdb","updated":"2026-11-17T17:45:00Z","connectors":[{"plug":"type2","powerKw":11,"total":3,"available":$free}]}],
            "fetched":{"ocpdb":"2026-11-20T$checked:00Z"}}""")
        http.chargingReply = { reply(2, "17:45") }
        launch()
        val model = vm()
        compose.runOnIdle { model.showPlace(station, lookupAddress = false) }
        waitForTag("chargingInfo")
        compose.onNodeWithText(app.getString(R.string.chargingFree, "2", "3")).assertExists()
        val asked = CompletableDeferred<Unit>()
        val update = CompletableDeferred<HttpResponse>()
        http.chargingReply = { asked.complete(Unit); update.await() }
        returnToCard("18:16")
        compose.waitUntil(10_000) { asked.isCompleted }
        val age = app.getString(R.string.chargingChecked, app.getString(R.string.minutesAgo, "31"))
        compose.onNodeWithText(age, substring = true).assertExists()
        compose.onNodeWithText(app.getString(R.string.lastKnownAvailability)).assertExists()
        update.complete(reply(0, "18:16"))
        waitForText(app.getString(R.string.chargingBusy, "3"))
        compose.onNodeWithText(app.getString(R.string.chargingLive)).assertExists()
        http.liveDown = true
        returnToCard("18:17")
        waitForText(app.getString(R.string.lastKnownAvailability))
        compose.onNodeWithText(app.getString(R.string.chargingBusy, "3")).assertExists()
    }

    @Test
    @RecordedOnly("the car park and fuel station stop answering on the next check")
    fun aFailedRefreshLabelsTheLastKnownParkingCountAndFuelPrice() {
        launch()
        val model = vm()
        val park = Place("N1", "Total", LngLat(6.96215, 50.93139), category = "amenity=parking")
        compose.runOnIdle { model.showPlace(park, lookupAddress = false) }
        waitForTag("usualOccupancy")
        fakeHttp().liveDown = true
        returnToCard("17:47")
        waitForText(app.getString(R.string.lastKnownAvailability))
        compose.onNodeWithText(app.getString(R.string.parkingFreeOf, "12", "300")).assertExists()
        compose.onNodeWithTag("usualOccupancy").assertExists()

        fakeHttp().liveDown = false
        compose.runOnIdle { model.showPlace(park.copy(id = "N2", category = "amenity=fuel"), lookupAddress = false) }
        waitForTag("fuelInfo")
        fakeHttp().liveDown = true
        returnToCard("17:49")
        waitForText(app.getString(R.string.lastKnownPrices))
        val locale = java.util.Locale.forLanguageTag(app.container.strings.locale)
        compose.onNodeWithText(org.openwebmap.app.core.api.formatFuelPrice(1.729, locale)).assertExists()
    }

    @Test
    fun carParksShowTheirFreeSpacesInTheListAndOnTheCard() {
        launch()
        waitForMapCenter()
        tapShortcut(hasText(app.getString(R.string.parking)))
        waitForTag("categoryResults")
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("liveCount", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithText(app.getString(R.string.parkingFree, "12"), useUnmergedTree = true).onFirst().assertExists()
        // the free spaces don't wait for the usual chart
        val chart = kotlinx.coroutines.CompletableDeferred<Unit>()
        fakeHttp().typicalHeld = chart
        compose.onAllNodesWithText("Total").onFirst().performClick()
        waitForTag("parkingInfo")
        compose.onNodeWithText(app.getString(R.string.parkingFreeOf, "12", "300")).assertExists()
        assertEquals(0, compose.onAllNodesWithTag("usualOccupancy").fetchSemanticsNodes().size)
        chart.complete(Unit)
        fakeHttp().typicalHeld = null
        waitForTag("usualOccupancy")
        // "Open now" keeps the ones open around the clock and leaves out the Shell without hours
        pressBack()
        waitForTag("openOnly")
        val results = compose.onNodeWithTag("categoryResults")
        val openShell = hasText("Shell") and hasText("Messe-Kreisel", substring = true)
        val shellWithoutHours = "W8491202" // Neusser Straße in nearby-fuel.json
        results.performScrollToNode(openShell)
        results.performScrollToKey(shellWithoutHours)
        compose.onNodeWithText("Neusser Straße", substring = true).assert(hasText("Shell"))
        tap("openOnly")
        // Check the key because the LazyColumn can drop off-screen rows from the semantics tree.
        compose.waitUntil(5_000) {
            results.fetchSemanticsNode().config[SemanticsProperties.IndexForKey](shellWithoutHours) == -1
        }
        results.performScrollToNode(openShell)
        results.performScrollToNode(hasText("Total"))
        compose.onAllNodesWithTag("liveCount", useUnmergedTree = true).onFirst().assertExists()
    }

    @Test
    fun gasStationsShowTheirPricesAndTakeAReport() {
        launch()
        waitForMapCenter()
        tapShortcut(hasText(app.getString(R.string.fuel)))
        waitForTag("categoryResults")
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("fuelPrice", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        val locale = java.util.Locale.forLanguageTag(app.container.strings.locale)
        val price = { p: Double -> org.openwebmap.app.core.api.formatFuelPrice(p, locale) }
        compose.onAllNodesWithText("Super E10 ${price(1.729)}", useUnmergedTree = true).onFirst().assertExists()
        val results = compose.onNodeWithTag("categoryResults")
        results.performScrollToNode(hasText("Markttransparenzstelle", substring = true))
        results.performScrollToNode(hasText("Total"))
        compose.onAllNodesWithText("Total").onFirst().performClick()
        waitForTag("fuelInfo")
        compose.onNodeWithText(app.getString(R.string.fuelExample)).assertExists()
        compose.onNodeWithText(price(1.659)).assertExists()
        // wrong data goes to the complaints office (§ 7 MTSKraftV)
        tap("fuelReport")
        waitForTag("fuelReportDialog")
        enterText("fuelReportValue", "1,709")
        tap("fuelReportSend")
        waitForTag("fuelReportSent")
        val sent = fakeHttp().fuelReports.single()
        assertEquals(
            """{"station":"mtsk:0e2a1c3b-0000-4000-8000-000000000009","type":"wrongPriceE10","price":1.709}""",
            sent,
        )
    }

    @Test
    fun openFuelPricesComeWithTheirPumpNamesTimesAndPublisher() {
        launch()
        fakeHttp().fuelPrices = """{"stations":[{"id":"fuel:fr:1","name":"","address":"84 ROUTE DE MAILLOT, 89100 SENS","lngLat":[6.96215,50.93139],"country":"fr",
            "prices":{"e10":1.889,"diesel":1.899},"updated":"2026-12-18T10:08+01:00","times":{"e10":"2026-12-17T09:34+01:00"},"source":"fr"}],
            "sources":{"fr":{"name":"prix-carburants.gouv.fr (Licence Ouverte 2.0)","url":"https://www.prix-carburants.gouv.fr","names":{"e10":"SP95-E10","diesel":"Gazole"}}},"max":[]}"""
        val station = Place("way/196328598", "Total", LngLat(6.96215, 50.93139), category = "amenity=fuel")
        val model = vm()
        compose.runOnIdle { model.showPlace(station) }
        waitForTag("fuelInfo")
        compose.onNodeWithText("SP95-E10").assertExists()
        compose.onNodeWithText("Gazole").assertExists()
        compose.onNodeWithText("09:34", substring = true).assertExists()
        val links = licenceLinks("prix-carburants.gouv.fr")
        assertTrue("$links", "https://www.prix-carburants.gouv.fr" in links && links.any { it.endsWith("Licence-Ouverte-v2.0.pdf") })
        // the reports are for MTS-K's stations
        compose.onNodeWithTag("fuelReport").assertDoesNotExist()
    }

    @Test
    fun aFuelSnapshotShowsItsCurrencyAndTimeOnTheCard() {
        launch()
        fakeHttp().fuelPrices = """{"stations":[{"id":"fuel:is:ao_000","name":"Baldursnes","country":"is","lngLat":[-18.13523,65.69913],
            "prices":{"petrol":232.1},"currency":"ISK","updated":"2026-12-25T18:30+00:00","source":"is"}],
            "sources":{"is":{"name":"Gasvaktin (MIT)","url":"https://github.com/gasvaktin/gasvaktin","snapshot":true,"names":{"petrol":"Bensín 95"}}},"max":[]}"""
        val station = Place("fuel:is:ao_000", "Baldursnes", LngLat(-18.13523, 65.69913), category = "amenity=fuel", country = "is")
        val model = vm()
        compose.runOnIdle { model.showPlace(station) }
        waitForTag("fuelInfo")
        val locale = java.util.Locale.forLanguageTag(app.container.strings.locale)
        compose.onNodeWithText(String.format(locale, "%.2f ISK", 232.1)).assertExists()
        compose.onNodeWithText("18:30", substring = true).assertExists()
        compose.onNodeWithText("Bensín 95").assertExists()
    }

    @Test
    @Config(qualifiers = "w660dp-h320dp-land-xhdpi")
    fun publicNoteOnAShortScreen() {
        launch()
        val model = vm()
        compose.runOnIdle { model.showPlace(Place("node/1", "Museum", LngLat(6.96, 50.94))) }
        tap("reportProblem")
        waitForTag("reportText")
        fun assertFullyVisible(message: Int) {
            val node = compose.onNodeWithText(app.getString(message)).assertIsDisplayed().fetchSemanticsNode()
            assertEquals(node.size.height.toFloat(), node.boundsInRoot.height, 1f)
        }
        assertFullyVisible(R.string.reportHint)

        val draft = "The entrance is on the other side."
        enterText("reportText", draft)
        // Simulate the height left above a landscape keyboard, as in fuelReportKeepsThePriceInView.
        val field = compose.onNodeWithTag("reportText")
        val node = field.assertIsFocused().fetchSemanticsNode()
        val fullHeight = node.size.height
        val root = node.root as ViewRootForTest
        val short = with(compose.density) { 200.dp.roundToPx() }
        compose.runOnIdle {
            val window = (root.view.parent as DialogWindowProvider).window
            window.setLayout(window.attributes.width, short)
        }
        compose.waitUntil("dialog shortened", 5_000) {
            compose.onNodeWithTag("reportDialog").fetchSemanticsNode().size.height <= short
        }
        compose.waitUntil("whole note field above the keyboard", 5_000) {
            abs(field.fetchSemanticsNode().boundsInRoot.height - fullHeight) < 1f
        }
        field.assertIsFocused()

        for ((status, message) in listOf(503 to R.string.reportFailed, 429 to R.string.reportTooMany)) {
            fakeHttp().noteStatus = status
            tap("reportSend")
            waitForText(app.getString(message))
            // A failed send must show the error without a scroll, even when the field had focus.
            assertFullyVisible(message)
            field.performScrollTo().assertIsDisplayed().assertTextContains(draft)
        }
        fakeHttp().noteStatus = 201
        tap("reportSend")
        waitForTag("reportSent")
        compose.onNodeWithTag("reportSent").assertIsDisplayed()
    }

    @Test
    fun fuelReportKeepsThePriceInView() {
        launch()
        val station = Place("way/196328598", "Total", LngLat(6.96215, 50.93139), category = "amenity=fuel")
        val model = vm()
        compose.runOnIdle { model.showPlace(station) }
        tap("fuelReport")
        waitForTag("fuelReportDialog")
        val field = compose.onNodeWithTag("fuelReportValue")
        val node = field.assertIsDisplayed().fetchSemanticsNode()
        val fullHeight = node.size.height
        // The keyboard is simulated by resizing the dialog's window: no real one opens and
        // resizes it again (KeyboardRule). The field keeps the focus, as with a keyboard.
        val root = node.root as ViewRootForTest
        val window = compose.runOnIdle { (root.view.parent as DialogWindowProvider).window }
        enterText("fuelReportValue", "1,709")

        // The keyboard leaves 260 dp below the status bar: the body has to scroll to the field.
        // The window starts at the top of the screen, so it is taller by the status bar, which
        // the dialog keeps clear: on a phone emulator resized to a tablet (wm density 160) its
        // camera cutout makes it 136 dp tall.
        val available = with(compose.density) { 260.dp.roundToPx() }
        var top = 0
        scenario!!.onActivity {
            val insets = ViewCompat.getRootWindowInsets(it.window.decorView)!!
            top = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()).top
        }
        compose.runOnIdle {
            window.setGravity(android.view.Gravity.TOP)
            window.setLayout(window.attributes.width, top + available)
        }
        compose.waitUntil("dialog resized", 5_000) {
            compose.onNodeWithTag("fuelReportDialog").fetchSemanticsNode().size.height <= available
        }
        assertEquals(fullHeight.toFloat(), field.assertIsFocused().fetchSemanticsNode().boundsInRoot.height, 1f)
        compose.onNodeWithText(app.getString(R.string.fuelReportHint)).performScrollTo().assertIsDisplayed()

        // A landscape phone's keyboard leaves about 200 dp: the title and buttons scroll too,
        // else the body's viewport would be 32 dp, half the field.
        val short = with(compose.density) { 200.dp.roundToPx() }
        compose.runOnIdle { window.setLayout(window.attributes.width, top + short) }
        compose.waitUntil("dialog shortened", 5_000) {
            compose.onNodeWithTag("fuelReportDialog").fetchSemanticsNode().size.height <= short
        }
        compose.waitUntil("whole field in view", 5_000) {
            abs(field.fetchSemanticsNode().boundsInRoot.height - fullHeight) < 1f
        }
        field.assertIsFocused()
        compose.onNodeWithTag("fuelReportSend").performScrollTo().assertIsDisplayed().assertIsEnabled()
        // … and the keyboard's action key sends without scrolling to the button. A failure shows
        // though the message is below the field, which the keyboard leaves at the bottom edge.
        compose.onNode(hasText(app.getString(R.string.fuelReport)) and hasAnyAncestor(hasTestTag("fuelReportDialog"))).performScrollTo()
        field.performScrollTo()
        fakeHttp().fuelReportFails = true
        field.performImeAction()
        waitForText(app.getString(R.string.fuelReportFailed))
        compose.onNodeWithText(app.getString(R.string.fuelReportFailed)).assertIsDisplayed()
        fakeHttp().fuelReportFails = false
        field.performImeAction()
        waitForTag("fuelReportSent")
        assertEquals(2, fakeHttp().fuelReports.size)
        assertTrue(fakeHttp().fuelReports.last().endsWith(""""type":"wrongPriceE10","price":1.709}"""))
        tap(hasText(app.getString(R.string.close)))
    }

    @Test
    fun openNowLooksFurtherWhenTheNearbyPlacesAreAllClosed() {
        launch()
        // around a place: 3 km first (around the view it depends on the zoom)
        searchAndChoose("Rudolfplatz")
        waitForTag("placePanel")
        tapShortcut(hasText(app.getString(R.string.supermarket)))
        waitForTag("categoryResults")
        val shown = { name: String -> compose.onAllNodesWithText(name).fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(20_000) { shown("Corner Shop 1") }
        // three nearby are enough for the plain list: the 24/7 one further away isn't asked for
        assertFalse(shown("Night Shop"))
        // none of them is open now: the list looks further, up to 25 km, for an open one
        tap("openOnly")
        compose.waitUntil(20_000) { shown("Night Shop") }
        // (the closed ones' rows leave the list: after their animation)
        compose.waitUntil(5_000) { !shown("Corner Shop 1") }
    }

    @Test
    fun openNowUpdatesTheNearbyListWithoutAnotherSearch() {
        clock("12:59") // a minute before the lunch places close at 14:00
        launch()
        searchAndChoose("Rudolfplatz")
        waitForTag("placePanel")
        tapShortcut(hasText(app.getString(R.string.restaurant)))
        waitForText("Lunch 2")
        tap("openOnly")
        val model = vm()
        compose.waitUntil(20_000) { model.ui.value.categoryLoad == org.openwebmap.app.ui.Load.DONE }
        fun pins() = onMap { map, _ ->
            val markers = Shadow.extract<ShadowGeoJsonSource>(map.style!!.getSource("owm-markers"))
            markers.shown?.features().orEmpty().count { it.getStringProperty("role") == "result" }
        }
        compose.waitForIdle()
        assertEquals(49, pins())
        compose.onNodeWithText("Lunch 2").assertExists()
        val asked = fakeHttp().nearbyAsked.size
        scenario!!.moveToState(Lifecycle.State.CREATED)
        clock("13:01")
        scenario!!.moveToState(Lifecycle.State.RESUMED)
        compose.waitForIdle()
        assertEquals(0, pins())
        compose.onNodeWithText(app.getString(R.string.noKnownOpen)).assertExists()
        assertEquals(asked, fakeHttp().nearbyAsked.size)
    }

    @Test
    fun nearbyAtThreeOnSundayFindsAnOvernightPlaceAndClearsBackToAll() {
        launch()
        searchAndChoose("Rudolfplatz")
        waitForTag("placePanel")
        tapShortcut(hasText(app.getString(R.string.restaurant)))
        val model = vm()
        fun shown() = model.ui.value.run { categoryShown(categoryFilterBase(model.now())) }
        compose.waitUntil(20_000) { shown().size == 49 }
        tap("openAt")
        tap("openDay")
        tap("openDay_SUNDAY")
        tap("openHour")
        tap("openHour_3")
        tap("applyHours")
        waitForText("Night Kitchen")
        assertEquals(listOf("Night Kitchen"), shown().map { it.name })
        compose.onNodeWithTag("openAt").assertIsSelected()
        compose.onNodeWithTag("openOnly").assertIsNotSelected()
        scenario!!.moveToState(Lifecycle.State.CREATED)
        app.container.clock = { ofThatDay("12:00") + 86_400_000 } // now lunch time in Cologne
        scenario!!.moveToState(Lifecycle.State.RESUMED)
        compose.onNodeWithText("Night Kitchen").assertExists()
        tap("openAt")
        tap("clearHours")
        compose.waitUntil(20_000) { shown().size == 49 }
        compose.onNodeWithTag("openAt").assertIsNotSelected()
    }

    @Test
    fun aWordForACategoryInTheSearchOffersThosePlacesNearby() {
        launch()
        waitForMapCenter()
        compose.onNodeWithTag("searchBar").performClick()
        enterText("searchField", "Tankstelle")
        // first, before the places with the word in their name
        waitForTag("searchCategory")
        compose.onNodeWithTag("searchCategory").performClick()
        waitForTag("categoryResults")
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("categoryResults").fetchSemanticsNodes().first().children.isNotEmpty() }
        compose.onNodeWithTag("categoryNear").assertTextEquals(app.getString(R.string.nearby))
    }

    @Test
    fun aKindOfPlaceWithoutAChipListsItsPlacesTooAndATownBesideAWordIsWhereToLook() {
        launch()
        waitForMapCenter()
        val playground = kindWords(app.getString(R.string.languageCode)).phrases["spielplatz"] as PlaceKind
        val name = playground.name(app.getString(R.string.languageCode))
        compose.onNodeWithTag("searchBar").performClick()
        // Polish, no language of the app
        enterText("searchField", "plac zabaw")
        waitForTag("addMissingPlace") // the search by name has finished
        compose.onNodeWithTag("searchCategory").assertTextContains(name)
        compose.onNodeWithText(app.getString(R.string.noResults)).assertDoesNotExist()
        saveScreen("search-kind")
        compose.onNodeWithTag("searchCategory").performClick()
        waitForText("Räuberwald")
        // its chip is there while it is chosen
        compose.onNodeWithTag("categoryChip_leisure=playground").assertIsSelected()
        saveScreen("nearby-kind")
        pressBack()

        // back in the search: the next question
        enterText("searchField", "Köln Tankstelle", replace = true)
        waitForText(app.getString(R.string.nearbyPlace, "Köln"))
        saveScreen("search-town-kind")
        compose.onNodeWithTag("searchCategory").performClick()
        waitForTag("categoryResults")
        compose.onNodeWithTag("categoryNear").assertTextEquals(app.getString(R.string.nearbyPlace, "Köln"))
    }

    @Test
    fun aPlaceCardsCategoriesLookAroundThatPlaceAndBackLeadsToIt() {
        launch()
        searchAndChoose("Rudolfplatz")
        waitForTag("placePanel")
        // on a phone the chips over the map, on a wide screen in the card: either is the first
        tapShortcut(hasText(app.getString(R.string.fuel)))
        waitForTag("categoryResults")
        compose.onNodeWithTag("categoryNear").assertTextEquals(app.getString(R.string.nearbyPlace, "Rudolfplatz"))
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("categoryResults").fetchSemanticsNodes().first().children.isNotEmpty() }
        // one of them, then back to the list and back to the place it was looked around
        compose.onNodeWithTag("categoryResults").onChildren().onFirst().performClick()
        waitForTag("placePanel")
        pressBack()
        waitForTag("categoryResults")
        pressBack()
        waitForTag("placePanel")
        val vm = vm()
        compose.waitUntil(5_000) { vm.ui.value.place?.name == "Rudolfplatz" }
    }

    @Test
    fun anEndedLiveShareCanBeSharedAgain() {
        launch()
        val vm = vm()
        // a 15 min share the relay forgets at once: it has ended
        fakeHttp().liveForgets = true
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.startLive(15) }
        waitForText(app.getString(R.string.liveEnded))
        // the relay can't be reached: the note stays and says why
        fakeHttp().liveCreateFails = true
        tap("liveShareAgain")
        waitForText(app.getString(R.string.liveFailed))
        compose.onNodeWithText(app.getString(R.string.liveEnded)).assertExists()
        // then it can: a new share as long as the last one, with its link to send
        fakeHttp().liveCreateFails = false
        fakeHttp().liveForgets = false
        tap("liveShareAgain")
        waitForTag("liveSendLink")
        assertEquals(listOf("""{"minutes":15}""", """{"minutes":15}"""), fakeHttp().liveCreated.toList())
        assertEquals(0, compose.onAllNodesWithText(app.getString(R.string.liveEnded)).fetchSemanticsNodes().size)
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.stopLive() }
    }

    /** Watches a live share while the map shows the sharer in Berlin, and opens "Restaurants". */
    private fun restaurantsWhileWatchingBerlin(vm: AppViewModel) {
        val berlin = LngLat(13.405, 52.52)
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            // (the fake relay has no such share: it has ended, and the banner stays)
            vm.watchLive(org.openwebmap.app.core.live.LiveLink("LiveShareTest0001", "key"))
            // the view follows the sharer
            vm.onViewChanged(berlin, 15.0, org.openwebmap.app.core.geo.BBox(13.39, 52.51, 13.42, 52.53))
            vm.openCategory(org.openwebmap.app.core.model.Category.RESTAURANT)
        }
    }

    @Test
    fun aWatchedLiveShareIsNotWhereTheNearbyListLooks() {
        launch()
        restaurantsWhileWatchingBerlin(vm())
        // around the phone (in Cologne), not the sharer: the server isn't told where they are
        compose.waitUntil(10_000) { fakeHttp().nearbyAsked.isNotEmpty() }
        for (asked in fakeHttp().nearbyAsked) {
            assertEquals(COLOGNE.lat, asked["lat"]!!.toDouble(), 1e-3)
            assertEquals(COLOGNE.lon, asked["lon"]!!.toDouble(), 1e-3)
        }
    }

    private fun waitForMapCenter() {
        val model = vm()
        compose.waitUntil(15_000) { model.viewCenter != null }
    }

    private fun launchWithoutLocation() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            app.containerOverride = AppContainer(
                app,
                httpOverride = FakeHttp(InstrumentationRegistry.getInstrumentation().context),
                locationOverride = FakeLocation(null),
                onlineOverride = true,
                offlineDirOverride = File(app.cacheDir, "offline-test"),
            ).also { it.askForNotifications = false }
        }
        launch()
    }

    @Test
    fun nearbyNeedsAnAreaOnTheFirstMapWithoutALocation() {
        launchWithoutLocation()
        waitForMapCenter()
        tapShortcut(hasText(app.getString(R.string.restaurant)))
        waitForText(app.getString(R.string.nearbyZoomIn))
        compose.onNodeWithTag("searchThisArea").assertDoesNotExist()
        assertTrue(fakeHttp().nearbyAsked.isEmpty())
        assertNull(app.container.settings.prefs.value.camera)
        saveScreen("nearby-area")

        // A zoom button, like a pinch, gives the user control of the camera.
        val model = vm()
        compose.runOnIdle { model.zoomBy(1.0) }
        compose.waitUntil(15_000) { app.container.settings.prefs.value.camera != null }
        lookAt(COLOGNE)
        waitForTag("searchThisArea")
        assertTrue(fakeHttp().nearbyAsked.isEmpty())
        tap("searchThisArea")
        waitForText("Lunch 2")
        val asked = fakeHttp().nearbyAsked.first()
        assertEquals(COLOGNE.lat, asked["lat"]!!.toDouble(), 1e-3)
        assertEquals(COLOGNE.lon, asked["lon"]!!.toDouble(), 1e-3)
    }

    @Test
    fun withoutAPositionAWatchedLiveShareGetsNoNearbyList() {
        launchWithoutLocation()
        waitForMapCenter()
        val vm = vm()
        val start = checkNotNull(vm.viewCenter)
        restaurantsWhileWatchingBerlin(vm)
        waitForText(app.getString(R.string.locationUnavailable))
        assertTrue(fakeHttp().nearbyAsked.isEmpty())
        assertTrue(vm.ui.value.categories.isEmpty())

        // Returning from the sharer to the opening map still leaves no chosen area.
        lookAt(LngLat(13.405, 52.52))
        compose.onNodeWithTag("liveClose").performClick()
        compose.waitUntil(20_000) { vm.viewCenter?.let { distanceM(it, start) < 1 } == true }
        tapShortcut(hasText(app.getString(R.string.restaurant)))
        waitForText(app.getString(R.string.nearbyZoomIn))
        assertTrue(fakeHttp().nearbyAsked.isEmpty())
    }

    /** Where the map came to rest, each time it does (after the app's own listeners have heard of it). */
    private fun watchRests(): java.util.concurrent.atomic.AtomicReference<LngLat?> {
        val rested = java.util.concurrent.atomic.AtomicReference<LngLat?>(null)
        var map: org.maplibre.android.maps.MapLibreMap? = null
        compose.waitUntil(20_000) {
            scenario!!.onActivity { activity ->
                fun find(v: android.view.View): org.maplibre.android.maps.MapView? = when (v) {
                    is org.maplibre.android.maps.MapView -> v
                    is android.view.ViewGroup -> (0 until v.childCount).firstNotNullOfOrNull { find(v.getChildAt(it)) }
                    else -> null
                }
                // (called at once once the map is there)
                find(activity.window.decorView)?.getMapAsync { m ->
                    if (map == null) m.addOnCameraIdleListener { rested.set(m.cameraPosition.target?.let { LngLat(it.longitude, it.latitude) }) }
                    map = m
                }
            }
            map != null
        }
        return rested
    }

    @Test
    fun aLiveLinkThatStartedTheAppLeavesTheSharersAreaOnClosing() {
        // the map was last in Cologne; the sharer is in Munich
        app.container.settings.update { it.copy(camera = Triple(COLOGNE.lon, COLOGNE.lat, 13.0)) }
        val munich = LngLat(11.5755, 48.1374)
        val key = org.openwebmap.app.core.live.newLiveKey()
        fakeHttp().liveShared = org.openwebmap.app.core.live.encryptPosition(
            key.first,
            org.openwebmap.app.core.live.LivePosition(munich.lat, munich.lon, 10.0, System.currentTimeMillis()),
        )
        // (the sharer's position waits until the test watches the map)
        val held = kotlinx.coroutines.CompletableDeferred<Unit>()
        fakeHttp().liveHeld = held
        // the link starts the app: it is read before the map has a view
        val link = "${app.container.settings.serverUrl}/?live=LiveShareTest001#k=${key.second}"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        val rested = watchRests()
        held.complete(Unit)
        val vm = vm()
        fun near(a: LngLat?, b: LngLat) = a != null && abs(a.lon - b.lon) < 0.01 && abs(a.lat - b.lat) < 0.01
        compose.waitUntil(20_000) { vm.ui.value.liveView?.status == org.openwebmap.app.ui.LiveViewStatus.LIVE }
        compose.waitUntil(20_000) { near(rested.get(), munich) }
        // the map rests at the sharer: nothing of that view to the traffic overlay or into the saved camera
        val inMunich = { box: String ->
            val (w, s, e, n) = box.split(',').map(String::toDouble)
            munich.lon in w..e && munich.lat in s..n
        }
        assertTrue(fakeHttp().trafficBoxes.toList().toString(), fakeHttp().trafficBoxes.none(inMunich))
        assertTrue(near(app.container.settings.prefs.value.camera?.let { LngLat(it.first, it.second) }, COLOGNE))

        compose.onNodeWithTag("liveClose").performClick()
        // back to where the app opened, and the traffic of that view (asked once the map rests)
        compose.waitUntil(20_000) { near(rested.get(), COLOGNE) }
        compose.waitUntil(20_000) { fakeHttp().trafficBoxes.isNotEmpty() }
        assertTrue(fakeHttp().trafficBoxes.toList().toString(), fakeHttp().trafficBoxes.none(inMunich))
    }

    @Test
    fun navigateToWordsWhileWatchingALiveShareDoesNotSearchAroundTheSharer() {
        launch()
        val vm = vm()
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            // (the fake relay has no such share: it has ended, and it stays watched)
            vm.watchLive(org.openwebmap.app.core.live.LiveLink("LiveShareTest0001", "key"))
            // the view follows the sharer in Berlin
            vm.onViewChanged(LngLat(13.405, 52.52), 15.0, org.openwebmap.app.core.geo.BBox(13.39, 52.51, 13.42, 52.53))
            // "navigate to Bahnhof" from an assistant (google.navigation:q=Bahnhof)
            vm.onIncoming(checkNotNull(parseNavigationUri("google.navigation:q=Bahnhof")))
        }
        // Wait for both searches. The airport lookup also asks for one result and can arrive first.
        val searches = fakeHttp().searchAsked
        compose.waitUntil(10_000) {
            vm.ui.value.searchLoad == org.openwebmap.app.ui.Load.DONE &&
                searches.any { it["limit"] == "1" && "osm_tag" !in it }
        }
        // around the phone (in Cologne), never the sharer: the server isn't told where they are
        assertTrue(searches.any { it["limit"] == "1" && "lat" in it })
        for (asked in searches.filter { "lat" in it || "lon" in it }) {
            // (the search for places anywhere rounds it to 0.1°)
            val near = if (asked["zoom"] == "4") 0.051 else 1e-3
            assertEquals(COLOGNE.lat, asked["lat"]!!.toDouble(), near)
            assertEquals(COLOGNE.lon, asked["lon"]!!.toDouble(), near)
        }
    }

    @Test
    fun settingsRefuseABadServerAddressAndSaveAGoodOne() {
        launch()
        val before = app.container.settings.serverUrl
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("serverField")
        // (near the end of the settings: scrolled to, as a user would)
        enterText("serverField", "ftp://maps.example.org", replace = true)
        tap("serverSave")
        // said at the field: a snackbar would cover the Save button, which is at the bottom edge
        // after scrolling to it on a small phone, and the corrected address could not be saved
        waitForTag("serverError")
        compose.onNodeWithTag("serverError").assertTextEquals(app.getString(R.string.serverInvalid))
        compose.onNodeWithTag("serverField")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.Error, app.getString(R.string.serverInvalid)))
        assertEquals(before, app.container.settings.serverUrl)

        // correcting it takes the notice away; saving right after (as a user would) works
        enterText("serverField", "https://maps.example.org/", replace = true)
        compose.onNodeWithTag("serverError").assertDoesNotExist()
        tap("serverSave")
        compose.waitUntil(5_000) { app.container.settings.serverUrl == "https://maps.example.org" }
        compose.onNodeWithTag("serverError").assertDoesNotExist()
    }

    @Test
    fun aGeoLinkOpensThePlace() {
        launch(Intent(Intent.ACTION_VIEW, Uri.parse("geo:0,0?q=50.9413,6.9583(Cathedral)")).setClass(app, MainActivity::class.java))
        waitForTag("placePanel")
        waitForText("Cathedral")
        // the link was read before the map existed: the map must still go to the place
        compose.waitUntil(20_000) {
            val camera = app.container.settings.prefs.value.camera
            camera != null && abs(camera.first - 6.9583) < 0.002 && abs(camera.second - 50.9413) < 0.002 && camera.third >= 14.5
        }
    }

    @Test
    fun droppedPinLabelsFitInNarrowSidePanelsAtLargeText() {
        launch(Intent(Intent.ACTION_VIEW, Uri.parse("geo:52.52,13.405")).setClass(app, MainActivity::class.java))
        waitForTag("placePanel")
        val model = vm()
        val language = mutableStateOf("en")
        val sizes = listOf(DpSize(600.dp, 960.dp), DpSize(673.dp, 841.dp))
        val size = mutableStateOf(sizes.first())
        // Keep the activity's dropped pin, but give the screen a 270 or 303 dp panel on either emulator.
        scenario!!.onActivity { activity ->
            activity.setContent {
                DeviceConfigurationOverride(DeviceConfigurationOverride.Locales(LocaleList(language.value))) {
                    CompositionLocalProvider(LocalDensity provides Density(1f, fontScale = 1.5f)) {
                        Box(Modifier.requiredSize(size.value)) {
                            OwmTheme(ThemeChoice.LIGHT) { OwmScreen(model, fold = null) {} }
                        }
                    }
                }
            }
        }
        fun checkLabels(lang: String, home: String, work: String, layers: Boolean = false) {
            for (window in sizes) {
                compose.runOnIdle {
                    language.value = lang
                    size.value = window
                }
                saveScreen("place-$lang-${window.width.value.toInt()}-layers-$layers")
                for (label in listOf(home, work)) {
                    val node = compose.onNodeWithText(label, useUnmergedTree = true).assertIsDisplayed().fetchSemanticsNode()
                    val layouts = mutableListOf<TextLayoutResult>()
                    node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
                    val layout = layouts.single()
                    assertEquals("$label wraps at $window", 1, layout.lineCount)
                    assertTrue("$label clipped at $window", node.boundsInRoot.width + 1f >= layout.multiParagraph.intrinsics.maxIntrinsicWidth)
                }
            }
        }
        checkLabels("en", "Home", "Work")
        checkLabels("de", "Zuhause", "Arbeit")
        checkLabels("fr", "Domicile", "Travail")
        checkLabels("nl", "Thuis", "Werk")
        compose.runOnIdle {
            model.setMapLayers(model.prefs.value.layers.copy(air = true))
            model.setRadar(true)
        }
        checkLabels("en", "Home", "Work", layers = true)
    }

    @Test
    fun departureComparisonLabelFitsInANarrowPanelAtLargeText() {
        val trip = "https://openwebmap.org/?dir=;6.9399,50.9362&names=|Rudolfplatz&mode=auto"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        tap("stepsButton")
        resizeMap(600, 480, fontScale = 1.5f)
        // The chip still exposes its full label to accessibility when only "Compare" is drawn.
        val label = app.getString(R.string.compareDepartures)
        val node = compose.onNodeWithText(label, useUnmergedTree = true).assertIsDisplayed().fetchSemanticsNode()
        val layouts = mutableListOf<TextLayoutResult>()
        node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
        assertFalse("$label clipped", layouts.single().hasVisualOverflow)
    }

    @Test
    fun drivingToANameAfterCyclingPreviewsACarRoute() {
        app.container.settings.update { it.copy(mode = TravelMode.BIKE) }
        launch(Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=Rudolfplatz&mode=d")).setClass(app, MainActivity::class.java))
        waitForTag("route-0")
        compose.onNodeWithTag("mode-CAR").assertIsSelected()
        assertEquals(TravelMode.CAR, vm().ui.value.route?.mode)
        assertNull(app.container.navigation.state.value)
    }

    @Test
    fun walkingToCoordinatesReplacesTransitAndThePreviousDrivingMode() {
        app.container.settings.update { it.copy(mode = TravelMode.CAR, transit = true) }
        launch(Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=50.936596,6.940605&mode=w")).setClass(app, MainActivity::class.java))
        waitForTag("directionsPanel")
        waitForTag("route-0")
        compose.onNodeWithTag("mode-WALK").assertIsSelected()
        assertEquals(TravelMode.WALK, vm().ui.value.route?.mode)
    }

    private fun openSharedTripOptions(params: String) {
        val link = "https://openwebmap.org/?dir=6.9583,50.9413;6.940605,50.936596&$params"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        waitForTag("route-0")
        tap("optionsChip")
    }

    @Test
    fun avoidingTollsOnASharedTruckTripKeepsMyCar() {
        val leaf = OwnVehicle("v1", "Leaf", fuel = null, rangeKm = 240, batteryKwh = 39.0, plugs = setOf(EvPlug.CHADEMO))
        val mine = leaf.applyTo(RouteOptions(avoidHighways = true))
        app.container.settings.update { it.copy(vehicles = listOf(leaf), routeOptions = mine) }
        openSharedTripOptions("mode=auto&veh=truck&th=3.8&tw=20")
        tap(hasText(app.getString(R.string.avoidTolls)))
        compose.waitUntil(10_000) {
            fakeHttp().routeRequests.any { "\"costing\":\"truck\"" in it && "\"height\":3.8" in it && "\"use_tolls\":0.0" in it }
        }
        val shared = Uri.parse(vm().tripLink()!!)
        assertEquals("truck", shared.getQueryParameter("veh"))
        assertEquals("tolls", shared.getQueryParameter("avoid"))
        assertEquals(mine.copy(avoidTolls = true), Settings(app).prefs.value.routeOptions)
        // Turning it on for the truck must not turn it off for the car.
        tap(hasText(app.getString(R.string.avoidHighways)))
        assertTrue(Settings(app).prefs.value.routeOptions.avoidHighways)

        pressBack()
        waitForTag("searchBar")
        assertNull(vm().ui.value.linkOptions)
        compose.onNodeWithContentDescription(app.getString(R.string.directions)).performClick()
        tap("optionsChip")
        scrollToInSheet("vehicle").assertTextContains("Leaf")
    }

    @Test
    fun editingAnotherCarsRangeAndEngineKeepsMyCarUntilIChooseOne() {
        val golf = OwnVehicle("v1", "Golf")
        val leaf = OwnVehicle("v2", "Leaf", fuel = null, rangeKm = 240)
        app.container.settings.update { it.copy(vehicles = listOf(golf, leaf), routeOptions = golf.applyTo(it.routeOptions)) }
        openSharedTripOptions("mode=auto&ev=400&avoid=ferries")
        tap("evRange")
        enterText("numberField", "350", replace = true)
        tap("numberOk")
        assertEquals("350", Uri.parse(vm().tripLink()!!).getQueryParameter("ev"))
        assertEquals(golf, Settings(app).prefs.value.vehicle)
        tap("carEngine")
        tap("carEngine-DIESEL")
        tap("startButton")
        waitForTag("navBanner")
        pressBack()
        waitForTag("directionsPanel")
        tap("optionsChip")
        scrollToInSheet("carEngine").assertTextContains(app.getString(R.string.carEngine, app.getString(R.string.engineDiesel)))
        assertEquals(golf, Settings(app).prefs.value.vehicle)

        tap("vehicle")
        tap("vehicle-v2")
        val saved = Settings(app).prefs.value
        assertEquals(leaf, saved.vehicle)
        assertFalse(saved.routeOptions.avoidFerries)
        assertEquals("ferries", Uri.parse(vm().tripLink()!!).getQueryParameter("avoid"))
    }

    @Test
    fun editingASharedWalkKeepsThePhonesWheelchairSetting() {
        app.container.settings.update { it.copy(wheelchair = true) }
        openSharedTripOptions("mode=pedestrian")
        tap(hasText(app.getString(R.string.avoidFerries)))
        compose.onNodeWithTag("wheelchair").assertIsNotSelected()
        val saved = Settings(app).prefs.value
        assertTrue(saved.wheelchair)
        assertTrue(saved.routeOptions.avoidFerries)
    }

    @Test
    fun choosingStepFreeWalksDoesNotAdoptTheSharedTripsOtherOptions() {
        openSharedTripOptions("mode=pedestrian&avoid=ferries")
        tap("wheelchair")
        val shared = Uri.parse(vm().tripLink()!!)
        assertEquals("1", shared.getQueryParameter("wc"))
        assertEquals("ferries", shared.getQueryParameter("avoid"))
        val saved = Settings(app).prefs.value
        assertTrue(saved.wheelchair)
        assertFalse(saved.routeOptions.avoidFerries)
    }

    @Test
    @RecordedOnly("counts requests to the router while correcting a shared truck")
    fun aTruckLinkWaitsForBothDimensionsBeforeRouting() {
        val link = "https://openwebmap.org/?dir=6.9583,50.9413;6.940605,50.936596&mode=auto&veh=truck&th=&tw=90"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        waitForText(app.getString(R.string.truckDimensionsInvalid))
        val requests = fakeHttp().routeRequests
        assertTrue(requests.isEmpty())
        tap("optionsChip")
        tap("truckHeight")
        enterText("numberField", "3.8")
        compose.onNodeWithTag("numberOk").performClick()
        tap("truckWeight")
        enterText("numberField", "90")
        compose.onNodeWithTag("numberOk").assertIsNotEnabled()
        assertTrue(requests.isEmpty())
        enterText("numberField", "20", replace = true)
        compose.onNodeWithTag("numberOk").performClick()
        waitForTag("route-0")
        assertEquals(Vehicle.CAR, app.container.settings.prefs.value.routing.vehicle)
        val truck = requests.first { "\"costing\":\"truck\"" in it }
        assertTrue("\"height\":3.8" in truck && "\"weight\":20.0" in truck)
    }

    @Test
    fun aMotorizedTwoWheelerLinkUsesAMotorcycleForThisTripOnly() {
        val leaf = OwnVehicle("v1", "Leaf", fuel = null, rangeKm = 240, batteryKwh = 39.0)
        app.container.settings.update { it.copy(mode = TravelMode.BIKE, wheelchair = true, vehicles = listOf(leaf), routeOptions = leaf.applyTo(it.routeOptions)) }
        launch(Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=50.936596,6.940605&mode=l")).setClass(app, MainActivity::class.java))
        waitForTag("route-0")
        val vm = vm()
        assertEquals(TravelMode.CAR, vm.ui.value.route?.mode)
        compose.runOnIdle { vm.setOptions { copy(avoidTolls = true) } }
        assertEquals(Vehicle.MOTORCYCLE, vm.ui.value.linkOptions?.vehicle)
        assertEquals(true, vm.ui.value.linkOptions?.wheelchair)
        assertEquals(Vehicle.CAR, app.container.settings.prefs.value.routing.vehicle)
        // but the own car changed during it, and then deleted, is so after it
        val changed = leaf.copy(rangeKm = 220)
        compose.runOnIdle { vm.saveVehicle(changed) }
        assertEquals(changed, app.container.settings.prefs.value.vehicle)
        compose.runOnIdle { vm.deleteVehicle(changed) }
        assertEquals("" to 0.0, app.container.settings.prefs.value.routeOptions.let { it.ownVehicle to it.evBatteryKwh })
    }

    @Test
    fun theCarsNavigateIntentIsOursOnThePhoneAndOpensDirections() {
        // Android Auto's "navigate to" when no car is connected goes to the activity
        app.container.settings.update { it.copy(mode = TravelMode.WALK) }
        val intent = Intent("androidx.car.app.action.NAVIGATE", Uri.parse("geo:50.936596,6.940605"))
        val handlers = app.packageManager.queryIntentActivities(Intent(intent).setPackage(app.packageName), 0)
        assertEquals(listOf(MainActivity::class.java.name), handlers.map { it.activityInfo.name })
        launch(intent.setClass(app, MainActivity::class.java))
        waitForTag("directionsPanel")
        waitForTag("route-0")
        assertEquals(TravelMode.CAR, vm().ui.value.route?.mode)
    }

    @Test
    fun aPlaceLinkOfTheServerOpensThePlace() {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("http://localhost:8080/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom&osm=w4532022"))
        // the debug build's links are the local stack's (a release names its server)
        val handlers = app.packageManager.queryIntentActivities(Intent(intent).setPackage(app.packageName), 0)
        assertEquals(listOf(MainActivity::class.java.name), handlers.map { it.activityInfo.name })
        launch(intent.setClass(app, MainActivity::class.java))
        waitForTag("placePanel")
        waitForText("Kölner Dom")
    }

    @Test
    fun aFailedExportShowsTheWarningWithTheExportButtons() {
        val saved = SavedPlace(Place("node/1", "Rudolfplatz", COLOGNE))
        app.container.places.update { it.copy(saved = listOf(saved)) }
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        tap("exportGeoJSON")
        scenario!!.onActivity { activity ->
            val picker = shadowOf(activity).nextStartedActivityForResult.intent
            assertEquals(Intent.ACTION_CREATE_DOCUMENT, picker.action)
            // The chosen destination is no longer available.
            val missing = File(activity.cacheDir, "missing/places.geojson")
            shadowOf(activity).receiveResult(picker, Activity.RESULT_OK, Intent().setData(Uri.fromFile(missing)))
        }
        waitForTag("dataMessage")
        compose.onNodeWithTag("dataMessage").assertTextEquals(app.getString(R.string.exportFailed)).assertIsDisplayed()
        compose.onNodeWithTag("exportGeoJSON").assertIsDisplayed()
    }

    @Test
    fun aTransferTooLargeForALinkShowsTheWarningOnEveryAttempt() {
        val saved = List(MAX_SAVED) { i ->
            SavedPlace(Place("saved$i", "P$i", LngLat(6.9 + i / 10000.0, 50.9)), note = "x".repeat(1000))
        }
        app.container.places.update { it.copy(saved = saved) }
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("settingsPanel")
        repeat(2) {
            // Scroll down just far enough to tap Send, leaving the warning below the edge.
            scrollToInSheet("alwaysShowScale")
            tap("transferSend")
            compose.onNodeWithTag("dataMessage").assertTextEquals(app.getString(R.string.transferTooLong)).assertIsDisplayed()
            compose.onNodeWithTag("transferSend").assertIsDisplayed()
        }
    }

    @Test
    fun aRoughPlaceLinkWarnsOnTheCardAndInDirections() {
        val link = "http://localhost:8080/?place=6.939900%2C50.936200&name=Rudolfplatz&approx=1"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        val warning = app.getString(R.string.importRoughAddress)
        waitForTag("placePanel")
        waitForText(warning)
        tap("directionsButton")
        waitForTag("directionsPanel")
        scrollToInSheet("toField").assert(hasText("Rudolfplatz") and hasText(warning))
    }

    @Test
    fun aTransferLinkAsksAndAddsThePlacesWithTheirListAndNote() {
        // made by the web app's transferLink: "Kölner Dom" (home, list "Trip", note "Tower") and a pin
        val value = "vVC7CgIxEOzvK5YUViKKD_SwU0SwsbATi6jrGUiyx96KiPhb_oA_Jhf1iFoKpghhZnZnMucEQMkpR5WCmqCWA-OIrMWNGPKqXtK7B1yoFJYJAMA53N-DQR6IDMmh8EmllTiSz8l4qcQAakPEW-O1RCaP02sMuv16BHSbjUGnVQGr5-tSWedMObKYsCoy99oF89ntaj0yjMnFEahwJetbMehJwsyCjsgxYU0hgWCTv-F6jbYk9uRQvbIlUcL_dvfZ3A-9Tckh1CDTvEUPw_bH75Jy5-UO"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse("http://localhost:8080/#import=$value")).setClass(app, MainActivity::class.java))
        waitForTag("importOffer")
        waitForText("Kölner Dom")
        compose.onNodeWithTag("transferAdd").performClick()
        compose.waitUntil(5_000) { app.container.places.places.value.saved.size == 2 }
        val dom = app.container.places.places.value.saved.first { it.place.name == "Kölner Dom" }
        assertEquals("Trip", dom.list)
        assertEquals("Tower", dom.note)
        assertEquals(PlaceLabel.HOME, dom.label)
        // the saved places by list: its places are in it
        scenario!!.onActivity { ViewModelProvider(it)[AppViewModel::class.java].openSaved() }
        waitForTag("savedList")
        waitForText("Trip")
        compose.onNodeWithText("Trip").performClick()
        waitForTag("listPlaces")
        // its card: the list and the note, and a changed note is kept
        compose.onNodeWithText("Kölner Dom").performClick()
        enterText("placeNote", "Tower closes at 5", replace = true)
        compose.waitUntil(5_000) { app.container.places.places.value.saved.first { it.place.name == "Kölner Dom" }.note == "Tower closes at 5" }
    }

    @Test
    fun aSuccessfulExportClearsAnEarlierFailureButCancellingDoesNot() {
        val saved = List(4) { i -> SavedPlace(Place("node/$i", "Platz $i", LngLat(6.9 + i * 0.01, 50.9))) }
        app.container.places.update { it.copy(saved = saved) }
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("settingsPanel")
        fun export(tag: String, file: File?) {
            tap(tag)
            scenario!!.onActivity { activity ->
                val picker = shadowOf(activity).nextStartedActivityForResult.intent
                assertEquals(Intent.ACTION_CREATE_DOCUMENT, picker.action)
                if (file == null) shadowOf(activity).receiveResult(picker, Activity.RESULT_CANCELED, null)
                else shadowOf(activity).receiveResult(picker, Activity.RESULT_OK, Intent().setData(Uri.fromFile(file)))
            }
        }

        val failure = app.getString(R.string.exportFailed)
        for ((tag, expected) in listOf("exportGeoJSON" to toGeoJSON(saved), "exportGPX" to toGPX(saved))) {
            export(tag, app.cacheDir) // a directory cannot be opened for writing as a file
            waitForText(failure)
            export(tag, null)
            compose.onNodeWithText(failure).assertExists()
            val file = File(app.cacheDir, tag)
            export(tag, file)
            compose.waitUntil(20_000) { file.isFile && file.readText() == expected }
            compose.waitUntil("Successful $tag retry clears the failure", 20_000) {
                compose.onAllNodesWithText(failure).fetchSemanticsNodes().isEmpty()
            }
        }
    }

    @Test
    fun importCountsAPlaceOnTwoListsOnceAndCanKeepJustTheSecondList() {
        val cathedral = SavedPlace(Place("pin:6.958300,50.941300", "Kölner Dom", LngLat(6.9583, 50.9413)), list = "Sightseeing", moreLists = listOf("Weekend"))
        val file = toGeoJSON(listOf(cathedral))
        launch()
        val vm = vm()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("settingsPanel")
        scrollToInSheet("importPlaces")
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            vm.importFiles { listOf(PickedFile("places.geojson") { file.byteInputStream() }) }
        }
        waitForTag("importDialog")
        waitForText(app.resources.getQuantityString(R.plurals.importReady, 1, 1))
        waitForText(app.resources.getQuantityString(R.plurals.importSave, 1, 1))
        compose.onNodeWithText("Weekend").assertIsDisplayed()
        compose.onNodeWithText("Sightseeing").performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag("importSave") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        saveScreen("import-multiple-lists", "importDialog")
        compose.onNodeWithTag("importSave").performClick()
        waitForText(app.resources.getQuantityString(R.plurals.importedN, 1, 1))
        assertEquals(listOf(cathedral.copy(list = "Weekend", moreLists = emptyList())), app.container.places.places.value.saved)
    }

    @Test
    fun aGoogleTakeoutListIsReviewedLookedUpAndSaved() {
        // (made up: a cell near Cologne's cathedral, 0x47bf259169cc9da1)
        val list = """
            Title,Note,URL,Tags,Comment
            Café Beispiel,Window seat,https://www.google.com/maps/place/x/data=!4m2!3m1!1s0x47bf259169cc9da1:0x1,,
            Nirgendwo,,https://www.google.com/maps/place/x/data=!4m2!3m1!1s0x47bf259169cc9da1:0x2,,
            Ohne Ort,,https://maps.app.goo.gl/abcdefgh,,
        """.trimIndent()
        val exact = """{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[6.95,50.93]},"properties":{"name":"Aussicht"}}]}"""
        val near = checkNotNull(cellCenter("47bf259169cc9da1"))
        fun feature(name: String, id: Int, at: LngLat) =
            """{"geometry":{"coordinates":[${at.lon},${at.lat}]},"properties":{"name":"$name","osm_type":"N","osm_id":$id,"osm_key":"amenity","osm_value":"cafe","extra":{"opening_hours":"24/7"}}}"""
        val asked = java.util.concurrent.CopyOnWriteArrayList<String>()
        val recorded = fakeHttp()
        val server = object : Http by recorded {
            override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse {
                if (path != "/api/search/api") return recorded.get(path, query)
                val name = query.first { it.first == "q" }.second.also(asked::add)
                val found = when (name) {
                    "Café Beispiel" -> feature(name, 11, near)
                    "Aussicht" -> feature(name, 12, LngLat(6.95, 50.93))
                    else -> ""
                }
                return HttpResponse(200, """{"type":"FeatureCollection","features":[$found]}""")
            }
        }
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            app.containerOverride = AppContainer(
                app, httpOverride = server, locationOverride = FakeLocation(COLOGNE), onlineOverride = true,
                offlineDirOverride = File(app.cacheDir, "offline-test"),
            ).also { it.askForNotifications = false }
        }
        fun saved() = app.container.places.places.value.saved
        launch()
        val vm = vm()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("settingsPanel")
        scrollToInSheet("importPlaces")
        // the system's file picker is not part of the app: what it hands over
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            vm.importFiles { listOf(PickedFile("Köln.csv") { list.byteInputStream() }, PickedFile("a.geojson") { exact.byteInputStream() }) }
        }
        waitForTag("importDialog")
        // nothing is asked or saved before the user says so, and rough places are not ticked
        waitForText(app.resources.getQuantityString(R.plurals.importSave, 1, 1))
        saveScreen("import-review", "importDialog")
        assertEquals(emptyList<String>(), asked)
        compose.onNodeWithTag("importLookup").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText(app.resources.getQuantityString(R.plurals.importSave, 2, 2)).fetchSemanticsNodes().isNotEmpty() }
        assertEquals(setOf("Café Beispiel", "Nirgendwo"), asked.toSet())
        saveScreen("import-looked-up", "importDialog")
        assertEquals(emptyList<SavedPlace>(), saved())
        compose.onNodeWithTag("importSave").performClick()
        compose.waitUntil(5_000) { saved().size == 2 }
        waitForText(app.resources.getQuantityString(R.plurals.importedN, 2, 2))
        val cafe = saved().first { it.place.name == "Café Beispiel" }
        assertEquals("N11", cafe.place.id)
        assertEquals("Köln" to "Window seat", cafe.list to cafe.note)

        // the one with a position in the file: the search is asked for it when its card opens
        val bare = saved().first { it.place.name == "Aussicht" }
        assertTrue(bare.place.id.startsWith("pin:"))
        assertFalse("Aussicht" in asked)
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.showPlace(bare.place) }
        compose.waitUntil(10_000) { saved().any { it.place.id == "N12" } }
        assertEquals("N12", vm.ui.value.place?.id)
        assertEquals(2, saved().size)
    }

    @Test
    fun placesOfAHalfReadZipCanBeSavedWhenTheLookupFindsNothing() {
        val recorded = fakeHttp()
        val server = object : Http by recorded {
            override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse =
                if (path == "/api/search/api") HttpResponse(200, """{"type":"FeatureCollection","features":[]}""") else recorded.get(path, query)
        }
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            app.containerOverride = AppContainer(
                app, httpOverride = server, locationOverride = FakeLocation(COLOGNE), onlineOverride = true,
                offlineDirOverride = File(app.cacheDir, "offline-test"),
            ).also { it.askForNotifications = false }
        }
        launch()
        val vm = vm()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("settingsPanel")
        val list = "Title,Note,URL\nNirgendwo,,https://www.google.com/maps/place/x/data=!4m2!3m1!1s0x47bf259169cc9da1:0x2"
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            vm.importFiles {
                listOf(
                    PickedFile("Köln.csv") { list.byteInputStream() },
                    PickedFile("Trip.csv") { "name,lat,lon\nAussicht,50.93,6.95".byteInputStream() },
                    PickedFile("gone.zip") { throw java.io.IOException() },
                )
            }
        }
        waitForTag("importDialog")
        waitForText(app.getString(R.string.importDamaged))
        compose.onNodeWithTag("importLookup").performClick()
        // looked up: the offer to do so is gone, and what was ready still is
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("importLookup").fetchSemanticsNodes().isEmpty() && vm.fileImport.value.let { it is AppViewModel.FileImport.Review && it.review.lookup == ImportReview.Lookup.Done } }
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag("importSave") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        saveScreen("import-damaged", "importDialog")
        compose.onNodeWithTag("importSave").performClick()
        compose.waitUntil(5_000) { app.container.places.places.value.saved.map { it.place.name } == listOf("Aussicht") }
    }

    /** Only the system picker is replaced. Deliver its result through the actual activity. */
    private fun pickDocument(tag: String, name: String) {
        val file = File("src/test/resources/fixtures", name).absoluteFile
        tap(tag)
        scenario!!.onActivity { activity ->
            val picker = shadowOf(activity).nextStartedActivityForResult.intent
            assertEquals(Intent.ACTION_OPEN_DOCUMENT, picker.action)
            shadowOf(activity).receiveResult(picker, Activity.RESULT_OK, Intent().setData(Uri.fromFile(file)))
        }
    }

    @Test
    fun tripToolsRoutesOnlyTheFirstOfTwoGpxTracks() {
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        compose.onNodeWithText(app.getString(R.string.shareTrackHint)).assertDoesNotExist()
        tap("tripToolsToggle")
        pickDocument("trackChoose", "two-tracks.gpx")
        waitForTag("trackChoice0")
        compose.onNodeWithTag("trackChoice1").assertTextContains("North", substring = true)
        val model = vm()
        assertNull(model.ui.value.track)
        compose.onNodeWithTag("trackChoice0").performClick()
        compose.waitUntil(20_000) { model.ui.value.route?.id == "track" }
        assertEquals(listOf(LngLat(9.0, 48.0), LngLat(9.0, 48.01)), model.ui.value.track?.points)
        waitForText(app.getString(R.string.shareTrackHint))
        assertTrue(app.container.places.places.value.saved.isEmpty())
    }

    @Test
    fun swapReversesTheBendsOfAnOpenGpxTrack() = checkTrackSwap(loop = false)

    @Test
    fun swapReversesAGpxLoopEvenWithIdenticalStops() = checkTrackSwap(loop = true)

    private fun checkTrackSwap(loop: Boolean) {
        launch()
        val model = vm()
        val end = if (loop) "48" else "48.01"
        val track = parseTracks(
            """<gpx><trk><trkseg>
                <trkpt lat="48" lon="9"/><trkpt lat="48.003" lon="9.006"/>
                <trkpt lat="48.007" lon="9.002"/><trkpt lat="$end" lon="9"/>
            </trkseg></trk></gpx>""",
        ).single()
        compose.runOnIdle { model.followTrack(track, "Start", "End", TravelMode.WALK) }
        compose.waitUntil(20_000) { model.ui.value.route?.id == "track" }
        for (points in listOf(track.points.reversed(), track.points)) {
            val previous = model.ui.value.route
            tap("swap")
            compose.waitUntil(20_000) { model.ui.value.route?.let { it !== previous } == true }
            assertEquals(points, model.ui.value.activeTrack?.points)
            assertEquals(points, model.ui.value.route?.shape)
        }
    }

    @Test
    fun takeoutPreviewCanBeCancelledAndReopenedWithoutSavingDuplicates() {
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("settingsPanel")
        fun pick() {
            pickDocument("importPlaces", "takeout.zip")
            waitForTag("importDialog")
            waitForText(app.resources.getQuantityString(R.plurals.importSave, 1, 1))
            assertTrue(app.container.places.places.value.saved.isEmpty())
        }
        pick()
        compose.onNodeWithText(app.getString(R.string.cancel)).performClick()
        compose.waitUntil(10_000) { shown("importDialog") == 0 }
        pick()
        compose.onNodeWithTag("importSave").performClick()
        waitForText(app.resources.getQuantityString(R.plurals.importedN, 1, 1))
        val saved = app.container.places.places.value.saved.single()
        assertEquals("Café", saved.place.name)
        assertEquals("Ausflüge", saved.list)
        assertEquals(LngLat(7.0, 50.0), saved.place.lngLat)

        pickDocument("importPlaces", "takeout.zip")
        waitForText(app.getString(R.string.importAlreadySaved))
        compose.onNodeWithTag("importSave").assertIsNotEnabled()
    }

    @Test
    fun aGpxWithoutPlacesOffersItsTracksBeforeRoutingOneOfThem() {
        launch()
        val vm = vm()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("settingsPanel")
        scrollToInSheet("importPlaces")
        pickDocument("importPlaces", "two-tracks.gpx")
        waitForTag("trackPreview")
        assertNull(vm.ui.value.route)
        assertEquals(2, vm.ui.value.gpxPreview?.size)
        compose.onNodeWithTag("trackDirections").performClick()
        waitForText(app.getString(R.string.importTracks))
        compose.onNodeWithTag("trackChoice0").assertTextContains("South", substring = true)
        assertNull(vm.ui.value.track)
        compose.onNodeWithText(app.getString(R.string.walk)).performClick()
        compose.onNodeWithTag("trackChoice1").performClick()
        compose.waitUntil(20_000) { vm.ui.value.route?.id == "track" }
        assertEquals(Panel.DIRECTIONS, vm.ui.value.panel)
        assertEquals(TravelMode.WALK, vm.prefs.value.mode)
        assertEquals(listOf(LngLat(6.9583, 50.9413), LngLat(6.940605, 50.936596)), vm.ui.value.track?.points)
        assertTrue(app.container.places.places.value.saved.isEmpty())
        assertNull(vm.fileImport.value)
    }

    @Test
    @Config(qualifiers = "w660dp-h320dp-land-mdpi")
    fun aShortTrackCanBePickedBelowTheLengthWarningInLandscape() {
        RuntimeEnvironment.setFontScale(1.5f)
        launch()
        val vm = vm()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("settingsPanel")
        pickDocument("importPlaces", "mixed-tracks.gpx")
        waitForTag("trackPreview")
        tap("trackDirections")
        waitForText(app.getString(R.string.importTracks))
        compose.onNodeWithText(app.getString(R.string.walk)).assertIsDisplayed().performTouchInput { click() }
        // With only the tracks scrolling, the warning left a 2 dp strip to swipe on.
        compose.onNode(hasScrollToIndexAction() and hasAnyAncestor(isDialog())).performTouchInput { swipeUp() }
        compose.onNodeWithTag("trackError").assertIsDisplayed()
        compose.onNodeWithTag("trackChoice0").assertIsDisplayed().assertIsNotEnabled()
        compose.onNodeWithTag("trackChoice1").assertIsDisplayed().assertTextContains("Day trip", substring = true)
            .performTouchInput { click() }
        compose.waitUntil(20_000) { vm.ui.value.route?.id == "track" }
        assertEquals(TravelMode.WALK, vm.prefs.value.mode)
        assertEquals(listOf(LngLat(5.12, 52.09), LngLat(5.125, 52.105), LngLat(5.13, 52.12)), vm.ui.value.track?.points)
    }

    @Test
    fun aNewTripFromAPinOrHikingStageReplacesTheGpxPreview() {
        launch()
        val vm = vm()
        val tracks = parseTracks("""<gpx><trk><trkseg><trkpt lat="48" lon="9"/><trkpt lat="48.01" lon="9"/></trkseg></trk></gpx>""")
        val pin = Place("pin", "Start", LngLat(9.0, 48.0))
        compose.runOnIdle {
            vm.previewGpx(tracks)
            vm.showPlace(pin)
            vm.directionsFrom(pin)
        }
        assertNull(vm.ui.value.gpxPreview)
        assertEquals(SearchTarget.TO, vm.ui.value.searchTarget)
        compose.runOnIdle {
            vm.previewGpx(tracks)
            vm.showHikes()
        }
        tap("hikesStage0")
        assertNull(vm.ui.value.gpxPreview)
        assertEquals(5, vm.ui.value.track?.points?.size)
    }

    @Test
    fun aFileWithoutPlacesSaysSo() {
        launch()
        val vm = vm()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("settingsPanel")
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.importFiles { listOf(PickedFile("holiday.jpg") { byteArrayOf(1, 2, 3).inputStream() }) } }
        waitForTag("importOutcome")
        scrollToInSheet("importOutcome").assertTextContains(app.getString(R.string.importNone))
    }

    @Test
    fun aPlaceGoesOnSeveralListsAndGetsTheUsersOwnLabel() {
        val dom = Place("node/2", "Kölner Dom", LngLat(6.9583, 50.9413))
        val cafe = Place("node/1", "Café Reichard", LngLat(6.9566, 50.9413))
        app.container.places.update { it.copy(saved = listOf(SavedPlace(dom, list = "Sights"), SavedPlace(cafe, list = "Food"))) }
        fun saved() = app.container.places.places.value.saved.first { it.place.id == dom.id }
        launch()
        scenario!!.onActivity { ViewModelProvider(it)[AppViewModel::class.java].showPlace(dom) }
        waitForTag("placePanel")
        tap("list-Food")
        compose.waitUntil(5_000) { saved().lists == listOf("Sights", "Food") }
        tap("newList")
        waitForTag("nameDialog")
        enterText("nameField", "Köln")
        compose.onNodeWithTag("icon-🏛️").performClick()
        compose.onNodeWithTag("nameSave").performClick()
        compose.waitUntil(5_000) { saved().lists == listOf("Sights", "Food", "🏛️ Köln") }
        tap("list-Sights")
        compose.waitUntil(5_000) { saved().lists == listOf("Food", "🏛️ Köln") }

        tap("ownLabel")
        waitForTag("nameDialog")
        enterText("nameField", "Meeting point")
        compose.onNodeWithTag("nameSave").performClick()
        compose.waitUntil(5_000) { saved().ownLabel == "Meeting point" }
        waitForText("Meeting point")
        saveScreen("place-lists")
        // the star would lose all that: "Undo" brings it back
        val before = app.container.places.places.value.saved
        tap("saveButton")
        waitForText(app.getString(R.string.placeRemoved, dom.name))
        compose.onNodeWithText(app.getString(R.string.undo)).performClick()
        compose.waitUntil(5_000) { app.container.places.places.value.saved == before }
    }

    @Test
    fun aListIsRenamedAndDeletedAndComesBackWithUndo() {
        val dom = SavedPlace(Place("node/2", "Kölner Dom", LngLat(6.9583, 50.9413)), list = "Sights", moreLists = listOf("Food"))
        val cafe = SavedPlace(Place("node/1", "Café Reichard", LngLat(6.9566, 50.9413)), list = "Food")
        app.container.places.update { it.copy(saved = listOf(dom, cafe)) }
        fun lists() = app.container.places.places.value.saved.map { it.lists }
        fun rename(text: String) {
            compose.onNodeWithContentDescription(app.getString(R.string.renameList)).performClick()
            waitForTag("nameDialog")
            enterText("nameField", text, replace = true)
            compose.onNodeWithTag("nameSave").performClick()
        }
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.savedPlaces)).performClick()
        waitForTag("savedList")
        // off the map with its eye, which a new name doesn't change; "Zoom" puts it back
        fun hidden() = app.container.places.places.value.hiddenLists
        compose.onNodeWithContentDescription(app.getString(R.string.listOnMapNamed, "Food")).performClick()
        assertEquals(setOf("Food"), hidden())
        compose.onNodeWithText("Food").performClick()
        waitForTag("listPlaces")
        rename("🍽️ Eat out")
        waitForText("🍽️ Eat out")
        saveScreen("saved-list")
        assertTrue("🍽️ Eat out" in hidden())
        compose.onNodeWithTag("listZoom").performClick()
        compose.waitUntil(5_000) { "🍽️ Eat out" !in hidden() }
        // the list leaves room for the map it zooms
        val screen = compose.onNodeWithTag("root").fetchSemanticsNode().boundsInRoot
        val list = compose.onNodeWithTag("listPanel").fetchSemanticsNode().boundsInRoot
        assertTrue("the list covers the map", list.top > screen.height / 5 || list.width < screen.width)
        assertEquals(listOf(listOf("Sights", "🍽️ Eat out"), listOf("🍽️ Eat out")), lists())
        // the name of the other list: one list of two, until "Undo"
        rename("sights")
        waitForText(app.getString(R.string.listsMerged, "Eat out", "Sights"))
        assertEquals(listOf(listOf("Sights"), listOf("Sights")), lists())
        compose.onNodeWithText(app.getString(R.string.undo)).performClick()
        compose.waitUntil(5_000) { lists() == listOf(listOf("Sights", "🍽️ Eat out"), listOf("🍽️ Eat out")) }

        compose.onNodeWithContentDescription(app.getString(R.string.back)).performClick()
        waitForTag("savedList")
        saveScreen("saved-lists")
        compose.onNodeWithContentDescription(app.getString(R.string.listOnMapNamed, "Eat out")).performClick()
        assertEquals(setOf("🍽️ Eat out"), hidden())
        compose.onNodeWithText("Eat out").performClick()
        waitForTag("listPlaces")
        compose.onNodeWithContentDescription(app.getString(R.string.deleteList)).performClick()
        waitForTag("deleteListDialog")
        compose.onNodeWithTag("deleteListAll").performClick()
        // back to the lists; the place that is on another one stayed
        waitForTag("savedList")
        assertEquals(listOf(listOf("Sights")), lists())
        waitForText(app.getString(R.string.listDeleted, "Eat out"))
        // The other list can get a new name before the deletion is undone.
        compose.onNodeWithText("Sights").performClick()
        waitForTag("listPlaces")
        rename("🏛️ Sights")
        assertEquals(listOf(listOf("🏛️ Sights")), lists())
        compose.onNodeWithText(app.getString(R.string.undo)).performClick()
        compose.waitUntil(5_000) { lists().size == 2 }
        assertEquals(listOf(listOf("🏛️ Sights", "🍽️ Eat out"), listOf("🍽️ Eat out")), lists())
        assertEquals(setOf("🍽️ Eat out"), hidden())

        // A new list of the same name starts on the map, even without restarting the app.
        val vm = vm()
        scenario!!.onActivity {
            vm.deleteList("🍽️ Eat out", andPlaces = true)
            vm.addToNewList(dom.place.id, "🍽️ Eat out")
        }
        assertEquals(listOf(listOf("🏛️ Sights", "🍽️ Eat out")), lists())
        assertTrue(hidden().isEmpty())
    }

    @Test
    fun aTransferLinkAddsOnlyWhatFitsAndSaysSo() {
        app.container.places.update {
            it.copy(saved = List(MAX_SAVED - 1) { i -> SavedPlace(Place(id = "saved$i", name = "P$i", lngLat = LngLat(6.9, 50.9))) })
        }
        // the same two places as above (Kölner Dom is n1): one fits
        val value = "vVC7CgIxEOzvK5YUViKKD_SwU0SwsbATi6jrGUiyx96KiPhb_oA_Jhf1iFoKpghhZnZnMucEQMkpR5WCmqCWA-OIrMWNGPKqXtK7B1yoFJYJAMA53N-DQR6IDMmh8EmllTiSz8l4qcQAakPEW-O1RCaP02sMuv16BHSbjUGnVQGr5-tSWedMObKYsCoy99oF89ntaj0yjMnFEahwJetbMehJwsyCjsgxYU0hgWCTv-F6jbYk9uRQvbIlUcL_dvfZ3A-9Tckh1CDTvEUPw_bH75Jy5-UO"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse("http://localhost:8080/#import=$value")).setClass(app, MainActivity::class.java))
        waitForTag("importOffer")
        waitForText(app.getString(R.string.transferFull, "1", MAX_SAVED.toString()))
        compose.onNodeWithTag("transferAdd").performClick()
        compose.waitUntil(5_000) { app.container.places.places.value.saved.size == MAX_SAVED }
        assertEquals("Kölner Dom", app.container.places.places.value.saved.last().place.name)
    }

    @Test
    @Config(qualifiers = "w660dp-h320dp-land-mdpi")
    fun listSharingExplainsTheLimitOnAShortScreen() {
        val stations = List(201) { i ->
            val place = Place("station$i", "Station $i", LngLat(6.9 + i * 0.001, 50.9))
            SavedPlace(place, note = if (i == 0) "Meet here" else null)
        }
        val home = SavedPlace(Place("home", "Home", COLOGNE), PlaceLabel.HOME)
        app.container.places.update { it.copy(saved = stations + home) }
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.savedPlaces)).performClick()
        tap("shareGeneralList")
        waitForTag("shareListDialog")
        compose.onNodeWithTag("shareListSend").assertIsNotEnabled()

        // Even when the first line fits, the advice to export as a file can be cut off.
        val warning = compose.onNodeWithTag("shareListTooMany").assertIsDisplayed().fetchSemanticsNode()
        val layouts = mutableListOf<TextLayoutResult>()
        warning.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
        assertFalse(layouts.single().didOverflowHeight)
        assertEquals(warning.size.height.toFloat(), warning.boundsInRoot.height, 1f)
        compose.onNodeWithTag("shareListNotes").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun aSharedListLinkShowsTheListAndSavesACopy() {
        // made by the web app's encodeList + linkOfJson: "Köln" with the Dom (a note) and a pin
        val value = "Nc5BCoJAFIDhqzze-iHj6JhKrXIXncBENF455MzIOCQRXasLdLHAaPmv_u-JdyxjQoslHj7v0SLhhGVd_4o9VM4gZVGh8liSElGRxjInXFKVSCElEnaGrQ6P3TR2Z27dpV2cnwc9IWHlzG10c2APKYESWbaB_2Y_atNDGBiCW9ifbM8X5xligQ3VeGQO2l5hctoG2CYrYgU0zesL"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse("http://localhost:8080/#list=$value")).setClass(app, MainActivity::class.java))
        waitForTag("sharedListPanel")
        waitForText("Kölner Dom")
        waitForText("Climb the tower")
        tap("sharedListSave")
        compose.waitUntil(5_000) { app.container.places.places.value.saved.size == 2 }
        val saved = app.container.places.places.value.saved
        assertEquals(listOf("Köln", "Köln"), saved.map { it.list })
        assertEquals("Climb the tower\nbefore 10", saved.first { it.place.name == "Kölner Dom" }.note)
        waitForTag("sharedListMessage")
        // all saved now: nothing more to copy
        compose.onNodeWithTag("sharedListSave").assertIsNotEnabled()
    }

    @Test
    fun aDamagedSharedListLinkSaysSo() {
        launch(Intent(Intent.ACTION_VIEW, Uri.parse("http://localhost:8080/#list=Nc5BCoJAFIDhqzze-iHj6JhKrXIXnc")).setClass(app, MainActivity::class.java))
        waitForTag("sharedListPanel")
        waitForText("the link is incomplete or damaged")
    }

    @Test
    @RecordedOnly("uses the recorded search results and checks the requests")
    fun sharedDirectionsWaitForEachChoiceBeforeRouting() {
        val link = "https://www.google.com/maps/dir/?api=1&origin=Rudolfplatz&waypoints=tram" +
            "&destination=50.9413%2C6.9583&travelmode=walking"
        launch(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link).setClass(app, MainActivity::class.java))
        waitForText(app.getString(R.string.chooseSharedStop, 1, 3))
        // Pick a different match than the first suggestion.
        waitForText("Marie-Luise-Nikuta-Platz")
        compose.onNodeWithText("Marie-Luise-Nikuta-Platz").performClick()
        waitForText(app.getString(R.string.chooseSharedStop, 2, 3))
        waitForText("Rudolfplatz")
        assertTrue(fakeHttp().routeRequests.isEmpty())
        compose.onNodeWithText("Rudolfplatz").performClick()
        waitForTag("routeSummary")
        val model = vm()
        assertEquals(TravelMode.WALK, model.prefs.value.mode)
        assertEquals("Marie-Luise-Nikuta-Platz", model.ui.value.from?.name)
        assertEquals(TRAM_STOP, model.ui.value.via.single().lngLat)
        assertEquals(COLOGNE, model.ui.value.to?.lngLat)
        assertEquals(listOf("Rudolfplatz", "tram"), fakeHttp().searchAsked.map { it["q"] }.distinct())
    }

    @Test
    fun sharedTextWithAMapLinkOpensThePlace() {
        val intent = Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT, "Kölner Dom\nhttps://www.openstreetmap.org/?mlat=50.9413&mlon=6.9583#map=17/50.9413/6.9583")
            .setClass(app, MainActivity::class.java)
        launch(intent)
        waitForTag("placePanel")
        waitForText("Kölner Dom")
    }

    @Test
    fun routeShortcutUsesTheCurrentLocationAndThePinnedMode() {
        val here = Place("here", "Your location", COLOGNE, isMyLocation = true)
        val to = Place("to", "Rudolfplatz", LngLat(6.9399, 50.9362))
        val link = directionsLink("https://maps.example", listOf(here, to), TravelMode.CAR, false, RouteOptions())
        val shortcut = routeShortcut(app, link, to.name, R.drawable.ic_car)
        assertEquals(to.name, shortcut.shortLabel)
        assertEquals(MainActivity::class.java.name, shortcut.intent!!.component!!.className)
        assertNull(shortcut.intent!!.data)
        assertEquals(shortcut.id, shortcut.intent!!.getStringExtra("id"))

        app.container.settings.update { it.copy(mode = TravelMode.BIKE) }
        runBlocking { (app.container.location as FakeLocation).moveTo(LngLat(6.9531, COLOGNE.lat)) }
        launch(shortcut.intent!!)
        waitForTag("route-0")
        val model = vm()
        assertNull(model.ui.value.from)
        assertEquals(to.name, model.ui.value.to?.name)
        assertEquals(TravelMode.CAR, model.ui.value.route?.mode)
        assertTrue("6.9531" in lastTripAsked()!!)
        if (app.getSystemService(android.content.pm.ShortcutManager::class.java)!!.isRequestPinShortcutSupported) {
            scrollToInSheet("pinRoute").assertIsEnabled()
        } else {
            compose.onNodeWithTag("pinRoute").assertDoesNotExist()
        }
    }

    @Test
    fun restaurantHandsOffToItsReservationFormOnlyOnTap() {
        launch()
        val restaurant = Place(
            "N291364468", "Tattenbach", LngLat(11.5899248, 48.13995), address = "Tattenbachstraße 6, 80538 München",
            category = "amenity=restaurant", osmType = "node", osmId = 291364468L,
            tags = mapOf(
                "website" to "https://www.tattenbach.de/", "cuisine" to "bavarian", "reservation" to "recommended",
                "website:reservation" to "https://www.tattenbach.de/reservierungen",
            ),
        )
        val model = vm()
        val sent = mutableListOf<Intent>()
        IntentStubberRegistry.load { intent ->
            sent.add(intent)
            Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null)
        }
        try {
            compose.runOnIdle { model.showPlace(restaurant) }
            waitForTag("reserveTable")
            scrollToInSheet("reserveTable").assertTextEquals(app.getString(R.string.reserveTable, "www.tattenbach.de"))
            saveScreen("restaurant-reservations")
            assertTrue(sent.isEmpty())
            tap("reserveTable")
            assertEquals(Intent.ACTION_VIEW, sent.single().action)
            assertEquals("https://www.tattenbach.de/reservierungen", sent.single().dataString)
        } finally {
            IntentStubberRegistry.reset()
        }
    }

    @Test
    fun aRideOnlySharesThePointsThatWereShownAfterChoosingAnApp() {
        val phone = app.container.location as FakeLocation
        runBlocking { phone.moveTo(LngLat(11.5581, 48.1402)) }
        val trip = "http://localhost:8080/?dir=;11.5563,48.1768&names=|BMW%20Welt&mode=auto"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        waitForTag("route-0")
        val sent = mutableListOf<Intent>()
        // Intercept both actions even on a phone with an actual ride app installed.
        IntentStubberRegistry.load { intent ->
            sent.add(intent)
            Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null)
        }
        try {
            tap(hasText(app.getString(R.string.getRide)))
            waitForText("48.14020, 11.55810")
            waitForText("BMW Welt\n48.17680, 11.55630")
            saveScreen("ride-preview")
            assertTrue(sent.isEmpty())
            runBlocking { phone.moveTo(LngLat(11.559, 48.141)) }
            tap(hasText(app.getString(R.string.rideUber)))
            val ride = sent.single()
            assertEquals(Intent.ACTION_VIEW, ride.action)
            assertEquals("com.ubercab", ride.`package`)
            val uri = requireNotNull(ride.data)
            assertEquals("uber://riderequest", uri.toString().substringBefore('?'))
            assertEquals("48.14020", uri.getQueryParameter("pickup[latitude]"))
            assertEquals("11.55810", uri.getQueryParameter("pickup[longitude]"))
            assertEquals("48.17680", uri.getQueryParameter("dropoff[latitude]"))
            assertEquals("11.55630", uri.getQueryParameter("dropoff[longitude]"))
            assertEquals("BMW Welt", uri.getQueryParameter("dropoff[nickname]"))

            tap("swap")
            runBlocking { phone.moveTo(LngLat(11.560, 48.142)) }
            tap(hasText(app.getString(R.string.getRide)))
            waitForText("48.14200, 11.56000")
            tap(hasText(app.getString(R.string.rideShare)))
            val chooser = sent.last()
            assertEquals(Intent.ACTION_CHOOSER, chooser.action)
            val share = requireNotNull(IntentCompat.getParcelableExtra(chooser, Intent.EXTRA_INTENT, Intent::class.java))
            assertEquals(Intent.ACTION_SEND, share.action)
            val details = app.getString(R.string.rideDetails, "BMW Welt\n48.17680, 11.55630", "48.14200, 11.56000")
            assertEquals(app.getString(R.string.rideRequest, details), share.getStringExtra(Intent.EXTRA_TEXT))
        } finally {
            IntentStubberRegistry.reset()
        }
    }

    @Test
    @RecordedOnly("needs the recorded route from the cathedral to Rudolfplatz")
    fun everyModeChecksTheRequestedLocationAgainstTheRouteStart() {
        val trip = "http://localhost:8080/?dir=;6.940605,50.936596&names=|Rudolfplatz&mode=pedestrian"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        val model = vm()
        waitForTag("route-0")
        assertNull(model.ui.value.from)
        assertEquals(TravelMode.WALK, model.ui.value.route?.mode)
        compose.onNodeWithTag("routeEndsShort").assertDoesNotExist()

        tap("mode-BIKE")
        compose.waitUntil(10_000) { model.ui.value.route?.mode == TravelMode.BIKE }
        compose.onNodeWithTag("routeEndsShort").assertDoesNotExist()

        // The router still starts at the cathedral, but the new request starts well west of it.
        runBlocking { (app.container.location as FakeLocation).moveTo(LngLat(6.9531, COLOGNE.lat)) }
        compose.onNodeWithContentDescription(app.getString(R.string.refreshRoute)).performClick()
        waitForTag("routeEndsShort")
        compose.onNodeWithTag("routeEndsShort").assertTextContains(app.getString(R.string.routeStartsFar, "350 m"), substring = true)

        // The unselected tab and the full route just opened both miss the new start.
        val partial = app.getString(R.string.modePartWay)
        compose.waitUntil(10_000) { "CAR" in model.ui.value.modeTimes }
        compose.onNodeWithTag("mode-CAR").assert(hasContentDescription("${app.getString(R.string.car)}, $partial"))
        tap("mode-CAR")
        compose.waitUntil(10_000) { model.ui.value.route?.mode == TravelMode.CAR }
        compose.onNodeWithTag("mode-BIKE").assert(hasContentDescription("${app.getString(R.string.bike)}, $partial"))
        waitForTag("routeEndsShort")
        compose.onNodeWithTag("routeEndsShort").assertTextContains(app.getString(R.string.routeGapNotInTime), substring = true)

        // The spoken descriptions above can be complete even when the screen only says “P…”.
        compose.waitUntil(10_000) { "TRANSIT" in model.ui.value.modeTimes }
        val transit = formatDuration(checkNotNull(model.ui.value.modeTimes["TRANSIT"]).seconds, model.strings)
        fun checkComparison() {
            scrollToInSheet("mode-CAR")
            for ((tab, label) in listOf("mode-BIKE" to partial, "mode-TRANSIT" to transit)) {
                val text = hasAnyAncestor(hasTestTag(tab)) and hasText(label)
                val node = compose.onNode(text, useUnmergedTree = true).assertIsDisplayed().fetchSemanticsNode()
                val layouts = mutableListOf<TextLayoutResult>()
                node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
                val layout = layouts.single()
                assertFalse("$tab shortens $label", layout.isLineEllipsized(layout.lineCount - 1))
                assertTrue("$tab clips $label", node.boundsInRoot.height + 1f >= layout.multiParagraph.height)
            }
        }
        resizeMap(360, 780)
        checkComparison()
        resizeMap(600, 960, fontScale = 1.3f)
        checkComparison()
    }

    @Test
    fun refreshUsesANewPositionAndKeepsTheRestOfTheTrip() {
        val trip = "http://localhost:8080/?dir=;6.95,50.94;6.9399,50.9362&names=|Neumarkt|Rudolfplatz" +
            "&mode=auto&avoid=tolls&at=2030-07-12T08:30:00Z&arrive=1"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        waitForTag("route-0")
        fun carTrip() = fakeHttp().routeRequests.last { "\"date_time\"" in it }
        val original = carTrip()
        assertTrue("6.9583" in original && "\"use_tolls\":0.0" in original && "\"type\":2" in original)
        val refresh = compose.onNodeWithContentDescription(app.getString(R.string.refreshRoute))
        refresh.assertIsDisplayed()
        saveScreen("refresh-route")

        // Even a fix young enough to start a trip predates the tap. Wait for the next one.
        val phone = app.container.location as FakeLocation
        runBlocking { phone.moveTo(COLOGNE, android.os.SystemClock.elapsedRealtime() - 5_000) }
        refresh.performClick()
        waitForTag("routesReloading")
        refresh.assertIsNotEnabled()
        assertEquals(1, shown("route-0"))
        runBlocking { phone.moveTo(LngLat(6.9531, COLOGNE.lat)) }
        compose.waitUntil(10_000) { shown("routesReloading") == 0 }
        assertEquals(original.replace("6.9583", "6.9531"), carTrip())
        val model = vm()
        assertNull(model.ui.value.from)

        // Reversing makes "Your location" the destination. It still moves on refresh.
        compose.onNodeWithTag("reverseTrip").performClick()
        waitForTag("route-0")
        val reversed = carTrip()
        assertTrue("6.9531" in reversed)
        runBlocking { phone.moveTo(LngLat(6.9512, COLOGNE.lat)) }
        refresh.performClick()
        compose.waitUntil(10_000) { model.ui.value.to?.lngLat?.lon == 6.9512 && shown("routesReloading") == 0 }
        assertEquals(reversed.replace("6.9531", "6.9512"), carTrip())
    }

    @Test
    @RecordedOnly("holds the driving order while switching to walking")
    fun onlyTheCurrentTripCanReorderStops() {
        val trip = "https://openwebmap.org/?dir=6.9732,50.9409;6.974,50.958;6.940605,50.936596;6.9583,50.9413" +
            "&mode=auto&names=Deutz%7CZoo%7CRudolfplatz%7CDom"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        val model = vm()
        waitForTag("route-0")
        fun stops() = model.ui.value.via.map { it.name }
        val swap = HttpResponse(200, """{"trip":{"locations":[{"original_index":0},{"original_index":2},{"original_index":1},{"original_index":3}]}}""")
        val driving = CompletableDeferred<HttpResponse>()
        val walking = CompletableDeferred<HttpResponse>()
        var requests = 0
        fakeHttp().optimizeReply = {
            val reply = if (++requests == 1) driving else walking
            withContext(NonCancellable) { reply.await() }
        }
        tap("optimizeStops")
        compose.waitUntil(10_000) { requests == 1 }
        tap("mode-WALK")
        compose.waitUntil(10_000) { model.ui.value.route?.mode == TravelMode.WALK }
        tap("optimizeStops")
        compose.waitUntil(10_000) { requests == 2 }
        driving.complete(swap)
        compose.waitForIdle()
        assertEquals(listOf("Zoo", "Rudolfplatz"), stops())
        compose.onNodeWithTag("optimizeStops").assertIsNotEnabled()
        walking.complete(swap)
        compose.waitUntil(10_000) { stops() == listOf("Rudolfplatz", "Zoo") }
    }

    @Test
    fun changingARouteOptionKeepsTheRoutesOnTheScreenUntilTheNewOnesAreThere() {
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        val asked = fakeHttp().routeRequests.size
        // the router's answer waits until the screen has been looked at
        val held = kotlinx.coroutines.CompletableDeferred<Unit>()
        fakeHttp().routesHeld = held
        // the options are in a card under the Options chip
        tap("optionsChip")
        waitForTag("optionsCard")
        tap(hasText(app.getString(R.string.avoidTolls)))
        // while the router works the panel is not emptied: the route stays, with a line above it
        compose.waitUntil(5_000) { shown("routesReloading") == 1 }
        assertEquals(1, shown("route-0"))
        held.complete(Unit)
        compose.waitUntil(10_000) { shown("routesReloading") == 0 }
        assertEquals(1, shown("route-0"))
        assertTrue(fakeHttp().routeRequests.size > asked)
        assertTrue(app.container.settings.prefs.value.routeOptions.avoidTolls)
    }

    @Test
    @RecordedOnly("the meeting matrix times the walk to one café")
    fun meetingTimesAndPinsFollowTheWalkingSpeed() {
        val slowWalk = CompletableDeferred<Pair<Int, Int>>()
        fakeHttp().meetingTimes = { speed -> if (speed == 2.0) slowWalk.await() else 574 to 603 }
        val trip = "https://openwebmap.org/?dir=6.9583,50.9413;6.940605,50.936596&mode=pedestrian"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        waitForTag("route-0")
        val model = vm()
        fun pins() = onMap { map, _ ->
            val markers = map.style!!.getSource("owm-markers")!!
            Shadow.extract<ShadowGeoJsonSource>(markers).shown?.features().orEmpty().count { it.getStringProperty("role") == "meet" }
        }
        tap("tripToolsToggle")
        tap("meetingFind")
        waitForTag("meetingPlace0")
        assertEquals(listOf(574.0, 603.0), model.ui.value.meeting!!.places!!.single().timesS)
        assertEquals(1, pins())

        tap("optionsChip")
        tap("routeSpeed")
        enterText("numberField", "2", replace = true)
        compose.onNodeWithTag("numberOk").performClick()
        compose.waitUntil(10_000) { fakeHttp().routeRequests.any { "\"walking_speed\":2" in it } && shown("routesReloading") == 0 }
        tap("tripToolsToggle")
        waitForTag("meetingFind")
        assertEquals(0, shown("meetingPlace0"))
        assertEquals(0, pins())

        // Starting another search must not put the old times under the new options.
        tap("meetingFind")
        waitForText(app.getString(R.string.meetingSearching))
        assertEquals(0, shown("meetingPlace0"))
        assertEquals(0, pins())
        slowWalk.complete(1423 to 1510)
        waitForTag("meetingPlace0")
        assertEquals(listOf(1423.0, 1510.0), model.ui.value.meeting!!.places!!.single().timesS)
        assertEquals(1, pins())
    }

    @Test
    fun aPersonalWalkingSpeedIsSavedAndSentToTheRouter() {
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("mode-WALK")
        tap("optionsChip")
        waitForTag("routeSpeed")
        assertKeyboardAllowed()
        tap("routeSpeed")
        enterText("numberField", "5", replace = true)
        compose.onNodeWithTag("numberOk").performClick()
        compose.waitUntil(10_000) { fakeHttp().routeRequests.any { "\"walking_speed\":5" in it } }
        assertEquals(5.0, app.container.settings.prefs.value.routing.routeSpeed(TravelMode.WALK))
    }

    @Test
    @RecordedOnly("the charging stop is on the recorded drive to Düsseldorf")
    fun aSharedChargingStopShowsItsTimeAndSourceWithoutAddingItAgain() {
        fakeHttp().routeFixture = "route/koeln-duesseldorf-alternatives.json"
        val trip = "https://openwebmap.org/?dir=6.918302,50.951226;6.817258,51.082026;6.773406,51.227679" +
            "&names=Köln%7CCharger%7CDüsseldorf&chg=1&chgKw=bnetza%3A150&mode=auto&ev=100&evs=50"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        waitForText(app.getString(R.string.evCovered))
        waitForText("150 kW")
        waitForText(app.getString(R.string.evChargeMin, "5"))
        waitForText("Bundesnetzagentur")
        assertEquals(0, shown("evAddStops"))
        assertTrue(vm().tripLink()!!.contains("chgKw=bnetza%3A150"))
        scrollToInSheet("evStops")
        saveScreen("shared-charging-stop", "evStops")

        // The charger is still within reach, but getting there uses some of the requested reserve.
        tap("optionsChip")
        tap("evReserve")
        tap("evReserve-40")
        waitForText(app.getString(R.string.evBelowReserve))
        scrollToInSheet("evStops")
        saveScreen("shared-charging-below-reserve", "evStops")
        compose.onNodeWithText("Your reserve target is 40%", substring = true).assertExists()
    }

    @Test
    fun carEngineChangesTheEstimateAndOnlyElectricShowsChargingStops() {
        fakeHttp().routeFixture = "route/koeln-duesseldorf-alternatives.json"
        launch()
        val model = vm()
        scenario!!.onActivity { model.directionsTo(Place("test", "Düsseldorf", LngLat(6.775, 51.225))) }
        val locale = java.util.Locale.forLanguageTag(app.container.strings.locale)
        fun estimate(label: Int, litres: Double, kg: String) {
            val text = app.getString(label, String.format(locale, "%.1f", litres), kg)
            waitForText(text)
            scrollToInSheet(hasText(text))
        }
        estimate(R.string.energyPetrol, 2.4, "6")
        tap("optionsChip")
        tap("carEngine")
        tap(hasText(app.getString(R.string.engineElectric)))
        enterText("numberField", "200")
        tap("numberOk")
        waitForTag("evNote")
        // how full it is changes the estimate, not the way
        val asked = fakeHttp().routeRequests.size
        tap("evStart")
        tap("evStart-50")
        val charge = java.text.NumberFormat.getPercentInstance(locale).format(0.3).replace("30", "25–30")
        waitForText(app.getString(R.string.evArrive, charge))
        // it says what it doesn't know: the test's router has no heights, its forecast is of another day
        waitForText(app.getString(R.string.evBasis, app.getString(R.string.evClimbUnknown), app.getString(R.string.evTempAssumed, "10°")))
        assertEquals(asked, fakeHttp().routeRequests.size)
        val kwh = app.getString(R.string.energyKwh, listOf(6.1, 8.2).joinToString("–") { String.format(locale, "%.1f", it) })
        waitForText(kwh)
        compose.onNode(hasText(kwh) and hasAnyAncestor(hasTestTag("energyLine"))).assertExists()
        scrollToInSheet("evBasis")
        saveScreen("electric-estimate")

        tap("carEngine")
        tap("carEngine-HYBRID")
        estimate(R.string.energyHybrid, 2.0, "5")
        assertEquals(0, shown("evNote"))
        assertEquals(0, shown("evRange"))
        saveScreen("hybrid-estimate")
        tap("carEngine")
        tap("carEngine-DIESEL")
        estimate(R.string.energyDiesel, 1.9, "5")
    }

    /** The cost as the energy line says it, of the route on screen. */
    private fun costLine(price: Double, currency: String, people: Int = 1): String {
        val locale = java.util.Locale.forLanguageTag(app.container.strings.locale)
        val model = vm()
        val litres = compose.runOnIdle { energyEstimate(checkNotNull(model.ui.value.route).maneuvers, false).amount }
        fun cost(n: Int) = formatCost(costOf(Span(litres, litres), price, n), currency, locale)
        val each = if (people > 1) " · " + app.getString(R.string.tripCostEach, cost(people)) else ""
        return app.getString(R.string.tripCost, cost(1)) + each
    }

    private fun madeUpStation(country: String, at: String) =
        """{"stations":[{"id":"fuel:$country:1","lngLat":[$at],"country":"$country","prices":{"e10":1.8},"updated":"2026-11-18T10:08+01:00","source":"$country"}],"sources":{"$country":{"name":"Test publisher (CC BY 4.0)"}},"max":[]}"""

    @Test
    fun aTripShowsWhatItCosts() {
        fakeHttp().routeFixture = "route/koeln-duesseldorf-alternatives.json"
        fakeHttp().routeCountry = "DE"
        fakeHttp().fuelPrices = madeUpStation("de", "6.96,50.94")
        launch()
        val model = vm()
        scenario!!.onActivity { model.directionsTo(Place("test", "Düsseldorf", LngLat(6.775, 51.225))) }
        waitForTag("tripCost")
        // the published price counts until there is an own one
        waitForText(costLine(1.8, "EUR"))
        tap("tripCost")
        waitForTag("tripCostDialog")
        compose.onNode(hasText("Test publisher", substring = true)).assertExists()
        saveScreen("trip-cost")
        saveScreen("trip-cost-dialog", "tripCostDialog")
        enterText("tripCostPrice", "2,1")
        compose.onNodeWithTag("tripCostSave").performClick()
        waitForText(costLine(2.1, "EUR"))
    }

    @Test
    fun aTripUsesThePublishedCurrencyForItsCostAndDetails() {
        fakeHttp().routeFixture = "route/koeln-duesseldorf-alternatives.json"
        fakeHttp().routeCountry = "IS"
        fakeHttp().fuelPrices = """{"stations":[{"id":"fuel:is:ao_000","lngLat":[6.96,50.94],"country":"is","currency":"ISK","prices":{"petrol":232.1},
            "updated":"2026-12-25T18:30+00:00","source":"is"}],"sources":{"is":{"name":"Gasvaktin (MIT)","snapshot":true}},"max":[]}"""
        launch()
        val model = vm()
        scenario!!.onActivity { model.directionsTo(Place("test", "Düsseldorf", LngLat(6.775, 51.225))) }
        waitForTag("tripCost")
        waitForText(costLine(232.1, "ISK"))
        tap("tripCost")
        waitForTag("tripCostDialog")
        val locale = java.util.Locale.forLanguageTag(app.container.strings.locale)
        val price = org.openwebmap.app.core.api.formatUnitPrice(232.1, "ISK", locale)
        compose.onNode(hasTestTag("tripCostSum") and hasText(price, substring = true)).assertExists()
        compose.onNode(hasText("Gasvaktin", substring = true) and hasText(price, substring = true)).assertExists()
    }

    @Test
    fun aTripWithoutCurrencyInformationCostsTheOwnPrice() {
        // Zürich–Bregenz
        fakeHttp().routeFixture = "route/zuerich-bregenz.json"
        fakeHttp().fuelPrices = madeUpStation("ch", "8.54,47.37")
        launch()
        val model = vm()
        scenario!!.onActivity { model.directionsTo(Place("test", "Bregenz", LngLat(9.747, 47.503))) }
        waitForTag("tripCost")
        // the station has no currency code, so we cannot assume francs
        waitForText(app.getString(R.string.tripCostEnter))
        tap("tripCost")
        waitForTag("tripCostDialog")
        compose.onNode(hasText("Test publisher", substring = true)).assertDoesNotExist()
        compose.onNode(hasText(app.getString(R.string.tripCostBorder), substring = true)).assertExists()
        enterText("tripCostPrice", "2,1")
        compose.onNodeWithTag("tripCostPeople").performClick()
        compose.onNodeWithTag("tripCostPeople-3").performClick()
        compose.onNodeWithTag("tripCostSave").performClick()
        // in the currency of the country the trip starts in
        waitForText(costLine(2.1, "CHF", people = 3))
        saveScreen("trip-cost-own")
        val saved = Settings(app).prefs.value.tripPrices
        assertEquals(listOf(2.1, "CHF", 3), listOf(saved.petrol?.price, saved.petrol?.currency, saved.people))

        // no own price for that car's fuel: again only a way to enter one
        tap("optionsChip")
        tap("carEngine")
        tap("carEngine-DIESEL")
        waitForText(app.getString(R.string.tripCostEnter))
    }

    @Test
    fun anOwnElectricCarIsSavedOnThePhoneAndFillsInTheOptions() {
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("optionsChip")
        val asked = fakeHttp().routeRequests.size
        tap("vehicle")
        tap("vehicle-add")
        enterText("vehicleName", "Leaf")
        tap("vehicleEngine")
        tap("vehicleEngine-null")
        enterText("vehicleRange", "240")
        enterText("vehicleBattery", "39")
        tap("vehiclePlug-CCS")
        // a car without a plug can't charge anywhere
        compose.onNodeWithTag("vehicleSave").assertIsNotEnabled()
        tap("vehiclePlug-CHADEMO")
        saveScreen("own-vehicle", "vehicleDialog")
        compose.onNodeWithTag("vehicleSave").performClick()
        // the car knows its engine and range, the charge is the trip's
        waitForTag("evStart")
        assertEquals(listOf(0, 0), listOf(shown("carEngine"), shown("evRange")))
        waitForTag("evNote")
        assertEquals(asked, fakeHttp().routeRequests.size)
        val leaf = Settings(app).prefs.value.vehicle!!
        assertEquals(listOf("Leaf", 240, 39.0, setOf(EvPlug.CHADEMO)), listOf(leaf.name, leaf.rangeKm, leaf.batteryKwh, leaf.plugs))

        tap("vehicle")
        tap("vehicle-change")
        tap("vehicleDelete")
        waitForTag("carEngine")
        assertEquals(emptyList<OwnVehicle>(), Settings(app).prefs.value.vehicles)
    }

    @Test
    fun switchingFromAFuelSavingCarToAMopedKeepsTheMopedSpeed() {
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("optionsChip")
        waitForTag("optionsCard")
        // The bike and walk tabs ask for their times too, so the last request can be theirs.
        val requests = fakeHttp().routeRequests
        scrollToInSheet("eco").performClick()
        compose.waitUntil(10_000) { requests.any { "\"top_speed\":100" in it } }
        scrollToInSheet("vehicle").performClick()
        tap("vehicle-SCOOTER")
        compose.waitUntil(10_000) { requests.any { "motor_scooter" in it } }
        assertFalse(requests.first { "motor_scooter" in it }.contains("top_speed"))
        assertEquals(0, shown("eco"))
    }

    @Test
    fun aHikeAsksForMountainPathsUpToItsLimit() {
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("mode-WALK")
        tap("optionsChip")
        waitForTag("optionsCard")
        tap("walkType")
        compose.onNodeWithText(app.getString(R.string.walkTypeHike)).performClick()
        tap("hikeDifficulty")
        compose.onNodeWithText("T4 · ${app.getString(R.string.sac4)}").performClick()
        compose.waitUntil(10_000) { lastTripAsked()?.contains("\"max_hiking_difficulty\":4") == true }
        assertEquals(4, app.container.settings.prefs.value.routeOptions.hikeDifficulty)
        // a hike has no wheelchair switch
        assertEquals(0, shown("wheelchair"))
    }

    @Test
    fun aBikeTripByJunctionNumbers() {
        val trip = "https://openwebmap.org/?dir=6.9583,50.9413;6.940605,50.936596&names=Dom%7CRudolfplatz&mode=bicycle"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        waitForTag("route-0")
        tap("tripToolsToggle")
        enterText("junctionNumbers", "31 99")
        tap("junctionsPlan")
        waitForText(app.getString(R.string.junctionNotNear, "99", "31"))
        enterText("junctionNumbers", "31 28? 16", replace = true)
        tap("junctionsPlan")
        waitForText(app.getString(R.string.junctionsInvalid))
        // A pasted list can exceed 200 characters. Never plan a truncated prefix.
        enterText("junctionNumbers", List(41) { "031" }.joinToString(" → "), replace = true)
        tap("junctionsPlan")
        waitForText(app.getString(R.string.junctionsTooMany))
        enterText("junctionNumbers", "31/٢٨ → 16.", replace = true)
        tap("junctionsPlan")
        waitForTag("trackActive")
        val vm = vm()
        compose.waitUntil(20_000) { vm.ui.value.route?.id == "track" }
        assertEquals(app.getString(R.string.junctionN, "31"), vm.ui.value.from?.name)
        assertEquals(app.getString(R.string.junctionN, "16"), vm.ui.value.to?.name)
        val track = requireNotNull(vm.ui.value.activeTrack)
        assertTrue(track.junctions)
        assertEquals(3, track.points.size)
        assertTrue(snapToLine(requireNotNull(vm.ui.value.route).shape, track.points[1])!!.distanceM <= 25)
        tap("swap")
        assertEquals(track.copy(points = track.points.reversed()), vm.ui.value.activeTrack)
    }

    @Test
    fun outingTimesUseTheClocksOfTheWayThere() {
        // Leave Porto (Portugal) for a walk from Tui (Spain) to Valença (Portugal).
        val trip = "https://openwebmap.org/?dir=-8.6445,42.0477;-8.6438,42.0279&names=Tui|Valença" +
            "&mode=pedestrian&outing=car&ofrom=-8.611,41.149&oname=Porto&at=2026-12-31T07:00:00Z"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        waitForTag("outingTotal")
        val model = vm()
        fun pick(item: String, hour: Int, minute: Int): Long? {
            tap("whenChip")
            tap(item)
            compose.runOnIdle {
                val dialog = ShadowDialog.getLatestDialog() as TimePickerDialog
                dialog.updateTime(hour, minute)
                dialog.getButton(DialogInterface.BUTTON_POSITIVE).performClick()
            }
            compose.waitForIdle()
            return model.ui.value.tripTime
        }
        val depart = pick("timeDepart", 8, 15)
        val arrive = pick("timeArrive", 10, 45)
        assertEquals(java.time.Instant.parse("2026-12-31T08:15:00Z").toEpochMilli(), depart)
        assertEquals(java.time.Instant.parse("2026-12-31T09:45:00Z").toEpochMilli(), arrive)
    }

    @Test
    fun anOutingPlansTheWayThereAndBackByPublicTransportOrByCar() {
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("mode-WALK")
        tap("tripToolsToggle")
        tap("outingPlanTransit")
        waitForTag("outingTotal")
        // the way there, then back from the Tour's end, and the last one home that day
        compose.waitUntil(10_000) { fakeHttp().planQueries.size >= 3 }
        assertTrue(fakeHttp().planQueries.any { it["arriveBy"] == "true" })
        // by car: a car park near the start is looked for
        tap("outing-car")
        compose.waitUntil(10_000) { fakeHttp().nearbyAsked.any { it["osm_tag"] == "amenity:parking" } }
        waitForTag("outingTotal")
        tap("outingEnd")
        compose.waitUntil(10_000) { shown("outingCard") == 0 }
    }

    @Test
    fun aSummitsCardDesignsATourThatBecomesAHikeWithAnOuting() {
        launch()
        val vm = vm()
        val peak = org.openwebmap.app.core.model.Place(id = "peak", name = "Peak", lngLat = org.openwebmap.app.core.geo.LngLat(6.95, 50.93), category = "natural=peak")
        compose.runOnIdle { vm.showPlace(peak) }
        tap("tourChip")
        // (on a phone the sheet's list reaches below the half-open sheet: opened, as a finger would)
        tap("designOption0")
        // start → summit → end as a hike, with an Outing by public transport
        compose.waitUntil(10_000) { vm.ui.value.outing != null }
        assertEquals(ApproachMode.TRANSIT, vm.ui.value.outing?.approach)
        assertEquals(listOf("peak"), vm.ui.value.via.map { it.id })
        assertEquals(TravelMode.WALK, app.container.settings.prefs.value.mode)
        assertEquals(WalkType.HIKE, vm.ui.value.linkOptions?.walkType)
        waitForTag("outingCard")
    }

    @Test
    @Config(qualifiers = "w660dp-h320dp-land-mdpi")
    fun routesHereScrollsToTheLastHikeAndTheBusLineBelowIt() {
        launch()
        val routes = waymarkedRoutes(
            List(4) { mapOf("name" to "Trail $it", "route" to "hiking", "id" to "$it") } +
                mapOf("g" to "bus", "refs" to "130 · 132"),
        )
        var selected: WaymarkedRoute? = null
        scenario!!.onActivity { activity ->
            activity.setContent {
                OwmTheme(ThemeChoice.LIGHT) { RoutesDialog(routes, { selected = it }, {}) }
            }
        }

        compose.onNodeWithText("130 · 132").performScrollTo().assertIsDisplayed()
        val stages = compose.onAllNodesWithTag("routeStages")[3]
        val button = stages.performScrollTo().assertIsDisplayed().fetchSemanticsNode()
        assertEquals(button.size.height.toFloat(), button.boundsInWindow.height, 1f)
        stages.performClick()
        assertEquals(routes[3], selected)
    }

    @Test
    fun theHikesChipListsStagesAndOneBecomesAHikeAlongTheRouteWithAnOuting() {
        launch()
        val vm = vm()
        // The last shortcut starts beyond the edge of a phone's screen.
        tapShortcut(hasTestTag("hikesChip"))
        waitForTag("hikesStage0")
        compose.onNodeWithTag("hikesStage0").assert(hasText("↑ 120 m ↓ 80 m", substring = true))
        // the Stage without heights: no "↑ 0 m"
        waitForTag("hikesStage1")
        compose.onNodeWithTag("hikesStage1").assert(hasText("Eifelsteig", substring = true))
        compose.onNodeWithTag("hikesStage1").assert(!hasText("↑", substring = true))
        tap("hikesStage0")
        // the Stage's stops as start and end, its line as the track, a hike with an Outing by
        // public transport around it
        compose.waitUntil(10_000) { vm.ui.value.outing != null }
        assertEquals(ApproachMode.TRANSIT, vm.ui.value.outing?.approach)
        assertEquals(listOf("stop:a", "stop:b"), listOfNotNull(vm.ui.value.from?.id, vm.ui.value.to?.id))
        assertEquals(5, vm.ui.value.track?.points?.size)
        assertEquals(TravelMode.WALK, app.container.settings.prefs.value.mode)
        assertEquals(WalkType.HIKE, vm.ui.value.linkOptions?.walkType)
        waitForTag("shareTrip")
        waitForText(app.getString(R.string.shareTrackHint))
    }

    @Test
    @RecordedOnly("the recorded walk through Brandenburg Gate")
    fun eachStopShowsTheTimeFromThePreviousPlaceInDirectionsAndSteps() {
        fakeHttp().routeFixture = "route/berlin-walk-stop.json"
        val trip = "https://openwebmap.org/?dir=13.4136358,52.5219814;13.3777034,52.5162699;13.3392306,52.5084494" +
            "&names=Alexanderplatz%7CBrandenburg%20Gate%7CBerlin%20Zoo&mode=pedestrian"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        waitForTag("route-0")
        val minutes = app.container.strings.minAbbr
        val first = app.getString(R.string.legDurationFrom, "35 $minutes", "Alexanderplatz")
        val second = app.getString(R.string.legDurationFrom, "42 $minutes", "Brandenburg Gate")
        scrollToInSheet("stopField-0").assert(hasText("Brandenburg Gate") and hasText(first))
        scrollToInSheet("toField").assert(hasText("Berlin Zoo") and hasText(second))
        saveScreen("walk-leg-times")
        tap("stepsButton")
        waitForTag("steps")
        compose.onNodeWithTag("steps").performScrollToNode(hasText(first))
        compose.onNodeWithText("· Brandenburg Gate", substring = true).assertIsDisplayed()
        compose.onNodeWithTag("steps").performScrollToNode(hasText(second))
        compose.onNodeWithText("· Berlin Zoo", substring = true).assertIsDisplayed()
        saveScreen("walk-arrivals")
    }

    @Test
    @RecordedOnly("the recorded walk through Brandenburg Gate")
    fun aStayAtAStopIsInTheArrivalAndTooLateIsSaid() {
        fakeHttp().routeFixture = "route/berlin-walk-stop.json"
        // to be at the Brandenburg Gate at a time long gone
        val trip = "https://openwebmap.org/?dir=13.4136358,52.5219814;13.3777034,52.5162699;13.3392306,52.5084494" +
            "&names=Alexanderplatz%7CBrandenburg%20Gate%7CBerlin%20Zoo&mode=pedestrian&stay=1-45&by=1-2026-01-05T10:00Z"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        val vm = vm()
        waitForTag("route-0")
        val strings = app.container.strings
        fun stay(min: Int) = app.getString(R.string.stayFor, formatDuration(min * 60.0, strings))
        fun atStops(min: Int) = app.getString(R.string.atStops, formatDuration(min * 60.0, strings))
        /** What the trip takes with its stay. */
        fun wholeTripS() = vm.ui.value.stopTimes(app.container.settings.prefs.value)!!.let { (it.last().arrive - it.first().leave) / 1000 }
        val walkS = vm.ui.value.route!!.legTimesS.sumOf { it!! }.toLong()
        scrollToInSheet("editStop-0").assert(hasText(stay(45), substring = true))
        waitForTag("stopWarning")
        saveScreen("stop-times")
        waitForText(atStops(45))
        assertEquals((walkS + 45 * 60).toDouble(), wholeTripS().toDouble(), 2.0)
        val asked = tripsAsked().size

        tap("editStop-0")
        waitForTag("visitDialog")
        saveScreen("stop-times-dialog", "visitDialog")
        tap("arriveBy")
        tap("stayChip")
        tap("stay-90")
        tap("visitDone")
        waitForText(atStops(90))
        compose.onNodeWithTag("editStop-0").assert(hasText(stay(90)))
        compose.onNodeWithTag("stopWarning").assertDoesNotExist()
        assertEquals((walkS + 90 * 60).toDouble(), wholeTripS().toDouble(), 2.0)
        // the link has it, and a walk doesn't depend on the clock: nothing more was asked
        assertTrue(vm.tripLink()!!.contains("stay=1-90"))
        assertEquals(asked, tripsAsked().size)

        tap("editStop-0")
        tap("removeStopTimes")
        compose.waitUntil(10_000) { vm.ui.value.via.single().visit == null }
        assertEquals(walkS.toDouble(), wholeTripS().toDouble(), 2.0)
    }

    @Test
    fun aStopOnTheWayIsAskedOfTheRouterAndCanBeTakenOutAgain() {
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("addStop")
        searchAndChoose("Rudolfplatz", fromHome = false)
        waitForTag("stopField-0")
        compose.waitUntil(10_000) { lastTripAsked()?.split("\"lon\"")?.size?.minus(1) == 3 }
        waitForTag("route-0")
        tap("removeStop-0")
        compose.waitUntil(10_000) { shown("stopField-0") == 0 }
        compose.waitUntil(10_000) { lastTripAsked()?.split("\"lon\"")?.size?.minus(1) == 2 }
    }

    @Test
    @RecordedOnly("the geocoder runs out of time on the first search")
    fun anIncompleteSearchAlongTheRouteCanBeRetriedBeforeSayingNothingWasFound() {
        val http = fakeHttp()
        http.alongResponse = """{"features":[],"total":0,"complete":false}"""
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("along-FUEL")
        waitForText(app.getString(R.string.alongPartial))
        compose.onNodeWithText(app.getString(R.string.nothingAlong)).assertDoesNotExist()

        http.alongResponse = null
        tap(hasText(app.getString(R.string.tryAgain)) and hasAnyAncestor(hasTestTag("alongRoute")))
        waitForTag("alongPlace")
        compose.onNodeWithTag("along-FUEL", useUnmergedTree = true).assertIsSelected()
        compose.onNodeWithText(app.getString(R.string.alongPartial)).assertDoesNotExist()

        http.alongResponse = """{"features":[],"total":0,"complete":true}"""
        enterText("alongName", "IKEA")
        tap("alongSearch")
        waitForText(app.getString(R.string.nothingAlong))
        compose.onNodeWithText(app.getString(R.string.alongPartial)).assertDoesNotExist()
    }

    @Test
    fun placesAlongTheRouteSayWhatTheyCostAndOneBecomesAStop() {
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("along-FUEL")
        waitForTag("alongPlace")
        // there and on again in five minutes each, without the stop in five
        waitForText(app.getString(R.string.minutesShort, "+5"))
        scrollToInSheet("alongNote").assert(hasText(app.getString(R.string.alongSome, shown("alongPlace"), 90)))
        saveScreen("along-route")
        // a chain typed: the chip's list goes, the chain's comes
        enterText("alongName", "Total")
        compose.waitUntil(10_000) { shown("alongPlace") == 0 }
        tap("alongSearch")
        waitForTag("alongPlace")
        scrollToInSheet("alongNote").assert(hasText(app.getString(R.string.alongPartial)))
        compose.onNodeWithTag("along-FUEL", useUnmergedTree = true).assertIsNotSelected()
        scrollToInSheet(hasTestTag("alongAdd") and hasContentDescription("Total", substring = true)).performClick()
        waitForTag("stopField-0")
        scrollToInSheet("stopField-0").assert(hasText("Total", substring = true))
    }

    @Test
    @RecordedOnly("the charging feed has a station absent from the search index")
    fun aChargerMissingFromTheIndexCanBeAddedAlongTheRoute() {
        val http = fakeHttp()
        http.alongResponse = """{"features":[],"total":0,"complete":true}"""
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("along-CHARGING")
        waitForText("City power")
        waitForText("Bundesnetzagentur")
        compose.onNodeWithText(app.getString(R.string.alongPartial)).assertDoesNotExist()
        http.alongResponse = """{"features":[],"total":0,"complete":false}"""
        enterText("alongName", "charging station")
        compose.waitUntil(10_000) { shown("alongPlace") == 0 }
        tap("alongSearch")
        waitForText(app.getString(R.string.alongPartial))
        tap(hasTestTag("alongAdd") and hasContentDescription("City power", substring = true))
        waitForTag("stopField-0")
        scrollToInSheet("stopField-0").assert(hasText("City power", substring = true))
    }

    /** Ignore duration estimates and alternative probes with extra coordinates. */
    private fun tripsAsked() = fakeHttp().routeRequests.filter {
        "exclude_locations" !in it && "\"directions_type\":\"none\"" !in it
    }

    private fun lastTripAsked(): String? = tripsAsked().lastOrNull()

    @Test
    fun aDestinationPinMovedOnTheMapIsWhereTheRouteGoes() {
        launch()
        val vm = vm()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        val to = vm.ui.value.to!!
        assertTrue(vm.canDragWaypoints())
        // what a long press and a drag on the destination's pin hand over
        val moved = LngLat(6.9612, 50.9411)
        scenario!!.onActivity { assertTrue(vm.moveWaypoint(to.id, "destination", moved)) }
        compose.waitUntil(10_000) {
            lastTripAsked()?.contains("6.9612") == true && vm.ui.value.routeLoad == RouteLoad.READY
        }
        // The other mode tabs can still be sending their requests. Check the planner
        // synchronously so those estimates cannot look like another move.
        val asked = tripsAsked()
        scenario!!.onActivity {
            val planned = vm.ui.value
            assertEquals(moved, planned.to?.lngLat)
            assertFalse(vm.moveWaypoint("elsewhere", "start", LngLat(6.9, 50.9)))
            assertSame(planned, vm.ui.value)
        }
        assertEquals(asked, tripsAsked())
    }

    /** Whether the panel is beside the map: a place opened over a trip is a small card there. */
    private fun panelBesideMap() = app.resources.configuration.screenWidthDp >= org.openwebmap.app.ui.SIDE_PANEL_MIN_WIDTH_DP

    @Test
    fun aSpotTappedOverATripOpensItsCardAndCanBecomeAStop() {
        launch()
        val vm = vm()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        val planned = vm.ui.value
        val shape = planned.route!!.shape
        val spot = shape[shape.size / 2]
        // (what a tap on the map calls, zoomed in)
        compose.runOnIdle {
            vm.onViewChanged(spot, 15.0, org.openwebmap.app.core.geo.BBox(spot.lon - 0.01, spot.lat - 0.01, spot.lon + 0.01, spot.lat + 0.01))
            vm.onMapTapped(spot)
        }
        waitForText(app.getString(R.string.droppedPin))
        waitForTag("addCardStop")
        // the trip is still there under the card, and after it
        assertTrue(vm.ui.value.routes.isNotEmpty())
        saveScreen("card-over-trip")
        // beside a side panel it is a small card: the trip stays in the panel, until its details are asked for
        val beside = panelBesideMap()
        assertEquals(beside, compose.onAllNodesWithTag("route-0").fetchSemanticsNodes().isNotEmpty())
        if (beside) {
            tap("placeDetails")
            waitForTag("placePanel")
            assertTrue(compose.onAllNodesWithTag("route-0").fetchSemanticsNodes().isEmpty())
            pressBack()
            waitForTag("tripCard")
            waitForTag("route-0")
        }
        pressBack()
        assertEquals(null, vm.ui.value.place)
        waitForTag("route-0")
        assertEquals(planned.to, vm.ui.value.to)
        if (beside) {
            // what is opened from the trip's panel closes the card
            compose.runOnIdle { vm.onMapTapped(spot) }
            waitForTag("tripCard")
            compose.runOnIdle { vm.showSteps() }
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("tripCard").fetchSemanticsNodes().isEmpty() }
            pressBack()
            waitForTag("route-0")
            assertEquals(null, vm.ui.value.place)
        }
        compose.runOnIdle { vm.onMapTapped(spot) }
        tap("addCardStop")
        waitForTag("stopField-0")
        assertEquals(listOf(spot), vm.ui.value.via.map { it.lngLat })
        assertEquals(planned.to, vm.ui.value.to)
    }

    @Test
    fun drivingTimeAppearsWhileTheBikeIsPendingWithoutMovingTheTabs() {
        val routes = kotlinx.coroutines.CompletableDeferred<Unit>()
        val bike = kotlinx.coroutines.CompletableDeferred<Unit>()
        val http = fakeHttp()
        http.routesHeld = routes
        http.bikeEstimateHeld = bike
        http.routeFixture = "route/zuerich-bregenz.json"
        try {
            val trip = "https://openwebmap.org/?dir=8.5402,47.3782;9.7394332,47.5020688&mode=transit"
            launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
            val vm = vm()
            waitForTag("itinerary-0")
            // The drive takes 1 h 37 min, two lines in the side panel.
            resizeMap(600, 960)
            val carTab = scrollToInSheet("mode-CAR")
            val bikeTab = compose.onNodeWithTag("mode-BIKE")
            fun bounds() = listOf(carTab, bikeTab).map { it.assertIsDisplayed().fetchSemanticsNode().boundsInRoot }
            val before = bounds()
            carTab.assert(hasContentDescription(app.getString(R.string.car)))
            routes.complete(Unit)
            compose.waitUntil(10_000) { "CAR" in vm.ui.value.modeTimes && "WALK" in vm.ui.value.modeTimes }
            val time = formatDuration(checkNotNull(vm.ui.value.modeTimes["CAR"]).seconds, vm.strings)
            carTab.assert(hasContentDescription("${app.getString(R.string.car)}, $time"))
            bikeTab.assert(hasContentDescription(app.getString(R.string.bike)))
            assertEquals(before, bounds())
            bike.complete(Unit)
            compose.waitUntil(10_000) { "BIKE" in vm.ui.value.modeTimes }
            // The fake serves the same recording for all three estimates.
            bikeTab.assert(hasContentDescription("${app.getString(R.string.bike)}, $time"))
            assertEquals(before, bounds())
        } finally {
            routes.complete(Unit)
            bike.complete(Unit)
        }
    }

    @Test
    fun theOtherModesTimesComeBackForTheSameTripAfterHome() {
        launch()
        val vm = vm()
        val all = setOf("CAR", "BIKE", "WALK", "TRANSIT")
        repeat(2) {
            searchAndChoose("Rudolfplatz")
            tap("directionsButton")
            waitForTag("route-0")
            compose.waitUntil(10_000) { vm.ui.value.modeTimes.keys.containsAll(all) }
            InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.home() }
            compose.waitUntil(5_000) { vm.ui.value.modeTimes.isEmpty() }
        }
    }

    @Test
    fun theDestinationMovesUpByItsHandlesMenuAndByDragging() {
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("routeSummary")
        tap("addStop")
        // another of the recorded results, by another name (the stops called Rudolfplatz are one station)
        enterText("searchField", "Rudolfplatz")
        waitForText("Marie-Luise-Nikuta-Platz")
        compose.onAllNodesWithText("Marie-Luise-Nikuta-Platz").onFirst().performClick()
        waitForTag("stopField-0")
        val destination = vm().ui.value.to!!.id
        val stop = vm().ui.value.via.single().id
        assertNotEquals(destination, stop)
        // the destination's handle, its menu: "Move up" swaps it with the stop
        tap(hasContentDescription(app.getString(R.string.movePoint, vm().ui.value.to!!.name)))
        compose.onNodeWithText(app.getString(R.string.moveUp)).performClick()
        compose.waitUntil(5_000) { vm().ui.value.to?.id == stop && vm().ui.value.via.singleOrNull()?.id == destination }
        // the new destination's handle dragged a row up puts them back
        scrollToInSheet(hasContentDescription(app.getString(R.string.movePoint, vm().ui.value.to!!.name))).performTouchInput {
            down(center)
            repeat(12) { moveBy(Offset(0f, -6.dp.toPx())) }
            up()
        }
        compose.waitUntil(5_000) { vm().ui.value.to?.id == destination && vm().ui.value.via.singleOrNull()?.id == stop }
        // with stops, reversing the whole trip is still one tap (in the panel's header)
        tap("reverseTrip")
        compose.waitUntil(5_000) { vm().ui.value.from?.id == destination && vm().ui.value.via.singleOrNull()?.id == stop }
    }

    @Test
    fun switchingDeparturesReplacesTheWalkAndRideTogether() {
        fakeHttp().transitPlan = "transit-berlin.json"
        launch()
        app.container.settings.update { it.copy(chances = true) }
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("mode-TRANSIT")
        waitForTag("journeyDepartures")
        assertEquals(0, shown("itinerary-1"))
        waitForText("RE 7")
        scrollToInSheet("journeyDepartures")
        saveScreen("transit-group")
        tap("itinerary-0")
        waitForText("S Strausberg Nord")
        tap("journeyDepartures")
        waitForTag("journeyDeparture-1")
        compose.onNodeWithTag("journeyDeparture-0").assertIsSelected()
        // how sure each of them is, the suggested one, and no percentage for a guess
        compose.onNodeWithTag("journeyDeparture-0").assertTextContains(app.getString(R.string.recommendedConnection))
        compose.onNodeWithTag("journeyDeparture-0").assertTextContains(app.getString(R.string.chancesSure, "").trim(), substring = true)
        compose.onNodeWithTag("journeyDeparture-1").assertTextContains(app.getString(R.string.chancesGuess, "|").substringAfter("|").trim(), substring = true)
        saveScreen("transit-departures")
        // like in the list: a trip that has started without them isn't the one to take
        scenario!!.moveToState(Lifecycle.State.CREATED)
        val before = app.container.clock
        app.container.clock = { java.time.Instant.parse("2026-12-20T09:42:00Z").toEpochMilli() }
        scenario!!.moveToState(Lifecycle.State.RESUMED)
        compose.waitUntil(5_000) {
            compose.onAllNodes(hasTestTag("journeyDeparture-0") and hasText(app.getString(R.string.recommendedConnection))).fetchSemanticsNodes().isEmpty()
        }
        compose.onNodeWithTag("journeyDeparture-0").assertIsSelected()
        app.container.clock = before
        tap("journeyDeparture-1")
        compose.waitUntil(5_000) { shown("journeyDeparture-1") == 0 }
        waitForText("Tropical Islands")
        val selected = vm().ui.value.itinerary!!
        assertEquals("RE 7", selected.legs[1].line)
        assertEquals(120.0, selected.legs.first().durationS, 0.0)
        assertNull(selected.legs[1].from.track)
        pressBack()
        waitForTag("itinerary-0")
    }

    @Test
    @RecordedOnly("the shared ride and connections")
    fun rentDirectlyFromBikeOrTransitAndReturnToTheOriginalTrip() {
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        tap("mode-BIKE")
        waitForTag("directRentals")
        assertTrue(fakeHttp().planQueries.none { it["directModes"] == "RENTAL" })
        tap("directRentals")
        waitForText("DemoRad")
        waitForTag("transitAttribution")
        saveScreen("direct-rentals")
        waitForText("1.5 km")
        val model = vm()
        compose.runOnIdle { model.setDistanceUnits(DistanceUnits.MILES) }
        waitForText("0.9 mi")
        tap("itinerary-0")
        waitForTag("rentalLeg")
        waitForText("Domplatz")
        waitForText("Hahnenstraße")
        assertEquals(0, shown("transitFare"))
        pressBack()
        waitForText("DemoRad")
        pressBack()
        waitForTag("route-0")
        tap("mode-TRANSIT")
        waitForText("RB 48")
        tap("directRentals")
        waitForText("DemoRad")
        pressBack()
        waitForText("RB 48")
        assertFalse(app.container.settings.prefs.value.routeOptions.sharing)

        // A map place can cover the preview. Only starting a new trip replaces it.
        tap("directRentals")
        waitForText("DemoRad")
        compose.runOnIdle { model.onPoiTapped("Tram Rudolfplatz", TRAM_STOP) }
        if (panelBesideMap()) {
            waitForTag("tripCard")
            waitForText("DemoRad")
            tap("placeDetails")
        }
        waitForTag("placePanel")
        assertEquals("DemoRad", model.ui.value.visiblePlan?.itineraries?.singleOrNull()?.legs?.getOrNull(1)?.rentalSystem)
        tap("directionsButton")
        waitForTag("directionsPanel")
        assertFalse(Panel.RENTALS in model.ui.value.stack)
    }

    @Test
    fun transitCoverageFollowsTheRequestedLocationAcrossTripsAndRefreshes() {
        val phone = app.container.location as FakeLocation
        runBlocking { phone.moveTo(LngLat(19.2636, 42.4411)) } // Podgorica
        launch()
        val model = vm()
        compose.runOnIdle { model.directionsTo(Place("bridge", "Millennium Bridge", LngLat(19.2582, 42.4455))) }
        waitForTag("route-0")
        tap("mode-TRANSIT")
        waitForTag("transitPartlyUncovered")

        // The last drive started in Montenegro. The new transit trip stays in Liechtenstein.
        runBlocking { phone.moveTo(LngLat(9.5091, 47.1666)) }
        compose.runOnIdle { model.directionsTo(Place("castle", "Schloss Vaduz", LngLat(9.524, 47.1395))) }
        waitForText("Schloss Vaduz")
        waitForTag("itinerary-0")
        assertEquals("47.166600,9.509100", fakeHttp().planQueries.last()["fromPlace"])
        assertEquals(0, shown("transitPartlyUncovered"))

        // A refresh can return no plan at all. Its explanation still belongs to the new origin.
        val refresh = compose.onNodeWithContentDescription(app.getString(R.string.refreshRoute))
        fakeHttp().noTransitRoute = true
        runBlocking { phone.moveTo(LngLat(19.2636, 42.4411)) } // Podgorica
        refresh.performClick()
        waitForText(app.getString(R.string.transitNotIn, "Montenegro"))

        // Only some regions' timetables: said with and without a connection.
        runBlocking { phone.moveTo(LngLat(14.4353, 50.083)) } // Prague
        refresh.performClick()
        waitForTag("transitIncomplete")
        fakeHttp().noTransitRoute = false
        refresh.performClick()
        waitForTag("itinerary-0")
        waitForTag("transitIncomplete")
    }

    @Test
    fun preferredMetroMovesTheU5AheadOfTheS5InBerlin() {
        fakeHttp().transitPlan = "transit-berlin-metro.json"
        app.container.clock = { java.time.Instant.parse("2026-12-20T10:50:00Z").toEpochMilli() }
        launch()
        val vm = vm()
        scenario!!.onActivity {
            vm.openDirections(Place("alex", "Alexanderplatz", LngLat(13.4132, 52.5219)), Place("hbf", "Berlin Hbf", LngLat(13.3694, 52.5251)))
        }
        tap("mode-TRANSIT")
        waitForTag("itinerary-0")
        val first = compose.onNodeWithTag("itinerary-0")
        first.assertTextContains("S 5")
        tap("transitModes")
        tap("prefer-SUBWAY")
        first.assertTextContains("U 5")
        compose.onNodeWithTag("itinerary-1").assertTextContains("S 5")
        saveScreen("transit-metro")
        tap("prefer-SUBWAY")
        first.assertTextContains("S 5")
        tap("prefer-BUS")
        waitForText(app.getString(R.string.transitModesUnavailable))
        first.assertTextContains("S 5")
    }

    @Test
    fun backFromALaterConnectionKeepsItInView() {
        clock("17:45")
        val link = "https://openwebmap.org/?dir=6.9583,50.9430;6.7942,51.2199&names=Köln%20Hbf%7CDüsseldorf%20Hbf&mode=transit"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        waitForTag("itinerary-2")
        fakeHttp().changePlan = { it.replace("2026-11-20T", "2026-11-21T") }
        tap("itinerary-later")
        waitForTag("itinerary-5")
        fun inspect(tag: String) {
            val row = scrollToInSheet(tag)
            val before = top(tag)
            row.performClick()
            waitForTag("transitTripPanel")
            pressBack()
            waitForTag(tag)
            row.assertIsDisplayed()
            assertEquals(before, top(tag), 1f)
        }
        inspect("itinerary-4")
        // The options above the list close when the next connection opens.
        tap("optionsChip")
        waitForTag("regionalOnly")
        inspect("itinerary-5")
    }

    @Test
    fun aFailedPageCanBeRetriedWithoutLosingConnections() {
        launch()
        val model = vm()
        scenario!!.onActivity {
            model.openDirections(Place("koeln", "Köln Hbf", LngLat(6.9583, 50.9430)), Place("duesseldorf", "Düsseldorf Hbf", LngLat(6.7942, 51.2199)))
        }
        tap("mode-TRANSIT")
        waitForTag("itinerary-1")
        val plan = checkNotNull(model.ui.value.transit)
        val error = app.getString(R.string.transitPageError)
        fakeHttp().changePlan = { throw org.openwebmap.app.core.api.ApiException("timeout", java.io.InterruptedIOException()) }
        tap("itinerary-earlier")
        waitForText(error)
        assertEquals(plan, model.ui.value.transit)
        compose.onNodeWithTag("itinerary-earlier").assertIsEnabled()
        saveScreen("transit-page-error")

        fakeHttp().changePlan = { it.replace("2026-11-20T", "2026-11-19T") }
        tap("itinerary-earlier")
        waitForTag("itinerary-5")
        assertEquals(listOf(plan.earlierCursor, plan.earlierCursor), fakeHttp().planQueries.mapNotNull { it["pageCursor"] })
        compose.onNodeWithText(error).assertDoesNotExist()
        assertEquals(plan.itineraries, model.ui.value.transit?.itineraries?.drop(3))

        fakeHttp().changePlan = { """{"itineraries":[],"direct":[]}""" }
        tap("itinerary-later")
        waitForText(app.getString(R.string.transitPageEmpty))
        compose.onNodeWithTag("itinerary-later").assertDoesNotExist()
        compose.onNodeWithTag("itinerary-earlier").assertIsEnabled()
        compose.onNodeWithTag("itinerary-5").assertExists()
    }

    @Test
    fun howSureAnArrivalIsStaysWhenItComesWhileAPageLoads() {
        val http = fakeHttp()
        val chances = CompletableDeferred<Unit>()
        val page = CompletableDeferred<Unit>()
        http.chancesHeld = chances
        http.pageHeld = page
        app.container.settings.update { it.copy(chances = true) }
        launch()
        val model = vm()
        scenario!!.onActivity {
            model.openDirections(Place("koeln", "Köln Hbf", LngLat(6.9583, 50.9430)), Place("duesseldorf", "Düsseldorf Hbf", LngLat(6.7942, 51.2199)))
        }
        tap("mode-TRANSIT")
        waitForTag("itinerary-1")
        http.changePlan = { it.replace("2026-11-20T", "2026-11-19T") }
        tap("itinerary-earlier")
        compose.waitUntil(5_000) { http.planQueries.any { "pageCursor" in it } }
        chances.complete(Unit)
        waitForText(app.getString(R.string.chancesSure, "").trim())
        page.complete(Unit)
        waitForTag("itinerary-5")
        assertNotNull(model.ui.value.transit!!.itineraries[3].chances)
    }

    @Test
    fun laterConnectionsAreATapAwayWhenThereIsOnlyTheWalk() {
        fakeHttp().walkOnly = true
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("mode-TRANSIT")
        waitForTag("transitWalk")
        compose.onNodeWithTag("transitWalk").assertTextContains(app.getString(R.string.walkStepsUnchecked))
        assertEquals(0, shown("itinerary-0"))
        tap(hasText(app.getString(R.string.transitLater)))
        waitForTag("itinerary-0")
        waitForTag("transitWalk")
    }

    @Test
    @RecordedOnly("checks the modes requested for a shared trip")
    fun aRegionalTransitLinkKeepsThePhonesOtherFiltersAndCanBePinned() {
        val filters = TransitFilters(excludedModes = setOf(VehicleKind.BUS))
        app.container.settings.update { it.copy(wheelchair = true, routeOptions = it.routeOptions.copy(transitFilters = filters)) }
        // A regional train in place of the fixture's ICE, so the missed change has a ticket note.
        fakeHttp().changePlan = { raw ->
            val plan = org.json.JSONObject(raw)
            plan.getJSONArray("itineraries").getJSONObject(0).getJSONArray("legs").getJSONObject(3)
                .put("mode", "REGIONAL_RAIL").put("displayName", "RE1")
            plan.toString()
        }
        val link = "https://openwebmap.org/?dir=6.9583,50.9430;6.7942,51.2199&mode=transit&reg=1&at=2026-11-20T17%3A45%3A00Z"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        waitForTag("itinerary-0")
        val model = vm()
        val plans = fakeHttp().planQueries
        val shortcut = routeShortcut(app, model.tripLink(forShortcut = true)!!, "Düsseldorf Hbf", R.drawable.ic_train)
        val modes = plans.first()["transitModes"].orEmpty().split(',')
        assertTrue("requested $modes", "REGIONAL_RAIL" in modes && "HIGHSPEED_RAIL" !in modes && "LONG_DISTANCE" !in modes && "BUS" !in modes)
        assertNotNull(plans.first()["time"])
        assertFalse(model.prefs.value.regionalOnly)
        tap("itinerary-0")
        waitForText(app.getString(R.string.ifMissedLongDistance))
        pressBack()
        tap("itinerary-later")
        compose.waitUntil(5_000) { plans.any { "pageCursor" in it } }
        assertTrue(plans.all { it["transitModes"] == plans.first()["transitModes"] })
        tap("optionsChip")
        scrollToInSheet("regionalOnly").assertIsSelected()
        compose.onNodeWithTag("stepFree").assertIsNotSelected()
        tap("regionalOnly")
        compose.waitUntil(5_000) { "HIGHSPEED_RAIL" in plans.last()["transitModes"].orEmpty() }
        assertNull(plans.last()["pedestrianProfile"])
        assertNull(Uri.parse(model.tripLink()!!).getQueryParameter("reg"))
        assertTrue(model.prefs.value.wheelchair)
        assertEquals(filters, model.prefs.value.routeOptions.transitFilters)

        // The shortcut leaves now, still on regional transport after the option was switched off.
        val before = plans.size
        scenario!!.onActivity { activity ->
            val original = activity.intent
            InstrumentationRegistry.getInstrumentation().callActivityOnNewIntent(activity, shortcut.intent!!)
            activity.intent = original
        }
        compose.waitUntil(5_000) { plans.size > before }
        assertEquals(plans.first()["transitModes"], plans.last()["transitModes"])
        assertNull(plans.last()["time"])
    }

    @Test
    fun theFirstTripsAreThereWhileTheServiceLooksForBetterOnes() {
        val held = kotlinx.coroutines.CompletableDeferred<Unit>()
        fakeHttp().planHeld = held
        clock("17:45")
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("mode-TRANSIT")
        waitForTag("itinerary-1")
        assertEquals(0, shown("itinerary-2"))
        // nothing to page from yet
        compose.onNodeWithTag("itinerary-later").assertIsNotEnabled()
        saveScreen("transit-first-trips")
        tap("itinerary-1")
        waitForTag("transitTripPanel")
        val opened = vm().ui.value.itinerary!!.id
        held.complete(Unit)
        compose.waitUntil(5_000) { vm().ui.value.transitSearch?.plan?.itineraries?.size == 3 }
        assertEquals("the open trip stays open", opened, vm().ui.value.itinerary?.id)
        pressBack()
        waitForTag("itinerary-2")
        compose.onNodeWithTag("itinerary-later").assertIsEnabled()
    }

    /** One of the two answers waits for the test to release it. */
    private fun openTripWithSharing(rentalsFirst: Boolean = false): kotlinx.coroutines.CompletableDeferred<Boolean> {
        val held = kotlinx.coroutines.CompletableDeferred<Boolean>()
        if (rentalsFirst) fakeHttp().ordinaryHeld = held else fakeHttp().sharingHeld = held
        clock("17:45")
        app.container.settings.update { it.copy(routeOptions = it.routeOptions.copy(sharing = true)) }
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("mode-TRANSIT")
        waitForTag("itinerary-0")
        return held
    }

    /** The plans for the lists, not those for the time on the tab. */
    private fun listed() = fakeHttp().planQueries.filter { "missedChanges" in it }.map { it["directModes"] }

    private fun top(tag: String) = compose.onNodeWithTag(tag).fetchSemanticsNode().boundsInRoot.top

    @Test
    fun tripsWithSharedBikesComeLaterInAListOfTheirOwn() {
        val held = openTripWithSharing()
        val line = compose.onNodeWithTag("sharingLine")
        scrollToInSheet("sharingLine").assertTextContains(app.getString(R.string.sharingSearching))
        assertEquals(0, shown("shared-0"))
        saveScreen("transit-sharing-searching")
        // (also where it is below the fold)
        val pin = { compose.onNodeWithTag("pinRoute").fetchSemanticsNode().positionInRoot.y }
        val pinned = pin()
        val before = listOf(top("sharingLine"), top("itinerary-0"), top("itinerary-1"))
        held.complete(true)
        waitForTag("shared-0")
        // three trips, the shortest 25 minutes; none is there sooner than the first list's
        line.assertTextContains(app.resources.getQuantityString(R.plurals.sharingTrips, 3, 3, "25 min"))
        assertEquals("nothing in the first list moves", before, listOf(top("sharingLine"), top("itinerary-0"), top("itinerary-1")))
        assertEquals("nor does the button below it", pinned, pin())
        saveScreen("transit-sharing-found")
        assertEquals(3, (0..5).sumOf { shown("itinerary-$it") })
        // to the second list, to one of its trips, back to that list, and back to where it began,
        // also when what is above the line got shorter meanwhile: a card open then is closed after a trip
        tap("optionsChip")
        waitForTag("regionalOnly")
        scrollToInSheet("sharingLine").performClick()
        compose.waitUntil(5_000) { compose.onNodeWithTag("sharingTitle").isDisplayed() && vm().ui.value.transitSearch?.sharing?.from != null }
        saveScreen("transit-sharing-list")
        tap("shared-0")
        waitForTag("transitTripPanel")
        pressBack()
        compose.waitUntil(5_000) { shown("sharingTitle") > 0 && compose.onNodeWithTag("sharingTitle").isDisplayed() }
        assertEquals(Panel.DIRECTIONS, vm().ui.value.panel)
        assertEquals(0, shown("regionalOnly"))
        pressBack()
        compose.waitUntil(5_000) { line.isDisplayed() }
        assertEquals(Panel.DIRECTIONS, vm().ui.value.panel)
        // Each list has pages of its own. A busy server shouldn't cost either list.
        fakeHttp().sharingHeld = CompletableDeferred(false)
        tap("shared-later")
        waitForText(app.getString(R.string.transitBusy))
        compose.onNodeWithTag("shared-later").assertIsEnabled()
        compose.onNodeWithTag("shared-2").assertExists()
        fakeHttp().sharingHeld = null
        tap("shared-later")
        waitForTag("shared-3")
        compose.onNodeWithText(app.getString(R.string.transitBusy)).assertDoesNotExist()
        assertEquals(3, (0..5).sumOf { shown("itinerary-$it") })
        // one search without shared vehicles, then one with them, its page and the retry
        assertEquals(listOf("WALK", "WALK,RENTAL", "WALK,RENTAL", "WALK,RENTAL"), listed())
        pressBack()
        assertNotEquals(Panel.DIRECTIONS, vm().ui.value.panel)
    }

    @Test
    fun aShortListStaysInPlaceWhenTripsWithSharedBikesCome() {
        // one card, all of it on the screen
        fakeHttp().transitPlan = "transit-berlin.json"
        val held = openTripWithSharing()
        val tops = { listOf("panel", "sharingLine", "itinerary-0").map(::top) }
        compose.waitForIdle()
        val before = tops()
        saveScreen("transit-sharing-short")
        held.complete(true)
        waitForTag("sharingTitle")
        compose.waitForIdle()
        assertEquals(before, tops())
    }

    @Test
    fun tripsWithoutRentalsAreStillOfferedWhenRentalTripsComeFirst() {
        app.container.settings.update { it.copy(chances = true) }
        val held = openTripWithSharing(rentalsFirst = true)
        val model = vm()
        compose.waitUntil(5_000) { model.ui.value.transitSearch?.plan?.itineraries?.firstOrNull()?.chances != null }
        val title = app.getString(R.string.moreWithoutRentals)
        scrollToInSheet("sharingLine").assertTextContains(title)
        val before = top("itinerary-0")
        val selected = model.ui.value.defaultTrip!!
        assertTrue(selected.usesSharing)
        held.complete(true)
        waitForTag("shared-0")
        compose.waitUntil(5_000) { model.ui.value.transitSearch?.sharing?.plan?.itineraries?.firstOrNull()?.chances != null }
        assertEquals(before, top("itinerary-0"))
        assertEquals(selected, model.ui.value.defaultTrip)
        tap("sharingLine")
        compose.onNodeWithTag("sharingTitle").assertTextContains(title)
        tap("shared-0")
        waitForTag("transitTripPanel")
        assertFalse(model.ui.value.itinerary!!.usesSharing)
        pressBack()
        fakeHttp().changePlan = { it.replace("2026-11-20T", "2026-11-21T") }
        tap("shared-later")
        waitForTag("shared-3")
        tap("itinerary-later")
        waitForTag("itinerary-3")
        assertEquals(listOf("WALK", "WALK,RENTAL", "WALK", "WALK,RENTAL"), listed())
    }

    @Test
    fun withoutTripsWithSharedBikesTheFirstListLooksForThemOnItsPages() {
        fakeHttp().sharedTrips = false
        val held = openTripWithSharing()
        // asked for before the first answer about shared bikes is there: looked at after it
        tap("itinerary-later")
        compose.waitUntil(5_000) { !vm().ui.value.transitPaging }
        assertEquals(listOf("WALK", "WALK,RENTAL", "WALK"), listed())
        held.complete(true)
        waitForTag("shared-0")
        assertEquals("LATER|1795201800", fakeHttp().planQueries.last()["pageCursor"])
        assertEquals("WALK,RENTAL", fakeHttp().planQueries.last()["directModes"])
    }

    @Test
    fun aFailedCheckForSharedBikesKeepsTheNewTrains() {
        fakeHttp().sharedTrips = false
        openTripWithSharing().complete(true)
        waitForText(app.getString(R.string.sharingNone))
        fakeHttp().sharingHeld = CompletableDeferred(false)
        fakeHttp().changePlan = { it.replace("2026-11-20T", "2026-11-21T") }
        tap("itinerary-later")
        waitForTag("itinerary-5")
        waitForText(app.getString(R.string.sharingUnknown))
        compose.onNodeWithTag("itinerary-later").assertIsEnabled()
        assertEquals(0, shown("sharingTitle"))
    }

    @Test
    fun aFailedSearchForSharedBikesLeavesTheConnections() {
        val held = openTripWithSharing()
        held.complete(false)
        compose.waitUntil(10_000) { vm().ui.value.transitSearch?.sharing?.load == org.openwebmap.app.core.api.SharingLoad.ERROR }
        scrollToInSheet("sharingLine").assertTextContains(app.getString(R.string.sharingUnknown))
        assertEquals(3, (0..5).sumOf { shown("itinerary-$it") })
        assertEquals(0, shown("sharingTitle"))
    }

    @Test
    fun aFollowedTripSaysWhenTheLocalTicketIsValidOnAnIce() {
        fakeHttp().changePlan = { raw ->
            val plan = org.json.JSONObject(raw)
            plan.getJSONArray("itineraries").getJSONObject(0).getJSONArray("legs").getJSONObject(3)
                .put("mode", "REGIONAL_RAIL").put("displayName", "RE1")
            plan.toString()
        }
        app.container.settings.update { it.copy(chances = true, regionalOnly = true) }
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("mode-TRANSIT")
        waitForTag("itinerary-0")
        tap("itinerary-0")
        tap("followTrip")
        waitForTag("followStep")
        waitForText(app.getString(R.string.ifMissedLongDistance))
        tap("followEnd")
        compose.waitUntil(5_000) { app.container.following.state.value == null }
        app.container.settings.update { it.copy(chances = false, regionalOnly = false) }
    }

    @Test
    fun aTripIsFollowedStepByStepUntilItIsEnded() {
        // (the ways to go on are by a bus that may have to be booked)
        fakeHttp().changePlan = { raw ->
            val plan = org.json.JSONObject(raw)
            val trips = plan.getJSONArray("itineraries")
            for (i in 1 until trips.length()) trips.getJSONObject(i).getJSONArray("legs").getJSONObject(1).put("mode", "BUS").put("routeLongName", "Rufbus A26")
            plan.toString()
        }
        app.container.settings.update { it.copy(chances = true) }
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("mode-TRANSIT")
        waitForTag("itinerary-0")
        tap("itinerary-0")
        tap("followTrip")
        waitForTag("followStep")
        waitForText("RB 48")
        waitForText(app.getString(R.string.chancesSure, "").trim())
        assertEquals(0, shown("followWay"))
        saveScreen("follow-board")
        // on the train: where to get off
        fun at(time: String) {
            app.container.clock = { java.time.Instant.parse("2026-11-20T$time:00Z").toEpochMilli() }
            compose.mainClock.advanceTimeBy(6_000)
        }
        at("17:53")
        waitForText(app.getString(R.string.followGetOff))
        waitForText(app.getString(R.string.followThen))
        saveScreen("follow-alight")
        // the next one left without them: how to go on, which is the trip from then on
        at("18:00")
        waitForText("Düsseldorf Hbf")
        tap("followNotOn")
        waitForTag("followTakeWay")
        waitForText(app.getString(R.string.followMissed, "ICE 118"))
        waitForText(app.getString(R.string.checkBooking))
        assertEquals(0, shown("followStep"))
        assertTrue(fakeHttp().followed.last().contains(""""said":{"ride":1,"aboard":false}"""))
        saveScreen("follow-missed")
        tap("followTakeWay")
        waitForTag("followStep")
        assertEquals(0, shown("followWay"))
        // the way back to it from the map, and the end of it
        while (vm().ui.value.panel != Panel.HOME) pressBack()
        tap("followResume")
        tap("followEnd")
        compose.waitUntil(5_000) { app.container.following.state.value == null }
        app.container.settings.update { it.copy(chances = false) }
    }

    @Test
    fun leaveNowRecommendationOnReturnFromTheStationBoard() {
        val http = fakeHttp()
        var refreshed = false
        http.changePlan = { raw ->
            val plan = org.json.JSONObject(raw)
            val trips = plan.getJSONArray("itineraries")
            if (refreshed) trips.remove(0)
            trips.getJSONObject(0).put("recommended", true)
            plan.toString()
        }
        val link = "https://openwebmap.org/?dir=6.9583,50.9430;6.7942,51.2199&mode=transit"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        waitForTag("itinerary-0")
        val first = scrollToInSheet("itinerary-0")
        first.assertTextContains("RB 48")
        assertEquals(1, shown("itinerary-0-recommended"))
        val searches = http.planQueries.size

        // The walk starts at 17:50 UTC, the train at 17:52. The passenger might be on it.
        scenario!!.moveToState(Lifecycle.State.CREATED)
        clock("17:55")
        scenario!!.moveToState(Lifecycle.State.RESUMED)
        first.assertTextContains("RB 48")
        saveScreen("transit-leave-now")
        assertEquals(0, shown("itinerary-0-recommended"))
        assertEquals(searches, http.planQueries.size)
        refreshed = true
        tap(hasText(app.getString(R.string.tripSearchAgain)))
        compose.waitUntil(5_000) { http.planQueries.size > searches }
        waitForTag("itinerary-0")
        first.assertTextContains("ICE 104")
        assertEquals(1, shown("itinerary-0-recommended"))
    }

    @Test
    fun anOpenConnectionFollowsItsTrains() {
        val rb = "20261120_18:52_de_3485890759"
        val ice = "20261120_12:00_de_3486155551"
        val next = "20261120_15:47_de_3485575715"
        fakeHttp().runsLate = mapOf(rb to 0, ice to 6)
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("mode-TRANSIT")
        waitForTag("itinerary-0")
        // the list alone asks for nothing
        clock("17:47")
        assertEquals(emptyList<String>(), fakeHttp().runsAsked.toList())
        tap("itinerary-0")
        waitForText(app.getString(R.string.tripLive, at("17:47")))
        assertEquals(setOf(rb, ice), fakeHttp().runsAsked.toSet())
        assertEquals(0, shown("tripFails"))
        waitForText(app.getString(R.string.tripDepartureChanged, "ICE 118", "Köln Messe/Deutz Bf", at("18:04"), at("17:58")))
        waitForText(app.getString(R.string.tripArrivalChanged, at("18:32"), at("18:26")))
        saveScreen("transit-live")
        // a minute later the first train is late: the ICE leaves too soon, the next one doesn't
        pressBack()
        waitForTag("itinerary-0")
        clock("17:49")
        fakeHttp().runsLate = mapOf(rb to 12, ice to 6, next to 3)
        fakeHttp().runsAsked.clear()
        tap("itinerary-0")
        waitForTag("tripFails")
        assertEquals(setOf(rb, ice, next), fakeHttp().runsAsked.toSet())
        waitForText(app.getString(R.string.tripChangeFails, "Köln Messe/Deutz Bf", "ICE 118", at("18:04"), at("18:08")))
        saveScreen("transit-live-fails")
        scrollToInSheet("noTimeToChange")
        saveScreen("transit-live-fails-change")
        // nothing answers: the times stay, and say how old they are
        pressBack()
        waitForTag("itinerary-0")
        clock("17:51")
        fakeHttp().runsLate = emptyMap()
        tap("itinerary-0")
        waitForText(app.getString(R.string.tripStale, at("17:49")))
        assertEquals(1, shown("tripFails"))
        val searches = fakeHttp().planQueries.size
        tap("tripSearchAgain")
        waitForTag("itinerary-0")
        compose.waitUntil("a new search", 5_000) { fakeHttp().planQueries.size > searches }
    }

    private fun ofThatDay(utc: String) = java.time.Instant.parse("2026-11-20T$utc:00Z").toEpochMilli()

    private fun clock(utc: String) {
        app.container.clock = { ofThatDay(utc) }
    }

    private fun at(utc: String) = clockTime(app, ofThatDay(utc))

    @Test
    fun bookingIsVisibleBeforeChoosingAConnection() {
        launch()
        fakeHttp().changePlan = { raw ->
            val plan = org.json.JSONObject(raw)
            val trips = plan.getJSONArray("itineraries")
            fun leg(trip: Int, index: Int) = trips.getJSONObject(trip).getJSONArray("legs").getJSONObject(index)
            leg(0, 3).put("mode", "ODM")
            leg(1, 1).put("mode", "BUS").put("headsign", "Alt-Tegel")
            leg(2, 1).put("mode", "BUS").put("routeLongName", "Rufbus A26")
            plan.toString()
        }
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("mode-TRANSIT")
        waitForTag("itinerary-0")
        val onCall = hasText(app.getString(R.string.onCallBooking))
        val check = hasText(app.getString(R.string.checkBooking))
        compose.onNodeWithTag("itinerary-0").assert(onCall)
        compose.onNodeWithTag("itinerary-1").assert(!onCall and !check)
        compose.onNodeWithTag("itinerary-2").assert(check and !onCall)
    }

    @Test
    fun publicTransportListsConnectionsAndOpensOne() {
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        tap("mode-TRANSIT")
        waitForTag("itinerary-0")
        assertEquals(0, shown("route-0"))
        assertEquals(0, shown("addStop"))
        // the recorded connections: RB 48, then ICE 118, with whose timetables they are
        waitForText("RB 48")
        waitForTag("transitAttribution")
        // The service flags stairs and escalators alike. An unchecked walk is a separate warning.
        val toStop = app.getString(R.string.uncheckedToFirstStop)
        val fromStop = app.getString(R.string.stepsFromLastStop)
        scrollToInSheet("itinerary-0").assertTextContains(toStop).assertTextContains(fromStop)
        saveScreen("transit-walk-warnings")
        // the fixture's change to the ICE is short: what missing it costs, in the list and the trip
        compose.onNodeWithTag("itinerary-0").assertTextContains("Short change in", substring = true)
        assertEquals("true", fakeHttp().planQueries.last { "missedChanges" in it }["missedChanges"])
        // what may keep one from boarding is in the list, what concerns many lines isn't
        compose.onNodeWithTag("itinerary-0").assertTextContains("RB 48 hält hier nicht.", substring = true)
        assertEquals(0, compose.onAllNodesWithText("Ferienfahrplan", substring = true).fetchSemanticsNodes().size)
        tap("itinerary-0")
        waitForTag("transitTripPanel")
        compose.onNodeWithText(toStop).assertExists()
        compose.onNodeWithText(fromStop).assertExists()
        scrollToInSheet(hasText("RB 48 hält hier nicht. Ursache: Stromausfall"))
        saveScreen("transit-notice")
        assertEquals(1, compose.onAllNodesWithText("Ferienfahrplan").fetchSemanticsNodes().size)
        tap("ifMissed-3")
        scrollToInSheet("ifMissed-3")
        saveScreen("transit-missed")
        waitForText("Köln Messe/Deutz Bf")
        // (so the fixture says; an ICE is nothing for a ticket for local transport only)
        assertEquals(1, compose.onAllNodesWithText(app.getString(R.string.ifMissedMidnight)).fetchSemanticsNodes().size)
        assertEquals(0, compose.onAllNodesWithText(app.getString(R.string.ifMissedLongDistance)).fetchSemanticsNodes().size)
        // Only the first ride has a forecast in this fixture.
        compose.onNodeWithTag("seatForecast-1", useUnmergedTree = true).assertTextContains(app.getString(R.string.transitFewSeats))
        assertEquals(0, shown("seatForecast-3"))
        // The fixture adds an exit description. It mustn't hide the steps warning.
        scrollToInSheet(hasText(app.getString(R.string.nearbyStationExit, "Konrad-Adenauer-Platz")))
        assertEquals(2, shown("walkSteps"))
        compose.onNodeWithText(app.getString(R.string.walkStepsUnchecked)).assertExists()
        compose.onNodeWithText(app.getString(R.string.walkHasSteps)).assertExists()
        saveScreen("transit-exit")
        pressBack()
        waitForTag("itinerary-0")
        // local and regional transport only: asked of MOTIS, and what it means said below
        assertNull(fakeHttp().planQueries.last()["transitModes"])
        val asked = fakeHttp().planQueries.size
        tap("optionsChip")
        // Direct trains arrive later here. Prefer them locally, keeping the earlier arrival.
        tap("fewerTransfers")
        compose.onNodeWithTag("itinerary-0").assertTextContains(app.getString(R.string.transfersNone), substring = true)
        compose.onNodeWithTag("itinerary-2").assertTextContains("RB 48")
        tap("fewerTransfers")
        compose.onNodeWithTag("itinerary-0").assertTextContains("RB 48")
        assertEquals(asked, fakeHttp().planQueries.size)
        tap("regionalOnly")
        compose.waitUntil(10_000) { fakeHttp().planQueries.size > asked }
        assertTrue(fakeHttp().planQueries.last()["transitModes"].orEmpty().contains("REGIONAL_RAIL"))
        assertFalse(fakeHttp().planQueries.last()["transitModes"].orEmpty().contains("HIGHSPEED_RAIL"))
        waitForText(app.getString(R.string.regionalOnlyNote).take(20))
        waitForTag("itinerary-0")
        tap("regionalOnly")
        compose.waitUntil(5_000) { !app.container.settings.prefs.value.regionalOnly }
        // how sure the arrival is: asked for only when wanted, one line in the list, a sentence in the trip
        assertNull(fakeHttp().planQueries.last()["chances"])
        val beforeChances = fakeHttp().planQueries.size
        tap("chances")
        compose.waitUntil(10_000) { fakeHttp().planQueries.drop(beforeChances).any { it["chances"] == "true" } }
        val sure = app.getString(R.string.chancesSure, "").trim()
        waitForText(sure)
        compose.onNodeWithTag("itinerary-0").assertTextContains(sure, substring = true)
        scrollToInSheet("itinerary-0")
        saveScreen("transit-chances")
        tap("itinerary-0")
        waitForTag("arrivalNote")
        saveScreen("transit-chances-trip")
        pressBack()
        waitForTag("itinerary-0")
        tap("optionsChip")
        tap("chances")
        compose.waitUntil(5_000) { !app.container.settings.prefs.value.chances }
        // a bike along: only trips that carry bikes, and how that is known said below
        val beforeBike = fakeHttp().planQueries.size
        tap("bikeOnBoard")
        compose.waitUntil(10_000) { fakeHttp().planQueries.drop(beforeBike).any { it["requireBikeTransport"] == "true" } }
        waitForText(app.getString(R.string.transitBikeNote).take(20))
        tap("bikeOnBoard")
        compose.waitUntil(5_000) { !app.container.settings.prefs.value.routeOptions.bikeOnBoard }
        // park and ride: a drive at the start only, and what it does said below
        val beforePr = fakeHttp().planQueries.size
        tap("parkRide")
        compose.waitUntil(10_000) { fakeHttp().planQueries.drop(beforePr).any { it["preTransitModes"]?.split(',')?.contains("CAR") == true } }
        assertTrue(fakeHttp().planQueries.drop(beforePr).none { it["postTransitModes"]?.contains("CAR") == true })
        waitForText(app.getString(R.string.transitParkRideNote).take(20))
        tap("parkRide")
        compose.waitUntil(5_000) { !app.container.settings.prefs.value.routeOptions.parkRide }
        // Step-free walks are a preference.
        tap("stepFree")
        waitForText(app.getString(R.string.preferStepFreeWalksNote).take(20))
        // back to the car: its routes again
        tap("mode-CAR")
        waitForTag("route-0")
        assertEquals(0, shown("itinerary-0"))
        app.container.settings.update { it.copy(transit = false) }
    }

    @Test
    fun zooCardOpensAnAccessibleToiletWithoutPromisingFullAccessToTheZoo() {
        launch()
        val zoo = Place(
            "W9393789", "Berlin Zoo", LngLat(13.3392306, 52.5084494), address = "Hardenbergplatz 8, Berlin",
            category = "tourism=zoo", osmType = "way", osmId = 9393789, tags = mapOf("wheelchair" to "limited"),
        )
        val model = vm()
        compose.runOnIdle { model.showPlace(zoo) }
        val restroom = app.getString(R.string.accessibleToiletAt, "Elephant House Restroom")
        waitForText(restroom)
        compose.onNodeWithText(app.getString(R.string.wheelchairLimited)).assertExists()
        compose.onNodeWithText(app.getString(R.string.wheelchairYes)).assertDoesNotExist()
        scrollToInSheet(hasText(app.getString(R.string.accessibleToiletAt, "Kolibri")))
        saveScreen("place-accessibility")
        tap(hasText(restroom))
        waitForText(app.getString(R.string.toiletAccessYes))
        assertEquals("N690485727", model.ui.value.place?.id)
    }

    @Test
    fun aStopsCardShowsItsDeparturesAndAPlacesCardWhatIsKnownAboutIt() {
        launch()
        // "tram" finds the tram stop Rudolfplatz (and nothing else)
        compose.onNodeWithTag("searchBar").performClick()
        enterText("searchField", "tram")
        waitForText("Rudolfplatz")
        compose.onAllNodesWithText("Rudolfplatz", substring = true).onFirst().performClick()
        waitForTag("placePanel")
        waitForTag("placeDepartures")
        waitForText("S 12")
        // a board of the station and its tram stop: where each one leaves from
        waitForText("Köln Dom/Hbf")
        waitForText("DELFI e.V. (CC BY 4.0)")
        waitForTag("placeDescription")
        waitForTag("placePhotos")
        waitForTag("placeForecast")
        // the credits link their licences' texts (CC BY and CC BY-SA ask for it)
        val timetables = licenceLinks("DELFI e.V. (CC BY 4.0) · SNCF (ODbL)")
        assertTrue(timetables.contains("https://creativecommons.org/licenses/by/4.0/"))
        assertTrue("$timetables", timetables.any { it.endsWith("/api/transit/v1/credits?lang=en") })
        // the alerts' licence isn't the timetable's
        val alerts = licenceLinks("${app.getString(R.string.realtimeData)} DELFI e.V. (CC BY-SA 4.0)")
        assertTrue("$alerts", alerts.contains("https://creativecommons.org/licenses/by-sa/4.0/"))
        assertTrue(licenceLinks("Deutscher Wetterdienst (CC BY 4.0)").contains("https://creativecommons.org/licenses/by/4.0/"))
        assertTrue(licenceLinks("CC BY-SA 4.0").contains("https://creativecommons.org/licenses/by-sa/4.0/"))
        // The imported review links to this review and its licence, even in a mixed list.
        waitForText(app.getString(R.string.reviewModified))
        compose.onNodeWithTag("reviewSearch").assertDoesNotExist()
        assertEquals(
            listOf("https://mangrove.reviews/list?signature=import-1", "https://creativecommons.org/licenses/by-sa/3.0/"),
            licenceLinks(app.getString(R.string.reviewModified)),
        )
        // the operator's notices: at the departure they are about, general ones once above all
        compose.onNodeWithTag("departure-0").assertTextContains("S 12 hält hier nicht. Ursache: Stromausfall")
        assertEquals(1, compose.onAllNodesWithTag("noticeLine", useUnmergedTree = true).fetchSemanticsNodes().size)
        compose.onNodeWithText("Ferienfahrplan").assertDoesNotExist()
        scrollToInSheet("generalNotices")
        tap("generalNotices")
        waitForText("Ferienfahrplan")
        saveScreen("departures-notices")
        tap("departure-0")
        waitForTag("tripStops")
        val inTrip = hasAnyAncestor(hasTestTag("tripStops"))
        compose.onNode(inTrip and hasText("S 12 hält hier nicht. Ursache: Stromausfall")).performClick()
        compose.onNode(inTrip and hasText("Ursache: Stromausfall")).assertIsDisplayed()
        compose.onNode(inTrip and hasText(app.getString(R.string.boardingStop))).assertIsDisplayed()
        val time = android.text.format.DateFormat.getTimeFormat(app).format(java.util.Date.from(java.time.Instant.parse("2026-11-20T17:50:00Z")))
        compose.onNode(inTrip and hasText(app.getString(R.string.scheduled), substring = true) and hasText(time, substring = true)).assertIsDisplayed()
        compose.onNode(inTrip and hasText("Hennef Bf")).assertIsDisplayed()
        compose.onNodeWithText(app.getString(R.string.internationalTrainStops)).assertDoesNotExist()
        compose.onNodeWithText("Köln Hansaring").assertDoesNotExist()
        tap("previousStops")
        compose.onNodeWithText("Köln Hansaring").assertIsDisplayed()
        tap("closeTripStops")
        compose.onNodeWithTag("departure-0").assertIsDisplayed()
    }

    @Test
    fun anInternationalTrainCanHaveMoreStopsThanTheTimetableLists() {
        val http = fakeHttp()
        val place = """{"name":"Wien Hauptbahnhof","stopId":"wien","lat":48.1845,"lon":16.3783,"scheduledDeparture":"2026-12-30T15:10:00Z"}"""
        http.localBoard = """{"stopTimes":[{"mode":"LONG_DISTANCE","tripId":"ec","displayName":"EC 202",
            "headsign":"Kraków Główny","place":$place}]}"""
        http.boardTrip = """{"legs":[{"from":$place,
            "to":{"name":"Břeclav","lat":48.754,"lon":16.893,"scheduledArrival":"2026-12-30T16:04:00Z"}}]}"""
        app.container.clock = { java.time.Instant.parse("2026-12-30T15:00:00Z").toEpochMilli() }
        launch()
        val model = vm()
        val station = Place("station", "Wien Hauptbahnhof", LngLat(16.3783, 48.1845), category = "railway=station")
        compose.runOnIdle { model.showPlace(station, lookupAddress = false) }
        waitForTag("departure-0")
        compose.onNodeWithTag("departure-0").assertTextContains("Kraków Główny")
        tap("departure-0")
        waitForTag("tripStops")
        compose.onNodeWithText("Břeclav").assertIsDisplayed()
        val note = hasText(app.getString(R.string.internationalTrainStops))
        compose.onNodeWithTag("tripStops").performScrollToNode(note)
        compose.onNode(note).assertIsDisplayed()
    }

    @Test
    fun aTrainFoundBeyondTheLocalBusesStaysOnTheBoardWhenChoosingTrain() {
        val http = fakeHttp()
        http.localBoard = """{"stopTimes":[{"mode":"BUS","displayName":"42","headsign":"Market",
            "place":{"name":"Köln Hbf","departure":"2026-11-20T17:51:00Z"}}]}"""
        launch()
        val model = vm()
        val station = Place("station", "Köln Hauptbahnhof", COLOGNE, category = "railway=station", otherNames = listOf("Köln Hbf"))
        compose.runOnIdle { model.showPlace(station, lookupAddress = false) }
        waitForTag("boardKind-TRAIN")
        compose.onNodeWithTag("departure-0").assertTextContains("Hennef Bf")
        compose.onNodeWithTag("departure-2").assertTextContains("Market")
        tap("boardKind-TRAIN")
        compose.waitUntil("asked for trains", 10_000) { http.boardAsked.size >= 3 }
        compose.onNodeWithTag("departure-2").assertTextContains("Wuppertal Oberbarmen Bf")
        tap("boardArrivals")
        waitForText(app.getString(R.string.fromPlace, "Köln Hansaring"))
        assertEquals(listOf("150", "250", "250", "250"), http.boardAsked.map { it["radius"] })
    }

    @Test
    fun theLinePickerDistinguishesTheTramAndBusWithTheSameNumber() {
        fakeHttp().localBoard = """{"stopTimes":[
            {"mode":"TRAM","displayName":"16","place":{"departure":"2026-11-20T17:51:00Z"}},
            {"mode":"BUS","displayName":"16","place":{"departure":"2026-11-20T18:35:00Z"}},
            {"mode":"BUS","displayName":"132","place":{"departure":"2026-11-20T18:40:00Z"}}]}"""
        launch()
        val model = vm()
        compose.runOnIdle { model.onPoiTapped("Dom/Hbf", TRAM_STOP, kind = "tram_stop") }
        waitForTag("boardKind-BUS")
        tap("boardLine")
        compose.onNodeWithText("Tram 16").assertExists()
        compose.onNodeWithTag("line-132").assertTextContains("132")
        compose.onNodeWithText("Bus 16").performClick()
        compose.onNodeWithTag("boardLine").assertTextContains("Bus 16")
        tap("boardKind-BUS")
        tap("boardLine")
        compose.onNodeWithTag("line-16").assertTextContains("16")
    }

    @Test
    fun aStopsBoardHasKindsLinesAndArrivalsAndKeepsItsRowsWhenItCannotBeRefreshed() {
        launch()
        val vm = vm()
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onPoiTapped("Haltepunkt Nirgendwo", TRAM_STOP, kind = "train_station") }
        waitForTag("departure-7")
        val asked = fakeHttp().boardAsked
        fun waitUntilAsked(what: Map<String, String>) =
            compose.waitUntil("asked for $what", 10_000) { asked.last().entries.containsAll(what.entries) }
        // eight rows are all there are: no more to show
        assertEquals("60", asked.last()["n"])
        assertEquals(0, shown("moreDepartures"))

        tap("boardKind-TRAM")
        waitUntilAsked(mapOf("mode" to "TRAM"))
        compose.waitUntil(5_000) { shown("departure-3") == 0 }
        compose.onNodeWithTag("departure-0").assertTextContains("Wesseling Wesseling")
        tap("boardLine")
        waitForTag("line-18")
        assertEquals(0, shown("line-S 12"))
        compose.onNodeWithTag("line-18").performClick()
        waitUntilAsked(mapOf("mode" to "TRAM", "n" to "150"))
        compose.waitUntil(5_000) { shown("departure-2") == 0 }
        compose.onNodeWithTag("departure-0").assertTextContains("Köln Buchheim Herler Str.")

        // no answer about the trains: those of the board that is there, and it says so
        fakeHttp().boardDown = true
        tap("boardKind-TRAIN")
        waitForTag("departuresStale")
        compose.onNodeWithTag("departure-0").assertTextContains("Hennef Bf")
        saveScreen("departures-stale")
        // nothing is known of the arrivals
        tap("boardArrivals")
        waitForText(app.getString(R.string.arrivalsError))
        assertEquals(0, shown("departure-0"))
        fakeHttp().boardDown = false
        tap(hasText(app.getString(R.string.tryAgain)))
        waitUntilAsked(mapOf("arriveBy" to "true", "direction" to "LATER"))
        waitForTag("departure-0")
        val origin = app.getString(R.string.fromPlace, "Köln Hansaring")
        compose.onNodeWithTag("departure-0").assertTextContains(origin)
        saveScreen("arrivals")
        // an arrival's stops: those before this one too
        tap("departure-0")
        waitForTag("tripStops")
        val inTrip = hasAnyAncestor(hasTestTag("tripStops"))
        compose.onNode(inTrip and hasText(app.getString(R.string.arrivalStop))).assertIsDisplayed()
        compose.onNode(inTrip and hasText("Köln Hansaring")).assertIsDisplayed()
    }

    /** The URLs the texts containing `text` link to. */
    private fun licenceLinks(text: String): List<String> =
        compose.onAllNodesWithText(text, substring = true, useUnmergedTree = true).fetchSemanticsNodes().flatMap { node ->
            node.config.getOrElse(SemanticsProperties.Text) { emptyList() }.flatMap { s ->
                s.getLinkAnnotations(0, s.length).mapNotNull { (it.item as? androidx.compose.ui.text.LinkAnnotation.Url)?.url }
            }
        }

    @Test
    @RecordedOnly("holds the places response while a downloaded article is on screen")
    fun aDownloadedExcerptIsLabelledAndStaysAboveTheIncomingPhoto() {
        val dir = File(app.cacheDir, "offline-card-test").apply { mkdirs() }
        val index = File("src/test/resources/fixtures/offline/tuebingen-mitte.search.sqlite").readBytes()
        val region = OfflineRegion(
            "tuebingen", "Tübingen", listOf(9.045, 48.515, 9.065, 48.525), 5, 7, "20261202T095029Zee59f09b",
            searchBytes = index.size.toLong(), searchFormat = org.openwebmap.app.core.offline.search.SEARCH_INDEX_FORMAT,
        )
        File(dir, "${region.files}.pmtiles").writeText("map!!")
        File(dir, "${region.files}.routing.tar").writeText("routing")
        File(dir, "${region.files}.search.sqlite").writeBytes(index)
        File(dir, "installed.json").writeText(encodeRegions(listOf(region)))
        val replies = kotlinx.coroutines.channels.Channel<HttpResponse>(1)
        val followUps = java.util.concurrent.atomic.AtomicInteger()
        val http = object : Http by fakeHttp() {
            override suspend fun getFromServer(path: String, query: List<Pair<String, String>>, server: String, preferAsync: Boolean) =
                when {
                    path != "/api/places/v1/media" -> get(path, query)
                    preferAsync -> replies.receive()
                    else -> HttpResponse(503, "").also { followUps.incrementAndGet() }
                }
        }
        val place = Place(
            "W29274390", "Stiftskirche St. Georg", LngLat(9.056, 48.5201),
            osmType = "way", osmId = 29274390, tags = mapOf("wikidata" to "Q875952"),
        )
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            // Process the immediate follow-up failure before the next UI frame.
            app.containerOverride = AppContainer(
                app, http, FakeLocation(place.lngLat), onlineOverride = true, offlineDirOverride = dir,
                compute = kotlinx.coroutines.Dispatchers.Main.immediate,
            ).also { it.askForNotifications = false }
        }
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity {
            vm = ViewModelProvider(it)[AppViewModel::class.java]
            vm.choose(place)
        }
        val label = app.getString(R.string.downloadedCopy)
        waitForText(label)
        scrollToInSheet(hasText(label, substring = true))
        assertTrue(licenceLinks(label).contains("https://creativecommons.org/licenses/by-sa/4.0/"))
        val text = checkNotNull(vm.ui.value.placeExtras.media?.description).text
        assertTrue(text.contains("Tübingen"))
        tap(hasText(text))
        val expandedHeight = compose.onNodeWithText(text).fetchSemanticsNode().size.height
        val answer = org.json.JSONObject(File("src/androidTest/assets/fixtures/place-media.json").readText())
        answer.getJSONObject("description").put("text", "Updated article. $text").put("url", "https://en.wikipedia.org/wiki/Stiftskirche")
        replies.trySend(HttpResponse(200, answer.toString())).getOrThrow()
        waitForText("Updated article.")
        waitForText("A. Author")
        compose.onNodeWithText(label, substring = true).assertDoesNotExist()
        assertTrue(compose.onNodeWithText("Updated article. $text").fetchSemanticsNode().size.height >= expandedHeight)
        val description = compose.onNodeWithTag("placeDescription").fetchSemanticsNode()
        val photos = compose.onNodeWithTag("placePhotos").fetchSemanticsNode()
        assertTrue(description.positionInRoot.y < photos.positionInRoot.y)

        // Reopening asks again. This time only a photo makes it through before
        // the connection drops, also for the retry. The photo and the text both stay.
        pressBack()
        scenario!!.onActivity { vm.choose(place) }
        waitForText(label)
        answer.remove("description")
        replies.trySend(HttpResponse(202, answer.toString())).getOrThrow()
        waitForText("A. Author")
        compose.waitUntil(20_000) { followUps.get() == 2 }
        compose.waitForIdle()
        compose.onNodeWithText(label, substring = true).assertExists()
        compose.onNodeWithText(text).assertExists()
    }

    @Test
    fun anOpenPlaceChecksItsAirAgainWhenThePhoneWakes() {
        var now = java.time.Instant.parse("2026-12-29T11:00:15Z").toEpochMilli()
        app.container.clock = { now }
        val http = fakeHttp()
        fun reading(hour: String, index: Int, no2: Int) = """{"air":{"index":$index,"measuredAt":"2026-12-29T${hour}:00:00Z",
            "station":"Köln Turiner Straße","distanceM":669,"components":[{"code":"NO2","unit":"µg/m³","value":$no2}],
            "source":"Umweltbundesamt","license":"dl-de/by-2-0"}}"""
        http.placeAir = reading("09", 1, 22)
        launch()
        val model = vm()
        val dom = Place("dom", "Kölner Dom", LngLat(6.95830, 50.94130))
        compose.runOnIdle { model.showPlace(dom, lookupAddress = false) }
        tap("airQuality")
        waitForText("NO2 22")

        fun wake(minutes: Long) {
            scenario!!.moveToState(Lifecycle.State.CREATED)
            now += minutes * 60_000L
            org.robolectric.shadows.ShadowSystemClock.simulateDeepSleep(java.time.Duration.ofMinutes(minutes))
            scenario!!.moveToState(Lifecycle.State.RESUMED)
            compose.waitForIdle()
        }
        wake(5)
        assertEquals(1, http.weatherRequests.count { it == "air" })
        http.placeAir = reading("11", 2, 49)
        wake(60)
        waitForText("NO2 49")
        compose.onNodeWithTag("airQuality").assertTextContains(app.getString(R.string.airModerate), substring = true)
        assertEquals(2, http.weatherRequests.count { it == "air" })

        http.placeAir = "{}"
        wake(20 * 60)
        assertEquals(dom, model.ui.value.place)
        compose.onNodeWithTag("airQuality").assertDoesNotExist()
        assertEquals(3, http.weatherRequests.count { it == "air" })
    }

    @Test
    fun retryAStreetPhotoAfterItsDownloadFails() {
        val http = fakeHttp()
        http.panoramaAvailable = false
        launch()
        val model = vm()
        val picture = StreetPicture(
            id = "1", collection = "sequence", lngLat = listOf(6.96, 50.94), panorama = true,
            url = "/api/places/v1/image/panorama", sourceUrl = "https://api.panoramax.xyz/",
            author = "Test photographer", license = "CC BY 4.0", next = StreetPictureRef("sequence", "2"),
        )
        compose.runOnIdle { model.openViewpoint(picture, app.container.settings.serverUrl) }
        val error = app.getString(R.string.streetError)
        waitForText(error)
        compose.onNodeWithTag("streetCredit").assertTextContains("Test photographer", substring = true)
        compose.onNodeWithTag("streetNext").assertIsEnabled()
        http.panoramaAvailable = true
        tap(hasText(app.getString(R.string.tryAgain)))
        waitForTag("streetPhoto")
        compose.onNodeWithText(error).assertDoesNotExist()
        compose.onNodeWithTag("streetCredit").assertTextContains("Test photographer", substring = true)
    }

    @Test
    fun aStopTappedOnTheMapGetsItsDeparturesOnceItIsKnownToBeOne() {
        val gallery = kotlinx.coroutines.CompletableDeferred<Unit>()
        fakeHttp().galleryHeld = gallery
        launch()
        // the map only knows a name and a spot; the search index (asked for "Tram …") says it is
        // the tram stop, whose card then has what a stop's card has
        val vm = vm()
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onPoiTapped("Tram Rudolfplatz", TRAM_STOP) }
        waitForTag("placePanel")
        waitForTag("placeDepartures")
        waitForText("S 12")
        waitForTag("placePhotos")
        waitForTag("placeDescription")
        waitForText("A. Author")
        val photo = app.getString(R.string.photoOf, checkNotNull(vm.ui.value.place).name)
        scrollToInSheet("placePhotos")
        // The placeholder has no image description. Wait for the decoded photo.
        compose.waitUntil(20_000) { compose.onNodeWithContentDescription(photo, useUnmergedTree = true).isDisplayed() }
        assertEquals(1, vm.ui.value.placeExtras.media?.photos?.size)
        gallery.complete(Unit)
        waitForText("B. Author")
        assertEquals(2, vm.ui.value.placeExtras.media?.photos?.size)
        waitForTag("placeForecast")
        // The label resolved to exactly the same coordinates. Keep the first requests.
        assertEquals(listOf("air", "forecast", "warnings"), fakeHttp().weatherRequests.sorted())
    }

    @Test
    fun anOpenPlaceForecastMovesOnWhenThePhoneWakesUp() {
        clock("22:55")
        val http = fakeHttp()
        http.placeForecast = """{"source":"dwd","station":{"name":"KOELN/BONN","distanceKm":12},"hours":[
            {"time":"2026-11-20T23:00:00Z","tempC":8,"sky":"clear"},
            {"time":"2026-11-21T00:00:00Z","tempC":6,"sky":"cloudy"},
            {"time":"2026-11-21T01:00:00Z","tempC":5,"sky":"rain"},
            {"time":"2026-11-21T02:00:00Z","tempC":4,"sky":"rain"}],
            "days":[{"date":"2026-11-20","maxC":8,"minC":8},{"date":"2026-11-21","maxC":9,"minC":4}]}"""
        launch()
        val vm = vm()
        compose.runOnIdle { vm.showPlace(Place("test", "Köln", COLOGNE), lookupAddress = false) }
        waitForTag("forecastNow")
        compose.onNodeWithTag("forecastNow").assertTextContains("8°", substring = true)
        tap("forecastNow")
        waitForTag("forecastHours")
        compose.onNodeWithText("8° / 8°").assertExists()
        // Midnight in Cologne. The reply is still fresh enough.
        scenario!!.moveToState(Lifecycle.State.CREATED)
        clock("23:01")
        scenario!!.moveToState(Lifecycle.State.RESUMED)
        compose.onNodeWithTag("forecastNow").assertTextContains("6°", substring = true)
        compose.onNodeWithContentDescription("8°", substring = true).assertDoesNotExist()
        compose.onNodeWithText("8° / 8°").assertDoesNotExist()
        assertEquals(1, http.weatherRequests.count { it == "forecast" })

        scenario!!.moveToState(Lifecycle.State.CREATED)
        app.container.clock = { java.time.Instant.parse("2026-11-21T01:15:00Z").toEpochMilli() }
        http.placeForecast = """{"source":"dwd","station":{"name":"KOELN/BONN","distanceKm":12},
            "hours":[{"time":"2026-11-21T02:00:00Z","tempC":3,"sky":"rain"}],
            "days":[{"date":"2026-11-21","maxC":9,"minC":3}]}"""
        scenario!!.moveToState(Lifecycle.State.RESUMED)
        waitForText("${app.getString(R.string.forecast)}: 3°")
        compose.onNodeWithTag("forecastNow").assertTextContains("3°", substring = true)
        compose.onNodeWithTag("forecastHours").assertExists()
        assertEquals(2, http.weatherRequests.count { it == "forecast" })
    }

    @Test
    fun onlyACompleteWeatherFeedCanConfirmNoWarnings() {
        launch()
        val vm = vm()
        fun checkPlace(id: String, reply: String?, expected: String) {
            fakeHttp().warnings = reply
            compose.runOnIdle { vm.showPlace(Place(id, id, COLOGNE), lookupAddress = false) }
            waitForText(expected)
        }
        checkPlace("A", """{"warnings":[],"coverage":["covered"]}""", app.getString(R.string.wxNoneHere))
        checkPlace("B", """{"warnings":[],"coverage":["old"]}""", app.getString(R.string.wxOutdated))
        checkPlace("C", null, app.getString(R.string.wxUnavailable))
        compose.onNodeWithText(app.getString(R.string.wxNoneHere)).assertDoesNotExist()
    }

    /** MeteoAlarm's terms: the service and the time of issue, a link and its disclaimer. */
    @Test
    fun aMeteoAlarmWarningIsCredited() {
        fakeHttp().warnings = """{"warnings":[{"id":"meteoalarm:x:0","group":"SNOW_ICE","severity":"moderate",
            "headline":"Privel da vias glischas","lang":"rm","source":"meteoalarm","issuer":"MeteoSwiss","osmArea":"Surselva, Davos","areasMissing":true,
            "issued":"2026-12-21T19:52:13Z","translations":{"en":{"headline":"Danger of road icing",
            "description":"<b>slippery</b> icy roads","instruction":"Stay informed."}}}]}"""
        launch()
        val vm = vm()
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onPoiTapped("Tram Rudolfplatz", TRAM_STOP) }
        waitForTag("weatherWarning")
        waitForText(app.getString(R.string.wxSnowIce))
        waitForText("MeteoSwiss, ")
        tap("weatherWarning")
        waitForText("Danger of road icing")
        waitForText("<b>slippery</b> icy roads")
        waitForText("Stay informed.")
        waitForText(app.getString(R.string.wxOsmArea, "Surselva, Davos"))
        waitForText(app.getString(R.string.wxOsmOutline))
        waitForText(app.getString(R.string.wxAreasMissing))
        waitForText(app.getString(R.string.wxSourceMeteoalarm))
        waitForText(app.getString(R.string.wxMeteoalarmDelay))
    }

    /** Web: weather/warningsLayer.app.test.ts. */
    @Test
    fun theWarningsLayerShowsAreasByTimeAndWhereNoneAreAvailable() {
        fun box(w: Double, s: Double, e: Double, n: Double) =
            org.json.JSONArray(listOf(org.json.JSONArray(listOf(encodePolyline(listOf(LngLat(w, s), LngLat(e, s), LngLat(e, n), LngLat(w, n), LngLat(w, s)), 3)))))
        fun warning(id: String, severity: String, onset: String, expires: String) =
            """{"id":"$id","group":"WIND","severity":"$severity","source":"meteoalarm","issuer":"MeteoSwiss","issued":"2026-11-20T09:00:00Z","onset":"$onset","expires":"$expires","shape":0"""
        val now = warning("a", "moderate", "2026-11-20T09:00:00Z", "2026-11-20T19:00:00Z")
        val tomorrow = warning("b", "extreme", "2026-11-21T06:00:00Z", "2026-11-21T19:00:00Z")
        val map = """{"shapes":[${box(6.0, 50.0, 8.0, 52.0)}],"warnings":[$now},$tomorrow}],
            "gaps":[{"country":"be","why":"areas","shape":${box(3.0, 50.0, 6.0, 51.4)}},
            {"country":"nl","why":"coast","shape":${box(4.0, 52.1, 6.0, 53.0)}}],"checked":{"meteoalarm":"2026-11-20T17:42:00Z"}}"""
        // (zoomed out: closer in, a tap opens the place there)
        app.container.settings.update { it.copy(camera = Triple(COLOGNE.lon, COLOGNE.lat, 6.0)) }
        launch()
        val vm = vm()
        fun toggle() {
            compose.onNodeWithContentDescription(app.getString(R.string.layers)).performClick()
            tap("layerWarnings")
            Espresso.pressBack()
        }
        fun shapes(source: String) = onMap { map, _ ->
            map.style!!.getSource(source)?.let { Shadow.extract<ShadowGeoJsonSource>(it).shown?.features().orEmpty() }
        }
        fun levels() = shapes("owm-warnings")?.map { it.getNumberProperty("level").toInt() }
        fun tapMap(at: LngLat) = InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onMapTapped(at) }

        // the server has no answer: that is said, and never "nothing here"
        toggle()
        waitForText(app.getString(R.string.stateFailed))
        fakeHttp().warningsMap = map
        scrollToInSheet("legend-warnings")
        compose.onNodeWithText(app.getString(R.string.tryAgain)).scrollIntoView().performClick()
        waitForTag("warningsTime-0")
        compose.waitUntil(5_000) { levels() == listOf(0) }
        // (only some for the coast are missing: named, not hatched)
        assertEquals(1, shapes("owm-warnings-gaps")!!.size)
        waitForText(app.getString(R.string.wxMapGaps, "Belgium"))
        waitForText(app.getString(R.string.wxMapCoast, "Netherlands"))
        tap("warningsSources")
        waitForText(app.getString(R.string.wxMapChecked, app.getString(R.string.minutesAgo, "3")))
        saveScreen("warnings-legend")
        tap("warningsTime-2")
        compose.waitUntil(5_000) { levels() == listOf(2) }

        // a tap: the publisher's texts, and the area as published
        fakeHttp().warningAreas = """{"warnings":[$tomorrow,"headline":"Violent storm","lang":"en","areasMissing":true}],
            "areas":[[[[[6.001,50.0],[8.0,50.0],[8.0,52.0],[6.001,50.0]]]]]}"""
        tapMap(COLOGNE)
        waitForTag("warningsAt")
        waitForText("MeteoSwiss, ")
        compose.waitUntil(5_000) { shapes("owm-warnings-exact")!!.size == 1 }
        tap("weatherWarning")
        waitForText("Violent storm")
        // (also where the outline isn't from OSM)
        waitForText(app.getString(R.string.wxAreasMissing))
        compose.onNodeWithText(app.getString(R.string.close)).performClick()
        compose.waitUntil(5_000) { shown("warningsAt") == 0 }
        assertNull(vm.ui.value.place)
        // Closing the dialog leaves the outline to inspect, changing the day clears it.
        assertEquals(1, shapes("owm-warnings-exact")!!.size)
        tap("warningsTime-0")
        compose.waitUntil(5_000) { levels() == listOf(0) && shapes("owm-warnings-exact")!!.isEmpty() }
        tap("warningsTime-2")
        compose.waitUntil(5_000) { levels() == listOf(2) }

        // where there may be warnings we can't show, a tap says so
        tapMap(LngLat(4.35, 50.85))
        waitForTag("warningsGap")
        waitForText(app.getString(R.string.wxGapAreas, "Belgium"))
        compose.waitUntil(5_000) { shapes("owm-warnings-exact")!!.isEmpty() }
        compose.onNodeWithText(app.getString(R.string.close)).performClick()
        tapMap(LngLat(5.0, 52.5))
        waitForText(app.getString(R.string.wxGapCoast, "Netherlands"))
        compose.onNodeWithText(app.getString(R.string.close)).performClick()

        toggle()
        compose.waitUntil(5_000) { shapes("owm-warnings") == null && shown("legend-warnings") == 0 }
        tapMap(COLOGNE)
        compose.onNodeWithTag("warningsAt").assertDoesNotExist()

        // the map to pick an offline area on is plain, and the layer is back after it
        toggle()
        compose.waitUntil(5_000) { levels() == listOf(2) }
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.pickOfflineArea() }
        waitForTag("offlineAreaPicker")
        compose.waitUntil(5_000) { shapes("owm-warnings") == null }
        Espresso.pressBack()
        compose.waitUntil(5_000) { levels() == listOf(2) }

        // Closer in the outline belongs to the pin's card.
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            vm.onViewChanged(COLOGNE, 11.0, org.openwebmap.app.core.geo.BBox(6.9, 50.9, 7.0, 51.0))
            vm.onMapTapped(COLOGNE)
        }
        compose.waitUntil(5_000) { shapes("owm-warnings-exact")!!.size == 1 }
        assertEquals(COLOGNE, vm.ui.value.place?.lngLat)
        Espresso.pressBack()
        compose.waitUntil(5_000) { vm.ui.value.place == null && shapes("owm-warnings-exact")!!.isEmpty() }
    }

    /** Web: weather/forecastLayer.app.test.ts, with the same pictures (packages/shared). */
    @Test
    fun windAndTemperatureShowTheirNumbersColoursAndTime() {
        val pictures = org.json.JSONObject(java.io.File("../../../packages/shared/src/fixtures/forecast-map.json").readText())
        val map = """{"run":"2026-11-20T12:00:00.000Z","bounds":[4,48,8,50],
            "hours":[{"id":"2026112012-006","time":"2026-11-20T18:00:00.000Z"},{"id":"2026112012-009","time":"2026-11-20T21:00:00.000Z"}],
            "colors":{"temperature":[[-10,"#6478dc"],[10,"#78c878"],[30,"#dc5032"]],"wind":[[0,"#f5fafa"],[11.11,"#5ab4b4"],[33.33,"#5a1e6e"]]}}"""
        app.container.settings.update { it.copy(camera = Triple(6.1, 49.0, 7.0)) }
        launch()
        fun choose(layer: String) {
            compose.onNodeWithContentDescription(app.getString(R.string.layers)).performClick()
            tap(layer)
            Espresso.pressBack()
        }
        fun numbers() = onMap { m, _ ->
            m.style!!.getSource("owm-forecast-numbers")?.let { Shadow.extract<ShadowGeoJsonSource>(it).shown?.features().orEmpty() }
        }.orEmpty()
        fun texts() = numbers().map { it.getStringProperty("text") }

        // an older server has no such map: that is said
        choose("layerTemperature")
        waitForText(app.getString(R.string.stateFailed))
        fakeHttp().forecastMap = map
        fakeHttp().forecastPictures = listOf("temperature", "wind", "direction").associateWith { java.util.Base64.getDecoder().decode(pictures.getString(it)) }
        scrollToInSheet("legend-forecast")
        compose.onNodeWithText(app.getString(R.string.tryAgain)).scrollIntoView().performClick()
        waitForText(app.getString(R.string.wxModelHere, "10 °C"))
        compose.waitUntil(5_000) { "9°" in texts() }
        assertTrue(numbers().none { it.hasProperty("to") })
        // under the roads, the numbers under the names
        val order = onMap { m, _ -> m.style!!.layers.map { it.id } }
        assertTrue(order.indexOf("owm-forecast") in 1 until order.indexOf("roads_minor"))
        assertTrue(order.indexOf("owm-forecast-numbers") in order.indexOf("roads_minor") until order.indexOf(org.openwebmap.app.map.LABELS_START_LAYER))
        waitForText(app.getString(R.string.hoursAgo, "6"))
        saveScreen("forecast-temperature")

        // the wind instead, in the app's units, and where it comes from
        choose("layerWind")
        waitForText(app.getString(R.string.wxWindFrom, "29 km/h", app.getString(R.string.dirNW)))
        compose.waitUntil(5_000) { "32" in texts() }
        assertEquals(false, vm().prefs.value.layers.temperature)
        assertTrue(numbers().any { it.getStringProperty("text") == "32" && it.getNumberProperty("to").toInt() == 120 })
        saveScreen("forecast-wind")
        app.container.settings.update { it.copy(distanceUnits = org.openwebmap.app.core.text.DistanceUnits.MILES) }
        waitForText("18 mph")
        compose.waitUntil(5_000) { "20" in texts() }

        // the next hour, and playing begins again after the last
        waitForText("7:00")
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm().forecast.pick("2026-11-20T21:00:00.000Z") }
        waitForText("10:00")
        tap("forecastPlay")
        waitForText("7:00")
        tap("forecastPlay")

        // the map to pick an offline area on is plain, and the layer is back after it
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm().pickOfflineArea() }
        waitForTag("offlineAreaPicker")
        compose.waitUntil(5_000) { numbers().isEmpty() }
        Espresso.pressBack()
        compose.waitUntil(5_000) { numbers().isNotEmpty() }

        choose("layerWind")
        compose.waitUntil(5_000) { numbers().isEmpty() && shown("legend-forecast") == 0 }
        assertNull(onMap { m, _ -> m.style!!.getSource("owm-forecast") })
    }

    @Test
    fun theStreetPhotosLegendLeavesTheReachableAreaClearAndStaysFolded() {
        app.container.settings.update { it.copy(camera = Triple(COLOGNE.lon, COLOGNE.lat, 13.0)) }
        launch()
        val vm = vm()

        fun togglePhotos() {
            compose.onNodeWithContentDescription(app.getString(R.string.layers)).performClick()
            tap("layerStreetPhotos")
            Espresso.pressBack()
        }
        togglePhotos()
        val legend = "legend-street-photos"
        val fold = "fold-street-photos"
        waitForTag(legend)

        searchAndChoose("Rudolfplatz")
        waitForTag("placePanel")
        tap("reachChip")
        waitForTag("reachPanel")
        tap("reach-WALK")
        tap("reach-30")
        waitForText(app.getString(R.string.reachTitle, 30))
        compose.waitUntil(10_000) { vm.ui.value.reach?.load == org.openwebmap.app.ui.Load.DONE }
        assertTrue(vm.prefs.value.layers.streetPhotos)
        compose.onNodeWithTag(legend).assertDoesNotExist()

        pressBack()
        waitForTag("placePanel")
        pressBack()
        waitForTag(fold)
        // folded: a button that says the state, and stays folded
        compose.onNodeWithTag(fold).performClick()
        compose.onNodeWithTag(fold).assertDoesNotExist()
        scenario!!.onActivity { vm.zoomBy(-10.0) }
        compose.waitUntil(15_000) { vm.prefs.value.camera?.third?.let { it < STREET_TILES_MIN_ZOOM } == true }
        val zoomIn = app.getString(R.string.stateZoom)
        compose.waitUntil(5_000) {
            compose.onNodeWithTag(legend).fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription) == zoomIn
        }
        compose.onNodeWithTag(fold).assertDoesNotExist()
        compose.onNodeWithTag(legend).performClick()
        waitForTag(fold)
        compose.onNodeWithText(zoomIn, substring = true).assertExists()
        assertTrue(vm.prefs.value.layers.streetPhotos)
    }

    @Test
    fun aLayerOfTheStyleSaysWhyTheMapShowsNothingOfIt() {
        // (no tile ever comes in these tests: the map rests with nothing of the layer drawn)
        app.container.settings.update { it.copy(camera = Triple(COLOGNE.lon, COLOGNE.lat, 13.0), layers = it.layers.copy(hiking = true)) }
        launch()
        val vm = vm()
        waitForTag("legend-hiking")
        fun waitForState(state: Int) = compose.waitUntil(15_000) {
            compose.onAllNodesWithText(app.getString(state), substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        waitForState(R.string.stateEmpty)
        scenario!!.onActivity { vm.zoomBy(-10.0) }
        waitForState(R.string.stateZoom)
        // off: gone
        scenario!!.onActivity { vm.setMapLayers(vm.prefs.value.layers.copy(hiking = false)) }
        compose.waitUntil(15_000) { compose.onAllNodesWithTag("legend-hiking").fetchSemanticsNodes().isEmpty() }
    }

    @Test
    @RecordedOnly("holds each new area while checking the map")
    fun changingHowFarToGoClearsThePreviousAreaAndLabels() {
        launch()
        val http = fakeHttp()
        fun drawing() = onMap { map, _ ->
            Shadow.extract<ShadowGeoJsonSource>(map.style!!.getSource("owm-sketch")).shown?.features().orEmpty()
                .filter { it.getStringProperty("kind") == "reach" }
                .map { it.getStringProperty("label") ?: it.geometry()!!.type() }
        }
        searchAndChoose("Rudolfplatz")
        tap("reachChip")
        tap("reach-60")
        compose.waitUntil(10_000) { http.isochroneMinutes.lastOrNull() == 60 && drawing() == listOf("Polygon") }

        val transit = CompletableDeferred<Unit>()
        http.onReachRequest = { transit.await() }
        tap("reach-TRANSIT")
        waitForText(app.getString(R.string.reachLoading))
        compose.waitUntil(10_000) { http.reachQueries.lastOrNull()?.get("contours") == "20,40,60" }
        assertEquals(emptyList<String>(), drawing())
        transit.complete(Unit)
        compose.waitUntil(10_000) { "60 min" in drawing() }

        val walk = CompletableDeferred<Unit>()
        // A reply already on its way back can finish after the panel is gone.
        http.onReachRequest = { withContext(NonCancellable) { walk.await() } }
        try {
            tap("reach-WALK")
            tap("reach-10")
            waitForText(app.getString(R.string.reachTitle, 10))
            compose.waitUntil(10_000) { http.isochroneMinutes.lastOrNull() == 10 }
            assertEquals(emptyList<String>(), drawing())
            pressBack()
            waitForTag("placePanel")
        } finally {
            walk.complete(Unit)
        }
        compose.waitForIdle()
        assertEquals(emptyList<String>(), drawing())
    }

    @Test
    fun wherePublicTransportGetsOneInTime() {
        launch()
        val vm = vm()
        searchAndChoose("Rudolfplatz")
        waitForTag("placePanel")
        tap("reachChip")
        waitForTag("reachPanel")
        tap("reach-TRANSIT")
        waitForText(app.getString(R.string.reachTitle, 30))
        tap("reach-60")
        compose.waitUntil(10_000) { vm.ui.value.reach?.transitArea?.steps?.map { it.minutes } == listOf(60, 40, 20) }
        assertEquals("20,40,60", fakeHttp().reachQueries.last()["contours"])
        // each step is named on the map: not by colour alone
        val names = vm.sketch.value.getValue("reach").filterIsInstance<org.openwebmap.app.map.Sketch.Label>().map { it.text }
        assertEquals(listOf("60 min", "40 min", "20 min"), names)
        compose.onNodeWithTag("reach-time").assertExists()
        saveScreen("reach-transit")
        // an hour nothing leaves in: said, instead of an empty map
        fakeHttp().nothingLeaves = true
        scenario!!.onActivity { vm.setReachTime(java.time.Instant.parse("2027-01-17T08:00:00Z").toEpochMilli()) }
        waitForText(app.getString(R.string.reachNoDepartures))
        assertEquals(null, vm.sketch.value["reach"])
        // a server from before there was this
        fakeHttp().noReach = true
        scenario!!.onActivity { vm.setReachTime(java.time.Instant.parse("2027-01-18T08:00:00Z").toEpochMilli()) }
        waitForText(app.getString(R.string.reachNoTransit))
        // 90 minutes aren't offered on foot: the area is the 60 the title says
        tap("reach-90")
        tap("reach-WALK")
        waitForText(app.getString(R.string.reachHint))
        waitForText(app.getString(R.string.reachTitle, 60))
        compose.waitUntil(10_000) { fakeHttp().isochroneMinutes.lastOrNull() == 60 }
    }

    @Test
    fun aPlacesReachableAreaAndADistanceMeasuredFromAPin() {
        launch()
        val vm = vm()
        searchAndChoose("Rudolfplatz")
        waitForTag("placePanel")
        // a place's card: the reachable area, 15 minutes, in the app's mode
        tap("reachChip")
        waitForTag("reachPanel")
        waitForText(app.getString(R.string.reachTitle, 15))
        tap("reach-30")
        waitForText(app.getString(R.string.reachTitle, 30))
        compose.waitUntil(10_000) { vm.ui.value.reach?.load == org.openwebmap.app.ui.Load.DONE }
        assertEquals(1, vm.ui.value.reach?.area?.size)
        assertEquals(0, shown("reachError"))
        pressBack()
        waitForTag("placePanel")
        // a pin: measuring starts at it, every tap adds a point, undo takes the last off
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onMapLongPress(LngLat(6.94, 50.94)) }
        waitForText(app.getString(R.string.droppedPin))
        tap("measureChip")
        waitForTag("measurePanel")
        waitForText(app.getString(R.string.measureHint))
        val total = compose.onNodeWithTag("measureTotal")
        fun reading() = total.fetchSemanticsNode().config[SemanticsProperties.Text].single().text
        total.assertTextEquals("0 m")
        compose.onNodeWithTag("measureAdd").assertIsNotEnabled()
        // MapLibre checks the pressure ratio between moves. Compose's performTouchInput
        // leaves both pressures at zero, so send a finger with pressure to the MapView.
        val view = onMap { _, view -> view }
        val downTime = android.os.SystemClock.uptimeMillis()
        var time = downTime
        // Each touch is an event of its own, as from a finger. On the tablet the map is still flying to
        // the place: MapLibre ends that at one touch, and says at a later one that a finger moves it.
        fun touch(action: Int, step: Int) = compose.runOnIdle {
            val x = view.width * 0.75f - step * 6f * view.resources.displayMetrics.density
            val event = MotionEvent.obtain(downTime, time, action, x, view.height * 0.25f, 0)
            view.dispatchTouchEvent(event)
            event.recycle()
            time += 16
        }
        // Keep the finger down across two moves. Waiting for camera idle would miss both.
        touch(MotionEvent.ACTION_DOWN, 0)
        for (step in 1..8) touch(MotionEvent.ACTION_MOVE, step)
        compose.waitUntil(5_000) { reading() != "0 m" }
        val first = reading()
        for (step in 9..16) touch(MotionEvent.ACTION_MOVE, step)
        compose.waitUntil(5_000) { reading() != first }
        // End the gesture at rest, without a fling.
        repeat(10) { touch(MotionEvent.ACTION_MOVE, 16) }
        touch(MotionEvent.ACTION_UP, 16)
        assertEquals(1, vm.ui.value.measure?.size)
        compose.onNodeWithTag("measureUndo").assertIsNotEnabled()
        saveScreen("measure-preview")
        val preview = reading()
        tap("measureAdd")
        compose.waitUntil(5_000) { vm.ui.value.measure?.size == 2 }
        total.assertTextEquals(preview)
        compose.onNodeWithTag("measureAdd").assertIsNotEnabled()
        tap("measureUndo")
        total.assertTextEquals("0 m")
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            vm.onMapTapped(LngLat(6.95, 50.94))
            vm.onMapTapped(LngLat(6.96, 50.94))
        }
        compose.waitUntil(5_000) { vm.ui.value.measure?.size == 3 }
        tap("measureUndo")
        compose.waitUntil(5_000) { vm.ui.value.measure?.size == 2 }
        total.assertTextEquals("701 m")
        tap("measureDone")
        waitForTag("placePanel")
        assertNull(vm.ui.value.measure)
    }

    @Test
    fun aMissingPlaceAddedAtAPinBecomesANoteWithSuggestedTags() {
        launch()
        val vm = vm()
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onMapLongPress(LngLat(6.94, 50.94)) }
        waitForText(app.getString(R.string.droppedPin))
        tap("addPlaceChip")
        waitForTag("addPlacePanel")
        scrollToInSheet("addPlaceSend").assertIsNotEnabled()
        enterText("addPlaceName", "Physio Müller")
        tap("addPlaceKind")
        tap("addPlaceKind:physiotherapist")
        enterText("addPlacePhone", "0221 123456")
        // a tap on the map moves the pin, also on the map's places
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onMapTapped(LngLat(6.95, 50.941)) }
        compose.waitUntil(5_000) { vm.ui.value.addPlace?.at == LngLat(6.95, 50.941) }
        scrollToInSheet("addPlaceSend").assertIsEnabled().performClick()
        waitForTag("addPlaceSent")
        val note = kotlinx.serialization.json.Json.parseToJsonElement(fakeHttp().notes.single()).jsonObject
        assertEquals(50.941, note.getValue("lat").jsonPrimitive.double, 1e-9)
        assertEquals(6.95, note.getValue("lon").jsonPrimitive.double, 1e-9)
        assertEquals(
            listOf(
                app.getString(R.string.addPlaceNoteTitle) + ": Physio Müller",
                app.getString(R.string.addPlaceKind) + ": " + org.openwebmap.app.core.text.MISSING_KINDS.first { it.id == "physiotherapist" }.name(vm.strings.language),
                "",
                app.getString(R.string.addPlaceNoteTags) + ":",
                "name=Physio Müller",
                "healthcare=physiotherapist",
                "phone=0221 123456",
            ).joinToString("\n"),
            note.getValue("text").jsonPrimitive.content,
        )
        // the pin stays where the note is
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onMapTapped(LngLat(6.96, 50.95)) }
        assertEquals(LngLat(6.95, 50.941), vm.ui.value.addPlace?.at)
        // kept on the phone with the note's link, and back to the pin's card
        tap("addPlaceSave")
        compose.waitUntil(5_000) { app.container.places.places.value.saved.any { it.note?.endsWith("/note/7") == true && it.place.lngLat == LngLat(6.95, 50.941) } }
        tap(hasText(app.getString(R.string.close)))
        waitForTag("placePanel")
        assertNull(vm.ui.value.addPlace)

        // from a search: the pin is only where the map looks, nothing is sent before a tap put it
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.addMissingPlace("Bäckerei Schmitz") }
        waitForTag("addPlacePanel")
        compose.onNodeWithText(app.getString(R.string.addPlacePinFirst)).assertExists()
        tap("addPlaceKind")
        tap("addPlaceKind:bakery")
        assertEquals("Bäckerei Schmitz", vm.ui.value.addPlace?.name)
        scrollToInSheet("addPlaceSend").assertIsNotEnabled()
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onMapTapped(LngLat(6.951, 50.942)) }
        scrollToInSheet("addPlaceSend").assertIsEnabled()
        assertEquals(1, fakeHttp().notes.size)
    }

    @Test
    fun theTrafficPanelSaysWhereTheDataComesFrom() {
        fakeHttp().changeTrafficSources = {
            val response = org.json.JSONObject(it)
            response.getJSONArray("sources").getJSONObject(0).put("lastError", "HTTP 500")
            response.toString()
        }
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.layers)).performClick()
        compose.onNodeWithTag("trafficSources").performClick()
        waitForTag("trafficPanel")
        waitForTag("liveRouting")
        waitForText(app.getString(R.string.srcAutobahn))
        assertEquals(0, shown("sourcesError"))
        val diagnostic = app.getString(R.string.sourceError, "HTTP 500")
        compose.onNodeWithText(diagnostic).assertDoesNotExist()
        tap(hasText(app.getString(R.string.sourceUpdateFailed)))
        scrollToInSheet(hasText(diagnostic))
        pressBack()
        waitForTag("root")
        assertEquals(0, shown("trafficPanel"))
    }

    @Test
    fun aStopWhoseTimetableHasEndedSaysSoInsteadOfNoDepartures() {
        val day = "Jan 1, 2027"
        fakeHttp().changeBoard = { """{"stopTimes":[],"noTimetable":{"from":"2027-01-01"}}""" }
        launch()
        val model = vm()
        compose.runOnIdle { model.onPoiTapped("Haltepunkt Nirgendwo", TRAM_STOP, kind = "train_station") }
        waitForText(app.getString(R.string.noTimetableStop, day))
        assertEquals(0, compose.onAllNodesWithText(app.getString(R.string.noDepartures)).fetchSemanticsNodes().size)
        pressBack()

        // Other operators still leave there.
        fakeHttp().changeBoard = { it.replaceFirst("{", """{"noTimetable":{"from":"2027-01-01","partly":true},""") }
        compose.runOnIdle { model.onPoiTapped("Haltepunkt Nirgendwo", TRAM_STOP, kind = "train_station") }
        waitForText("S 12")
        waitForText(app.getString(R.string.noTimetableSome, day))
        pressBack()

        // … also when none of theirs is on the list.
        fakeHttp().changeBoard = { """{"stopTimes":[],"noTimetable":{"from":"2027-01-01","partly":true}}""" }
        compose.runOnIdle { model.onPoiTapped("Haltepunkt Nirgendwo", TRAM_STOP, kind = "train_station") }
        waitForText(app.getString(R.string.noTimetableSome, day))
        pressBack()

        // A stop that never had a board stays without one.
        fakeHttp().changeBoard = { """{"stopTimes":[]}""" }
        compose.runOnIdle { model.onPoiTapped("Haltepunkt Nirgendwo", TRAM_STOP, kind = "train_station") }
        waitForTag("placeForecast")
        assertEquals(0, shown("placeDepartures"))
        assertEquals(0, shown("noTimetable"))
    }

    @Test
    fun aTripToWhereTheTimetableHasEndedSaysThatMoreMayRun() {
        fakeHttp().changePlan = { it.replaceFirst("{", """{"noTimetable":{"from":"2027-01-01"},""") }
        launch()
        val model = vm()
        compose.runOnIdle { model.directionsTo(Place("dom", "Kölner Dom", LngLat(6.9583, 50.9413))) }
        waitForTag("route-0")
        tap("mode-TRANSIT")
        waitForTag("itinerary-0")
        waitForText(app.getString(R.string.noTimetableNear, "Jan 1, 2027"))

        // … and when nothing goes there at all.
        fakeHttp().changePlan = { """{"itineraries":[],"direct":[],"noTimetable":{"from":"2027-01-01"}}""" }
        compose.onNodeWithContentDescription(app.getString(R.string.refreshRoute)).performClick()
        waitForText(app.getString(R.string.transitNone))
        waitForText(app.getString(R.string.noTimetableNear, "Jan 1, 2027"))
    }

    @Test
    fun aStationTheSearchIndexDoesNotKnowStillGetsItsDepartures() {
        launch()
        // the search index has nothing of that name (the fake answers "nothing" to it): what
        // the basemap says it is makes it a station's card all the same
        val vm = vm()
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onPoiTapped("Haltepunkt Nirgendwo", TRAM_STOP, kind = "train_station") }
        waitForTag("placePanel")
        waitForText("Haltepunkt Nirgendwo")
        waitForTag("placeDepartures")
        waitForText("S 12")
        // … and a café is none
        pressBack()
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onPoiTapped("Café Nirgendwo", TRAM_STOP, kind = "cafe") }
        waitForText("Café Nirgendwo")
        waitForTag("placeForecast")
        assertEquals(0, shown("placeDepartures"))
    }

    @Test
    fun choosingAnOfflineAreaShowsTheCostOfTheSelectedCellsBeforeDownloading() {
        app.container.settings.update { it.copy(camera = Triple(11.57, 48.14, 13.0)) }
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        tap("openOffline")
        tap("pickOfflineArea")
        fun size(bytes: Long) = android.text.format.Formatter.formatFileSize(app, bytes)
        waitForText(app.getString(R.string.offlineBoxCost, size(56_380_250), size(125_756_989)))
        tap(hasContentDescription("+ " + app.getString(R.string.offlineBoxWidth, "19 km")))
        waitForText(app.getString(R.string.offlineBoxCost, size(65_136_844), size(140_626_877)))
        scrollToInSheet("downloadBox")
        saveScreen("offline-area")
        pressBack()
        waitForTag("offlinePanel")
        assertTrue(app.container.offline.installed.value.isEmpty())
    }

    @Test
    fun aCountryQueuesItsMissingRegionsAlongsideOtherDownloads() {
        val map = OfflineRegion("bayern", "Bayern", listOf(8.9, 47.2, 13.9, 50.6), 5, 7, "1")
        val regions = listOf(map, map.copy(id = "hessen", name = "Hessen"), map.copy(id = "belgie", country = "be"))
        val recorded = fakeHttp()
        val gate = CompletableDeferred<Unit>()
        val server = object : Http by recorded, FileDownloads {
            override suspend fun getFromServer(path: String, query: List<Pair<String, String>>, server: String, preferAsync: Boolean) =
                if (path == "/tiles/offline/regions.json") HttpResponse(200, encodeRegions(regions)) else recorded.get(path, query)

            override suspend fun download(path: String, to: File, bytes: Long, server: String?, onProgress: (Long) -> Unit): Boolean {
                gate.await()
                to.writeBytes(ByteArray(bytes.toInt()))
                return true
            }

            override suspend fun downloadPacked(path: String, to: File, bytes: Long, packedBytes: Long, server: String?, onProgress: (Long) -> Unit) =
                download(path, to, bytes, server, onProgress)
        }
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            app.containerOverride = AppContainer(
                app, server, FakeLocation(COLOGNE), onlineOverride = true, offlineDirOverride = File(app.cacheDir, "country-test"),
            ).also { it.askForNotifications = false }
        }
        try {
            launch()
            compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
            tap("openOffline")
            waitForTag("downloadCountry-de")
            tap("download-belgie")
            tap("downloadCountry-de")
            waitForTag("offlineQueue")
            tap("offlineQueue")
            waitForTag("queued-bayern")
            waitForTag("queued-hessen")
            assertEquals(0, shown("downloadCountry-de"))
            scrollToInSheet("queued-hessen")
            saveScreen("offline-queue")
            tap("removeQueued-hessen")
            waitForTag("downloadCountry-de")
            gate.complete(Unit)
            waitForTag("installed-bayern")
            waitForTag("installed-belgie")
            assertEquals(0, shown("installed-hessen"))
        } finally {
            gate.complete(Unit)
        }
    }

    @Test
    fun aDownloadThatWasBegunIsShownAndCanBeThrownAway() {
        // left on the phone by a download that was stopped (of the build the server lists)
        val regions = File(app.cacheDir, "offline-test").apply { mkdirs() }
        val part = File(regions, "koeln.20261128T130623Z.pmtiles.part").apply { writeBytes(ByteArray(2_000_000)) }
        // (the store looks at its folder when it is made: a new one, as at the app's start)
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            app.containerOverride = AppContainer(
                app,
                httpOverride = FakeHttp(InstrumentationRegistry.getInstrumentation().context),
                locationOverride = FakeLocation(COLOGNE),
                onlineOverride = true,
                offlineDirOverride = regions,
            ).also { it.askForNotifications = false }
        }
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("settingsPanel")
        tap("openOffline")
        waitForTag("offlinePanel")
        // its own row, with what is there of it; not a second time among what can be downloaded
        waitForTag("begun-koeln")
        waitForTag("continue-koeln")
        assertEquals(0, shown("available-koeln"))
        tap("discard-koeln")
        compose.waitUntil(10_000) { shown("begun-koeln") == 0 && !part.exists() }
        // back among the regions to download
        waitForTag("available-koeln")
    }

    @Test
    fun aPlaceTappedOnTheMapAndSavedBeforeItIsKnownStaysSaved() {
        launch()
        val vm = vm()
        // the search index is slow to say what the tapped label is
        val held = kotlinx.coroutines.CompletableDeferred<Unit>()
        fakeHttp().searchHeld = held
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onPoiTapped("Rudolfplatz", LngLat(6.940605, 50.936596)) }
        waitForTag("placePanel")
        tap("saveButton")
        compose.waitUntil(5_000) { shown("starFilled") == 1 }
        // now it answers: the card becomes the place of the index, and it is the saved one
        held.complete(Unit)
        fakeHttp().searchHeld = null
        compose.waitUntil(10_000) { vm.ui.value.place?.id?.startsWith("poi:") == false }
        compose.waitForIdle()
        assertEquals(1, shown("starFilled"))
        assertEquals(0, shown("starEmpty"))
        assertEquals(listOf(vm.ui.value.place?.id), app.container.places.places.value.saved.map { it.place.id })

        // tapped again with the search index out of reach (offline): the saved place, its star filled
        pressBack()
        fakeHttp().searchHeld = kotlinx.coroutines.CompletableDeferred()
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onPoiTapped("Rudolfplatz", LngLat(6.940605, 50.936596)) }
        waitForTag("placePanel")
        compose.waitUntil(5_000) { shown("starFilled") == 1 }
        assertEquals(0, shown("starEmpty"))
        fakeHttp().searchHeld = null
    }

    @Test
    fun aSavedTownLabelStillGetsAnAddressWhenOpenedFromSaved() {
        launch()
        val vm = vm()
        val held = kotlinx.coroutines.CompletableDeferred<Unit>()
        fakeHttp().searchHeld = held
        scenario!!.onActivity {
            vm.onLabelTapped("Köln", COLOGNE)
            vm.toggleSaved(checkNotNull(vm.ui.value.place))
            vm.back()
        }
        held.complete(Unit)
        fakeHttp().searchHeld = null
        val label = app.container.places.places.value.saved.single().place
        assertTrue(label.id.startsWith("label:"))
        scenario!!.onActivity { vm.showPlace(label) }
        compose.waitUntil(10_000) { !vm.ui.value.place?.address.isNullOrEmpty() }
    }

    @Test
    fun aPlaceSavedOfflineAsItsLabelBecomesThePlaceOnceSearchAnswers() {
        launch()
        val vm = vm()
        // no answer from the search index (offline): saved as the map's label
        fakeHttp().searchHeld = kotlinx.coroutines.CompletableDeferred()
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onPoiTapped("Rudolfplatz", LngLat(6.940605, 50.936596)) }
        waitForTag("placePanel")
        tap("saveButton")
        compose.waitUntil(5_000) { shown("starFilled") == 1 }
        assertTrue(app.container.places.places.value.saved.single().place.id.startsWith("poi:"))
        pressBack()
        // tapped again (its own icon is on the map now), the index answering: the bookmark becomes its place, one entry, star filled
        fakeHttp().searchHeld = null
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onSavedTapped(app.container.places.places.value.saved.single().place.id) }
        waitForTag("placePanel")
        compose.waitUntil(10_000) { app.container.places.places.value.saved.singleOrNull()?.place?.id?.startsWith("poi:") == false }
        compose.waitForIdle()
        assertEquals(1, shown("starFilled"))
        assertEquals(vm.ui.value.place?.id, app.container.places.places.value.saved.single().place.id)
    }

    @Test
    fun aStopTappedOnTheMapAndSavedBeforeItIsKnownStaysSavedUnderItsName() {
        launch()
        val vm = vm()
        // the map's label is not the index's name ("Tram Rudolfplatz" / "Rudolfplatz")
        val held = kotlinx.coroutines.CompletableDeferred<Unit>()
        fakeHttp().searchHeld = held
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onPoiTapped("Tram Rudolfplatz", TRAM_STOP) }
        waitForTag("placePanel")
        tap("saveButton")
        compose.waitUntil(5_000) { shown("starFilled") == 1 }
        held.complete(Unit)
        fakeHttp().searchHeld = null
        compose.waitUntil(10_000) { vm.ui.value.place?.id?.startsWith("poi:") == false }
        compose.waitForIdle()
        // one bookmark, of the place the card shows, and its star filled
        assertEquals(1, shown("starFilled"))
        assertEquals(0, shown("starEmpty"))
        assertEquals(listOf(vm.ui.value.place?.id), app.container.places.places.value.saved.map { it.place.id })

        // A shortcut first shown for the map label must now search around the resolved stop.
        val resolved = checkNotNull(vm.ui.value.place)
        assertNotNull(resolved.osmId)
        tapShortcut(hasText(app.getString(R.string.fuel)))
        waitForTag("categoryResults")
        assertEquals(resolved, vm.ui.value.near)
    }

    @Test
    fun clearingThePanelsLeavesTheMapOffline() {
        app.container.settings.update { it.copy(offline = true) }
        launch()
        compose.waitUntil(10_000) { shown("offlineBadge") == 1 }
        // what the end of a trip and a link from another app do: everything of the panels
        // goes. The map stays where it is, so nothing would bring "offline" back by itself.
        val vm = vm()
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.home() }
        compose.waitForIdle()
        assertEquals(1, shown("offlineBadge"))
        assertTrue(vm.ui.value.offline)
    }

    @Test
    fun theOfflineScreenListsTheServersRegionsAndOfflineModeIsSaidOnTheMap() {
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("settingsPanel")
        tap("openOffline")
        waitForTag("offlinePanel")
        // what the server offers, with its size
        waitForTag("available-koeln")
        waitForText("Köln")
        val language = java.util.Locale.forLanguageTag(app.container.strings.language)
        val belgium = java.util.Locale.Builder().setRegion("BE").build().getDisplayCountry(language)
        compose.onNode(hasText(belgium) and hasAnyAncestor(hasTestTag("available-belgie"))).assertExists()
        waitForText(app.getString(R.string.offlineNoneInstalled))
        // The network choice survives a restart and is independent of offline mode.
        assertTrue(app.container.settings.prefs.value.regionWifiOnly)
        tap(hasText(app.getString(R.string.offlineWifiOnly)))
        compose.waitUntil(5_000) { !app.container.settings.prefs.value.regionWifiOnly }
        assertFalse(org.openwebmap.app.data.Settings(app).prefs.value.regionWifiOnly)
        saveScreen("offline-downloads")
        tap("regionUpdates")
        compose.waitUntil(5_000) { app.container.settings.prefs.value.autoUpdateRegions }
        saveScreen("offline-region-updates")
        tap("regionUpdates")
        compose.waitUntil(5_000) { !app.container.settings.prefs.value.autoUpdateRegions }
        // offline mode: kept, and said on the map (here: no region is on the phone)
        assertEquals(0, shown("offlineBadge"))
        tap(hasText(app.getString(R.string.offlineMode)))
        compose.waitUntil(5_000) { app.container.settings.prefs.value.offline }
        pressBack()
        pressBack()
        compose.waitUntil(10_000) { shown("offlineBadge") == 1 }
        waitForText(app.getString(R.string.offlineNoMapHere))
        saveScreen("missing-region")
        // Still offline and still outside any download, but the explanation gives the map back.
        waitForOfflineBadge()
        saveScreen("offline-badge")

        // With a connection, a tap on the badge goes back online: it clears the badge and resets the hint.
        compose.onNodeWithTag("offlineBadge").performClick()
        compose.waitUntil(5_000) { !app.container.settings.prefs.value.offline }
        compose.waitUntil(5_000) { shown("offlineBadge") == 0 }
        // … and its snackbar takes the stray tap back
        compose.onNodeWithText(app.getString(R.string.undo)).performClick()
        compose.waitUntil(5_000) { app.container.settings.prefs.value.offline }
        waitForText(app.getString(R.string.offlineNoMapHere))
    }

    @Test
    fun storedMapsOpenTheirOwnCoverageWithoutAConnection() {
        // Only the metadata and file lengths are needed to draw the outlines on a blank map.
        val region = OfflineRegion("koeln", "Köln", listOf(6.8, 50.85, 7.1, 51.05), 5, 7, "b1")
        val cells = listOf(LngLat(11.1, 48.1), LngLat(11.35, 48.1), LngLat(11.35, 48.35)).map(::cellAt)
        val area = region.copy(id = areaId(cells), name = "", bbox = listOf(11.0, 48.0, 11.5, 48.5), cells = cells)
        fun stored(dir: File, item: OfflineRegion) {
            dir.mkdirs()
            File(dir, "${item.files}.pmtiles").writeText("map!!")
            File(dir, "${item.files}.routing.tar").writeText("routing")
        }
        val dir = File(app.cacheDir, "preview-test")
        stored(dir, region)
        File(dir, "installed.json").writeText(encodeRegions(listOf(region)))
        val areas = File(app.cacheDir, "preview-test-areas")
        stored(areas, area)
        File(areas, "areas.json").writeText(Json.encodeToString(listOf(RouteArea(area, System.currentTimeMillis()))))
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            app.containerOverride = AppContainer(
                app, FakeHttp(InstrumentationRegistry.getInstrumentation().context), FakeLocation(COLOGNE),
                onlineOverride = false, offlineDirOverride = dir,
            ).also { it.askForNotifications = false }
        }
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        tap("openOffline")
        for (row in listOf("installed-${region.id}", "area-${area.id}")) {
            tap(row)
            waitForTag("offlineCoverage")
            compose.onNodeWithTag("offlineCoverage").assertIsDisplayed()
            saveScreen("coverage-$row", "coverageDialog")
            Espresso.pressBack()
            compose.waitUntil(5_000) { shown("offlineCoverage") == 0 }
            compose.onNodeWithTag(row).assertIsDisplayed()
        }
    }

    @Test
    @RecordedOnly("uses local map and route area fixtures")
    fun offlineMapsCanBeNamedAndTheirDefaultNamesRestored() {
        val region = OfflineRegion("belgie", "België / Belgique", listOf(2.5, 49.4, 6.5, 51.6), 5, 7, "old")
        val area = region.copy(id = areaId(listOf(1)), name = "", cells = listOf(1))
        fun seed(folder: String, map: OfflineRegion) = File(app.cacheDir, folder).apply {
            mkdirs()
            File(this, "${map.files}.pmtiles").writeText("map!!")
            File(this, "${map.files}.routing.tar").writeText("routing")
        }
        val dir = seed("offline-names", region)
        File(dir, "installed.json").writeText(encodeRegions(listOf(region)))
        val areas = seed("offline-names-areas", area)
        File(areas, "areas.json").writeText(Json.encodeToString(listOf(RouteArea(area, System.currentTimeMillis()))))
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            app.containerOverride = AppContainer(
                app, FakeHttp(InstrumentationRegistry.getInstrumentation().context), FakeLocation(COLOGNE),
                onlineOverride = true, offlineDirOverride = dir,
            ).also { it.askForNotifications = false }
        }
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        tap("openOffline")
        fun rename(id: String, name: String) {
            tap("rename-$id")
            enterText("offlineName", name, replace = true)
            tap(hasText(app.getString(R.string.save)))
            compose.waitUntil(10_000) { shown("offlineName") == 0 }
        }
        rename(region.id, "Family visits")
        rename(area.id, "Airport run")
        waitForText("Family visits")
        val original = region.displayName(app.container.strings.language)
        compose.onNode(hasText(original) and hasTestTag("installed-belgie")).assertExists()
        waitForText("Airport run")
        saveScreen("offline-names")
        rename(area.id, "")
        waitForText(app.getString(R.string.routeArea))
        compose.onNodeWithText("Airport run").assertDoesNotExist()
    }

    @Test
    fun losingDownloadedCoverageWithoutAConnectionExplainsTheGapBriefly() {
        // As in OfflineMapChangesTest, only the downloaded files' sizes matter for coverage.
        val region = OfflineRegion("koeln", "Köln", listOf(6.8, 50.85, 7.1, 51.05), 5, 7, "20261128T130623Z")
        val dir = File(app.cacheDir, "offline-coverage-test").apply { mkdirs() }
        File(dir, "${region.files}.pmtiles").writeText("map!!")
        File(dir, "${region.files}.routing.tar").writeText("routing")
        File(dir, "installed.json").writeText(encodeRegions(listOf(region)))
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            app.containerOverride = AppContainer(
                app, FakeHttp(InstrumentationRegistry.getInstrumentation().context), FakeLocation(COLOGNE),
                onlineOverride = false, offlineDirOverride = dir,
            ).also { it.askForNotifications = false }
            app.container.settings.update { it.copy(camera = Triple(COLOGNE.lon, COLOGNE.lat, 13.0)) }
        }
        launch()
        assertFalse(app.container.settings.prefs.value.offline)
        waitForOfflineBadge()
        // without a connection there is nothing to switch: no "Go online"
        compose.onNodeWithText(app.getString(R.string.offlineGoOnline)).assertDoesNotExist()
        app.container.offline.delete(region.id)
        waitForText(app.getString(R.string.offlineNoMapHere))
        waitForOfflineBadge()
    }

    private fun waitForOfflineBadge() {
        val badge = app.getString(R.string.offlineBadge)
        compose.waitUntil(15_000) { compose.onAllNodesWithText(badge).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(app.getString(R.string.offlineNoMapHere)).assertDoesNotExist()
    }

    /** A window in dp with its fold, if any, as the activity reads it from Android. */
    private class FoldedWindow(val name: String, val width: Int, val height: Int, val fold: Fold? = null)

    private val book = FoldedWindow("a book with a gap", 840, 900, Fold(408f, 0f, 432f, 900f, vertical = true, halfOpened = false, separating = true))
    private val laptop = FoldedWindow("half opened like a laptop", 700, 840, Fold(0f, 408f, 700f, 432f, vertical = false, halfOpened = true, separating = true))

    /** Bounds in the app's window, in dp. */
    private fun boundsOf(tag: String): DpRect {
        val window = compose.onNodeWithTag("root").fetchSemanticsNode()
        val node = compose.onNodeWithTag(tag).fetchSemanticsNode().boundsInRoot.translate(-window.boundsInRoot.topLeft)
        val density = window.layoutInfo.density.density
        return DpRect((node.left / density).dp, (node.top / density).dp, (node.right / density).dp, (node.bottom / density).dp)
    }

    /** Which layout a window gets: `LayoutTest`. Here: that the screen is laid out so. */
    @Test
    fun thePanelSitsWhereTheWindowAndItsFoldPutIt() {
        launch()
        searchAndChoose("Rudolfplatz")
        waitForTag("placePanel")
        for (window in listOf(FoldedWindow("a phone", 360, 800), FoldedWindow("a tablet", 960, 600), book, laptop)) {
            resizeMap(window.width, window.height, fold = window.fold)
            val panel = boundsOf("panel")
            fun check(what: String, expected: Int, actual: Dp) = assertEquals("${window.name}: $what", expected.toFloat(), actual.value, 1f)
            check("the panel's left edge", 0, panel.left)
            check("the panel's bottom", window.height, panel.bottom)
            when (window.name) {
                "a phone" -> {
                    check("the sheet's width", window.width, panel.right)
                    assertTrue("the sheet leaves map above it: $panel", panel.top.value > window.height * 0.2f)
                }
                "a tablet" -> {
                    check("the panel's width", 400, panel.right)
                    check("the panel's top", 0, panel.top)
                }
                // nothing of the panel lies on or across the hinge
                book.name -> {
                    check("the panel's width", 408, panel.right)
                    check("the panel's top", 0, panel.top)
                }
                laptop.name -> {
                    check("the panel's width", window.width, panel.right)
                    check("the panel's top", 432, panel.top)
                }
            }
        }
    }

    private fun lookAt(at: LngLat) = onMap { map, _ ->
        map.moveCamera(org.maplibre.android.camera.CameraUpdateFactory.newLatLngZoom(org.maplibre.android.geometry.LatLng(at.lat, at.lon), 14.0))
    }

    /** Moves the map and waits for the answer whose photos these are; [settle] then lets the line come or stay away. */
    private fun lookAtPhotos(at: LngLat) {
        val asked = fakeHttp().imageryAsked.size
        lookAt(at)
        compose.waitUntil("the publishers asked for", 10_000) { fakeHttp().imageryAsked.size > asked }
        settle(500)
    }

    @Test
    fun theSatelliteCreditComesBackForANewPublisherOnly() {
        val aachen = LngLat(6.08, 50.775)
        val maastricht = LngLat(5.69, 50.85)
        // the border: both, in the other order when seen from the west
        fakeHttp().imagery = { west -> if (west < 5.9) listOf("PDOK") else if (west < 6.04) listOf("PDOK", "Land NRW") else listOf("Land NRW") }
        app.container.settings.update { it.copy(baseLayer = BaseLayer.SATELLITE, camera = Triple(aachen.lon, aachen.lat, 14.0)) }
        launch()
        val credit = app.getString(R.string.imageryCredit)
        fun gone() = compose.waitUntil("the credit behind the button", 20_000) { shown("imageryCredit") == 0 }
        fun stays(at: LngLat) {
            lookAtPhotos(at)
            assertEquals("the line came back", 0, shown("imageryCredit"))
        }
        waitForTag("imageryCredit")
        compose.onNodeWithTag("imageryCredit").onChildren().onFirst().assertTextEquals("$credit: Land NRW")
        gone()
        // the same publisher elsewhere
        stays(LngLat(6.12, 50.775))

        // another one: named, and not read out by itself
        lookAtPhotos(maastricht)
        val line = compose.onNodeWithTag("imageryCredit").onChildren().onFirst()
        line.assertTextEquals("$credit: PDOK")
        line.assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.LiveRegion))
        saveScreen("satellite-credit-again")
        // back over the border at once: it neither goes nor starts to flicker
        lookAtPhotos(aachen)
        line.assertTextEquals("$credit: Land NRW")
        lookAtPhotos(maastricht)
        gone()

        // both are named now, alone or together
        stays(aachen)
        stays(LngLat(6.0, 50.8))
        stays(maastricht)
        compose.onNodeWithTag("mapCredits").performClick()
        compose.onNodeWithTag("imageryCreditInView").assertTextEquals("$credit: PDOK")
    }

    @Test
    fun aGeneralLineStandsInForTheSatelliteCreditUntilARequestWorks() {
        val general = app.getString(R.string.imageryCreditUnknown)
        app.container.settings.update { it.copy(baseLayer = BaseLayer.SATELLITE, camera = Triple(COLOGNE.lon, COLOGNE.lat, 14.0)) }
        launch()
        waitForTag("imageryCredit")
        val line = compose.onNodeWithTag("imageryCredit").onChildren().onFirst()
        line.assertTextEquals(general)
        val text = line.fetchSemanticsNode().config[SemanticsProperties.Text].single()
        assertEquals(
            listOf("https://github.com/JannikHerter/openwebmap/blob/main/docs/data-sources/imagery.md"),
            text.getLinkAnnotations(0, text.length).map { (it.item as androidx.compose.ui.text.LinkAnnotation.Url).url },
        )
        saveScreen("satellite-credit-unknown")
        compose.onNodeWithTag("mapCredits").performClick()
        compose.onNodeWithTag("imageryCreditInView").assertTextEquals(general)
        compose.onNodeWithText(app.getString(R.string.close)).performClick()

        // (that the app also asks again by itself: ImagerySourcesTest)
        fakeHttp().imagery = { listOf("Land NRW") }
        lookAt(LngLat(6.99, 50.95))
        waitForText("${app.getString(R.string.imageryCredit)}: Land NRW")
        compose.onNodeWithText(general).assertDoesNotExist()

        // offline there are no photos, and nobody to name, though the map hasn't moved
        fakeHttp().imagery = { null }
        app.container.settings.update { it.copy(offline = true) }
        compose.waitUntil(10_000) { shown("offlineBadge") == 1 }
        settle(3_000)
        assertEquals(0, shown("imageryCredit"))
        compose.onNodeWithTag("mapCredits").performClick()
        compose.onNodeWithTag("imageryCreditInView").assertDoesNotExist()
    }

    @Test
    fun theSatelliteCreditIsBehindTheButtonOnTheWay() {
        app.container.settings.update { it.copy(baseLayer = BaseLayer.SATELLITE) }
        val link = "https://openwebmap.org/?dir=6.9583,50.9413;6.940605,50.936596&mode=auto"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        tap("stepsButton")
        tap(hasText("Komödienstraße", substring = true))
        waitForTag("stepPreview")
        fun behindTheButton(what: String) {
            compose.waitUntil(10_000) { vm().imageryNote.value?.credits == (fakeHttp().imagery(0.0)?.toSet() ?: setOf("unknown")) }
            settle(500)
            assertEquals("a line while $what", 0, shown("imageryCredit"))
            compose.onNodeWithTag("mapCredits").performClick()
            compose.onNodeWithTag("imageryCreditInView").assertIsDisplayed()
            compose.onNodeWithText(app.getString(R.string.close)).performClick()
        }
        behindTheButton("previewing a turn")
        fakeHttp().imagery = { listOf("Land NRW") }
        behindTheButton("previewing a turn, with a publisher")
        pressBack()
        waitForTag("steps")
        pressBack()
        tap("startButton")
        waitForTag("navFooter")
        fakeHttp().imagery = { listOf("PDOK") }
        lookAt(LngLat(5.69, 50.85))
        behindTheButton("navigating")
    }

    @Test
    fun theFirstStartsCardStaysClearOfAHinge() {
        // a release build starts without a server: the card that says so lies over the map
        app.container.settings.update { it.copy(serverUrl = "") }
        launch()
        for (window in listOf(FoldedWindow("a phone", 360, 800), book, laptop)) {
            resizeMap(window.width, window.height, fold = window.fold)
            waitForTag("noServerCard")
            val card = boundsOf("noServerCard")
            val inside = card.left.value >= 0 && card.top.value >= 0 && card.right.value <= window.width && card.bottom.value <= window.height
            assertTrue("${window.name}: the card $card is inside the window", inside)
            val fold = window.fold ?: continue
            // on one side of the hinge, whichever: never across it
            val clear = if (fold.vertical) card.right.value <= fold.left + 1 || card.left.value >= fold.right - 1
            else card.bottom.value <= fold.top + 1 || card.top.value >= fold.bottom - 1
            assertTrue("${window.name}: the card $card is clear of the hinge", clear)
        }
        // and it leads to where the server is entered
        compose.onNodeWithText(app.getString(R.string.settings)).performClick()
        waitForTag("serverSave")
    }

    @Test
    fun aCarParkedByHandKeepsItsNoteAndItsEndAndLeadsBackOnFoot() {
        launch()
        scenario!!.onActivity { ViewModelProvider(it)[AppViewModel::class.java].onMapLongPress(LngLat(6.9583, 50.9413)) }
        tap("parkedHere")
        waitForTag("parkedPanel")
        enterText("parkedNote", "Level 3, row F")
        tap("endIn60")
        waitForTag("remindAt")
        tap("spare20")
        scrollToInSheet("spare20").assertIsSelected()
        scrollToInSheet("walkCounted")
        saveScreen("parked-car")
        val car = app.container.settings.prefs.value.parked!!
        assertEquals("Level 3, row F", car.note)
        assertEquals(20, car.spareMin)
        // moved to where the phone is
        tap("moveParked")
        tap("moveToMe")
        compose.waitUntil(5_000) { app.container.settings.prefs.value.parked?.lngLat == app.container.location.lastKnown()?.lngLat }
        compose.onNodeWithTag("moveHint").assertDoesNotExist()
        pressBack()
        // on the start screen, then the way back
        tap("parkedCar")
        waitForTag("parkedPanel")
        scrollToInSheet("parkedNote").assertTextContains("Level 3, row F")
        tap("walkToCar")
        compose.waitUntil(5_000) { vm().ui.value.panel == org.openwebmap.app.ui.Panel.DIRECTIONS }
        assertEquals(org.openwebmap.app.core.model.TravelMode.WALK, app.container.settings.prefs.value.mode)
        assertEquals(app.getString(R.string.parkedCar), vm().ui.value.to?.name)
    }

    @Test
    fun aCarParkedOverATripLeavesTheTripAlone() {
        launch()
        val vm = vm()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        val spot = LngLat(6.9583, 50.9413)
        fun car() = app.container.settings.prefs.value.parked
        compose.runOnIdle { vm.parkHere(spot) }
        if (panelBesideMap()) {
            waitForTag("tripCard")
            tap("placeDetails")
        }
        waitForTag("parkedPanel")
        tap("moveParked")
        if (panelBesideMap()) {
            // back on the small card a tap is a tap on the map again
            pressBack()
            waitForTag("tripCard")
            assertFalse(vm.ui.value.movesCar)
            tap("placeDetails")
        }
        // forgotten: the trip again, not a small card of a car that isn't there
        tap("forgetParking")
        waitForTag("route-0")
        assertNull(car())
        assertNull(vm.ui.value.place)
    }

    @Test
    fun theParkingReminderOpensTheCarsCard() {
        app.container.settings.update { it.copy(parked = org.openwebmap.app.core.nav.ParkedCar(6.9583, 50.9413, app.container.clock())) }
        launch(Intent(app, MainActivity::class.java).setAction(org.openwebmap.app.parking.ACTION_OPEN_PARKING))
        waitForTag("parkedPanel")
        tap("forgetParking")
        waitForTag("searchBar")
        assertNull(app.container.settings.prefs.value.parked)
    }
}
