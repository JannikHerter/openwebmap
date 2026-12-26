package org.openwebmap.app.nav

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import org.openwebmap.app.MainActivity
import org.openwebmap.app.OwmApp
import org.openwebmap.app.R
import org.openwebmap.app.core.api.FollowedTrip
import org.openwebmap.app.core.api.News
import org.openwebmap.app.core.api.TripNews

internal const val CHANNEL_FOLLOWED = "followed"
private const val CHANNEL_ALERTS = "followedAlerts"

/** How often the phone wakes, at most, while notifications are off. */
private const val SILENT_MS = 10 * 60_000L

/** Notifications were switched on or off in the settings, all or one kind ([NotificationManager]'s, from Android 9 on). */
internal const val ACTION_ALLOWED = "android.app.action.APP_BLOCK_STATE_CHANGED"
private const val ACTION_CHANNEL_ALLOWED = "android.app.action.NOTIFICATION_CHANNEL_BLOCK_STATE_CHANGED"
private const val NOTIFICATION_ID = 40
private const val ALERT_ID = 41
internal const val ACTION_OPEN_TRIP = "org.openwebmap.app.OPEN_TRIP"
internal const val ACTION_END_TRIP = "org.openwebmap.app.END_TRIP"
private const val ACTION_WAKE = "org.openwebmap.app.WAKE_TRIP"

/** At most this long awake for a question: longer than a slow answer takes. */
private const val AWAKE_MS = 30_000L

/**
 * A followed trip in the phone's notifications (docs/android.md, "Following a trip"): one that
 * stays, with the next step and a countdown, and another one with a sound when somebody has to do
 * something: get off soon, or go another way. Started by the tap on "Follow this trip", ends with the
 * trip.
 *
 * The phone sleeps in the pocket, and with it every `delay`. So an alarm wakes it for the next
 * question and for the next step. (Exact ones with a listener need a permission on Android 12 and 13
 * only.) Once it has lain still for a while, on the table of a train, Android holds alarms back too
 * ("Doze"): then the service keeps it awake, as one in the foreground may. Not all night for a trip
 * in the morning: until they leave soon, alarms that may be late do.
 */
class TripService : LifecycleService() {
    /** `startForeground` succeeded: only then may the service post updates or stop itself. */
    private var promoted = false

    /** The newest start: stopping only up to it leaves a start that is still on its way alone. */
    private var lastStartId = 0

    /** What was said already, and of which trip. */
    private val said = mutableSetOf<TripNews>()
    private var saidOf: String? = null
    private var alert: TripNews? = null
    private var shown: TripNotice? = null
    private var alerted: TripNotice? = null

    /** Whether the last notice could be seen. */
    private var seen = false

    private val container get() = (application as OwmApp).container
    private val following get() = container.following
    private val manager get() = getSystemService(NotificationManager::class.java)
    private val alarms get() = getSystemService(AlarmManager::class.java)
    private val power get() = getSystemService(PowerManager::class.java)
    private val timer = Handler(Looper.getMainLooper())

    /** For a question, and while the phone would hold the alarm back. */
    private val awake by lazy { lock("question") }
    private val still by lazy { lock("still") }

