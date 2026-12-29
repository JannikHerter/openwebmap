package org.openwebmap.app.parking

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.openwebmap.app.R
import org.openwebmap.app.ViewModelTestBase
import org.openwebmap.app.car.FakeLocation
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.nav.PARKED_ID
import org.openwebmap.app.core.nav.ParkedCar
import org.openwebmap.app.ui.Panel
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowAlarmManager

/** The parked car set by hand, and the reminder of its parking time's end. */
class ParkingReminderTest : ViewModelTestBase() {
    private val spot = LngLat(6.96, 50.94)
    private var now = 1_800_000_000_000L
    private val alarms get() = shadowOf(app.getSystemService(AlarmManager::class.java)).scheduledAlarms
    private val notifications get() = shadowOf(app.getSystemService(NotificationManager::class.java))
    private val shown: Notification? get() = notifications.allNotifications.singleOrNull()
    private val parked: ParkedCar? get() = container.settings.prefs.value.parked
    private fun min(n: Int) = n * 60_000L

    @Before
    fun clock() {
        ShadowAlarmManager.setCanScheduleExactAlarms(true)
        container.clock = { now }
    }

    /** What Android does when an alarm is due: it wakes the receiver, with or without the app. */
    private fun ring() {
        val alarm = alarms.first()
        ParkingReminder(app).sync(parked, alarm.triggerAtMs, fromAlarm = true)
    }

    private fun parkUntil(minutes: Int, spare: Int = 10) {
        vm.parkHere(spot)
        vm.editParked { it.copy(untilMs = now + min(minutes), spareMin = spare, note = "Level 3") }
        idle()
    }

    @Test
    fun `parked by hand - on the phone only, its card asks the server nothing`() {
        vm.parkHere(spot)
        idle()
        assertEquals(ParkedCar(spot.lon, spot.lat, now), parked)
        assertEquals(Panel.PLACE, vm.ui.value.panel)
        assertEquals(PARKED_ID, vm.ui.value.place?.id)
        // (the list of offline regions is asked for whatever the app shows)
        assertEquals(emptyList<String>(), http.requests.map { it.path }.filter { it != "/tiles/offline/regions.json" })
        // no end: nothing to remind of
        assertEquals(0, alarms.size)
    }

    @Test
    fun `a tap moves the car only while Move is on, and the note stays`() {
        vm.parkHere(spot)
        vm.editParked { it.copy(note = "Row F") }
        vm.setMovingParked(true)
        vm.onMapLongPress(LngLat(6.97, 50.95))
        assertEquals(LngLat(6.97, 50.95), parked?.lngLat)
        assertEquals("Row F", parked?.note)
        assertEquals(LngLat(6.97, 50.95), vm.ui.value.place?.lngLat)
        vm.setMovingParked(false)
        vm.onMapLongPress(spot)
        assertEquals(LngLat(6.97, 50.95), parked?.lngLat)
        // parked again somewhere: another spot, another ticket
        vm.parkHere(spot)
        assertNull(parked?.note)
    }

    @Test
    fun `the alarm leaves time for the walk back from where the phone is`() {
        val location = container.location as FakeLocation
        location.emit(Fix(spot, accuracyM = 5.0))
        parkUntil(60)
        // at the car: a minute
        assertEquals(now + min(60 - 10 - 1), alarms.single().triggerAtMs)
        // 700 m away, with the app open
        vm.onStarted()
        location.emit(Fix(LngLat(6.95, 50.94), accuracyM = 5.0))
        idle()
        assertEquals(15, parked?.walkMin)
        assertEquals(now + min(60 - 10 - 15), alarms.single().triggerAtMs)
        // not followed once it is closed
        vm.onStopped()
        location.emit(Fix(spot, accuracyM = 5.0))
        idle()
        assertEquals(15, parked?.walkMin)
    }

