package org.openwebmap.app.location

import android.content.Context
import android.hardware.GeomagneticField
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.hardware.display.DisplayManager
import android.view.Display
import android.view.Surface
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import org.openwebmap.app.core.geo.LngLat
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin

/**
 * The way the phone points (the position dot's cone; only in the Android app: the web app has no
 * position dot outside navigation).
 */
interface HeadingProvider {
    /** Degrees clockwise from magnetic north, smoothed; nothing on a phone without a compass. */
    val headings: Flow<Double>
}

/** The rotation vector sensor (the platform's fusion of compass, gyroscope and accelerometer). */
class HeadingSource(context: Context) : HeadingProvider {
    private val sensors = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val displays = context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager

    /** The sensor runs only while someone collects. */
    override val headings: Flow<Double> = callbackFlow {
        val sensor = sensors.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
        if (sensor == null) {
            awaitClose { }
            return@callbackFlow
        }
        val matrix = FloatArray(9)
        val filter = HeadingFilter()
        val listener = object : SensorEventListener {
            override fun onSensorChanged(event: SensorEvent) {
                SensorManager.getRotationMatrixFromVector(matrix, event.values)
                val rotation = displays.getDisplay(Display.DEFAULT_DISPLAY)?.rotation ?: Surface.ROTATION_0
                val heading = headingFromRotationMatrix(matrix, rotation) ?: return
                filter.add(heading)?.let { trySend(it) }
            }

            override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) {}
        }
        sensors.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_UI)
        awaitClose { sensors.unregisterListener(listener) }
    }
}

/**
 * Where the phone points, in degrees clockwise from north; null when that can't be told.
 * `r` is the rotation matrix from the device's axes to east/north/up; `displayRotation` a
 * `Surface.ROTATION_*`. Flat, that is where the top of the screen points; held upright, where the
 * back camera looks. Both are the same way for someone looking at the screen, so the sum of the
 * two (projected onto the ground) turns smoothly from one to the other as the phone is tilted
 * and never has the gimbal lock of the compass angle alone (the phone held upright).
 */
fun headingFromRotationMatrix(r: FloatArray, displayRotation: Int): Double? {
    // the top of the screen in the device's axes: x right, y up, z out of the screen
    val (upX, upY) = when (displayRotation) {
        Surface.ROTATION_90 -> -r[0] to -r[3]
        Surface.ROTATION_180 -> -r[1] to -r[4]
        Surface.ROTATION_270 -> r[0] to r[3]
        else -> r[1] to r[4]
    }
    // minus z: out of the back of the phone
    val east = upX - r[2]
    val north = upY - r[5]
    if (hypot(east, north) < 0.1) return null
    return Math.toDegrees(atan2(east, north).toDouble()).mod(360.0)
}

/** From magnetic north (the compass) to true north (the map) at this place. */
fun trueHeading(magnetic: Double, at: LngLat, timeMs: Long = System.currentTimeMillis()): Double {
    val declination = GeomagneticField(at.lat.toFloat(), at.lon.toFloat(), 0f, timeMs).declination
    return (magnetic + declination).mod(360.0)
}

/**
 * Calms the sensor's jitter, and passes a heading on only when it has turned noticeably (each one
 * redraws the map).
 */
class HeadingFilter(private val smoothing: Double = 0.25, private val minTurnDeg: Double = 1.5) {
    private var x = 0.0
    private var y = 0.0
    private var started = false
    private var last: Double? = null

    /** The heading to show now, or null if the last one shown is still close enough. */
    fun add(deg: Double): Double? {
        val rad = deg * PI / 180
        if (started) {
            // on the unit circle: from 359° to 1° is 2°, not 358°
            x += smoothing * (sin(rad) - x)
            y += smoothing * (cos(rad) - y)
        } else {
            x = sin(rad)
            y = cos(rad)
            started = true
        }
        val smooth = Math.toDegrees(atan2(x, y)).mod(360.0)
        val shown = last
        if (shown != null && abs((smooth - shown + 540).mod(360.0) - 180) < minTurnDeg) return null
        last = smooth
        return smooth
    }
}
