package org.openwebmap.app.nav

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.os.Build
import android.os.Looper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.json.JSONArray
import org.json.JSONObject
import org.openwebmap.app.R
import org.openwebmap.app.ViewModelTestBase
import org.openwebmap.app.core.api.MotisPlanResponse
import org.openwebmap.app.core.api.lenientJson
import org.openwebmap.app.core.api.parseItinerary
import org.openwebmap.app.testing.fixture
import org.openwebmap.app.testing.ok
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController
import org.robolectric.shadows.ShadowAlarmManager
import org.robolectric.shadows.ShadowPowerManager
import org.robolectric.util.ReflectionHelpers
import java.time.Duration
import java.time.Instant

/** A followed trip's notifications: Köln to Düsseldorf with RB 48 (17:52 to 17:54) and ICE 118 (17:58 to 18:24). */
@RunWith(RobolectricTestRunner::class)
class TripServiceTest : ViewModelTestBase() {
    private val recorded = fixture("transit/plan-koeln-duesseldorf.json")
    private val manager get() = app.getSystemService(NotificationManager::class.java)
    private val alarms get() = shadowOf(app.getSystemService(AlarmManager::class.java))

    /** Minutes the first train is late, and whether the second one runs. */
    private var late = 0L

    /** Minutes that the other ways are late. */
    private var moved = 0L
    private var cancelled = false

    /** The first train's, 7 in the timetable. */
    private var platform: String? = null
    private var isLive = true

    /** Since when there is no live data. */
    private var since: String? = null

    /** The second train ends early, and they can walk from there. */
    private var walks = false

    /** Then the next train there leaves so many hours later. */
    private var morning: Long? = null
    private var chancesId: String? = null
    private var now = at("17:45")

    private fun at(time: String) = Instant.parse("2026-11-20T$time:00Z").toEpochMilli()

    private fun answer(): String {
        val plan = JSONObject(recorded).apply { chancesId?.let { put("chancesId", it) } }
        val legs = plan.getJSONArray("itineraries").getJSONObject(0).getJSONArray("legs")
        val rides = (0 until legs.length()).map { JSONObject(legs.getJSONObject(it).toString()) }.filter { it.has("tripId") }
        for (time in listOf("startTime", "endTime")) rides[0].put(time, Instant.parse(rides[0].getString(time)).plusSeconds(late * 60).toString())
        if (cancelled) rides[1].put("cancelled", true)
        // (the recorded trip has no live data)
        for (ride in rides) if (isLive) for (end in listOf("from", "to")) ride.put(end, JSONObject(ride.getJSONObject(end).toString()).apply { remove("departureTimestampReason"); remove("arrivalTimestampReason") })
        platform?.let { rides[0].getJSONObject("from").put("track", it).put("scheduledTrack", "7") }
        val ways = plan.getJSONArray("itineraries")
        for (i in 1 until ways.length()) for (time in listOf("startTime", "endTime")) ways.getJSONObject(i).apply { put(time, Instant.parse(getString(time)).plusSeconds(moved * 60).toString()) }
        if (walks) {
            rides[1].put("to", JSONObject(rides[1].getJSONObject("to").toString()).put("cancelled", true))
            val whole = plan.getJSONArray("itineraries").getJSONObject(0)
            plan.put("direct", JSONArray().put(JSONObject(whole.toString()).put("legs", JSONArray().put(legs.getJSONObject(0)))))
            fun later(part: JSONObject) = JSONObject(part.toString()).apply {
                for (time in listOf("startTime", "endTime")) put(time, Instant.parse(getString(time)).plusSeconds(morning!! * 3600).toString())
            }
            val next = morning?.let { later(ways.getJSONObject(1)).put("legs", ways.getJSONObject(1).getJSONArray("legs").let { all -> JSONArray((0 until all.length()).map { later(all.getJSONObject(it)) }) }) }
            plan.put("itineraries", JSONArray(listOfNotNull(next)))
        }
        return JSONObject().put("own", !walks).put("rides", JSONArray(rides.map { it.put("realTime", isLive) })).put("plan", plan).put("since", since).toString()
    }

