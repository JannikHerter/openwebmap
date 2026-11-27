package org.openwebmap.app.location

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Looper
import android.os.SystemClock
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.shareIn
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Fix

/**
 * The device's position from the platform's own location service: no Google Play Services
 * (the app stays free of them, and works on phones without them).
 */
class LocationSource(private val context: Context, scope: CoroutineScope) {
    private val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager

    /** Bumped when access was granted, so waiting collectors start listening. */
    private val granted = MutableStateFlow(0)

    val hasPermission: Boolean
        get() = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED

    /** Location is switched on in the system settings. */
    val isEnabled: Boolean get() = LocationManagerCompat.isLocationEnabled(manager)

    fun onPermissionChanged() {
        granted.value++
    }

    /**
     * Fixes about once a second while anyone listens (the map's position dot, navigation);
     * nothing is asked of the device otherwise. Empty without location access.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    val fixes: SharedFlow<Fix> = granted
        .flatMapLatest { listen() }
        .shareIn(scope, SharingStarted.WhileSubscribed(stopTimeoutMillis = 3_000), replay = 1)

    @SuppressLint("MissingPermission") // checked by hasPermission
    private fun listen(): Flow<Fix> = callbackFlow {
        if (!hasPermission) {
            awaitClose { }
            return@callbackFlow
        }
        // the fused provider (Android 12+) blends GPS, Wi-Fi and sensors itself; before that,
        // GPS, with the network position only while GPS has nothing (indoors, at the start)
        val fused = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            manager.allProviders.contains(LocationManager.FUSED_PROVIDER)
        var lastGpsAt = 0L
        val listener = object : LocationListener {
            override fun onLocationChanged(location: Location) {
                val now = SystemClock.elapsedRealtime()
                if (location.provider == LocationManager.GPS_PROVIDER) lastGpsAt = now
                else if (!fused && now - lastGpsAt < 10_000) return
                trySend(location.toFix())
            }

            // required on old Android versions, where the defaults don't exist
            @Deprecated("Deprecated in Java")
            override fun onStatusChanged(provider: String?, status: Int, extras: android.os.Bundle?) = Unit
            override fun onProviderEnabled(provider: String) = Unit
            override fun onProviderDisabled(provider: String) = Unit
        }
        val providers = if (fused) listOf(LocationManager.FUSED_PROVIDER)
        else listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
        for (provider in providers) {
            if (!manager.allProviders.contains(provider)) continue
            try {
                manager.requestLocationUpdates(provider, 1_000L, 0f, listener, Looper.getMainLooper())
            } catch (_: IllegalArgumentException) {
                // the provider went away between the check and the request
            } catch (_: SecurityException) {
                // access was taken back in the same moment
            }
        }
        lastKnown()?.let { trySend(it) }
        awaitClose { manager.removeUpdates(listener) }
    }

    /** The newest position the device remembers (may be minutes old), to centre the map. */
    @SuppressLint("MissingPermission")
    fun lastKnown(): Fix? {
        if (!hasPermission) return null
        return manager.allProviders
            .mapNotNull { runCatching { manager.getLastKnownLocation(it) }.getOrNull() }
            .maxByOrNull { it.elapsedRealtimeNanos }
            ?.toFix()
    }
}

private fun Location.toFix() = Fix(
    lngLat = LngLat(longitude, latitude),
    speedMps = if (hasSpeed()) speed.toDouble() else null,
    accuracyM = if (hasAccuracy()) accuracy.toDouble() else null,
    bearingDeg = if (hasBearing()) bearing.toDouble() else null,
)