    @Test
    fun `the notification says when, how far and where, and comes once`() {
        (container.location as FakeLocation).emit(Fix(LngLat(6.95, 50.94), accuracyM = 5.0))
        parkUntil(60)
        assertNull(shown)
        ring()
        val n = shown!!
        assertEquals("About 15 min on foot · Level 3", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        assertTrue(n.extras.getBoolean(Notification.EXTRA_CHRONOMETER_COUNT_DOWN))
        assertEquals(now + min(60), n.`when`)
        assertEquals(listOf(R.string.parkedWalkBack, R.string.parkedDroveOff).map(app::getString), n.actions.map { it.title.toString() })
        assertEquals(0, alarms.size)
        // swiped away, then the phone restarts or the app starts: not again
        app.getSystemService(NotificationManager::class.java).cancelAll()
        ParkingReminder(app).sync(parked, now + min(50))
        assertNull(shown)
        // a new ticket: a new reminder
        vm.editParked { it.copy(untilMs = now + min(180)) }
        idle()
        assertEquals(1, alarms.size)
    }

    @Test
    fun `a longer ticket takes the shown reminder away`() {
        parkUntil(60)
        ring()
        assertNotNull(shown)
        vm.editParked { it.copy(untilMs = now + min(180)) }
        idle()
        assertNull(shown)
    }

    @Test
    fun `forgotten, or driven off as said on the notification - no alarm, no notification`() {
        parkUntil(60)
        vm.forgetParking()
        idle()
        assertEquals(0, alarms.size)
        assertNull(parked)

        parkUntil(60)
        ring()
        shadowOf(shown!!.actions[1].actionIntent).savedIntent.let { ParkingReceiver().onReceive(app, it) }
        idle()
        assertNull(parked)
        assertNull(shown)
        assertEquals(0, alarms.size)
    }

    @Test
    fun `after a restart of the phone the alarm is set again, or a missed one shown`() {
        parkUntil(60)
        shadowOf(app.getSystemService(AlarmManager::class.java)).scheduledAlarms.clear()
        ParkingReminder(app).sync(parked, now + min(5))
        assertEquals(now + parked!!.remindAtMs!! - now, alarms.single().triggerAtMs)
        // off until after the end
        ParkingReminder(app).sync(parked, now + min(90))
        assertTrue(shown!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString().startsWith("Parking ended at"))
        // long over
        app.getSystemService(NotificationManager::class.java).cancelAll()
        vm.editParked { it.copy(untilMs = now + min(61)) }
        idle()
        ParkingReminder(app).sync(parked, now + min(24 * 60))
        assertNull(shown)
    }

    @Test
    fun `without exact alarms it may come early rather than late`() {
        ShadowAlarmManager.setCanScheduleExactAlarms(false)
        parkUntil(60)
        val at = parked!!.remindAtMs!!
        assertEquals(listOf(at - min(10), at - min(10)), alarms.map { it.triggerAtMs })
        ring()
        assertNotNull(shown)
        // the other of the two finds it done
        assertEquals(0, alarms.size)
    }

    @Test
    fun `a parking time that is about over reminds at once`() {
        parkUntil(5)
        assertNotNull(shown)
    }

    @Test
    fun `notifications allowed only later - it still comes`() {
        shadowOf(app.getSystemService(NotificationManager::class.java)).setNotificationsEnabled(false)
        parkUntil(5)
        assertNull(shown)
        shadowOf(app.getSystemService(NotificationManager::class.java)).setNotificationsEnabled(true)
        ParkingReminder(app).sync(parked, now)
        assertNotNull(shown)
    }

    @Test
    fun `a delayed alarm while stopped shows the expired ticket once across resume`() {
        vm.onStarted()
        parkUntil(60)
        val end = now + min(60)
        val scheduled = alarms.single().triggerAtMs
        assertEquals(parked!!.remindAtMs, scheduled)
        vm.onStopped()
        now = end + min(2)
        assertTrue(now > scheduled)
        ParkingReminder(app).sync(parked, now, fromAlarm = true)
        assertTrue(shown!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString().startsWith("Parking ended at"))
        assertTrue(alarms.isEmpty())
        app.getSystemService(NotificationManager::class.java).cancelAll()
        vm.onStarted()
        idle()
        ParkingReminder(app).sync(parked, now)
        assertNull(shown)
        assertTrue(alarms.isEmpty())
    }
}
