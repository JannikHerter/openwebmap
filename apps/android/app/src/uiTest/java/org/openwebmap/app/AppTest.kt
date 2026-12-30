package org.openwebmap.app

import android.content.Intent
import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onParent
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import org.junit.After
import org.junit.Assert.assertNotNull
import org.junit.Before
import org.junit.Rule
import org.junit.rules.TestRule
import org.junit.runners.model.Statement
import org.openwebmap.app.ui.AppViewModel

/**
 * What the tests of the whole app share: it starts as a fresh install, with the server's answers
 * from recorded files (see `FakeHttp`), and the tests act on its screens. They run in two places
 * (docs/android.md#where-a-ui-test-runs): most on the JVM ([AppFlowTest]), those that need the
 * real map, a keyboard or Android itself on a device ([AppDeviceTest]).
 */
abstract class AppTest {
    // (the v2 rules: the screens' coroutines run on the main thread, as in the app)
    abstract val compose: ComposeTestRule

    /** Where the app does its calculations. */
    protected open val compute: CoroutineDispatcher = Dispatchers.Default

    /** Where [saveScreen] puts its pictures: on a device, where Gradle collects them after the tests. */
    protected open val screens: File? = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let(::File)

    protected val app: OwmApp get() = ApplicationProvider.getApplicationContext()

    protected val live = InstrumentationRegistry.getArguments().getString("owmLive") == "true"

    protected var scenario: ActivityScenario<MainActivity>? = null

    @Target(AnnotationTarget.FUNCTION)
    protected annotation class RecordedOnly(val reason: String)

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

    /**
     * Runs [block] on the main thread and waits for it. Named like the coroutines' own, which
     * would hold the main thread, and so the app: a test on the JVM runs on it.
     */
    protected fun <T> runBlocking(block: suspend CoroutineScope.() -> T): T {
        val result = CoroutineScope(Dispatchers.Main).async(block = block)
        compose.waitUntil(30_000) { result.isCompleted }
        @OptIn(ExperimentalCoroutinesApi::class)
        return result.getCompleted()
    }

    /** The system's back key or gesture, as the activity receives it. */
    protected fun pressBack() {
        scenario!!.onActivity { it.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
    }

    @Before
    fun setUp() {
        // every test starts as a fresh install
        app.getSharedPreferences("settings", 0).edit().clear().commit()
        app.getSharedPreferences("review-keys", 0).edit().clear().commit()
        app.getSharedPreferences("trip", 0).edit().clear().commit()
        app.getSharedPreferences("trip-route", 0).edit().clear().commit()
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
                compute = compute,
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

    protected fun launch(intent: Intent? = null) {
        scenario = if (intent == null) ActivityScenario.launch(MainActivity::class.java) else ActivityScenario.launch(intent)
        compose.waitUntil(15_000) { compose.onAllNodesWithTag("root").fetchSemanticsNodes().isNotEmpty() }
    }

    /*
     * How the tests act on the screen. Three causes made them fail now and then, each on one
     * test after another, so every test goes through these helpers rather than doing it by hand:
     *
     * - The keyboard: another app, which opened late and moved the screen under a tap. The device
     *   tests run with `NoKeyboard` (see `KeyboardRule`), except those marked `RealKeyboard`.
     * - The screen's size: on a phone the sheet clips what lies below its edge, so a control that
     *   CI's phone shows can be out of reach on a taller one (#115). [tap] and [enterText] bring
     *   the control into view first, wherever it is ([scrollToInSheet]).
     * - Time: Compose's clock (on the JVM the whole app's) moves only while the test waits through
     *   Compose, so a `Thread.sleep` stops the app's frames and effects (#277). [settle] lets time
     *   pass with Compose running.
     */

    /**
     * Scrolls to a node in the panel and, when the phone's sheet at its middle stop cuts it off,
     * opens the sheet all the way with its grip, as a user would. The sheet lays its content out
     * at its own height and clips it, so `performScrollTo` alone can leave the node below the
     * sheet's edge, where a click misses it (Sheet.kt).
     */
    protected fun scrollToInSheet(tag: String): SemanticsNodeInteraction = scrollToInSheet(hasTestTag(tag), tag)

    protected fun scrollToInSheet(matcher: SemanticsMatcher, name: String = matcher.description): SemanticsNodeInteraction {
        val node = compose.onNode(matcher).scrollIntoView()
        if (!node.isDisplayed()) {
            // (if the sheet is already fully open, its grip would fold it)
            val expand = compose.onNodeWithContentDescription(app.getString(R.string.expandPanel))
            if (expand.isDisplayed()) expand.performClick()
            compose.waitUntil("$name visible in the panel", 5_000) { node.scrollIntoView().isDisplayed() }
        }
        return node.assertIsDisplayed()
    }

    /**
     * `performScrollTo` where the node is in something that scrolls (it throws elsewhere). It moves
     * only the nearest one: for a chip in a row that scrolls sideways, the panel around the row
     * has to bring the row into view first.
     */
    protected fun SemanticsNodeInteraction.scrollIntoView(): SemanticsNodeInteraction {
        var around = this
        while (around.fetchSemanticsNode().parent != null) {
            around = around.onParent()
            if (SemanticsActions.ScrollBy in around.fetchSemanticsNode().config) {
                around.scrollIntoView()
                return performScrollTo()
            }
        }
        return this
    }

    /** Waits for a control, brings it into view ([scrollToInSheet]) and clicks it. */
    protected fun tap(tag: String) {
        waitForTag(tag)
        scrollToInSheet(tag).performClick()
    }

    protected fun tap(matcher: SemanticsMatcher) {
        compose.waitUntil("${matcher.description} shown", 20_000) { compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }
        scrollToInSheet(matcher).performClick()
    }

    /** Types into a text field, brought into view first; [replace] its text instead of adding to it. */
    protected fun enterText(tag: String, text: String, replace: Boolean = false) {
        waitForTag(tag)
        val field = scrollToInSheet(tag)
        if (replace) field.performTextReplacement(text) else field.performTextInput(text)
    }

    /** Lets [ms] pass with the app running (Compose's frames and effects too). */
    protected fun settle(ms: Long) {
        val until = android.os.SystemClock.uptimeMillis() + ms
        compose.waitUntil(ms + 10_000) { android.os.SystemClock.uptimeMillis() >= until }
    }

    protected fun waitForTag(tag: String, timeoutMs: Long = 20_000) =
        compose.waitUntil(timeoutMs) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }

    protected fun waitForText(text: String, timeoutMs: Long = 20_000) =
        compose.waitUntil(timeoutMs) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }

    /** Types into the search box and opens the first result named like the query. */
    protected fun searchAndChoose(query: String, result: Int = 1, fromHome: Boolean = true) {
        if (fromHome) compose.onNodeWithTag("searchBar").performClick()
        enterText("searchField", query)
        waitForText(query)
        compose.waitUntil(20_000) {
            compose.onAllNodesWithText(query, substring = true).fetchSemanticsNodes().size > result
        }
        // the matches below the text field (which holds the same text)
        compose.onAllNodesWithText(query, substring = true)[result].performClick()
    }

    /** How many nodes carry the tag, also inside buttons (which read as one node otherwise). */
    protected fun shown(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().size

    protected fun fakeHttp() = app.container.http as FakeHttp

    /** Keeps a picture of the layout, to look at after the test ([screens]). */
    protected fun saveScreen(name: String, tag: String = "root") {
        val dir = screens ?: return
        val screen = settledScreen(name) { compose.onNodeWithTag(tag).captureToImage().asAndroidBitmap() }
        dir.mkdirs()
        File(dir, "$name.png").outputStream().use { screen.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    /**
     * With the map's SurfaceView on it, captureToImage takes a screenshot of the display. Right
     * after a launch that can still be the starting window, only the window's background colour,
     * or its fade into the app, while the activity's semantics are all there and its clicks work.
     * Capture until two in a row are the same and more than one colour.
     */
    protected fun settledScreen(name: String, capture: () -> Bitmap): Bitmap {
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
    protected fun isBlank(screen: Bitmap): Boolean {
        val top = screen.height / 10
        val pixels = IntArray(screen.width * (screen.height - 2 * top))
        screen.getPixels(pixels, 0, screen.width, 0, top, screen.width, screen.height - 2 * top)
        return pixels.all { it == pixels[0] }
    }

    protected fun startGuidanceFromSearch() {
        searchAndChoose("Rudolfplatz")
        tap("directionsButton")
        waitForTag("route-0")
        // (a keyboard left over from search: AppDeviceTest.aKeyboardLeftFromSearchIsGoneOnceGuidanceStarts)
        scrollToInSheet("startButton").assertIsEnabled().performClick()
        compose.runOnIdle { assertNotNull("Start should begin guidance", app.container.navigation.state.value) }
        waitForTag("navFooter")
    }

    protected fun vm(): AppViewModel {
        lateinit var vm: AppViewModel
        scenario!!.onActivity { vm = ViewModelProvider(it)[AppViewModel::class.java] }
        return vm
    }

    /** Runs [block] with the phone's map on the main thread, and returns what it gives. */
    protected fun <T> onMap(block: (org.maplibre.android.maps.MapLibreMap, org.maplibre.android.maps.MapView) -> T): T {
        val result = java.util.concurrent.CompletableFuture<T>()
        scenario!!.onActivity { activity ->
            fun find(v: android.view.View): org.maplibre.android.maps.MapView? =
                v as? org.maplibre.android.maps.MapView
                    ?: (v as? android.view.ViewGroup)?.let { g -> (0 until g.childCount).firstNotNullOfOrNull { find(g.getChildAt(it)) } }
            val view = find(activity.window.decorView)!!
            view.getMapAsync { map -> result.complete(block(map, view)) }
        }
        compose.waitUntil(5_000) { result.isDone }
        return result.get()
    }
}
