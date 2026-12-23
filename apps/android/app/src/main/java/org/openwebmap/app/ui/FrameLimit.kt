package org.openwebmap.app.ui

import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.content.ContextCompat
import kotlin.math.roundToInt
import org.maplibre.android.maps.MapView

/** The phone counts as warm from this thermal status on (docs/android.md, "Sparing a warm phone"). */
@SuppressLint("InlinedApi") // a plain number, and only Android 10 and newer report a status to compare with it
internal const val WARM_STATUS = PowerManager.THERMAL_STATUS_LIGHT

/** Cool for this long before the map draws every frame again: the phone may be warm again at once. */
internal const val COOL_DOWN_MS = 180_000L

/**
 * How many frames a second the map may draw while it follows a drive by itself and the phone needs
 * [sparing]: every second refresh of a screen with 120 Hz or so, half the work. A finger on the map
 * gets every frame, and a slower screen keeps its own rate (no limit: null).
 */
internal fun followingFrameLimit(refreshRate: Float, following: Boolean, touched: Boolean, sparing: Boolean): Int? =
    if (following && sparing && !touched && refreshRate >= 110f) (refreshRate / 2).roundToInt() else null

/**
 * Whether to spare the phone: battery saver is on, or it is warm. Warm starts at once and ends only
 * after [COOL_DOWN_MS] without it, or the map would switch back and forth around the limit.
 */
internal class Sparing {
    var saver = false
    private var warm = false
    private var coolSinceMs: Long? = null

    fun thermal(status: Int, nowMs: Long) {
        if (status >= WARM_STATUS) {
            warm = true
            coolSinceMs = null
        } else if (warm && coolSinceMs == null) coolSinceMs = nowMs
    }

    fun on(nowMs: Long): Boolean = saver || waitMs(nowMs) != 0L

    /** How long until the phone counts as cool: 0 if it does, null while it is still warm. */
    fun waitMs(nowMs: Long): Long? {
        if (!warm) return 0
        val since = coolSinceMs ?: return null
        val left = since + COOL_DOWN_MS - nowMs
        if (left > 0) return left
        warm = false
        coolSinceMs = null
        return 0
    }
}

/** Keeps the map view at [followingFrameLimit], and listens to the phone for it. */
internal class FrameLimit(private val view: MapView) {
    var following = false
        set(value) {
            field = value
            apply()
        }
    var touched = false
        set(value) {
            field = value
            apply()
        }
    /** Whether the drive on the screen has fewer frames now (also while a finger on the map gets all of them). */
    var active = false
        private set
    private val sparing = Sparing()
    private var limit: Int? = null
    private val main = Handler(Looper.getMainLooper())
    private val again = Runnable { apply() }

    private fun apply() {
        val display = view.renderView.display ?: return
        val now = SystemClock.elapsedRealtime()
        val spare = sparing.on(now)
        active = followingFrameLimit(display.refreshRate, following, touched = false, spare) != null
        val next = followingFrameLimit(display.refreshRate, following, touched, spare)
        main.removeCallbacks(again)
        sparing.waitMs(now)?.takeIf { it > 0 }?.let { main.postDelayed(again, it) }
        if (next == limit) return
        limit = next
        view.setMaximumFps(next ?: Int.MAX_VALUE)
    }

    /** Listens until the returned function is called. */
    fun listen(context: Context): () -> Unit {
        val power = context.getSystemService(PowerManager::class.java)
        val saver = object : BroadcastReceiver() {
            override fun onReceive(c: Context, i: Intent) {
                sparing.saver = power.isPowerSaveMode
                apply()
            }
        }
        ContextCompat.registerReceiver(
            context, saver, IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        sparing.saver = power.isPowerSaveMode
        // the screen can change its rate in the middle of a drive (battery saver does, on some phones)
        val displays = context.getSystemService(DisplayManager::class.java)
        val screen = object : DisplayManager.DisplayListener {
            override fun onDisplayAdded(displayId: Int) = Unit
            override fun onDisplayRemoved(displayId: Int) = Unit
            override fun onDisplayChanged(displayId: Int) = apply()
        }
        displays.registerDisplayListener(screen, main)
        // (it tells the status now, too)
        val heat = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) null else PowerManager.OnThermalStatusChangedListener { status ->
            sparing.thermal(status, SystemClock.elapsedRealtime())
            apply()
        }
        if (heat != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) power.addThermalStatusListener(heat)
        apply()
        return {
            context.unregisterReceiver(saver)
            displays.unregisterDisplayListener(screen)
            if (heat != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) power.removeThermalStatusListener(heat)
            main.removeCallbacks(again)
        }
    }
}
