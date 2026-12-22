package org.openwebmap.app

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.view.ViewGroup
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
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
import org.openwebmap.app.data.Settings
import org.openwebmap.app.core.text.DistanceUnits
import org.openwebmap.app.core.text.formatDistance
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onChildren
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.model.WalkType
import org.openwebmap.app.core.text.parseNavigationUri
import org.openwebmap.app.core.outing.ApproachMode
import org.openwebmap.app.ui.AppViewModel
import org.openwebmap.app.ui.routeShortcut
import org.openwebmap.app.core.text.directionsLink
import org.openwebmap.app.map.LAYER_EVENT_LINES
import org.openwebmap.app.map.LAYER_EVENT_POINTS
import androidx.lifecycle.ViewModelProvider
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.ui.Panel
import org.openwebmap.app.ui.RouteLoad
import android.net.Uri
import androidx.compose.ui.test.assertHeightIsEqualTo
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToKey
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.core.content.IntentCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updateLayoutParams
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.intent.IntentStubberRegistry
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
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
import org.junit.rules.TestRule
import org.junit.runner.RunWith
import org.junit.runners.model.Statement
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.api.STREET_TILES_MIN_ZOOM
import org.openwebmap.app.core.model.MAX_SAVED
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.RouteArea
import org.openwebmap.app.core.offline.areaId
import org.openwebmap.app.core.offline.encodeRegions
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.ui.Fold
import org.openwebmap.app.ui.OwmScreen
import org.openwebmap.app.ui.OwmTheme
import org.openwebmap.app.data.ThemeChoice
import org.openwebmap.app.ui.PaneLayout
import org.openwebmap.app.ui.chooseLayout
import java.io.File
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * The app's main journeys on a real device or emulator, with the server's answers from
 * recorded files (see `FakeHttp`), so they run anywhere: phones, tablets, foldables.
 *
 * Against a running stack instead (maps, live traffic and all):
 *   adb reverse tcp:8080 tcp:8080
 *   ./gradlew connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.owmLive=true
 */
@RunWith(AndroidJUnit4::class)
class AppFlowTest {
    // the v2 rule: the screens' coroutines run on the main thread, as in the app (docs/android.md)
    @get:Rule(order = 2)
    val compose = createEmptyComposeRule()

    // no keyboard opens and moves the screen under a tap, except in the keyboard's own tests
    @get:Rule(order = 1)
    val keyboard = KeyboardRule()

    private val app: OwmApp get() = ApplicationProvider.getApplicationContext()
    private val live = InstrumentationRegistry.getArguments().getString("owmLive") == "true"
    private var scenario: ActivityScenario<MainActivity>? = null

    @Target(AnnotationTarget.FUNCTION)
    private annotation class RecordedOnly(val reason: String)

    // Skip before setUp clears app data and creates a client that can reach the live server.
    @get:Rule(order = 0)
    val serverMode = TestRule { test, description ->
        object : Statement() {
            override fun evaluate() {
                val recorded = description.getAnnotation(RecordedOnly::class.java)
                if (recorded != null) org.junit.Assume.assumeFalse(recorded.reason, live)
                test.evaluate()
            }
        }
    }

    /** The system's back key or gesture, as the activity receives it. */
    private fun pressBack() {
        scenario!!.onActivity { it.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
    }

    @Before
    fun setUp() {
        // An emulator (CI's) may show "System UI isn't responding", mostly when freshly booted. That
        // dialog keeps the window focus, and Android refuses a tap injected into it: closed with its
        // own button, as a user would, which also restarts System UI. Not with `am broadcast` and
        // CLOSE_SYSTEM_DIALOGS: Android 11's dialog doesn't listen to it, and the command waits for
        // every receiver, so a System UI that hangs held up each test for three minutes.
        InstrumentationRegistry.getInstrumentation().uiAutomation.rootInActiveWindow
            ?.findAccessibilityNodeInfosByViewId("android:id/aerr_close")
            ?.firstOrNull()?.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        // every test starts as a fresh install
        app.getSharedPreferences("settings", 0).edit().clear().commit()
        File(app.filesDir, "places.json").delete()
        // … with a connection and no region on the phone, whatever the device has of either
        val regions = File(app.cacheDir, "offline-test").apply { deleteRecursively() }
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            app.containerOverride = AppContainer(
                app,
                httpOverride = if (live) null else FakeHttp(InstrumentationRegistry.getInstrumentation().context),
                locationOverride = FakeLocation(COLOGNE),
                onlineOverride = true,
                offlineDirOverride = regions,
            ).also {
                it.simulationSpeedup = 40.0
                it.askForNotifications = false
                // the recorded departure board is of that evening (17:50 to 17:54 UTC)
                if (!live) it.clock = { java.time.Instant.parse("2026-11-20T17:45:00Z").toEpochMilli() }
            }
        }
    }

