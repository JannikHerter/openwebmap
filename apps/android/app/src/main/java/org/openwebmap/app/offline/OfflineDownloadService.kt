package org.openwebmap.app.offline

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.text.format.Formatter
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import org.openwebmap.app.MainActivity
import org.openwebmap.app.OwmApp
import org.openwebmap.app.R
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.data.OfflineDownload

private const val CHANNEL = "downloads"
private const val NOTIFICATION_ID = 20

/**
 * How the download ended: an id of its own, as Android removes the service's notification on
 * its own time after the service leaves the foreground (that could take this one along).
 */
private const val RESULT_ID = 22
internal const val ACTION_STOP_DOWNLOAD = "org.openwebmap.app.STOP_DOWNLOAD"

/** What the notification shows: whole percents, so it isn't posted for every few kilobytes. */
private data class Shown(val region: OfflineRegion, val percent: Int, val waiting: Int = 0)

/**
 * Keeps a region's download going while the app isn't on the phone's screen: without a
 * foreground service Android freezes the app's process soon after it leaves the screen, and
 * may end it. A service of type `dataSync`, started with the download (a tap on the app's
 * screen, from where Android allows the start), shows its progress and a "Stop", and ends with
 * it. Whether it arrived or stopped is said by a notification of its own.
 */
class OfflineDownloadService : LifecycleService() {
    /** `startForeground` succeeded: only then may the service post updates or stop itself. */
    private var promoted = false

    /** The newest start: stopping only up to it leaves a start that is still on its way alone. */
    private var lastStartId = 0

    /** The region of the download shown last: what the end of it is said of. */
    private var region: OfflineRegion? = null

    private val container get() = (application as OwmApp).container
    private val offline get() = container.offline
    private val manager get() = getSystemService(NotificationManager::class.java)

    override fun onCreate() {
        super.onCreate()
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.channelDownloads), NotificationManager.IMPORTANCE_LOW)
                .apply { setShowBadge(false) },
        )
        lifecycleScope.launch {
            offline.download.map(::shown).distinctUntilChanged().collect { shown ->
                if (!promoted) return@collect
                if (shown != null) {
                    region = shown.region
                    runCatching { manager.notify(NOTIFICATION_ID, progress(shown)) }
                } else {
                    finish(offline.download.value)
                }
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        lastStartId = startId
        if (intent?.action == ACTION_STOP_DOWNLOAD) {
            offline.cancelAll()
            // (the running service ends with the download; a stale notification's tap started it)
            if (!promoted) stopSelfResult(startId)
            return START_NOT_STICKY
        }
        val now = shown(offline.download.value)
        // Always first: a service started with startForegroundService that stops without
        // having called startForeground crashes the app (also when the download ended between).
        try {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                progress(now ?: Shown(offline.download.value?.region ?: OfflineRegion(), 0)),
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0,
            )
            promoted = true
            // (what was said of the last download is over now)
            manager.cancel(RESULT_ID)
        } catch (e: RuntimeException) {
            // Android 15+: the day's time for such services is used up (6 hours), or the start
            // came from the background. The download goes on while the app is on the screen.
            Log.w("OpenWebMap", "download service not started", e)
            stopSelfResult(startId)
            return START_NOT_STICKY
        }
        if (now == null) finish(offline.download.value) else region = now.region
        return START_NOT_STICKY
    }

    /** Android 15+: the day's time for `dataSync` is up; the service must stop at once. */
    override fun onTimeout(startId: Int, fgsType: Int) {
        Log.w("OpenWebMap", "download service: Android's time for it is up")
        promoted = false
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    /** The download is over (`last`: how it stands now): the service ends, and says how it went. */
    private fun finish(last: OfflineDownload?) {
        promoted = false
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        val region = region
        val ended = when {
            last?.problem == OfflineDownload.Problem.FAILED -> last.region to R.string.offlineFailed
            last?.problem == OfflineDownload.Problem.NO_SPACE -> last.region to R.string.offlineNoSpace
            last?.problem == OfflineDownload.Problem.WIFI_REQUIRED -> last.region to R.string.offlineWifiRequired
            // arrived: the list of the phone's regions names it as the download made it (an
            // update of only the search index is of the same build, so the whole region is
            // compared; an index the app can't read is not downloaded, `OfflineStore.commit`)
            region != null && offline.installed.value.any { it == region.asInstalled(it) } ->
                region to R.string.offlineDone
            // stopped by the user: nothing to say
            else -> null
        }
        if (ended != null) runCatching { manager.notify(RESULT_ID, ended(ended.first, ended.second)) }
        this.region = null
        // not a plain stopSelf(): if the next download's start is already on its way,
        // stopping it now would crash the app ("did not then call startForeground")
        stopSelfResult(lastStartId)
    }

    private fun shown(download: OfflineDownload?): Shown? {
        if (download == null || !download.showsNotification) return null
        val total = download.region.bytes.coerceAtLeast(1)
        return Shown(download.region, (download.doneBytes * 100 / total).toInt().coerceIn(0, 100), download.queued.size)
    }

    private fun openApp(): PendingIntent = PendingIntent.getActivity(
        this, 20,
        Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun progress(shown: Shown): Notification {
        val stop = PendingIntent.getService(
            this, 21,
            Intent(this, OfflineDownloadService::class.java).setAction(ACTION_STOP_DOWNLOAD),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val total = shown.region.bytes
        fun size(bytes: Long) = Formatter.formatShortFileSize(this, bytes)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_download)
            .setContentTitle(shown.region.displayName(container.strings.language).ifEmpty { getString(R.string.offlineMaps) })
            .setContentText(if (total > 0) getString(R.string.offlineDownloading, size(total * shown.percent / 100), size(total)) else null)
            .setProgress(100, shown.percent, total <= 0)
            .setContentIntent(openApp())
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setSubText(if (shown.waiting > 0) getString(R.string.offlineQueue, shown.waiting) else null)
            .addAction(0, getString(if (shown.waiting > 0) R.string.offlineStopAll else R.string.offlineCancel), stop)
            .build()
    }

    private fun ended(region: OfflineRegion, text: Int): Notification = NotificationCompat.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.ic_download)
        .setContentTitle(region.displayName(container.strings.language).ifEmpty { getString(R.string.offlineMaps) })
        .setContentText(getString(text))
        .setStyle(NotificationCompat.BigTextStyle().bigText(getString(text)))
        .setContentIntent(openApp())
        .setAutoCancel(true)
        .setSilent(true)
        .build()

    companion object {
        /** Starts the service for the download that just began (from the app's screen). */
        fun start(context: Context) {
            try {
                ContextCompat.startForegroundService(context, Intent(context, OfflineDownloadService::class.java))
            } catch (e: RuntimeException) {
                // Android 12+: not from the background; the download goes on while the app is open
                Log.w("OpenWebMap", "download service not started", e)
            }
        }
    }
}