    private val alarm = AlarmManager.OnAlarmListener(::due)
    private val timed = Runnable(::due)
    private val received = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (!promoted) return
            if (intent.action == ACTION_WAKE) due() else following.state.value?.let(::update)
        }
    }

    /** An alarm that rings in Doze as well, but some minutes late. */
    private val seldom by lazy {
        PendingIntent.getBroadcast(
            this, 42, Intent(ACTION_WAKE).setPackage(packageName),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun lock(why: String) =
        power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "openwebmap:trip-$why").apply { setReferenceCounted(false) }

    /** It is time for the next question or the next step. */
    private fun due() {
        awake.acquire(AWAKE_MS)
        following.wake()
        following.state.value?.let(::update)
    }

    override fun onCreate() {
        super.onCreate()
        manager.createNotificationChannel(
            // (not a silent one, which the lock screen hides; it makes no sound: NavigationService's too)
            NotificationChannel(CHANNEL_FOLLOWED, getString(R.string.channelFollow), NotificationManager.IMPORTANCE_DEFAULT).apply {
                setShowBadge(false)
                setSound(null, null)
                enableVibration(false)
            },
        )
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ALERTS, getString(R.string.channelFollowAlerts), NotificationManager.IMPORTANCE_HIGH)
                .apply { enableVibration(true) },
        )
        ContextCompat.registerReceiver(
            this, received,
            IntentFilter(PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED).apply {
                addAction(ACTION_WAKE)
                addAction(ACTION_ALLOWED)
                addAction(ACTION_CHANNEL_ALLOWED)
            },
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        lifecycleScope.launch {
            combine(following.state, following.nextAsk) { trip, _ -> trip }.collect { trip ->
                if (!promoted) return@collect
                if (trip == null) finish() else update(trip)
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        lastStartId = startId
        if (intent?.action == ACTION_END_TRIP) {
            following.stop()
            if (!promoted) stopSelfResult(startId)
            return START_NOT_STICKY
        }
        val trip = following.state.value
        val notice = trip?.let { tripNotice(this, it, container.clock()) } ?: TripNotice(getString(R.string.followOver), "")
        // Always first: a service started with startForegroundService that stops without
        // having called startForeground crashes the app (also when the trip ended in between).
        try {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                ongoing(notice),
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0,
            )
            promoted = true
        } catch (e: RuntimeException) {
            // (started from the background: the trip goes on in the open app)
            Log.w("OpenWebMap", "trip service not started", e)
            stopSelfResult(startId)
            return START_NOT_STICKY
        }
        if (trip == null) finish() else update(trip)
        return START_NOT_STICKY
    }

    private fun update(trip: FollowedTrip) {
        val now = container.clock()
        if (now > trip.over) return following.stop()
        val notice = tripNotice(this, trip, now)
        // (one that was posted while notifications were off isn't there)
        val before = shown.takeIf { seen }
        seen = isOn(this, CHANNEL_FOLLOWED)
        if (notice != before) post(NOTIFICATION_ID, ongoing(notice))
        shown = notice
        tell(trip, now)
        val asks = following.nextAsk.value
        // (while it asks, also when it began to without the alarm)
        if (asks == null) awake.acquire(AWAKE_MS) else if (awake.isHeld) awake.release()
        val next = minOf(trip.nextChange(now), asks ?: Long.MAX_VALUE)
        wakeIn((next - now).coerceAtLeast(1_000), far = trip.isFar(now))
    }

    private fun wakeIn(ms: Long, far: Boolean) {
        timer.removeCallbacks(timed)
        alarms.cancel(alarm)
        alarms.cancel(seldom)
        // (without notifications it can't tell them anything, but they may allow them later)
        val silent = !manager.areNotificationsEnabled()
        val at = System.currentTimeMillis() + if (silent) ms.coerceAtLeast(SILENT_MS) else ms
        var hold = false
        when {
            far || silent -> alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, seldom)
            power.isDeviceIdleMode || !ringAt(at) -> {
                hold = true
                still.acquire(ms + AWAKE_MS)
                timer.postDelayed(timed, ms)
            }
        }
        if (!hold && still.isHeld) still.release()
    }

    /** False: this phone doesn't let the app set an alarm on the minute. */
    private fun ringAt(at: Long): Boolean {
        val asks = Build.VERSION.SDK_INT in Build.VERSION_CODES.S..Build.VERSION_CODES.TIRAMISU
        if (asks && !alarms.canScheduleExactAlarms()) return false
        return try {
            alarms.setExact(AlarmManager.RTC_WAKEUP, at, "trip", alarm, timer)
            true
        } catch (e: SecurityException) {
            Log.w("OpenWebMap", "no exact alarm for the trip", e)
            false
        }
    }

    private fun sleep() {
        timer.removeCallbacks(timed)
        alarms.cancel(alarm)
        alarms.cancel(seldom)
        for (lock in listOf(still, awake)) if (lock.isHeld) lock.release()
    }

    /** A sound for what is new, once; what isn't so any more goes. */
    private fun tell(trip: FollowedTrip, now: Long) {
        if (saidOf != trip.trip.id) said.clear()
        saidOf = trip.trip.id
        val news = if (trip.isFar(now)) emptyList() else trip.at(now).news(now, said)
        // (their trip works again: when it breaks once more, that is new)
        said.removeAll { it.what == News.LOST && it !in news }
        trip.offLater(now)?.let { said -= TripNews(News.GET_OFF, it) }
        val fresh = news.firstOrNull { it !in said }
        val current = fresh ?: alert?.takeIf { it in news }
        if (current == null) {
            if (alert != null) manager.cancel(ALERT_ID)
            alerted = null
        } else {
            val notice = tripAlert(this, trip, now, current.what)
            // (one that they have read and put away doesn't come back for a new time)
            if (fresh != null || (notice != alerted && manager.activeNotifications.any { it.id == ALERT_ID })) {
                post(ALERT_ID, alerting(notice, sound = fresh != null))
                alerted = notice
            }
            if (canAlert(this)) {
                // (a platform that changes back is new as well)
                if (current.what == News.PLATFORM) said.removeAll { it.what == News.PLATFORM }
                said += current
            }
        }
        alert = current
    }

    /** (Without the permission for notifications nothing appears; the trip goes on in the app.) */
    private fun post(id: Int, notification: Notification) {
        runCatching { manager.notify(id, notification) }.onFailure { Log.w("OpenWebMap", "no notification of the trip", it) }
    }

    private fun finish() {
        promoted = false
        sleep()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        // not a plain stopSelf(): a start that is already on its way would crash the app
        // ("did not then call startForeground")
        stopSelfResult(lastStartId)
    }

    override fun onDestroy() {
        sleep()
        unregisterReceiver(received)
        manager.cancel(NOTIFICATION_ID)
        manager.cancel(ALERT_ID)
        super.onDestroy()
    }

    private fun builder(channel: String, notice: TripNotice): NotificationCompat.Builder {
        val open = PendingIntent.getActivity(
            this, 40,
            Intent(this, MainActivity::class.java).setAction(ACTION_OPEN_TRIP).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val counting = notice.at != null
        return NotificationCompat.Builder(this, channel)
            .setSmallIcon(R.drawable.ic_train)
            .setContentTitle(notice.title)
            .setContentText(notice.text.replace("\n", " · "))
            .setStyle(NotificationCompat.BigTextStyle().bigText(notice.text))
            .setContentIntent(open)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
            .setShowWhen(counting)
            .setUsesChronometer(counting)
            .setChronometerCountDown(counting)
            // (by the phone's clock, which a test's isn't: Android 17 shows none that is weeks old)
            .apply { if (notice.at != null) setWhen(System.currentTimeMillis() + notice.at - container.clock()) }
    }

    private fun ongoing(notice: TripNotice): Notification {
        val end = PendingIntent.getService(
            this, 41,
            Intent(this, TripService::class.java).setAction(ACTION_END_TRIP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return builder(CHANNEL_FOLLOWED, notice)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(0, getString(R.string.followEnd), end)
            .build()
    }

    private fun alerting(notice: TripNotice, sound: Boolean): Notification =
        builder(CHANNEL_ALERTS, notice).setAutoCancel(true).setOnlyAlertOnce(!sound).build()

    companion object {
        /** What was said last stays when Android has ended the app in the middle of a trip. */
        fun clear(context: Context) = context.getSystemService(NotificationManager::class.java).cancel(ALERT_ID)

        /** Whether a sound of a trip gets through. */
        fun canAlert(context: Context) = isOn(context, CHANNEL_ALERTS)

        private fun isOn(context: Context, channel: String): Boolean {
            val manager = context.getSystemService(NotificationManager::class.java)
            return manager.areNotificationsEnabled() && manager.getNotificationChannel(channel)?.importance != NotificationManager.IMPORTANCE_NONE
        }

        /** Starts the service for the trip that was just begun, or lets it look again (from the app's screen). */
        fun start(context: Context) {
            try {
                ContextCompat.startForegroundService(context, Intent(context, TripService::class.java))
            } catch (e: RuntimeException) {
                Log.w("OpenWebMap", "trip service not started", e)
            }
        }
    }
}
