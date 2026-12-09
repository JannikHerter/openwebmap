package org.openwebmap.app.timeline

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.lifecycle.LifecycleService
import org.openwebmap.app.MainActivity
import org.openwebmap.app.OwmApp
import org.openwebmap.app.R

private const val CHANNEL = "timeline"
private const val NOTIFICATION_ID = 11
private const val PAUSED_ID = 12
const val ACTION_TIMELINE_OFF = "org.openwebmap.app.TIMELINE_OFF"

/** The recorder's alarm: no usable position for a while (`TimelineRecorder.onNoFixAlarm`). */
const val ACTION_NO_FIX = "org.openwebmap.app.TIMELINE_NO_FIX"

/**
 * Records the timeline while it is switched on (Settings → Timeline): a foreground service of
 * type `location` with its notification, started from the app's screen (Android then lets it
 * keep the location in the background without the "all the time" permission). Android may
 * end it (an aggressive battery saver, a restart of the phone): without "all the time" it can't
 * start itself again from the background, so a notification says the recording is paused, and
 * opening the app resumes it; with it, it starts again after a restart of the phone or an
 * update (`TimelineBootReceiver`; docs/research/2026-12-timeline.md "Background rules").
 */
class TimelineService : LifecycleService() {
    private var recorder: TimelineRecorder? = null
    private val timeline get() = (application as OwmApp).container.timeline

    override fun onCreate() {
        super.onCreate()
        createChannel(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        if (intent?.action == ACTION_TIMELINE_OFF) {
            timeline.setEnabled(false)
            stop(startId)
            return START_NOT_STICKY
        }
        if (intent?.action == ACTION_NO_FIX) {
            val running = recorder
            if (running != null) {
                running.onNoFixAlarm()
                return START_STICKY
            }
            // an alarm left over from a process Android ended: nothing records
            stopSelfResult(startId)
            return START_NOT_STICKY
        }
        // first, always: started with startForegroundService, a service that doesn't call
        // startForeground in time crashes the app
        try {
            ServiceCompat.startForeground(
                this, NOTIFICATION_ID, notification(),
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0,
            )
        } catch (e: RuntimeException) {
            // restarted by Android from the background (intent null after it ended the
            // process): from there no location without the "all the time" permission
            Log.w("OpenWebMap", "timeline: recording not started from the background", e)
            showPaused(this)
            stop(startId)
            return START_NOT_STICKY
        }
        // the same on Android 11 to 13, where the start works but no position would come
        if (intent == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && !timeline.hasBackgroundAccess()) {
            if (timeline.enabled) showPaused(this)
            stop(startId)
            return START_NOT_STICKY
        }
        if (!timeline.enabled || !timeline.hasAccess()) {
            stop(startId)
            return START_NOT_STICKY
        }
        getSystemService(NotificationManager::class.java).cancel(PAUSED_ID)
        if (recorder == null) {
            recorder = TimelineRecorder(this) { timeline.store(it) }.also { it.start() }
            timeline.onRecording(true)
        }
        // ended by Android: it starts the service again when it can (it then asks again above)
        return START_STICKY
    }

    private fun stop(startId: Int) {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelfResult(startId)
    }

    override fun onDestroy() {
        recorder?.stop()
        recorder = null
        timeline.onRecording(false)
        getSystemService(NotificationManager::class.java).cancel(NOTIFICATION_ID)
        super.onDestroy()
    }

    private fun notification(): Notification {
        val open = PendingIntent.getActivity(
            this, 10,
            Intent(this, MainActivity::class.java).setAction(ACTION_OPEN_TIMELINE).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val off = PendingIntent.getService(
            this, 11,
            Intent(this, TimelineService::class.java).setAction(ACTION_TIMELINE_OFF),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_history)
            .setContentTitle(getString(R.string.timelineRecording))
            .setContentText(getString(R.string.timelineRecordingNotice))
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .addAction(0, getString(R.string.timelineTurnOff), off)
            .build()
    }

    companion object {
        private fun createChannel(context: Context) {
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL, context.getString(R.string.channelTimeline), NotificationManager.IMPORTANCE_LOW)
                    .apply { setShowBadge(false) },
            )
        }

        /** "Recording paused: open the app to go on." A tap opens the timeline, which resumes it. */
        fun showPaused(context: Context) {
            createChannel(context)
            val open = PendingIntent.getActivity(
                context, 12,
                Intent(context, MainActivity::class.java).setAction(ACTION_OPEN_TIMELINE).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            val notification = NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_history)
                .setContentTitle(context.getString(R.string.timelinePaused))
                .setContentText(context.getString(R.string.timelinePausedNotice))
                .setContentIntent(open)
                .setAutoCancel(true)
                .build()
            // without the notification permission this shows nothing: the gap in the day says it
            runCatching { context.getSystemService(NotificationManager::class.java).notify(PAUSED_ID, notification) }
        }
    }
}

/** Opens the app on the timeline (from the notifications). */
const val ACTION_OPEN_TIMELINE = "org.openwebmap.app.OPEN_TIMELINE"