    @After
    fun tearDown() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync { app.container.navigation.stop() }
        scenario?.close()
        app.containerOverride = null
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
        compose.onNodeWithTag("licencesList").performScrollToNode(hasTestTag("licenceToggle:BSD-2-Clause"))
        compose.onNodeWithTag("licenceToggle:BSD-2-Clause").performClick()
        waitForTag("licenceText:BSD-2-Clause")
        compose.onNodeWithTag("licenceText:BSD-2-Clause").assertTextContains("Redistributions in binary form", substring = true)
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
    fun settingsChangeTheAccentColour() {
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.settings)).performClick()
        waitForTag("settingsPanel")
        // the light scheme, whatever the device's: the colours below are its
        scrollToInSheet("theme:LIGHT").performClick()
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

    private fun launch(intent: Intent? = null) {
        scenario = if (intent == null) ActivityScenario.launch(MainActivity::class.java) else ActivityScenario.launch(intent)
        compose.waitUntil(15_000) { compose.onAllNodesWithTag("root").fetchSemanticsNodes().isNotEmpty() }
    }

    /*
     * How the tests act on the screen. Three causes made them fail now and then, each on one
     * test after another, so every test goes through these helpers rather than doing it by hand:
     *
     * - The keyboard: another app, which opened late and moved the screen under a tap. The tests
     *   run with [NoKeyboard] (see [KeyboardRule]), except those marked [RealKeyboard].
     * - The screen's size: on a phone the sheet clips what lies below its edge, so a control that
     *   CI's phone shows can be out of reach on a taller one (#115). [tap] and [enterText] bring
     *   the control into view first, wherever it is ([scrollToInSheet]).
     * - Time: Compose's clock moves only while the test waits through Compose, so a
     *   `Thread.sleep` stops the app's frames and effects (#277); MapLibre draws and moves its
     *   camera in its own time. [settle] and [dotOnScreen] wait with Compose running.
     */

    /**
     * Scrolls to a node in the panel and, when the phone's sheet at its middle stop cuts it off,
     * opens the sheet all the way with its grip, as a user would. The sheet lays its content out
     * at its own height and clips it, so `performScrollTo` alone can leave the node below the
     * sheet's edge, where a click misses it (Sheet.kt).
     */
    private fun scrollToInSheet(tag: String): SemanticsNodeInteraction = scrollToInSheet(hasTestTag(tag), tag)

    private fun scrollToInSheet(matcher: SemanticsMatcher, name: String = matcher.description): SemanticsNodeInteraction {
        val node = compose.onNode(matcher).scrollIntoView()
        if (!node.isDisplayed()) {
            // (if the sheet is already fully open, its grip would fold it)
            val expand = compose.onNodeWithContentDescription(app.getString(R.string.expandPanel))
            if (expand.isDisplayed()) expand.performClick()
            compose.waitUntil("$name visible in the panel", 5_000) { node.scrollIntoView().isDisplayed() }
        }
        return node.assertIsDisplayed()
    }

    /** `performScrollTo` where the node is in something that scrolls (it throws elsewhere). */
    private fun SemanticsNodeInteraction.scrollIntoView(): SemanticsNodeInteraction {
        var parent = fetchSemanticsNode().parent
        while (parent != null) {
            if (SemanticsActions.ScrollBy in parent.config) return performScrollTo()
            parent = parent.parent
        }
        return this
    }

    /** Waits for a control, brings it into view ([scrollToInSheet]) and clicks it. */
    private fun tap(tag: String) {
        waitForTag(tag)
        scrollToInSheet(tag).performClick()
    }

    private fun tap(matcher: SemanticsMatcher) {
        compose.waitUntil("${matcher.description} shown", 20_000) { compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }
        scrollToInSheet(matcher).performClick()
    }

    /** Types into a text field, brought into view first; [replace] its text instead of adding to it. */
    private fun enterText(tag: String, text: String, replace: Boolean = false) {
        waitForTag(tag)
        val field = scrollToInSheet(tag)
        if (replace) field.performTextReplacement(text) else field.performTextInput(text)
    }

    /** Lets [ms] of real time pass with the app running (Compose's frames and effects too). */
    private fun settle(ms: Long) {
        val until = android.os.SystemClock.uptimeMillis() + ms
        compose.waitUntil(ms + 10_000) { android.os.SystemClock.uptimeMillis() >= until }
    }

    private fun waitForTag(tag: String, timeoutMs: Long = 20_000) =
        compose.waitUntil(timeoutMs) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }

    private fun waitForText(text: String, timeoutMs: Long = 20_000) =
        compose.waitUntil(timeoutMs) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }

    /** Types into the search box and opens the first result named like the query. */
    private fun searchAndChoose(query: String, result: Int = 1, fromHome: Boolean = true) {
        if (fromHome) compose.onNodeWithTag("searchBar").performClick()
        enterText("searchField", query)
        waitForText(query)
        compose.waitUntil(20_000) {
            compose.onAllNodesWithText(query, substring = true).fetchSemanticsNodes().size > result
        }
        // the matches below the text field (which holds the same text)
        compose.onAllNodesWithText(query, substring = true)[result].performClick()
    }

    /**
     * A user could tap the app's window now: it has the focus ([tapScreen] hands it the touch
     * directly, so a keyboard or a system dialog over it wouldn't stop the tap) and no keyboard
     * shrinks it.
     */
    private fun readyForTap(view: android.view.View): Boolean {
        val insets = ViewCompat.getRootWindowInsets(view) ?: return false
        val ime = WindowInsetsCompat.Type.ime()
        return view.hasWindowFocus() && !insets.isVisible(ime) && insets.getInsets(ime).bottom == 0
    }

    // Text input through Compose alone also works when Android would reject the soft keyboard.
    private fun assertKeyboardAllowed() {
        scenario!!.onActivity {
            val flags = it.window.attributes.flags
            assertTrue("The editor must be able to use the keyboard", WindowManager.LayoutParams.mayUseInputMethod(flags))
        }
    }

    /**
     * Where the map draws a feature of [layer] at [spot] on the screen, once it is drawn and
     * the map has stopped moving there (the camera's target sits in the middle of what the panels
     * and buttons leave of the map, not in the middle of the screen). A feature can be found
     * during a camera animation too, and a tap at that point can land on bare map by the time
     * Android delivers it: the point must stay put for a quarter of a second. Compose runs
     * meanwhile, so the app's map effects keep going.
     */
    private fun dotOnScreen(
        spot: org.maplibre.android.geometry.LatLng,
        layer: String = "owm-air-stations",
        clearOf: androidx.compose.ui.geometry.Rect? = null,
    ): android.graphics.PointF {
        var previous: android.graphics.PointF? = null
        var since = 0L
        var status = ""
        try {
            compose.waitUntil(15_000) {
                val point = onMap { map, view ->
                    if (!readyForTap(view)) {
                        val ime = WindowInsetsCompat.Type.ime()
                        val insets = ViewCompat.getRootWindowInsets(view)
                        status = "focus=${view.hasWindowFocus()}, keyboard=${insets?.isVisible(ime)}, inset=${insets?.getInsets(ime)?.bottom}"
                        return@onMap null
                    }
                    val p = map.projection.toScreenLocation(spot)
                    status = "no feature at $p"
                    if (map.queryRenderedFeatures(p, layer).isEmpty()) return@onMap null
                    val onScreen = IntArray(2).also(view::getLocationOnScreen)
                    val at = android.graphics.PointF(p.x + onScreen[0], p.y + onScreen[1])
                    if (clearOf != null && clearOf.contains(Offset(at.x, at.y))) {
                        // Move a covered dot out from under the banner.
                        status = "covered at $at"
                        map.scrollBy(view.width / 3f - p.x, view.height / 3f - p.y)
                        return@onMap null
                    }
                    status = "still moving at $at"
                    at
                }
                val now = android.os.SystemClock.uptimeMillis()
                val last = previous
                if (point == null || last == null || abs(point.x - last.x) >= 1 || abs(point.y - last.y) >= 1) {
                    previous = point
                    since = now
                    false
                } else {
                    now - since >= 250
                }
            }
        } catch (e: ComposeTimeoutException) {
            throw IllegalStateException("the dot of $layer never settled on the map ($status)", e)
        }
        return previous!!
    }

    /**
     * A finger's tap at a point of the screen, handed to the activity's window. The finger goes
     * down and up in one go on the main thread.
     * `sendPointerSync` first waits until no window is animating, another app's included, and the
     * touch keeps the time from before that wait: once it is older than the long-press timeout,
     * Android takes the tap for a long press.
     */
    private fun tapScreen(p: android.graphics.PointF) {
        scenario!!.onActivity { activity ->
            val window = IntArray(2).also(activity.window.decorView::getLocationOnScreen)
            val t = android.os.SystemClock.uptimeMillis()
            for ((action, time) in listOf(android.view.MotionEvent.ACTION_DOWN to t, android.view.MotionEvent.ACTION_UP to t + 50)) {
                val e = android.view.MotionEvent.obtain(t, time, action, p.x - window[0], p.y - window[1], 0)
                e.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
                activity.dispatchTouchEvent(e)
                e.recycle()
            }
        }
    }

    /** How many nodes carry the tag, also inside buttons (which read as one node otherwise). */
    private fun shown(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().size

    private fun fakeHttp() = app.container.http as FakeHttp

    @Test
    @RecordedOnly("uses a place with a match beyond the three-review preview")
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

    @Test
    fun searchKeepsFocusWhenResultsArriveAndLetsYouClearTheField() {
        org.junit.Assume.assumeFalse("the recorded answers", live)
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
    fun aBetterResultArrivingAboveTheOnesShownIsInSight() {
        org.junit.Assume.assumeFalse("the recorded answers", live)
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
    @RecordedOnly("the recorded car trip takes 402 seconds")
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
    @RecordedOnly("the recorded names")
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
        instrumentation.context.assets.open("fixtures/offline/tuebingen-mitte.search.sqlite").use { input ->
            index.outputStream().use { input.copyTo(it) }
        }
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
        // its list and note are folded into one row until asked for
        assertEquals(0, shown("placeNote"))
        tap("addDetails")
        waitForTag("placeNote")
        // looked at: first among the recent places too
        assertEquals("Rudolfplatz", app.container.places.places.value.recent.first().name)

        tap(hasText(app.getString(R.string.home)))
        compose.waitUntil(5_000) { app.container.places.places.value.saved.first().label == PlaceLabel.HOME }
    }

    @Test
    fun seasonalHoursShowTheStatusAndOpenTheWeekOnThePlaceCard() {
        org.junit.Assume.assumeFalse("recorded Berlin Zoo hours", live)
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

    /** Failed 9 of 10 times on the Android 11 phone before `closeStrayKeyboard` (MainActivity). */
    @Test
    @RealKeyboard("a keyboard that comes up after the search field has gone")
    fun aKeyboardSlowerThanThePickDoesNotStayOverThePlaceCard() {
        val dom = Place("node/2", "Kölner Dom", LngLat(6.9583, 50.9413))
        app.container.places.update { it.copy(recent = listOf(dom)) }
        launch()
        compose.onNodeWithTag("searchBar").performClick()
        waitForText(dom.name)
        compose.onNodeWithText(dom.name).performClick()
        waitForTag("directionsButton")
        // the keyboard, asked for by the search field that has gone, comes up about now, if at all
        settle(3_000)
        compose.waitUntil("no keyboard over the place card", 5_000) {
            var up = true
            scenario!!.onActivity {
                up = ViewCompat.getRootWindowInsets(it.window.decorView)!!.isVisible(WindowInsetsCompat.Type.ime())
            }
            !up
        }
    }

    /**
     * The search field's keyboard, slow to come and go (Gboard on CI's Android 11 phone), can open
     * again when guidance starts (the window shows over the lock screen then): the app closes it,
     * the map stays free. The taps go through semantics: a keyboard's window over Start would take
     * a touch, and where it is isn't what this test is about.
     */
    @Test
    @RealKeyboard("a keyboard left over from search when guidance starts")
    fun aKeyboardLeftFromSearchIsGoneOnceGuidanceStarts() {
        app.container.settings.update { it.copy(simulate = true) }
        launch()
        searchAndChoose("Rudolfplatz")
        waitForTag("directionsButton")
        compose.onNodeWithTag("directionsButton").performSemanticsAction(SemanticsActions.OnClick)
        waitForTag("route-0")
        // the route's preview has no text field: no keyboard over it
        waitForNoKeyboard("the route", 20_000)
        compose.onNodeWithTag("startButton").performSemanticsAction(SemanticsActions.OnClick)
        waitForTag("navFooter")
        assertNotNull(app.container.navigation.state.value)
        waitForNoKeyboard("the guidance", 5_000)
    }

    /**
     * Waits until the window has the input and no keyboard, for half a second (a hide and a late
     * show can leave a single frame between them).
     */
    private fun waitForNoKeyboard(over: String, timeoutMs: Long) {
        lateinit var root: android.view.View
        scenario!!.onActivity { root = it.window.decorView }
        var freeSince: Long? = null
        compose.waitUntil("no keyboard over $over", timeoutMs) {
            val now = android.os.SystemClock.uptimeMillis()
            if (!compose.runOnUiThread { readyForTap(root) }) freeSince = null
            else if (freeSince == null) freeSince = now
            freeSince?.let { now - it >= 500 } == true
        }
    }

    @Test
    fun aPlusCodeInSearchIsASpotWhoseCardShowsTheCode() {
        launch()
        // a short code alone needs a spot to be near: the map's, once it has drawn
        compose.waitUntil(15_000) { app.container.settings.prefs.value.camera != null }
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

    /** Keep the phone and tablet layouts in the managed devices' test reports. */
    private fun saveScreen(name: String) {
        val dir = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: return
        val screen = settledScreen(name) { compose.onNodeWithTag("root").captureToImage().asAndroidBitmap() }
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { screen.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    /**
     * With the map's SurfaceView on it, captureToImage takes a screenshot of the display. Right
     * after a launch that can still be the starting window, only the window's background colour,
     * or its fade into the app, while the activity's semantics are all there and its clicks work.
     * Capture until two in a row are the same and more than one colour.
     */
    private fun settledScreen(name: String, capture: () -> Bitmap): Bitmap {
        var last: Bitmap? = null
        lateinit var screen: Bitmap
        compose.waitUntil("$name: the app settled on the display", 10_000) {
            screen = capture().copy(Bitmap.Config.ARGB_8888, false)
            val settled = !isBlank(screen) && last?.sameAs(screen) == true
            last = screen
            settled
        }
        return screen
    }

    /** One colour between the system bars (the 10 % at the top and bottom), as a starting window. */
    private fun isBlank(screen: Bitmap): Boolean {
        val top = screen.height / 10
        val pixels = IntArray(screen.width * (screen.height - 2 * top))
        screen.getPixels(pixels, 0, screen.width, 0, top, screen.width, screen.height - 2 * top)
        return pixels.all { it == pixels[0] }
    }

    /** Resize just this activity's map, with a status bar and three-button navigation. */
    private fun resizeMap(width: Int, height: Int, fontScale: Float = 1f) {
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
                    DeviceConfigurationOverride(DeviceConfigurationOverride.WindowInsets(bars)) {
                        // The inset override creates a new Android view with its own density.
                        CompositionLocalProvider(LocalDensity provides density) {
                            Box(Modifier.requiredSize(width.dp, height.dp)) {
                                OwmTheme(ThemeChoice.LIGHT) { OwmScreen(vm, fold = null, requestLocation = {}) }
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
        org.junit.Assume.assumeFalse("holds the router response", live)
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
    @RecordedOnly("recorded routes from Köln to Düsseldorf")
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
    fun directionsCanStartWhileLabelsLoadAndTheComparisonKeepsTheSelectedEvRoute() {
        org.junit.Assume.assumeFalse("holds optional router responses", live)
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
            assertTrue(ready === vm.ui.value.ev?.route)
            labels.complete(Unit)
            compose.waitUntil(10_000) { vm.ui.value.routes.firstOrNull()?.baselineTimeS != null }
            assertEquals(1, vm.ui.value.selectedRoute)
            assertTrue(ready !== vm.ui.value.route)
            assertTrue(ready.shape === vm.ui.value.route?.shape)
            assertTrue(vm.ui.value.route === vm.ui.value.ev?.route)
            compose.onNodeWithTag("startButton").assertIsEnabled()
        } finally {
            labels.complete(Unit)
            fakeHttp().labelsHeld = null
        }
    }

    @Test
    fun aPhonePreviewKeepsItsDetailsWhenAndroidAutoStartsAndEndsAnotherTrip() {
        org.junit.Assume.assumeFalse("holds optional router responses", live)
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
        org.junit.Assume.assumeFalse("holds optional router responses", live)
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
    @RecordedOnly("holds the speed limits of the recorded drive to Düsseldorf")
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

    private fun startGuidanceFromSearch() {
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        // (a keyboard left over from search: aKeyboardLeftFromSearchIsGoneOnceGuidanceStarts)
        scrollToInSheet("startButton").assertIsEnabled().performClick()
        compose.runOnIdle { assertNotNull("Start should begin guidance", app.container.navigation.state.value) }
        waitForTag("navFooter")
    }

    @Test
    @RecordedOnly("uses the recorded drive via Köln Hbf")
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
        waitForTag("searchBar")
        assertNull(app.container.navigation.state.value)
        assertKeyboardAllowed()
    }

    @Test
    @RecordedOnly("moves the GPS fix along the recorded route")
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
    fun resizingDuringGuidanceUpdatesTheCameraEvenWhenTheSidePanelStaysTheSame() {
        launch(Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=50.936596,6.940605")).setClass(app, MainActivity::class.java))
        val dp = compose.onNodeWithTag("root").fetchSemanticsNode().layoutInfo.density.density
        org.junit.Assume.assumeFalse("a hinge sets its own panel size", currentFold(dp)?.separating == true)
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
    @RecordedOnly("injects a closure on the recorded route")
    fun aClosureTappedWhileNavigatingShowsItsCardOverTheMap() {
        // a closure on the road ahead: 80 m along the recorded route (the answer to any route)
        val route = runBlocking {
            app.container.router.routes(listOf(COLOGNE, TRAM_STOP), TravelMode.CAR, RouteOptions()).first()
        }
        var along = 0.0
        val ahead = route.shape.zipWithNext().first { (a, b) -> along += distanceM(a, b); along >= 80.0 }.second
        fakeHttp().trafficEvents =
            """{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[${ahead.lon},${ahead.lat}]},""" +
            """"properties":{"id":"test-closure","source":"autobahn","kind":"closure","title":"Road closed","road":"Trankgasse",""" +
            """"description":["Bridge inspection, both directions"]}}]}"""
        launch()
        startGuidanceFromSearch()
        val vm = vm()
        compose.waitUntil(20_000) { vm.events.value.any { it.id == "test-closure" } }
        // The same closure was already drawn on the flat route preview. Wait
        // for the navigation camera at the stationary fake GPS fix.
        compose.waitUntil(15_000) {
            onMap { map, _ -> map.cameraPosition.let { it.tilt >= 49.9 && it.zoom >= 16.9 } }
        }

        // its dot on the map (moved out from under the turn's banner if it is there)
        val spot = org.maplibre.android.geometry.LatLng(ahead.lat, ahead.lon)
        val banner = compose.onNodeWithTag("navBanner").fetchSemanticsNode().boundsInWindow
        val firstTap = dotOnScreen(spot, "owm-event-points", clearOf = banner)
        scenario!!.onActivity {
            assertEquals(false, ViewCompat.getRootWindowInsets(it.window.decorView)?.isVisible(WindowInsetsCompat.Type.ime()))
        }
        tapScreen(firstTap)
        waitForTag("navEventCard", 5_000)
        // the report in full, loaded for the card
        waitForText("Bridge inspection, both directions", 5_000)
        // a card over the map: not a panel, which navigating doesn't show
        assertFalse(Panel.EVENT in vm.ui.value.stack)
        assertEquals(0, shown("eventPanel"))
        assertNotNull(app.container.navigation.state.value)

        // its × closes it
        compose.onNodeWithTag("navEventClose").performClick()
        compose.waitUntil(5_000) { shown("navEventCard") == 0 }

        // and so does a tap on the map beside the dot
        val dot = dotOnScreen(spot, "owm-event-points", clearOf = banner)
        tapScreen(dot)
        waitForTag("navEventCard", 5_000)
        // The brief card grows up over the map as the details arrive. Measure the
        // actual gap after that update and after the double-tap window has closed.
        compose.waitUntil(5_000) { vm.ui.value.navEventLoad == org.openwebmap.app.ui.Load.DONE }
        settle(android.view.ViewConfiguration.getDoubleTapTimeout() + 200L)
        val card = compose.onNodeWithTag("navEventCard").fetchSemanticsNode().boundsInWindow
        val turn = compose.onNodeWithTag("navBanner").fetchSemanticsNode().boundsInWindow
        // Toward the middle so the tap stays on even a narrow phone. On a side
        // layout the dot can be beside both panels already.
        val metrics = app.resources.displayMetrics
        val step = 120 * metrics.density * (if (dot.x < metrics.widthPixels / 2f) 1 else -1)
        val y = if (turn.bottom < card.top) (turn.bottom + card.top) / 2f else dot.y
        val beside = android.graphics.PointF(dot.x + step, y)
        assertFalse(card.contains(Offset(beside.x, beside.y)))
        assertFalse(turn.contains(Offset(beside.x, beside.y)))
        tapScreen(beside)
        compose.waitUntil(5_000) { shown("navEventCard") == 0 }
        assertNotNull(app.container.navigation.state.value)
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
    fun turningTheDeviceAndRecreatingTheActivityKeepTheRoute() {
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        // large screens may ignore the request (Android 16+); the route must be there either way
        scenario!!.onActivity { it.requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE }
        compose.waitForIdle()
        waitForTag("route-0")
        scenario!!.onActivity { it.requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT }
        compose.waitForIdle()
        waitForTag("route-0")
        // and when Android recreates the activity (language, dark mode)
        scenario!!.recreate()
        waitForTag("route-0")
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

    @Test
    fun aCategoryListsPlacesNearby() {
        launch()
        // the map tells the app where it looks once it has drawn
        compose.waitUntil(15_000) { app.container.settings.prefs.value.camera != null }
        tapShortcut(hasText(app.getString(R.string.fuel)))
        waitForTag("categoryResults")
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("categoryResults").fetchSemanticsNodes().first().children.isNotEmpty() }
    }

    @Test
    @RecordedOnly("holds the fake car park's occupancy chart")
    fun carParksShowTheirFreeSpacesInTheListAndOnTheCard() {
        launch()
        compose.waitUntil(15_000) { app.container.settings.prefs.value.camera != null }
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
    @RecordedOnly("the fuel report must only go to the fake server")
    fun gasStationsShowTheirPricesAndTakeAReport() {
        launch()
        compose.waitUntil(15_000) { app.container.settings.prefs.value.camera != null }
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
    fun fuelReportKeepsThePriceInView() {
        org.junit.Assume.assumeFalse("the recorded station", live)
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
    @RecordedOnly("the fake supermarkets and their opening hours")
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
    @RecordedOnly("the lunch restaurants and overnight takeaway")
    fun nearbyAtThreeOnSundayFindsAnOvernightPlaceAndClearsBackToAll() {
        launch()
        searchAndChoose("Rudolfplatz")
        waitForTag("placePanel")
        tapShortcut(hasText(app.getString(R.string.restaurant)))
        val model = vm()
        compose.waitUntil(20_000) { model.ui.value.categoryShown.size == 49 }
        tap("openAt")
        tap("openDay")
        tap("openDay_SUNDAY")
        tap("openHour")
        tap("openHour_3")
        tap("applyHours")
        waitForText("Night Kitchen")
        assertEquals(listOf("Night Kitchen"), model.ui.value.categoryShown.map { it.name })
        compose.onNodeWithTag("openAt").assertIsSelected()
        compose.onNodeWithTag("openOnly").assertIsNotSelected()
        tap("openAt")
        tap("clearHours")
        compose.waitUntil(20_000) { model.ui.value.categoryShown.size == 49 }
        compose.onNodeWithTag("openAt").assertIsNotSelected()
    }

    @Test
    fun aWordForACategoryInTheSearchOffersThosePlacesNearby() {
        launch()
        compose.waitUntil(15_000) { app.container.settings.prefs.value.camera != null }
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
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
        compose.waitUntil(5_000) { vm.ui.value.place?.name == "Rudolfplatz" }
    }

    @Test
    fun tappingTheBlueDotSharesOnlyTheFixAtTheTap() {
        org.junit.Assume.assumeFalse("the recorded answers", live)
        app.container.settings.update { it.copy(camera = Triple(COLOGNE.lon, COLOGNE.lat, 15.0)) }
        launch()
        val dot = dotOnScreen(org.maplibre.android.geometry.LatLng(COLOGNE.lat, COLOGNE.lon), "owm-me-dot")
        val phone = app.container.location as FakeLocation
        // A small movement within the dot's accuracy: share the raw fix, not the steadied dot.
        runBlocking { phone.moveTo(LngLat(6.958321, 50.941312)) }
        tapScreen(dot)
        waitForText("50.941312, 6.958321")
        val lookup = app.getString(R.string.lookupLocationAddress)
        waitForText(lookup)
        assertTrue(fakeHttp().reverseAsked.isEmpty())
        compose.onNodeWithTag("placePanel").assertDoesNotExist()

        runBlocking { phone.moveTo(TRAM_STOP) }
        compose.onNodeWithText(lookup).performScrollTo().performClick()
        waitForText("Domkloster 4")
        val query = fakeHttp().reverseAsked.single()
        assertEquals("6.958321", query["lon"])
        assertEquals("50.941312", query["lat"])
        saveScreen("location-snapshot")

        // Intercept the chooser without handing the position to another app.
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val monitor = object : Instrumentation.ActivityMonitor() {
            var send: Intent? = null
            override fun onStartActivity(intent: Intent): Instrumentation.ActivityResult? {
                if (intent.action != Intent.ACTION_CHOOSER) return null
                send = androidx.core.content.IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
                return Instrumentation.ActivityResult(android.app.Activity.RESULT_CANCELED, null)
            }
        }
        instrumentation.addMonitor(monitor)
        try {
            compose.onNodeWithText(app.getString(R.string.shareLocationOnce)).performScrollTo().performClick()
            compose.waitForIdle()
            assertEquals(Intent.ACTION_SEND, monitor.send?.action)
            assertEquals("${app.container.settings.serverUrl}/?place=6.958321,50.941312", monitor.send?.getStringExtra(Intent.EXTRA_TEXT))
        } finally {
            instrumentation.removeMonitor(monitor)
        }
        assertNull(app.container.live.state.value)
        compose.onNodeWithText(app.getString(R.string.liveShare)).performScrollTo().performClick()
        waitForTag("liveStart")
        assertNull(app.container.live.state.value)
    }

    @Test
    fun anEndedLiveShareCanBeSharedAgain() {
        org.junit.Assume.assumeFalse("the fake relay", live)
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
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
        org.junit.Assume.assumeFalse("the fake relay", live)
        launch()
        restaurantsWhileWatchingBerlin(vm())
        // around the phone (in Cologne), not the sharer: the server isn't told where they are
        compose.waitUntil(10_000) { fakeHttp().nearbyAsked.isNotEmpty() }
        for (asked in fakeHttp().nearbyAsked) {
            assertEquals(COLOGNE.lat, asked["lat"]!!.toDouble(), 1e-3)
            assertEquals(COLOGNE.lon, asked["lon"]!!.toDouble(), 1e-3)
        }
    }

    @Test
    fun withoutAPositionAWatchedLiveShareGetsNoNearbyList() {
        org.junit.Assume.assumeFalse("the fake relay", live)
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
        val vm = vm()
        restaurantsWhileWatchingBerlin(vm)
        waitForText(app.getString(R.string.locationUnavailable))
        assertTrue(fakeHttp().nearbyAsked.isEmpty())
        assertTrue(vm.ui.value.categories.isEmpty())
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
        org.junit.Assume.assumeFalse("the fake relay", live)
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
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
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
        org.junit.Assume.assumeFalse("the fake relay", live)
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            // (the fake relay has no such share: it has ended, and it stays watched)
            vm.watchLive(org.openwebmap.app.core.live.LiveLink("LiveShareTest0001", "key"))
            // the view follows the sharer in Berlin
            vm.onViewChanged(LngLat(13.405, 52.52), 15.0, org.openwebmap.app.core.geo.BBox(13.39, 52.51, 13.42, 52.53))
            // "navigate to Bahnhof" from an assistant (google.navigation:q=Bahnhof)
            vm.onIncoming(checkNotNull(parseNavigationUri("google.navigation:q=Bahnhof")))
        }
        // the best match is looked for (limit 1) beside the typed search
        compose.waitUntil(10_000) { fakeHttp().searchAsked.any { it["limit"] == "1" } }
        // around the phone (in Cologne), never the sharer: the server isn't told where they are
        for (asked in fakeHttp().searchAsked.filter { it.containsKey("lat") }) {
            assertEquals(COLOGNE.lat, asked["lat"]!!.toDouble(), 1e-3)
            assertEquals(COLOGNE.lon, asked["lon"]!!.toDouble(), 1e-3)
        }
        assertTrue(fakeHttp().searchAsked.any { it["limit"] == "1" && it.containsKey("lat") })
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

    @Test
    fun aMotorizedTwoWheelerLinkUsesAMotorcycleForThisTripOnly() {
        app.container.settings.update { it.copy(mode = TravelMode.BIKE, wheelchair = true) }
        launch(Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=50.936596,6.940605&mode=l")).setClass(app, MainActivity::class.java))
        waitForTag("route-0")
        val vm = vm()
        assertEquals(TravelMode.CAR, vm.ui.value.route?.mode)
        val options = org.openwebmap.app.ui.tripPrefs(vm.ui.value, vm.prefs.value).routeOptions
        compose.runOnIdle { vm.setOptions(options.copy(avoidTolls = !options.avoidTolls)) }
        assertEquals(Vehicle.MOTORCYCLE, vm.ui.value.linkOptions?.vehicle)
        assertEquals(true, vm.ui.value.linkOptions?.wheelchair)
        assertEquals(Vehicle.CAR, app.container.settings.prefs.value.routing.vehicle)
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
        // the saved places by list: the list's name above its places
        scenario!!.onActivity { ViewModelProvider(it)[AppViewModel::class.java].openSaved() }
        waitForTag("savedList")
        waitForText("Trip")
        // its card: the list and the note, and a changed note is kept
        compose.onNodeWithText("Kölner Dom").performClick()
        waitForTag("placeNote")
        enterText("placeNote", "Tower closes at 5", replace = true)
        compose.waitUntil(5_000) { app.container.places.places.value.saved.first { it.place.name == "Kölner Dom" }.note == "Tower closes at 5" }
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
    fun sharedTextWithAMapLinkOpensThePlace() {
        val intent = Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT, "Kölner Dom\nhttps://www.openstreetmap.org/?mlat=50.9413&mlon=6.9583#map=17/50.9413/6.9583")
            .setClass(app, MainActivity::class.java)
        launch(intent)
        waitForTag("placePanel")
        waitForText("Kölner Dom")
    }

    @Test
    @RecordedOnly("reads the fake router's requests")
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
    fun refreshUsesANewPositionAndKeepsTheRestOfTheTrip() {
        org.junit.Assume.assumeFalse("reads the fake router's requests", live)
        val trip = "http://localhost:8080/?dir=;6.95,50.94;6.9399,50.9362&names=|Neumarkt|Rudolfplatz" +
            "&mode=auto&avoid=tolls&at=2030-07-12T08:30:00Z&arrive=1"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        waitForTag("route-0")
        fun carTrip() = fakeHttp().routeRequests.last { "\"date_time\"" in it }
        val original = carTrip()
        assertTrue("6.9583" in original && "\"use_tolls\":0.0" in original && "\"type\":2" in original)
        val refresh = compose.onNodeWithContentDescription(app.getString(R.string.refreshRoute))
        refresh.assertIsDisplayed()
        InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let { dir ->
            File(dir).mkdirs()
            val panel = compose.onNodeWithTag("directionsPanel").captureToImage().asAndroidBitmap()
            File(dir, "refresh-route.png").outputStream().use { panel.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        }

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
    fun changingARouteOptionKeepsTheRoutesOnTheScreenUntilTheNewOnesAreThere() {
        org.junit.Assume.assumeFalse("needs the slow fake router", live)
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
    fun aPersonalWalkingSpeedIsSavedAndSentToTheRouter() {
        org.junit.Assume.assumeFalse("reads the fake router's requests", live)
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
    @RecordedOnly("uses the recorded Cologne to Düsseldorf drive")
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
        waitForText(app.getString(R.string.energyKwh, "6"))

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

    @Test
    fun switchingFromAFuelSavingCarToAMopedKeepsTheMopedSpeed() {
        org.junit.Assume.assumeFalse("reads the fake router's requests", live)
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
        org.junit.Assume.assumeFalse("reads the fake router's requests", live)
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
        org.junit.Assume.assumeFalse("uses the fake junction network", live)
        val trip = "https://openwebmap.org/?dir=6.9583,50.9413;6.940605,50.936596&names=Dom%7CRudolfplatz&mode=bicycle"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(trip)).setClass(app, MainActivity::class.java))
        waitForTag("route-0")
        tap("tripToolsToggle")
        enterText("junctionNumbers", "31 99")
        tap("junctionsPlan")
        waitForText(app.getString(R.string.junctionNotNear, "99", "31"))
        enterText("junctionNumbers", "31 28 16", replace = true)
        tap("junctionsPlan")
        waitForTag("trackActive")
        val vm = vm()
        compose.waitUntil(20_000) { vm.ui.value.route?.id == "track" }
        assertEquals(app.getString(R.string.junctionN, "31"), vm.ui.value.from?.name)
        assertEquals(app.getString(R.string.junctionN, "16"), vm.ui.value.to?.name)
    }

    @Test
    fun anOutingPlansTheWayThereAndBackByPublicTransportOrByCar() {
        org.junit.Assume.assumeFalse("reads the fake server's requests", live)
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
        org.junit.Assume.assumeFalse("reads the fake server's answers", live)
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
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
    fun theHikesChipListsStagesAndOneBecomesAHikeAlongTheRouteWithAnOuting() {
        org.junit.Assume.assumeFalse("reads the fake server's answers", live)
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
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
        assertEquals(5, vm.ui.value.track?.size)
        assertEquals(TravelMode.WALK, app.container.settings.prefs.value.mode)
        assertEquals(WalkType.HIKE, vm.ui.value.linkOptions?.walkType)
    }

    @Test
    fun aStopOnTheWayIsAskedOfTheRouterAndCanBeTakenOutAgain() {
        org.junit.Assume.assumeFalse("reads the fake router's requests", live)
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

    /** Ignore duration estimates and alternative probes with extra coordinates. */
    private fun tripsAsked() = fakeHttp().routeRequests.filter {
        "exclude_locations" !in it && "\"directions_type\":\"none\"" !in it
    }

    private fun lastTripAsked(): String? = tripsAsked().lastOrNull()

    @Test
    fun aDestinationPinMovedOnTheMapIsWhereTheRouteGoes() {
        org.junit.Assume.assumeFalse("reads the fake router's requests", live)
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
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

    @Test
    @RecordedOnly("holds the bike estimate while comparing the other modes")
    fun drivingTimeAppearsWhileTheBikeIsPendingWithoutMovingTheTabs() {
        val routes = kotlinx.coroutines.CompletableDeferred<Unit>()
        val bike = kotlinx.coroutines.CompletableDeferred<Unit>()
        val http = fakeHttp()
        http.routesHeld = routes
        http.bikeEstimateHeld = bike
        app.container.settings.update { it.copy(transit = true) }
        try {
            launch()
            val vm = vm()
            scenario!!.onActivity { vm.directionsTo(Place("test", "Rudolfplatz", TRAM_STOP)) }
            waitForTag("itinerary-0")
            val carTab = scrollToInSheet("mode-CAR")
            val bikeTab = compose.onNodeWithTag("mode-BIKE")
            fun bounds() = listOf(carTab, bikeTab).map { it.assertIsDisplayed().fetchSemanticsNode().boundsInRoot }
            val before = bounds()
            carTab.assert(hasContentDescription(app.getString(R.string.car)))
            routes.complete(Unit)
            compose.waitUntil(10_000) { "CAR" in vm.ui.value.modeTimes && "WALK" in vm.ui.value.modeTimes }
            val time = formatDuration(checkNotNull(vm.ui.value.modeTimes["CAR"]), vm.strings)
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
        org.junit.Assume.assumeFalse("the recorded answers", live)
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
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
        org.junit.Assume.assumeFalse("the recorded places", live)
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

    private fun vm(): AppViewModel {
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
        return vm
    }

    @Test
    fun switchingDeparturesReplacesTheWalkAndRideTogether() {
        org.junit.Assume.assumeFalse("the recorded connections", live)
        fakeHttp().transitPlan = "transit-berlin.json"
        launch()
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
        saveScreen("transit-departures")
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
    fun publicTransportListsConnectionsAndOpensOne() {
        org.junit.Assume.assumeFalse("the recorded connections", live)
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
        tap("itinerary-0")
        waitForTag("transitTripPanel")
        waitForText("Köln Messe/Deutz Bf")
        // Only the first ride has a forecast in this fixture.
        compose.onNodeWithTag("seatForecast-1", useUnmergedTree = true).assertTextContains(app.getString(R.string.transitFewSeats))
        assertEquals(0, shown("seatForecast-3"))
        // The fixture adds an exit description. It mustn't hide the steps warning.
        scrollToInSheet(hasText(app.getString(R.string.nearbyStationExit, "Konrad-Adenauer-Platz")))
        // its last walk has steps (so the transit service says): said at that walk only
        assertEquals(1, shown("walkSteps"))
        compose.onNodeWithTag("walkSteps", useUnmergedTree = true).assertTextContains(app.getString(R.string.walkHasSteps))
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
        waitForTag("regionalOnly")
        tap("regionalOnly")
        compose.waitUntil(10_000) { fakeHttp().planQueries.size > asked }
        assertTrue(fakeHttp().planQueries.last()["transitModes"].orEmpty().contains("REGIONAL_RAIL"))
        assertFalse(fakeHttp().planQueries.last()["transitModes"].orEmpty().contains("HIGHSPEED_RAIL"))
        waitForText(app.getString(R.string.regionalOnlyNote).take(20))
        waitForTag("itinerary-0")
        tap("regionalOnly")
        compose.waitUntil(5_000) { !app.container.settings.prefs.value.regionalOnly }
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
        // back to the car: its routes again
        tap("mode-CAR")
        waitForTag("route-0")
        assertEquals(0, shown("itinerary-0"))
        app.container.settings.update { it.copy(transit = false) }
    }

    @Test
    @RecordedOnly("the zoo and its mapped facilities")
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
        org.junit.Assume.assumeFalse("the recorded answers", live)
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
        assertTrue(licenceLinks("DELFI e.V. (CC BY 4.0)").contains("https://creativecommons.org/licenses/by/4.0/"))
        assertTrue(licenceLinks("Deutscher Wetterdienst (CC BY 4.0)").contains("https://creativecommons.org/licenses/by/4.0/"))
        assertTrue(licenceLinks("CC BY-SA 4.0").contains("https://creativecommons.org/licenses/by-sa/4.0/"))
        // The imported review links to this review and its licence, even in a mixed list.
        waitForText(app.getString(R.string.reviewModified))
        compose.onNodeWithTag("reviewSearch").assertDoesNotExist()
        assertEquals(
            listOf("https://mangrove.reviews/list?signature=import-1", "https://creativecommons.org/licenses/by-sa/3.0/"),
            licenceLinks(app.getString(R.string.reviewModified)),
        )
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
        val assets = InstrumentationRegistry.getInstrumentation().context.assets
        val dir = File(app.cacheDir, "offline-card-test").apply { mkdirs() }
        val index = assets.open("fixtures/offline/tuebingen-mitte.search.sqlite").use { it.readBytes() }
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
        val answer = org.json.JSONObject(assets.open("fixtures/place-media.json").bufferedReader().use { it.readText() })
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
    fun aStopTappedOnTheMapGetsItsDeparturesOnceItIsKnownToBeOne() {
        org.junit.Assume.assumeFalse("the recorded answers", live)
        val gallery = kotlinx.coroutines.CompletableDeferred<Unit>()
        fakeHttp().galleryHeld = gallery
        launch()
        // the map only knows a name and a spot; the search index (asked for "Tram …") says it is
        // the tram stop, whose card then has what a stop's card has
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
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
    fun streetPhotoHintsLeaveTheReachableAreaClear() {
        org.junit.Assume.assumeFalse("the recorded answers", live)
        app.container.settings.update { it.copy(camera = Triple(COLOGNE.lon, COLOGNE.lat, 13.0)) }
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }

        fun togglePhotos() {
            compose.onNodeWithContentDescription(app.getString(R.string.layers)).performClick()
            tap("layerStreetPhotos")
            Espresso.pressBack()
        }
        togglePhotos()
        val hint = app.getString(R.string.streetPhotosHint)
        val zoom = app.getString(R.string.streetPhotosZoomIn)
        waitForText(hint)

        searchAndChoose("Rudolfplatz")
        waitForTag("placePanel")
        tap("reachChip")
        waitForTag("reachPanel")
        tap("reach-WALK")
        tap("reach-30")
        waitForText(app.getString(R.string.reachTitle, 30))
        compose.waitUntil(10_000) { vm.ui.value.reach?.load == org.openwebmap.app.ui.Load.DONE }
        assertTrue(vm.prefs.value.layers.streetPhotos)
        compose.onNodeWithText(hint).assertDoesNotExist()
        compose.onNodeWithText(zoom).assertDoesNotExist()

        pressBack()
        waitForTag("placePanel")
        pressBack()
        waitForText(hint)
        compose.onNodeWithTag("dismissStreetHint").performClick()
        compose.onNodeWithText(hint).assertDoesNotExist()
        assertTrue(vm.prefs.value.layers.streetPhotos)

        // Zooming out must not bring the other instruction back. Switching on again can.
        scenario!!.onActivity { vm.zoomBy(-10.0) }
        compose.waitUntil(15_000) { vm.prefs.value.camera?.third?.let { it < STREET_TILES_MIN_ZOOM } == true }
        compose.onNodeWithText(zoom).assertDoesNotExist()
        togglePhotos()
        togglePhotos()
        waitForText(zoom)
        compose.onNodeWithTag("dismissStreetHint").performClick()
        compose.onNodeWithText(zoom).assertDoesNotExist()
        assertTrue(vm.prefs.value.layers.streetPhotos)
    }

    @Test
    fun aPlacesReachableAreaAndADistanceMeasuredFromAPin() {
        org.junit.Assume.assumeFalse("the recorded answers", live)
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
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
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            vm.onMapTapped(LngLat(6.95, 50.94))
            vm.onMapTapped(LngLat(6.96, 50.94))
        }
        compose.waitUntil(5_000) { vm.ui.value.measure?.size == 3 }
        waitForText(app.getString(R.string.measureMore))
        tap("measureUndo")
        compose.waitUntil(5_000) { vm.ui.value.measure?.size == 2 }
        // about 700 m between the two points left
        compose.onNodeWithTag("measureTotal").assertTextEquals("700 m")
        tap("measureDone")
        waitForTag("placePanel")
        assertNull(vm.ui.value.measure)
    }

    @Test
    fun terrainAnd3dOpenTheViewerWhileBrowsing() {
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.layers)).performClick()
        tap("layerTerrain")
        tap("layer3d")
        waitForTag("terrainViewer")
    }

    @Test
    fun satelliteTerrainOpensWithLiveElevationAndImageryCredits() {
        org.junit.Assume.assumeTrue(live)
        app.container.settings.update { it.copy(camera = Triple(11.10, 47.482, 13.0), showTraffic = false) }
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.layers)).performClick()
        for (tag in listOf("layerSatellite", "layerTerrain", "layer3d")) {
            tap(tag)
        }
        waitForTag("terrainViewer")
        waitForTag("terrainCredit", 25_000)
        compose.onNodeWithTag("closeTerrain").performClick()
        compose.onNodeWithTag("terrainViewer").assertDoesNotExist()
    }

    @Test
    fun changingLayersWhileContoursLoadKeepsTheMapOpen() {
        org.junit.Assume.assumeFalse("holds terrain requests", live)
        app.container.settings.update { it.copy(camera = Triple(COLOGNE.lon, COLOGNE.lat, 15.0)) }
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.layers)).performClick()
        tap("layerTerrain")

        // Keep the contour tiles loading while the next switch replaces the style, then check
        // the new style has contours too, and that turning them off ends every read.
        val reads = java.util.concurrent.atomic.AtomicInteger()
        fakeHttp().onTerrainRequest = {
            reads.incrementAndGet()
            try {
                kotlinx.coroutines.awaitCancellation()
            } finally {
                reads.decrementAndGet()
            }
        }
        var previous: org.maplibre.android.maps.Style? = null
        for (tag in listOf("layerContours", "layerTransit", "layerHiking")) {
            tap(tag)
            compose.waitUntil(15_000) {
                reads.get() > 0 && onMap { map, _ ->
                    val style = map.style?.takeIf { it.isFullyLoaded && it !== previous }
                    (style?.getSource("owm-contours") != null).also { if (it) previous = style }
                }
            }
        }
        tap("layerContours")
        compose.waitUntil(15_000) { reads.get() == 0 }
        Espresso.pressBack()
        compose.onNodeWithContentDescription(app.getString(R.string.layers)).assertIsDisplayed()
    }

    @Test
    fun aMissingPlaceAddedAtAPinBecomesANoteWithSuggestedTags() {
        org.junit.Assume.assumeFalse("the recorded answers: no note may reach OpenStreetMap", live)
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
    fun theAirQualityLayerShowsTheStationsAndWhatWasMeasuredAtOne() {
        org.junit.Assume.assumeFalse("the recorded answers", live)
        // About 20 dp from the blue dot: inside its tap tolerance but clear of the dot itself.
        // Settings has already read the preferences in setUp. Update the running container.
        app.container.settings.update { it.copy(camera = Triple(6.9576, 50.9473, 10.5)) }
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
        compose.onNodeWithContentDescription(app.getString(R.string.layers)).performClick()
        tap("layerAir")
        // (the sheet is a window of its own: the key goes to it)
        Espresso.pressBack()
        waitForTag("airLegend")
        waitForText(app.getString(R.string.airLayerNote))
        // the Belgian reading is almost three hours old: faded, and the legend says what that means
        waitForText(app.getString(R.string.airOld))
        compose.waitUntil(10_000) { vm.air.value.stations?.size == 3 }
        // (on a phone the legend sits over the middle of the map, as the radar's bar does: the
        // dot is moved clear of it first)
        val legend = compose.onNodeWithTag("airLegend").fetchSemanticsNode().boundsInWindow
        tapScreen(dotOnScreen(org.maplibre.android.geometry.LatLng(50.9473, 6.9576), clearOf = legend))
        waitForTag("airStation", 5_000)
        waitForText("Köln Turiner Straße")
        waitForText("NO2 32 µg/m³")
        waitForText("(dl-de/by-2-0)")
        // not a pin dropped as well
        assertNull(vm.ui.value.place)
        compose.onNodeWithText(app.getString(R.string.close)).performClick()
        // off: no legend
        compose.onNodeWithContentDescription(app.getString(R.string.layers)).performClick()
        tap("layerAir")
        Espresso.pressBack()
        compose.waitUntil(5_000) { shown("airLegend") == 0 }
        assertNull(vm.air.value.stations)
    }

    /** Runs [block] with the phone's map on the main thread, and returns what it gives. */
    private fun <T> onMap(block: (org.maplibre.android.maps.MapLibreMap, org.maplibre.android.maps.MapView) -> T): T {
        val result = java.util.concurrent.CompletableFuture<T>()
        scenario!!.onActivity { activity ->
            fun find(v: android.view.View): org.maplibre.android.maps.MapView? =
                v as? org.maplibre.android.maps.MapView
                    ?: (v as? android.view.ViewGroup)?.let { g -> (0 until g.childCount).firstNotNullOfOrNull { find(g.getChildAt(it)) } }
            val view = find(activity.window.decorView)!!
            view.getMapAsync { map -> result.complete(block(map, view)) }
        }
        return result.get(5, java.util.concurrent.TimeUnit.SECONDS)
    }

    @Test
    fun aClosureNotInForceYetDrawsNoLineButADimmedDotThatOpensIt() {
        org.junit.Assume.assumeFalse("the recorded answers", live)
        // two closures of a street in Köln, one in force now, one only from tomorrow
        fun closure(id: String, lat: Double, active: Boolean) =
            """{"type":"Feature","geometry":{"type":"LineString","coordinates":[[6.950,$lat],[6.956,$lat]]},""" +
                """"properties":{"id":"$id","source":"bw-roadworks","kind":"closure","active":$active,"blocking":false,"measure":"roadClosed"}}"""
        fakeHttp().trafficEvents =
            """{"type":"FeatureCollection","features":[${closure("now", 50.9445, true)},${closure("tomorrow", 50.9405, false)}]}"""
        // the map opens between the two
        app.container.settings.update { it.copy(camera = Triple(6.953, 50.9425, 14.0)) }
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
        compose.waitUntil(20_000) { vm.events.value.size == 2 }

        fun near(map: org.maplibre.android.maps.MapLibreMap, lon: Double, lat: Double, vararg layers: String) =
            map.projection.toScreenLocation(org.maplibre.android.geometry.LatLng(lat, lon)).let { p ->
                map.queryRenderedFeatures(android.graphics.RectF(p.x - 4, p.y - 4, p.x + 4, p.y + 4), *layers)
            }
        // the closure in force: its line, once the map has drawn the reports
        compose.waitUntil(15_000) { onMap { map, _ -> near(map, 6.953, 50.9445, LAYER_EVENT_LINES).isNotEmpty() } }
        // the scheduled one: no line (the road is open today), its dot at its start
        onMap { map, _ ->
            assertEquals(emptyList<String>(), near(map, 6.953, 50.9405, LAYER_EVENT_LINES).map { it.getStringProperty("id") })
            assertEquals(listOf("tomorrow"), near(map, 6.950, 50.9405, LAYER_EVENT_POINTS).map { it.getStringProperty("id") })
        }
        // … dimmed: the middle of the dot in force is the closures' red, of the other one not
        val snapshot = java.util.concurrent.CompletableFuture<android.graphics.Bitmap>()
        val (now, tomorrow) = onMap { map, _ ->
            map.snapshot { snapshot.complete(it) }
            listOf(50.9445, 50.9405).map { map.projection.toScreenLocation(org.maplibre.android.geometry.LatLng(it, 6.950)) }
        }
        val bitmap = snapshot.get(5, java.util.concurrent.TimeUnit.SECONDS)
        fun red(p: android.graphics.PointF) = bitmap.getPixel(p.x.toInt(), p.y.toInt()).let {
            abs(android.graphics.Color.red(it) - 0xB9) <= 3 && abs(android.graphics.Color.green(it) - 0x1C) <= 3 &&
                abs(android.graphics.Color.blue(it) - 0x1C) <= 3
        }
        assertTrue("the dot in force is red", red(now))
        assertFalse("the scheduled dot is dimmed", red(tomorrow))
        // (but there: a paler red over the map)
        val pale = bitmap.getPixel(tomorrow.x.toInt(), tomorrow.y.toInt())
        assertTrue("#%06X".format(pale and 0xFFFFFF), android.graphics.Color.red(pale) - android.graphics.Color.green(pale) > 40)

        // and a tap on it still opens its report, which says it is scheduled
        tapScreen(dotOnScreen(org.maplibre.android.geometry.LatLng(50.9405, 6.950), LAYER_EVENT_POINTS))
        waitForTag("eventPanel", 5_000)
        assertEquals("tomorrow", vm.ui.value.event?.id)
        waitForText(app.getString(R.string.scheduled), 5_000)
    }

    @Test
    fun theTrafficPanelSaysWhereTheDataComesFrom() {
        org.junit.Assume.assumeFalse("the recorded answer", live)
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.layers)).performClick()
        compose.onNodeWithTag("trafficSources").performClick()
        waitForTag("trafficPanel")
        waitForTag("liveRouting")
        waitForText(app.getString(R.string.srcAutobahn))
        assertEquals(0, shown("sourcesError"))
        pressBack()
        waitForTag("root")
        assertEquals(0, shown("trafficPanel"))
    }

    @Test
    fun aClosedRoadIsALineWithOneDotWhereItStartsAndCanBeTappedAlongIt() {
        org.junit.Assume.assumeFalse("the fake traffic report", live)
        // a closure along a road east of the cathedral: 20 points, 650 m, as the feeds' lines are
        val line = (0 until 20).map { LngLat(6.950 + it * 0.0005, 50.9413) }
        val coordinates = line.joinToString(",") { "[${it.lon},${it.lat}]" }
        fakeHttp().trafficEvents = """{"type":"FeatureCollection","features":[{"type":"Feature",""" +
            """"geometry":{"type":"LineString","coordinates":[$coordinates]},""" +
            """"properties":{"id":"test:closure","source":"bw-roadworks","kind":"closure","blocking":true}}]}"""
        // the map opens on the line's middle, between two of its points, at a town's zoom
        val middle = LngLat(6.95475, 50.9413)
        app.container.settings.update { it.copy(camera = Triple(middle.lon, middle.lat, 14.0)) }
        launch()
        // The traffic report can arrive after launch. Keep Compose's clock advancing so
        // MapEffects can pass it to MapLibre while we wait for the line and its dot to be drawn.
        // (Both: a frame drawn before the map reached the line's middle can show the line without
        // its start, as one CI run on the phone did.)
        lateinit var dots: List<org.maplibre.geojson.Feature>
        compose.waitUntil("the closure's line and its dot are drawn", 20_000) {
            onMap { map, view ->
                val all = android.graphics.RectF(0f, 0f, view.width.toFloat(), view.height.toFloat())
                dots = map.queryRenderedFeatures(all, org.openwebmap.app.map.LAYER_EVENT_POINTS, org.openwebmap.app.map.LAYER_EVENT_POINTS_MINOR)
                dots.isNotEmpty() && map.queryRenderedFeatures(all, LAYER_EVENT_LINES).isNotEmpty()
            }
        }
        // one dot, where it starts: none at the line's other points (a circle layer draws one at each)
        assertTrue(dots.map { it.geometry()?.type() }.toString(), dots.isNotEmpty() && dots.all { it.geometry() is org.maplibre.geojson.Point })
        // (a rendered feature's coordinates are its tile's, rounded)
        val atStart = { it: org.maplibre.geojson.Feature ->
            val p = it.geometry() as org.maplibre.geojson.Point
            abs(p.longitude() - line.first().lon) < 1e-4 && abs(p.latitude() - line.first().lat) < 1e-4
        }
        assertTrue(dots.map { it.geometry()?.toJson() }.toString(), dots.all(atStart))
        // and tapped away from that dot, on the line, it opens the closure's card
        tapScreen(dotOnScreen(org.maplibre.android.geometry.LatLng(middle.lat, middle.lon), LAYER_EVENT_LINES))
        waitForTag("eventPanel")
    }

    @Test
    fun theMapsOwnPoisNameALandmarkAtATurn() {
        // a fuel station of the basemap in Köln: the map tiles come from the gateway, which the
        // recorded answers don't stand in for (CI has no gateway)
        org.junit.Assume.assumeTrue("needs the gateway's map tiles (live)", live)
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
        val aral = LngLat(6.9223048, 50.9364255)
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            vm.showPlace(org.openwebmap.app.core.model.Place(id = "aral", name = "Aral", lngLat = aral))
        }
        // a turn 14 m from it: the station is one of the landmarks there (a supermarket next door may be nearer)
        val turn = LngLat(aral.lon + 0.0002, aral.lat)
        var pois = emptyList<org.openwebmap.app.core.nav.MapPoi>()
        compose.waitUntil(30_000) {
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                pois = app.container.mapPois.poisNear(turn, org.openwebmap.app.core.nav.LANDMARK_M)
            }
            pois.any { it.name == "Aral" && it.kind == "fuel" }
        }
        assertNotNull(org.openwebmap.app.core.nav.nearestLandmark(pois, turn))
    }

    @Test
    fun ourOwnPoisNameALandmarkAtATurnToo() {
        // a clinic tagged only healthcare=hospital in Hürth: not in the basemap, in our overlays
        // (scripts/data/extra-pois.ts); live, like the test above
        org.junit.Assume.assumeTrue("needs the gateway's map tiles (live)", live)
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
        val clinic = LngLat(6.8680965, 50.8856937)
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            // a point's box: the map zooms to 16, where our POI layer starts (a place alone stops at 15)
            val box = listOf(clinic.lon, clinic.lat, clinic.lon, clinic.lat)
            vm.showPlace(org.openwebmap.app.core.model.Place(id = "clinic", name = "Fachklinik", lngLat = clinic, bbox = box))
        }
        val turn = LngLat(clinic.lon + 0.0002, clinic.lat)
        var pois = emptyList<org.openwebmap.app.core.nav.MapPoi>()
        compose.waitUntil(30_000) {
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                pois = app.container.mapPois.poisNear(turn, org.openwebmap.app.core.nav.LANDMARK_M)
            }
            pois.any { it.name == "Fachklinik für Suchterkrankungen" && it.kind == "hospital" }
        }
    }

    @Test
    fun aStationTheSearchIndexDoesNotKnowStillGetsItsDepartures() {
        org.junit.Assume.assumeFalse("the recorded answers", live)
        launch()
        // the search index has nothing of that name (the fake answers "nothing" to it): what
        // the basemap says it is makes it a station's card all the same
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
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
        org.junit.Assume.assumeFalse("the recorded Munich estimates", live)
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
    fun aDownloadThatWasBegunIsShownAndCanBeThrownAway() {
        org.junit.Assume.assumeFalse("the recorded list", live)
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
        org.junit.Assume.assumeFalse("holds the fake search", live)
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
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
        org.junit.Assume.assumeFalse("holds the fake search", live)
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
        org.junit.Assume.assumeFalse("holds the fake search", live)
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
        // no answer from the search index (offline): saved as the map's label
        fakeHttp().searchHeld = kotlinx.coroutines.CompletableDeferred()
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onPoiTapped("Rudolfplatz", LngLat(6.940605, 50.936596)) }
        waitForTag("placePanel")
        tap("saveButton")
        compose.waitUntil(5_000) { shown("starFilled") == 1 }
        assertTrue(app.container.places.places.value.saved.single().place.id.startsWith("poi:"))
        pressBack()
        // tapped again, the index answering now: the bookmark becomes its place, one entry, star filled
        fakeHttp().searchHeld = null
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.onPoiTapped("Rudolfplatz", LngLat(6.940605, 50.936596)) }
        waitForTag("placePanel")
        compose.waitUntil(10_000) { app.container.places.places.value.saved.singleOrNull()?.place?.id?.startsWith("poi:") == false }
        compose.waitForIdle()
        assertEquals(1, shown("starFilled"))
        assertEquals(vm.ui.value.place?.id, app.container.places.places.value.saved.single().place.id)
    }

    @Test
    fun aStopTappedOnTheMapAndSavedBeforeItIsKnownStaysSavedUnderItsName() {
        org.junit.Assume.assumeFalse("holds the fake search", live)
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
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
        org.junit.Assume.assumeFalse("the recorded answers", live)
        app.container.settings.update { it.copy(offline = true) }
        launch()
        compose.waitUntil(10_000) { shown("offlineBadge") == 1 }
        // what the end of a trip and a link from another app do: everything of the panels
        // goes. The map stays where it is, so nothing would bring "offline" back by itself.
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
        InstrumentationRegistry.getInstrumentation().runOnMainSync { vm.home() }
        compose.waitForIdle()
        assertEquals(1, shown("offlineBadge"))
        assertTrue(vm.ui.value.offline)
    }

    @Test
    fun theOfflineScreenListsTheServersRegionsAndOfflineModeIsSaidOnTheMap() {
        org.junit.Assume.assumeFalse("the recorded list", live)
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
        compose.onNode(hasText(original) and hasAnyAncestor(hasTestTag("installed-belgie"))).assertExists()
        waitForText("Airport run")
        saveScreen("offline-names")
        rename(area.id, "")
        waitForText(app.getString(R.string.routeArea))
        compose.onNodeWithText("Airport run").assertDoesNotExist()
    }

    @Test
    fun losingDownloadedCoverageWithoutAConnectionExplainsTheGapBriefly() {
        org.junit.Assume.assumeFalse("the recorded answers", live)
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

    /** The fold the window has right now, as the activity reads it. */
    private fun currentFold(density: Float): Fold? {
        lateinit var activity: MainActivity
        scenario!!.onActivity { activity = it }
        // from the test's thread: the answer arrives on the main one
        val info = runBlocking {
            withTimeout(10_000) { WindowInfoTracker.getOrCreate(activity).windowLayoutInfo(activity).first() }
        }
        return info.displayFeatures.filterIsInstance<FoldingFeature>().firstOrNull()?.let {
            Fold(
                it.bounds.left / density, it.bounds.top / density, it.bounds.right / density, it.bounds.bottom / density,
                vertical = it.orientation == FoldingFeature.Orientation.VERTICAL,
                halfOpened = it.state == FoldingFeature.State.HALF_OPENED,
                separating = it.isSeparating,
            )
        }
    }

    @Test
    fun thePanelSitsWhereTheWindowAndItsFoldPutIt() {
        launch()
        searchAndChoose("Rudolfplatz")
        waitForTag("placePanel")
        val root = compose.onNodeWithTag("root").fetchSemanticsNode()
        val panel = compose.onNodeWithTag("panel").fetchSemanticsNode()
        val density = root.layoutInfo.density.density
        val bounds = panel.boundsInRoot
        // what the layout rules say for this window and its fold (posture included): the
        // screen must show exactly that, on a phone, a tablet and a foldable in any posture
        val fold = currentFold(density)
        // whatever the rules say: nothing of the panel may lie on or across a separating hinge
        if (fold != null && fold.separating) {
            if (fold.vertical) assertTrue("panel ends before the hinge", bounds.right <= fold.left * density + 2f)
            else assertTrue("panel starts below the hinge", bounds.top >= fold.bottom * density - 2f)
        }
        val expected = chooseLayout(root.size.width / density, root.size.height / density, fold)
        when (expected) {
            PaneLayout.Sheet -> {
                assertEquals("sheet spans the window", root.size.width, panel.size.width)
                assertEquals("sheet ends at the window's bottom", root.size.height.toFloat(), bounds.bottom, 1f)
                assertTrue("sheet leaves map above it", bounds.top > root.size.height * 0.2f)
            }
            is PaneLayout.Side -> {
                assertEquals("panel starts at the window's edge", 0f, bounds.left, 1f)
                assertEquals("panel ends where the layout says (the hinge, on a book)", expected.widthDp * density, bounds.right, 2f)
                assertEquals("panel is as high as the window", root.size.height, panel.size.height)
            }
            is PaneLayout.Tabletop -> {
                assertEquals("panel starts below the fold", expected.panelTopDp * density, bounds.top, 2f)
                assertEquals("panel ends at the window's bottom", root.size.height.toFloat(), bounds.bottom, 1f)
            }
        }
    }

    @Test
    fun theFirstStartsCardStaysClearOfAHinge() {
        // a release build starts without a server: the card that says so lies over the map
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            app.container.settings.update { it.copy(serverUrl = "") }
        }
        launch()
        waitForTag("noServerCard")
        val root = compose.onNodeWithTag("root").fetchSemanticsNode()
        val card = compose.onNodeWithTag("noServerCard").fetchSemanticsNode().boundsInRoot
        val density = root.layoutInfo.density.density
        assertTrue("card is inside the window", card.left >= 0f && card.top >= 0f && card.right <= root.size.width && card.bottom <= root.size.height)
        val fold = currentFold(density)
        if (fold != null && fold.separating) {
            // on one side of the hinge, whichever: never across it
            val clear = if (fold.vertical) {
                card.right <= fold.left * density + 2f || card.left >= fold.right * density - 2f
            } else {
                card.bottom <= fold.top * density + 2f || card.top >= fold.bottom * density - 2f
            }
            assertTrue("card does not lie across the hinge: $card, fold $fold", clear)
        }
        // and it leads to where the server is entered
        compose.onNodeWithText(app.getString(R.string.settings)).performClick()
        waitForTag("serverSave")
    }
}
