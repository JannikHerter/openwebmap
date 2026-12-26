package org.openwebmap.app

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.PowerManager
import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.openwebmap.app.core.api.MotisPlanResponse
import org.openwebmap.app.core.api.lenientJson
import org.openwebmap.app.core.api.parseItinerary
import org.openwebmap.app.nav.TripService
import java.io.File
import java.time.Instant
import java.util.concurrent.atomic.AtomicBoolean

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

    /** What Android says about the service and its notifications. */
    private fun system(): String {
        val service = shell("dumpsys activity services ${app.packageName}")
        val permission = shell("dumpsys package ${app.packageName}").lines().filter { "POST_NOTIFICATIONS" in it }
        val notifications = shell("dumpsys notification").lines().filter { app.packageName in it }
        // (which of them the phone shows at all)
        val manager = app.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("probe", "Probe", NotificationManager.IMPORTANCE_DEFAULT))
        fun plain(channel: String) = Notification.Builder(app, channel).setSmallIcon(R.drawable.ic_train).setContentTitle(channel)
        val probes = listOf(
            plain("probe"),
            plain("followed"),
            plain("probe").setOngoing(true),
            plain("probe").setCategory(Notification.CATEGORY_NAVIGATION),
            plain("probe").setShowWhen(true).setWhen(System.currentTimeMillis() + 60_000).setUsesChronometer(true).setChronometerCountDown(true),
        )
        val posted = probes.mapIndexed { i, n -> runCatching { manager.notify(60 + i, n.build()) }.exceptionOrNull()?.toString() }
        settle(5_000)
        val seen = "probes: $posted, seen: ${shownNotifications()}, channels: ${manager.notificationChannels}"
        screens?.let { dir ->
            dir.mkdirs()
            for (what in listOf("notification --noredact", "activity services", "deviceidle", "alarm"))
                File(dir, "dumpsys-${what.substringBefore(' ')}.txt").writeText(shell("dumpsys $what"))
        }
        return (listOf(seen) + service.lines() + permission + notifications).take(80).joinToString("\n")
    }

    private fun waitFor(what: String, condition: () -> Boolean) = try {
        compose.waitUntil(60_000, condition)
    } catch (e: ComposeTimeoutException) {
        throw IllegalStateException("not seen: $what. Notifications: ${shownNotifications()}, deep sleep: ${shell("dumpsys deviceidle get deep").trim()}\n${system()}", e)
    }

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
        val recorded = InstrumentationRegistry.getInstrumentation().context.assets.open("fixtures/transit/plan-koeln-duesseldorf.json")
            .bufferedReader().use { it.readText() }
        val trip = parseItinerary(lenientJson.decodeFromString<MotisPlanResponse>(recorded).itineraries[0])
        launch()
        // RB 48 leaves at 17:52, in half a minute, and two minutes later they get off
        val ahead = Instant.parse("2026-11-20T17:51:30Z").toEpochMilli() - System.currentTimeMillis()
        app.container.clock = { System.currentTimeMillis() + ahead }
        scenario!!.onActivity {
            app.container.following.start(trip, "fromPlace=1&toPlace=2", app.container.settings.serverUrl)
            TripService.start(it)
        }
        waitFor("the train to take") { shownNotifications()[40].orEmpty().startsWith("Take RB 48 ") }

        shell("dumpsys battery unplug")
        // (the emulator has no lock screen until it is asked for one, and then only after a while)
        shell("locksettings set-disabled false")
        shell("settings put secure lock_screen_lock_after_timeout 0")
        shell("input keyevent KEYCODE_SLEEP")
        val slept = shell("dumpsys deviceidle force-idle deep")
        waitFor("the phone asleep ($slept)") { power.isDeviceIdleMode }
        // (an alarm like any other app's, to be sure that this phone holds them back)
        val rang = AtomicBoolean()
        val alarm = AlarmManager.OnAlarmListener { rang.set(true) }
        val alarms = app.getSystemService(AlarmManager::class.java)
        alarms.setExact(AlarmManager.RTC_WAKEUP, System.currentTimeMillis() + 5_000, "test", alarm, Handler(Looper.getMainLooper()))
        waitFor("where to get off") { shownNotifications()[40].orEmpty().startsWith("Get off at ") }
        waitFor("said with a sound") { shownNotifications()[41].orEmpty().startsWith("Get off at ") }
        assertTrue("it slept all the time", power.isDeviceIdleMode)
        // (Android 11's emulator has no motion sensor, and without one its sleep holds no alarm back)
        assumeFalse("alarms ring on this phone while it sleeps: it shows nothing", rang.get())
        alarms.cancel(alarm)
        val locks = shell("dumpsys power").lines().filter { "openwebmap:trip" in it }
        assertTrue("it may keep the phone awake: $locks", locks.isNotEmpty() && locks.none { "DISABLED" in it })

        // what they see on the way out of the train
        shell("input keyevent KEYCODE_WAKEUP")
        waitFor("the screen on") { power.isInteractive }
        settle(1_000)
        screens?.let { dir ->
            dir.mkdirs()
            File(dir, "trip-lock-screen.png").outputStream().use { automation.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }
}
