package org.openwebmap.app

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.graphics.Bitmap
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.PowerManager
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.MotisPlanResponse
import org.openwebmap.app.core.api.lenientJson
import org.openwebmap.app.core.api.parseItinerary
import org.openwebmap.app.nav.TripService
import java.io.File
import java.time.Instant

/**
 * A followed trip while the phone sleeps (docs/android.md, "Following a trip"). Only Android itself
 * can show that: it holds an app's alarms back once the phone has lain still for a while. What the
 * notifications say is TripServiceTest's, on the JVM.
 */
@RunWith(AndroidJUnit4::class)
class TripServiceDeviceTest : AppTest() {
    @get:Rule(order = 1)
    override val compose = createEmptyComposeRule()

    private val automation get() = InstrumentationRegistry.getInstrumentation().uiAutomation
    private val power get() = app.getSystemService(PowerManager::class.java)

    private fun shell(command: String): String =
        ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand(command)).bufferedReader().use { it.readText() }

    /** The titles of the app's notifications now, by their ids. */
    private fun shownNotifications(): Map<Int, String> =
        app.getSystemService(NotificationManager::class.java).activeNotifications
            .associate { it.id to it.notification.extras.getCharSequence(Notification.EXTRA_TITLE).toString() }

    private fun waitFor(what: String, condition: () -> Boolean) =
        compose.waitUntil("$what; notifications ${shownNotifications()}, ${shell("dumpsys deviceidle get deep").trim()}", 60_000, condition)

    @After
    fun wakeUp() {
        shell("dumpsys deviceidle unforce")
        shell("dumpsys battery reset")
        shell("input keyevent KEYCODE_WAKEUP")
        shell("wm dismiss-keyguard")
        InstrumentationRegistry.getInstrumentation().runOnMainSync { app.container.following.stop() }
    }

    @Test
    @RecordedOnly("the trip is of a recorded evening")
    fun aSleepingPhoneSaysWhenToGetOff() {
        if (Build.VERSION.SDK_INT >= 33) automation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
        // RB 48 leaves at 17:52, in twenty seconds, and two minutes later they get off
        val ahead = Instant.parse("2026-11-20T17:51:40Z").toEpochMilli() - System.currentTimeMillis()
        app.container.clock = { System.currentTimeMillis() + ahead }
        val recorded = InstrumentationRegistry.getInstrumentation().context.assets.open("fixtures/transit/plan-koeln-duesseldorf.json")
            .bufferedReader().use { it.readText() }
        val trip = parseItinerary(lenientJson.decodeFromString<MotisPlanResponse>(recorded).itineraries[0])
        launch()
        scenario!!.onActivity {
            app.container.following.start(trip, "fromPlace=1&toPlace=2", app.container.settings.serverUrl)
            TripService.start(it)
        }
        waitFor("the train to take") { shownNotifications()[40].orEmpty().startsWith("Take RB 48 ") }

        shell("dumpsys battery unplug")
        shell("input keyevent KEYCODE_SLEEP")
        val slept = shell("dumpsys deviceidle force-idle deep")
        waitFor("the phone asleep ($slept)") { power.isDeviceIdleMode }
        waitFor("where to get off") { shownNotifications()[40].orEmpty().startsWith("Get off at ") }
        waitFor("said with a sound") { shownNotifications()[41].orEmpty().startsWith("Get off at ") }
        assertTrue("it slept all the time", power.isDeviceIdleMode)

        // what they see on the way out of the train
        shell("input keyevent KEYCODE_WAKEUP")
        waitFor("the lock screen") { power.isInteractive }
        settle(1_000)
        screens?.let { dir ->
            dir.mkdirs()
            File(dir, "trip-lock-screen.png").outputStream().use { automation.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }
}
