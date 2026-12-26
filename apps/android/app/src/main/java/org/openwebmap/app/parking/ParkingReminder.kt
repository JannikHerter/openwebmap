package org.openwebmap.app.parking

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.edit
import org.openwebmap.app.MainActivity
import org.openwebmap.app.OwmApp
import org.openwebmap.app.R
import org.openwebmap.app.core.nav.ParkedCar
import org.openwebmap.app.data.Settings
import org.openwebmap.app.ui.clockSpan
import java.time.ZoneId

/** Opens the parked car's card (from the reminder). */
const val ACTION_OPEN_PARKING = "org.openwebmap.app.OPEN_PARKING"

/** Opens the way back to the car on foot. */
const val ACTION_WALK_TO_CAR = "org.openwebmap.app.WALK_TO_CAR"

private const val ACTION_REMIND = "org.openwebmap.app.PARKING_REMIND"
private const val ACTION_LEFT = "org.openwebmap.app.PARKING_LEFT"

private const val CHANNEL = "parking"
private const val NOTIFICATION_ID = 40

private const val REQUEST_ALARM = 40
private const val REQUEST_WINDOW = 41
private const val REQUEST_OPEN = 42
private const val REQUEST_WALK = 43
private const val REQUEST_LEFT = 44

/** How much too early the reminder may come where Android doesn't allow exact alarms. */
private const val WINDOW_MS = 10 * 60_000L

/** A phone that was off at the end still says so this long after it. */
private const val LATE_MS = 2 * 3_600_000L

/**
 * The reminder of a parking time's end: an alarm of Android's, so it comes with the app closed
 * and the phone asleep, and nothing runs until then. Everything it needs is on this phone.
 */
class ParkingReminder(private val context: Context) {
    private val alarms = context.getSystemService(AlarmManager::class.java)
    private val notifications = context.getSystemService(NotificationManager::class.java)

    /** Which end was reminded of: once each. This phone's alone, as its alarms are. */
    private val store = context.getSharedPreferences("parking_reminder", Context.MODE_PRIVATE)

    /** Android 12+ lets the user say whether an app's alarms come on the minute. */
    fun onTheMinute(): Boolean = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarms.canScheduleExactAlarms()

    /** Whether Android shows the reminder at all. */
    fun allowed(): Boolean = notifications.areNotificationsEnabled() &&
        notifications.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE

    /**
     * Makes alarm and notification what the parked car needs now. Safe to call at any time:
     * when something about the car changed, at the app's start, after a restart of the phone.
     * `fromAlarm`: one of our own alarms, which may be the early one.
     */
    fun sync(parked: ParkedCar?, now: Long = System.currentTimeMillis(), fromAlarm: Boolean = false) {
        val until = parked?.untilMs
        val at = parked?.remindAtMs
        if (until == null || at == null) {
            cancelAlarms()
            notifications.cancel(NOTIFICATION_ID)
            store.edit { remove(REMINDED) }
            return
        }
        val end = "$until:${parked.spareMin}"
        val reminded = store.getString(REMINDED, null)
        if (reminded == end || now > until + LATE_MS) return cancelAlarms()
        // the one that shows is of another end
        if (reminded != null) {
            notifications.cancel(NOTIFICATION_ID)
            store.edit { remove(REMINDED) }
        }
        val early = if (fromAlarm && !onTheMinute()) WINDOW_MS else 0
        if (now < at - early) return schedule(at)
        cancelAlarms()
        // (not allowed yet: once it is, the next call shows it)
        if (!allowed()) return
        show(parked, until, now)
        store.edit { putString(REMINDED, end) }
    }

    private fun schedule(at: Long) {
        if (onTheMinute()) {
            alarms.cancel(alarm(REQUEST_WINDOW))
            try {
                return alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarm(REQUEST_ALARM))
            } catch (_: SecurityException) {
                // taken away since it was asked
            }
        }
        // A window comes in time while the phone is in use, but not while it sleeps; the other
        // comes then too, up to an hour late. The first to come reminds.
        alarms.setWindow(AlarmManager.RTC_WAKEUP, at - WINDOW_MS, WINDOW_MS, alarm(REQUEST_WINDOW))
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at - WINDOW_MS, alarm(REQUEST_ALARM))
    }

    private fun cancelAlarms() {
        alarms.cancel(alarm(REQUEST_ALARM))
        alarms.cancel(alarm(REQUEST_WINDOW))
    }

    private fun alarm(request: Int): PendingIntent = broadcast(request, ACTION_REMIND)

    private fun broadcast(request: Int, action: String): PendingIntent = PendingIntent.getBroadcast(
        context, request, Intent(context, ParkingReceiver::class.java).setAction(action), FLAGS,
    )

    private fun openApp(request: Int, action: String): PendingIntent = PendingIntent.getActivity(
        context, request,
        Intent(context, MainActivity::class.java).setAction(action).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), FLAGS,
    )

    private fun show(parked: ParkedCar, until: Long, now: Long) {
        // the channel is there for Android's settings from the first reminder on
        notifications.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.channelParking), NotificationManager.IMPORTANCE_HIGH)
                .apply { enableVibration(true) },
        )
        val time = clockSpan(context, until, ZoneId.systemDefault(), now = now)
        val text = listOfNotNull(
            parked.walkMin.takeIf { it > 0 }?.let { context.getString(R.string.parkedWalkAbout, it.toString()) },
            parked.note,
        ).joinToString(" · ")
        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_parking)
            .setContentTitle(context.getString(if (until > now) R.string.parkedEndsAt else R.string.parkedEnded, time))
            .setContentText(text.ifEmpty { null })
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(openApp(REQUEST_OPEN, ACTION_OPEN_PARKING))
            .addAction(0, context.getString(R.string.parkedWalkBack), openApp(REQUEST_WALK, ACTION_WALK_TO_CAR))
            .addAction(0, context.getString(R.string.parkedDroveOff), broadcast(REQUEST_LEFT, ACTION_LEFT))
            // the minutes left, counted by Android
            .setWhen(until)
            .setShowWhen(true)
            .setUsesChronometer(until > now)
            .setChronometerCountDown(true)
            .setTimeoutAfter(until + LATE_MS - now)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .build()
        notifications.notify(NOTIFICATION_ID, notification)
    }

    private companion object {
        const val REMINDED = "reminded"
        const val FLAGS = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    }
}

/**
 * Our alarm, "I've driven off" on the reminder, and what makes Android forget or change alarms:
 * a restart, an update of the app, exact alarms allowed.
 */
class ParkingReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == ACTION_LEFT) {
            (context.applicationContext as OwmApp).container.settings.update { it.copy(parked = null) }
            ParkingReminder(context).sync(null)
            return
        }
        // read without the rest of the app, which most restarts and updates don't need
        val parked = Settings.parkedOn(context) ?: return
        ParkingReminder(context).sync(parked, fromAlarm = intent.action == ACTION_REMIND)
    }
}
