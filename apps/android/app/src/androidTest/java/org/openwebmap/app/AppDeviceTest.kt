package org.openwebmap.app

import android.app.Instrumentation
import android.content.Intent
import android.net.Uri
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.unit.dp
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.ViewModelProvider
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlin.math.abs
import kotlinx.serialization.json.double
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.map.LAYER_EVENT_LINES
import org.openwebmap.app.map.LAYER_EVENT_POINTS
import org.openwebmap.app.ui.AppViewModel
import org.openwebmap.app.ui.Panel

/**
 * The app's tests that need a device or an emulator: what the map draws and taps on it, a real
 * keyboard, and Android's own part (turning the device, touches through the system). Everything
 * else belongs in [AppFlowTest], which runs on the JVM in a fraction of the time
 * (docs/android.md#where-a-ui-test-runs).
 *
 * Against a running stack instead of the recorded answers (maps, live traffic and all):
 *   adb reverse tcp:8080 tcp:8080
 *   ./gradlew connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.owmLive=true
 */
@RunWith(AndroidJUnit4::class)
class AppDeviceTest : AppTest() {
    @get:Rule(order = 2)
    override val compose = createEmptyComposeRule()

    @get:Rule(order = 1)
    val keyboard = KeyboardRule()

    @Before
    fun closeSystemUiDialog() {
        // An emulator (CI's) may show "System UI isn't responding", mostly when freshly booted. That
        // dialog keeps the window focus, and Android refuses a tap injected into it: closed with its
        // own button, as a user would, which also restarts System UI. Not with `am broadcast` and
        // CLOSE_SYSTEM_DIALOGS: Android 11's dialog doesn't listen to it, and the command waits for
        // every receiver, so a System UI that hangs held up each test for three minutes.
        InstrumentationRegistry.getInstrumentation().uiAutomation.rootInActiveWindow
            ?.findAccessibilityNodeInfosByViewId("android:id/aerr_close")
            ?.firstOrNull()?.performAction(AccessibilityNodeInfo.ACTION_CLICK)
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

    /** The whole way over the real map, with Android turning and recreating the activity on it. */
    @Test
    fun aTripSurvivesTurningAndRecreatingTheActivityAndArrives() {
        app.container.settings.update { it.copy(simulate = true) }
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        saveScreen("map-directions")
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

        scrollToInSheet("startButton").performClick()
        waitForTag("navInstruction")
        // 2 km at forty times the route's speed: about ten seconds
        waitForTag("navArrived", timeoutMs = 90_000)
        compose.onNodeWithTag("navStop").performClick()
        waitForTag("route-0")
        assertNull(app.container.navigation.state.value)
    }

    @Test
    @RecordedOnly("the shared ride")
    fun aRentalIsOnTheMapInsteadOfTheOwnBikesRoute() {
        fun drawn(layer: String) = onMap { map, view ->
            val all = android.graphics.RectF(0f, 0f, view.width.toFloat(), view.height.toFloat())
            map.queryRenderedFeatures(all, layer).isNotEmpty()
        }
        launch()
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        tap("mode-BIKE")
        waitForTag("directRentals")
        compose.waitUntil("the bike route is drawn", 20_000) { drawn("owm-route") }
        tap("directRentals")
        waitForText("DemoRad")
        compose.waitUntil("the ride is drawn, the bike route isn't", 20_000) { drawn("owm-transit") && !drawn("owm-route") }
        saveScreen("direct-rentals-map")
    }

    @Test
    @RecordedOnly("the photos around the tap")
    fun tappingAnIsolatedPanoramaOpensThatPhotoEvenBesideAnotherDot() {
        // away from the blue dot, which takes the taps on it
        val spot = org.maplibre.android.geometry.LatLng(50.9413, 6.9603)
        app.container.settings.update {
            it.copy(camera = Triple(spot.longitude, spot.latitude, 16.5), layers = it.layers.copy(streetPhotos = true))
        }
        launch()
        // Both pictures are within a finger's hit area. Only the panorama has image bytes.
        tapScreen(dotOnScreen(spot, "owm-street-pictures"))
        waitForTag("streetPhoto")
        compose.onNodeWithTag("streetCredit").assertTextContains("Test photographer", substring = true)
        compose.onNodeWithTag("streetPrev").assertIsNotEnabled()
        compose.onNodeWithTag("streetNext").assertIsNotEnabled()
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

    /** The viewer is a WebView: on the JVM it opens, whatever is wrong with it. */
    @Test
    fun terrainAnd3dOpenTheViewerWhileBrowsing() {
        launch()
        compose.onNodeWithContentDescription(app.getString(R.string.layers)).performClick()
        tap("layerTerrain")
        waitForTag("layer3d")
        val threeD = scrollToInSheet("layer3d")
        try {
            // Without terrain tiles, or in a WebView too old for MapLibre GL JS (CI's phone), the
            // viewer closes itself again seconds later, while the main thread is too busy for
            // the test to look. It can only leave with a frame, so look after each one.
            compose.mainClock.autoAdvance = false
            threeD.performClick()
            compose.waitUntil("terrainViewer opened", 20_000) {
                compose.mainClock.advanceTimeByFrame()
                shown("terrainViewer") == 1
            }
        } finally {
            compose.mainClock.autoAdvance = true
        }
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
    fun theAirQualityLayerShowsTheStationsAndWhatWasMeasuredAtOne() {
        org.junit.Assume.assumeFalse("the recorded answers", live)
        // About 20 dp from the blue dot: inside its tap tolerance but clear of the dot itself.
        // Settings has already read the preferences in setUp. Update the running container.
        app.container.settings.update { it.copy(camera = Triple(6.9576, 50.9473, 10.5)) }
        // The legend explains faded dots in view. Make the 17:00 Köln readings over two hours old.
        app.container.clock = { java.time.Instant.parse("2026-11-20T19:15:00Z").toEpochMilli() }
        launch()
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
        compose.onNodeWithContentDescription(app.getString(R.string.layers)).performClick()
        tap("layerAir")
        // (the sheet is a window of its own: the key goes to it)
        Espresso.pressBack()
        waitForTag("airLegend")
        waitForText(app.getString(R.string.airHourlyNote))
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
    fun aTurnPreviewedFromStepsIsMarkedOnTheMap() {
        org.junit.Assume.assumeFalse("the recorded route", live)
        val link = "https://openwebmap.org/?dir=6.9583,50.9413;6.940605,50.936596&mode=auto"
        launch(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(app, MainActivity::class.java))
        tap("stepsButton")
        waitForTag("steps")
        tap(hasText("Komödienstraße", substring = true))
        waitForTag("stepPreview")
        val route = vm().ui.value.route!!
        val at = route.shape[route.maneuvers[1].beginShapeIndex]
        val dot = dotOnScreen(org.maplibre.android.geometry.LatLng(at.lat, at.lon), "owm-sketch-dots")
        val panel = compose.onNodeWithTag("stepPreview").fetchSemanticsNode().boundsInWindow
        assertFalse("the panel covers the marker: $dot in $panel", panel.contains(Offset(dot.x, dot.y)))
        saveScreen("turn-preview")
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
}
