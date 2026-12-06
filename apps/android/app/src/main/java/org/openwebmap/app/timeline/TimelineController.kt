package org.openwebmap.app.timeline

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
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

    private fun start() {
        if (!hasAccess()) return
        try {
            ContextCompat.startForegroundService(context, Intent(context, TimelineService::class.java))
        } catch (e: RuntimeException) {
            Log.w("OpenWebMap", "timeline: recording not started", e)
        }
    }

    internal fun onRecording(on: Boolean) {
        _recording.value = on
    }

    internal fun store(points: List<TimelinePoint>) {
        positions.add(points)
        _changes.value++
    }

    /** Positions deleted (a day, everything): the day on the screen is computed again. */
    fun deleteBetween(fromMs: Long, toMs: Long) {
        positions.deleteBetween(fromMs, toMs)
        _changes.value++
    }

    fun deleteAll() {
        positions.deleteAll()
        _changes.value++
    }
}

/**
 * After a restart of the phone the recording can't start by itself: the app doesn't ask for
 * location "all the time" (ACCESS_BACKGROUND_LOCATION), and without it Android gives a service
 * started from the background no positions. A notification says the recording is paused.
 */
class TimelineBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        if ((context.applicationContext as OwmApp).container.timeline.enabled) TimelineService.showPaused(context)
    }
}