    private fun follow(): ServiceController<TripService> {
        container.clock = { now }
        http.on("/api/transit/v6/follow") { ok(answer()) }
        val trip = parseItinerary(lenientJson.decodeFromString<MotisPlanResponse>(recorded).itineraries[0])
        container.following.start(trip, "fromPlace=1&toPlace=2", container.settings.serverUrl)
        idle()
        return Robolectric.buildService(TripService::class.java, Intent(app, TripService::class.java)).create().startCommand(0, 1).also { idle() }
    }

    /** The phone's alarm goes off then. */
    private fun wakeAt(time: String) {
        now = at(time)
        alarms.scheduledAlarms.single().onAlarmListener!!.onAlarm()
        idle()
    }

    private fun title(notification: Notification?) = notification?.extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString()
    private fun text(notification: Notification?) = notification?.extras?.getCharSequence(Notification.EXTRA_TEXT)?.toString()
    private val step get() = title(shadowOf(manager).getNotification(40))
    private val alert get() = shadowOf(manager).getNotification(41)

    @Test
    fun `shows the next step, wakes for the one after it, and says when to get off`() {
        val started = System.currentTimeMillis()
        val service = follow()
        val shown = shadowOf(service.get()).lastForegroundNotification
        assertTrue(title(shown)!!, title(shown)!!.startsWith("Take RB 48 "))
        // (it counts by the phone's clock)
        assertTrue(shown.`when` - (at("17:52") - now) in started..System.currentTimeMillis())
        assertTrue(shown.extras.getBoolean(Notification.EXTRA_CHRONOMETER_COUNT_DOWN))
        assertNull(alert)

        // two minutes to the next stop: time to get up
        wakeAt("17:52")
        assertTrue(step!!, step!!.startsWith("Get off at Köln"))
        assertEquals(step, title(alert))
        wakeAt("17:55")
        assertTrue(step!!, step!!.startsWith("Take ICE 118 "))
        assertNull(alert)
        wakeAt("18:10")
        assertTrue(step!!, step!!.startsWith("Get off at Düsseldorf Hbf"))
        assertNull(alert)
        wakeAt("18:21")
        assertNotNull(alert)
        wakeAt("18:26")
        assertEquals(app.getString(R.string.followWalk), step)
        assertNull(alert)
    }

    @Test
    fun `tomorrow's train has its day, and no percentage where delays aren't measured`() {
        now -= 86_400_000
        http.on("/api/transit/v6/chances") { ok("""{"trips":[{"chances":{"likely":"2026-11-20T18:30:00Z","sure":"2026-11-20T18:50:00Z","guessed":true}}]}""") }
        chancesId = "c1"
        follow()
        assertTrue(step!!, "Fri" in step!!)
        val text = text(shadowOf(manager).getNotification(40))!!
        assertTrue(text, "There at Fri" in text && "Probably there by" in text && "95" !in text)
    }

    @Test
    fun `says that there are no live times, and from when its own are`() {
        follow()
        fun text() = text(shadowOf(manager).getNotification(40))!!
        assertFalse(text(), "No live times now" in text())
        since = "2026-11-20T17:45:00Z"
        wakeAt("17:46")
        assertTrue(text(), "No live times now" in text())
        assertNull(alert)
    }

    @Test
    fun `sounds once for a train that is cancelled, and ends with the trip`() {
        val service = follow()
        cancelled = true
        wakeAt("17:46")
        assertEquals("ICE 118 is cancelled.", title(alert))
        assertEquals(0, alert!!.flags and Notification.FLAG_ONLY_ALERT_ONCE)
        // and what to do instead, there as well
        assertEquals(title(alert), step)
        val text = alert!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString()
        assertTrue(text, Regex("^ICE \\d+ .* · There at .*").matches(text))
        manager.cancel(41)
        wakeAt("17:47")
        assertNull("said twice", alert)

        service.get().onStartCommand(Intent(ACTION_END_TRIP), 0, 2)
        idle()
        assertNull(container.following.state.value)
        assertTrue(shadowOf(service.get()).isStoppedBySelf)
        assertTrue(alarms.scheduledAlarms.isEmpty())
    }

