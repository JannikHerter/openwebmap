package org.openwebmap.app.timeline

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.content.ContextCompat
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.openwebmap.app.OwmApp
import org.openwebmap.app.core.timeline.TimelinePoint
import org.openwebmap.app.data.Settings
import org.openwebmap.app.data.TimelineStore

/**
 * The timeline as the app sees it: whether it records, its store, and starting the recording
 * service when it may (docs/research/2026-12-timeline.md). Off until the user switches it on.
 */
class TimelineController(private val context: Context, private val settings: Settings) {
    val positions: TimelineStore by lazy { TimelineStore(context) }

    private val _recording = MutableStateFlow(false)

    /** The service runs and positions come in. */
    val recording: StateFlow<Boolean> = _recording.asStateFlow()

    private val _changes = MutableStateFlow(0L)

    /** Counts up when positions were stored or deleted: a day on the screen is computed again. */
    val changes: StateFlow<Long> = _changes.asStateFlow()

    val enabled: Boolean get() = settings.prefs.value.timeline

    /** Precise location: the approximate one (a few km) makes no timeline. */
    fun hasAccess(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    /**
     * Location "all the time" (ACCESS_BACKGROUND_LOCATION; before Android 10 any location
     * permission was that): with it the recording resumes by itself after a restart of the
     * phone or an app update, and when Android restarts the service it ended (if it does: some
     * makers' Android doesn't). Optional (Settings → Timeline).
     */
    fun hasBackgroundAccess(): Boolean {
        if (!hasAccess()) return false
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return true
        return ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED
    }

    /**
     * The phone restarted or the app was updated (the service is gone): the recording resumes
     * if it may start from the background, else a notification says it is paused.
     */
    fun onRestarted() {
        if (!enabled) return
        if (!hasBackgroundAccess() || !start()) TimelineService.showPaused(context)
    }

    /** Switched in the settings (on: from the app's screen, with location access given). */
    fun setEnabled(on: Boolean) {
        settings.update { it.copy(timeline = on) }
        if (on) start() else context.stopService(Intent(context, TimelineService::class.java))
    }

    /**
     * The app is on the screen: the recording starts again if it is on and Android ended it
     * (a restart of the phone, a battery saver). Only from here may it start without the
     * "all the time" permission.
     */
    fun onAppVisible() {
        if (enabled && !_recording.value) start()
    }

    private fun start(): Boolean {
        if (!hasAccess()) return false
        return try {
            ContextCompat.startForegroundService(context, Intent(context, TimelineService::class.java))
            true
        } catch (e: RuntimeException) {
            Log.w("OpenWebMap", "timeline: recording not started", e)
            false
        }
    }

    internal fun onRecording(on: Boolean) {
        _recording.value = on
    }

    /**
     * The span last deleted, up to when it was: positions of it taken before the deletion that
     * reach the store only after it (a batch on its way) are not stored, so they don't come back.
     */
    @Volatile
    private var deleted: LongRange? = null

    internal fun store(points: List<TimelinePoint>) {
        val gone = deleted
        positions.add(if (gone == null) points else points.filter { it.timeMs !in gone })
        _changes.value++
    }

    /** Positions deleted (a day, everything): the day on the screen is computed again. */
    fun deleteBetween(fromMs: Long, toMs: Long) {
        deleted = fromMs until minOf(toMs, System.currentTimeMillis())
        positions.deleteBetween(fromMs, toMs)
        _changes.value++
    }

    fun deleteAll() {
        deleted = Long.MIN_VALUE until System.currentTimeMillis()
        positions.deleteAll()
        _changes.value++
    }
}

/**
 * After a restart of the phone or an app update the recording starts again only with location
 * "all the time" (ACCESS_BACKGROUND_LOCATION): without it Android gives a service started from
 * the background no positions, and a notification says the recording is paused.
 */
class TimelineBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        // most never switch it on: then the app isn't built at every restart and update
        if (!Settings.timelineOn(context)) return
        (context.applicationContext as OwmApp).container.timeline.onRestarted()
    }
}
