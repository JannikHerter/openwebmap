package org.openwebmap.app.timeline

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.hardware.Sensor
import android.hardware.SensorManager
import android.hardware.TriggerEvent
import android.hardware.TriggerEventListener
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.core.app.AlarmManagerCompat
import androidx.core.location.LocationListenerCompat
import androidx.core.location.LocationManagerCompat
import androidx.core.location.LocationRequestCompat
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.timeline.LocationAsk
import org.openwebmap.app.core.timeline.Pace
import org.openwebmap.app.core.timeline.RecordingPolicy
import org.openwebmap.app.core.timeline.RecordingRules
import org.openwebmap.app.core.timeline.TimelinePoint
import java.util.concurrent.Executors

/**
 * Asks the platform's location service for positions as [RecordingPolicy] says and hands the
 * ones worth keeping to `keep` (no Google Play Services: `LocationManager`, its fused provider
 * from Android 12, the significant-motion sensor). Runs in the timeline's foreground service.
 */
class TimelineRecorder(
    private val context: Context,
    /** Positions to store; called on a background thread of its own, in order. */
    private val keep: (List<TimelinePoint>) -> Unit,
) {
    private val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    private val sensors = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val motionSensor: Sensor? = sensors.getDefaultSensor(Sensor.TYPE_SIGNIFICANT_MOTION)
    private val policy = RecordingPolicy(hasMotionSensor = motionSensor != null)

    /** Writes off the main thread, one after another. */
    private val writer = Executors.newSingleThreadExecutor()

    private var running = false
    private var asked: LocationAsk? = null

    /**
     * No usable position for a while while moving: GPS rests ([RecordingPolicy.onNoFix]). An
     * alarm, not a timer: a timer doesn't count the time the phone sleeps, and with the screen
     * off and no fix coming (indoors, no network location) it sleeps nearly all the time.
     */
    private val alarms = context.getSystemService(AlarmManager::class.java)
    private val noFixAlarm = PendingIntent.getService(
        context, 13,
        Intent(context, TimelineService::class.java).setAction(ACTION_NO_FIX),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    /** `elapsedRealtime` of the last usable position, or of when the moving began. */
    private var fixAt = 0L

    val pace: Pace get() = policy.pace

    private val listener = object : LocationListenerCompat {
        override fun onLocationChanged(location: Location) = onLocations(listOf(location))

        // batched positions (maxDelay) come together: one write for them
        override fun onLocationChanged(locations: MutableList<Location>) = onLocations(locations)
    }

    /** Positions other apps asked for, at no cost (navigation, a fitness app): kept as well. */
    private val passive = LocationListenerCompat { onLocations(listOf(it)) }

    private val motion = object : TriggerEventListener() {
        override fun onTrigger(event: TriggerEvent?) {
            // the sensor fires once and is then disarmed
            if (!running) return
            policy.onMotion()
            apply()
        }
    }

    private fun onLocations(locations: List<Location>) {
        if (!running) return
        val before = policy.pace
        val points = locations.sortedBy { it.time }.map { it.toPoint() }
        // (a position too rough to keep, a cell's 2 km, doesn't count as one)
        if (points.any { (it.accuracyM ?: 0.0) <= policy.rules.maxAccuracyM }) fixAt = SystemClock.elapsedRealtime()
        val kept = points.filter(policy::onPosition)
        if (kept.isNotEmpty()) writer.execute { runCatching { keep(kept) }.onFailure { Log.w("OpenWebMap", "timeline: not stored", it) } }
        if (policy.pace != before) apply() else restIfNoFix()
    }

    /** The no-fix alarm went off (`TimelineService`): GPS rests, or the alarm waits on from the newest position. */
    fun onNoFixAlarm() {
        if (running && policy.pace == Pace.MOVING && !restIfNoFix()) armNoFix()
    }

    /** Lets GPS rest if no usable position came for [RecordingRules.noFixMs] while moving. */
    private fun restIfNoFix(): Boolean {
        if (!running || policy.pace != Pace.MOVING || SystemClock.elapsedRealtime() < fixAt + policy.rules.noFixMs) return false
        policy.onNoFix()
        apply()
        return true
    }

    @SuppressLint("MissingPermission") // the service only starts with location access
    fun start() {
        if (running) return
        running = true
        if (manager.allProviders.contains(LocationManager.PASSIVE_PROVIDER)) {
            runCatching {
                LocationManagerCompat.requestLocationUpdates(
                    manager, LocationManager.PASSIVE_PROVIDER,
                    LocationRequestCompat.Builder(LocationRequestCompat.PASSIVE_INTERVAL).setMinUpdateIntervalMillis(5_000).build(),
                    passive, Looper.getMainLooper(),
                )
            }
        }
        apply()
    }

    fun stop() {
        if (!running) return
        running = false
        asked = null
        alarms.cancel(noFixAlarm)
        manager.removeUpdates(listener)
        manager.removeUpdates(passive)
        motionSensor?.let { sensors.cancelTriggerSensor(motion, it) }
        writer.shutdown()
    }

    /** Asks for positions as the policy now wants them; arms the motion sensor while still. */
    @SuppressLint("MissingPermission")
    private fun apply() {
        val ask = policy.ask
        if (ask != asked) {
            asked = ask
            manager.removeUpdates(listener)
            val request = LocationRequestCompat.Builder(ask.intervalMs)
                .setQuality(if (ask.precise) LocationRequestCompat.QUALITY_HIGH_ACCURACY else LocationRequestCompat.QUALITY_LOW_POWER)
                .setMinUpdateIntervalMillis(ask.intervalMs / 2)
                .setMaxUpdateDelayMillis(ask.maxDelayMs)
                .build()
            for (provider in providers(ask.precise)) {
                try {
                    LocationManagerCompat.requestLocationUpdates(manager, provider, request, listener, Looper.getMainLooper())
                } catch (_: IllegalArgumentException) {
                    // the provider went away between the check and the request
                } catch (e: SecurityException) {
                    Log.w("OpenWebMap", "timeline: location access was taken back", e)
                }
            }
        }
        motionSensor?.let { sensor ->
            if (policy.pace == Pace.STILL) sensors.requestTriggerSensor(motion, sensor) else sensors.cancelTriggerSensor(motion, sensor)
        }
        // the pace changed (or the recording began): while moving, the time without a position
        // starts now; the alarm then checks, and asks again after the newest position
        if (policy.pace == Pace.MOVING) {
            fixAt = SystemClock.elapsedRealtime()
            armNoFix()
        } else {
            alarms.cancel(noFixAlarm)
        }
    }

    /**
     * Inexact and allowed in doze (no permission needed; in doze at most every ~9 min, enough
     * for a 5-min limit). Set once per moving stretch and again when it went off too early,
     * not after every position.
     */
    private fun armNoFix() {
        AlarmManagerCompat.setAndAllowWhileIdle(alarms, AlarmManager.ELAPSED_REALTIME_WAKEUP, fixAt + policy.rules.noFixMs, noFixAlarm)
    }

    /**
     * The fused provider (Android 12+) picks GPS or Wi-Fi by the quality asked; before it,
     * GPS for precise positions and the network provider for the rare ones while still (GPS
     * where a phone has no network provider: a phone without Google's or microG's).
     */
    private fun providers(precise: Boolean): List<String> {
        val all = manager.allProviders
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && all.contains(LocationManager.FUSED_PROVIDER)) return listOf(LocationManager.FUSED_PROVIDER)
        if (!precise && all.contains(LocationManager.NETWORK_PROVIDER)) return listOf(LocationManager.NETWORK_PROVIDER)
        return listOf(LocationManager.GPS_PROVIDER).filter(all::contains)
    }
}

private fun Location.toPoint() = TimelinePoint(
    timeMs = time,
    at = LngLat(longitude, latitude),
    accuracyM = if (hasAccuracy()) accuracy.toDouble() else null,
    speedMps = if (hasSpeed()) speed.toDouble() else null,
)