    @Test
    fun `a train that ends a walk away from there`() {
        follow()
        walks = true
        wakeAt("17:46")
        assertTrue(title(alert)!!, title(alert)!!.startsWith("ICE 118 does not stop in Düsseldorf Hbf"))
        val text = alert!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString()
        assertTrue(text, text.startsWith("Walk "))
        // above tomorrow's first train, below one that leaves soon
        for ((hours, order) in listOf(10L to "^Walk .* · ICE ", 0L to "^ICE .* · Walk ")) {
            morning = hours
            wakeAt("17:${if (hours > 0) 47 else 48}")
            assertTrue(text(alert)!!, Regex(order).containsMatchIn(text(alert)!!))
        }
    }

    @Test
    fun `an alert that they put away doesn't come back for a new time`() {
        follow()
        cancelled = true
        wakeAt("17:46")
        val first = text(alert)
        // (the text changes with the next train's times: while it is there, it goes along)
        moved = 1
        wakeAt("17:47")
        assertNotEquals(first, text(alert))
        manager.cancel(41)
        moved = 2
        wakeAt("17:48")
        assertNull(alert)
        // but something new does
        late = 20
        cancelled = false
        wakeAt("17:49")
        assertNotNull(alert)
    }

    @Test
    fun `what was said while notifications were off is said when they are allowed`() {
        shadowOf(manager).setNotificationsEnabled(false)
        cancelled = true
        val service = follow()
        // (the phone still looks again by itself, some minutes late, and doesn't stay awake for that)
        assertTrue(alarms.scheduledAlarms.single().isAllowWhileIdle)
        assertFalse(ShadowPowerManager.getLatestWakeLock()?.isHeld == true)
        // (Android shows none of them; the stand-in keeps them all)
        manager.cancelAll()
        shadowOf(manager).setNotificationsEnabled(true)
        app.sendBroadcast(Intent(ACTION_ALLOWED).setPackage(app.packageName))
        idle()
        assertEquals("ICE 118 is cancelled.", step)
        assertEquals("ICE 118 is cancelled.", title(alert))
        assertEquals(0, alert!!.flags and Notification.FLAG_ONLY_ALERT_ONCE)
        assertNotNull(alarms.scheduledAlarms.single().onAlarmListener)
        // once
        manager.cancel(41)
        service.startCommand(0, 2)
        idle()
        assertNull(alert)
    }

    @Test
    fun `another platform sounds once, and stays while the live data is gone`() {
        platform = "99"
        follow()
        fun shown() = listOf(step, title(alert)).map { it?.replace('\u00A0', ' ')?.substringAfter("Platform ") }
        assertEquals(listOf("99 (changed)", "99 (changed)"), shown())
        // (put away: a second one would be there again)
        manager.cancel(41)
        platform = "7"
        isLive = false
        for (time in listOf("17:46", "17:47")) {
            wakeAt(time)
            assertEquals(listOf("99 (changed)", null), shown())
        }
        platform = "99"
        isLive = true
        wakeAt("17:48")
        assertEquals(listOf("99 (changed)", null), shown())
        // back for sure
        platform = "7"
        wakeAt("17:49")
        assertEquals(listOf("7", "7"), shown())
    }

    @Test
    fun `get off is said in the train, when that is late by a minute more each minute`() {
        follow()
        // (from three minutes on it would miss the next one)
        for (min in 1..2) {
            late = min.toLong()
            wakeAt("17:${51 + min}")
            assertNull(alert)
        }
        wakeAt("17:54")
        assertTrue(title(alert)!!, title(alert)!!.startsWith("Get off at Köln"))
    }

    @Test
    fun `get off is said again when the train was held`() {
        follow()
        wakeAt("17:52")
        assertTrue(title(alert)!!, title(alert)!!.startsWith("Get off at Köln"))
        // it comes only in 11 minutes, and the next one won't wait
        late = 12
        wakeAt("17:53")
        assertTrue(title(alert)!!, title(alert)!!.startsWith("You will probably miss ICE 118"))
        wakeAt("18:04")
        assertTrue(title(alert)!!, title(alert)!!.startsWith("Get off at Köln"))
    }

