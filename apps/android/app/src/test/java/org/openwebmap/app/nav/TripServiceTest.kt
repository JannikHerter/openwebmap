package org.openwebmap.app.nav

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import org.junit.Assert.assertEquals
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
import java.time.Instant

/** A followed trip's notifications: Köln to Düsseldorf with RB 48 (17:52 to 17:54) and ICE 118 (17:58 to 18:24). */
@RunWith(RobolectricTestRunner::class)
class TripServiceTest : ViewModelTestBase() {
    private val recorded = fixture("transit/plan-koeln-duesseldorf.json")
    private val manager get() = app.getSystemService(NotificationManager::class.java)
    private val alarms get() = shadowOf(app.getSystemService(AlarmManager::class.java))

    /** Minutes the first train is late, and whether the second one runs. */
    private var late = 0L
    private var cancelled = false

    /** The second train ends early, and they can walk from there. */
    private var walks = false
    private var now = at("17:45")

    private fun at(time: String) = Instant.parse("2026-11-20T$time:00Z").toEpochMilli()

    private fun answer(): String {
        val plan = JSONObject(recorded)
        val legs = plan.getJSONArray("itineraries").getJSONObject(0).getJSONArray("legs")
        val rides = (0 until legs.length()).map { JSONObject(legs.getJSONObject(it).toString()) }.filter { it.has("tripId") }
        for (time in listOf("startTime", "endTime")) rides[0].put(time, Instant.parse(rides[0].getString(time)).plusSeconds(late * 60).toString())
        if (cancelled) rides[1].put("cancelled", true)
        if (walks) {
            rides[1].put("to", JSONObject(rides[1].getJSONObject("to").toString()).put("cancelled", true))
            val whole = plan.getJSONArray("itineraries").getJSONObject(0)
            plan.put("direct", JSONArray().put(JSONObject(whole.toString()).put("legs", JSONArray().put(legs.getJSONObject(0)))))
            plan.put("itineraries", JSONArray())
        }
        return JSONObject().put("own", !walks).put("rides", JSONArray(rides.map { it.put("realTime", true) })).put("plan", plan).toString()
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
        assertTrue(text, text.startsWith("${app.getString(R.string.followWalk)} · There at "))
    }

    @Test
    fun `a delay that breaks a change is said`() {
        follow()
        late = 6
        wakeAt("17:46")
        assertTrue(title(alert)!!, title(alert)!!.startsWith("You will probably miss ICE 118 in "))
    }
}