    @Test
    fun `the next step is back when its notifications are switched on again`() {
        follow()
        fun turn(importance: Int) {
            manager.getNotificationChannel(CHANNEL_FOLLOWED).importance = importance
        }
        turn(NotificationManager.IMPORTANCE_NONE)
        app.sendBroadcast(Intent(ACTION_ALLOWED).setPackage(app.packageName))
        idle()
        manager.cancel(40)
        turn(NotificationManager.IMPORTANCE_DEFAULT)
        app.sendBroadcast(Intent(ACTION_ALLOWED).setPackage(app.packageName))
        idle()
        assertNotNull(step)
    }

    @Test
    fun `a train that is lost once more sounds once more`() {
        follow()
        cancelled = true
        wakeAt("17:46")
        assertNotNull(alert)
        cancelled = false
        wakeAt("17:47")
        assertNull(alert)
        cancelled = true
        wakeAt("17:48")
        assertEquals("ICE 118 is cancelled.", title(alert))
        assertEquals(0, alert!!.flags and Notification.FLAG_ONLY_ALERT_ONCE)
    }

    @Test
    fun `the evening before, the phone sleeps and nothing sounds`() {
        now = at("05:00")
        cancelled = true
        follow()
        val seldom = alarms.scheduledAlarms.single()
        assertNull(seldom.onAlarmListener)
        assertTrue(seldom.isAllowWhileIdle)
        assertNull(alert)
        assertEquals("ICE 118 is cancelled.", step)
        now = at("16:30")
        seldom.operation!!.send()
        idle()
        assertNotNull(alert)
        assertNotNull(alarms.scheduledAlarms.single().onAlarmListener)
    }

    @Test
    fun `counts down only the last hour, and not below zero`() {
        now = at("16:50")
        follow()
        fun counts() = shadowOf(manager).getNotification(40).extras.getBoolean(Notification.EXTRA_SHOW_CHRONOMETER)
        assertFalse(counts())
        wakeAt("16:52")
        assertTrue(counts())
        wakeAt("18:25")
        assertEquals(app.getString(R.string.followWalk), step)
        assertTrue(counts())
        wakeAt("18:27")
        assertFalse(counts())
    }

    @Test
    fun `is over half an hour after the arrival, also when nothing answers`() {
        val service = follow()
        http.on("/api/transit/v6/follow") { throw IllegalStateException("nobody foresaw this") }
        wakeAt("18:00")
        assertTrue(container.following.state.value!!.failed)
        wakeAt("18:57")
        assertNull(container.following.state.value)
        assertTrue(shadowOf(service.get()).isStoppedBySelf)
        assertTrue(alarms.scheduledAlarms.isEmpty())
    }

    @Test
    fun `without an alarm on the minute the phone stays awake for the next step`() {
        val android = Build.VERSION.SDK_INT
        try {
            // (Android 12 and 13 ask for a permission, which can be taken away)
            ReflectionHelpers.setStaticField(Build.VERSION::class.java, "SDK_INT", 33)
            ShadowAlarmManager.setCanScheduleExactAlarms(false)
            val service = follow()
            assertTrue(alarms.scheduledAlarms.isEmpty())
            assertTrue(ShadowPowerManager.getLatestWakeLock().isHeld)
            now = at("17:52")
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMinutes(8))
            assertTrue(step!!, step!!.startsWith("Get off at Köln"))
            service.get().onStartCommand(Intent(ACTION_END_TRIP), 0, 2)
            idle()
            service.destroy()
            assertFalse(ShadowPowerManager.getLatestWakeLock().isHeld)
        } finally {
            ShadowAlarmManager.setCanScheduleExactAlarms(true)
            ReflectionHelpers.setStaticField(Build.VERSION::class.java, "SDK_INT", android)
        }
    }

    @Test
    fun `a delay that breaks a change is said`() {
        follow()
        late = 6
        wakeAt("17:46")
        assertTrue(title(alert)!!, title(alert)!!.startsWith("You will probably miss ICE 118 in "))
    }
}
