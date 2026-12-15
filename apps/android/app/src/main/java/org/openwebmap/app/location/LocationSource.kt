package org.openwebmap.app.location

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.Looper
import android.os.SystemClock
import androidx.core.content.ContextCompat
import androidx.core.location.LocationListenerCompat
import androidx.core.location.LocationManagerCompat
import androidx.core.location.LocationRequestCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.shareIn
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Fix

/** Where the device is. An interface so tests can put the phone anywhere. */
interface LocationProvider {
    /** Fixes about once a second while anyone listens; nothing without location access. */
    val fixes: SharedFlow<Fix>
    val hasPermission: Boolean

    /** The precise position may be read (not only the approximate one): navigation needs it. */
    val hasPrecisePermission: Boolean get() = hasPermission

    /** Location is switched on in the system settings. */
    val isEnabled: Boolean

    /** Access was granted (or taken away): listeners start over. */
    fun onPermissionChanged()

    /** The newest position the device remembers (may be minutes old), to centre the map. */
    fun lastKnown(): Fix?
}

/** A route may start from a position this old; older, the app waits for a new one. */
const val ROUTE_START_MAX_AGE_MS = 60_000L

/** Navigation only follows positions this young and this precise. */
const val GUIDANCE_MAX_AGE_MS = 10_000L
const val GUIDANCE_MAX_ACCURACY_M = 200.0

/** How long ago the device took this position. */
fun Fix.ageMs(): Long = elapsedMs?.let { SystemClock.elapsedRealtime() - it } ?: 0

/** The newest position there is, however old: good enough to show the map there. */
fun LocationProvider.anyFix(): Fix? = fixes.replayCache.lastOrNull() ?: lastKnown()

/** A position young enough to start a route from; null if there is none (yet). */
fun LocationProvider.recentFix(): Fix? = anyFix()?.takeIf { it.ageMs() <= ROUTE_START_MAX_AGE_MS }

/**
 * A position to start a route from, waiting for a new one if the last is old (the phone was
 * last used at home; a first GPS fix can take a while). Null after `timeoutMs` without one.
 */
suspend fun LocationProvider.awaitRecentFix(timeoutMs: Long): Fix? =
    recentFix() ?: withTimeoutOrNull(timeoutMs) { fixes.first { it.ageMs() <= ROUTE_START_MAX_AGE_MS } }

/**
 * A manual refresh asks where the device is now. Even a recent fix replayed by the map can
 * be several hundred metres behind a moving car (web: RefreshRoute.tsx, maximumAge 0).
 */
suspend fun LocationProvider.awaitFreshFix(): Fix? {
    if (!hasPermission || !isEnabled) return null
    val since = SystemClock.elapsedRealtime()
    return withTimeoutOrNull(10_000) { fixes.first { (it.elapsedMs ?: since) >= since } }
}

/**
 * The device's position from the platform's own location service: no Google Play Services
 * (the app stays free of them, and works on phones without them).
 */
class LocationSource(private val context: Context, scope: CoroutineScope) : LocationProvider {
    private val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager

    /**
     * The access the listeners know of: when it changes, waiting collectors start listening
     * (anew). Told the same access again, nothing restarts: a trip keeps its listener.
     */
    private val access = MutableStateFlow(accessNow())

    private fun accessNow(): Int = if (hasPrecisePermission) 2 else if (hasPermission) 1 else 0

    override val hasPermission: Boolean
        get() = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED

    override val hasPrecisePermission: Boolean
        get() = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED

    override val isEnabled: Boolean get() = LocationManagerCompat.isLocationEnabled(manager)

    override fun onPermissionChanged() {
        access.value = accessNow()
    }

    /**
     * Fixes about once a second while anyone listens (the map's position dot, navigation);
     * nothing is asked of the device otherwise. Empty without location access.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    override val fixes: SharedFlow<Fix> = access
        .flatMapLatest { listen() }
        // the last fix is not kept once nobody listens: hours later it would be handed out as
        // the position
        .shareIn(scope, SharingStarted.WhileSubscribed(stopTimeoutMillis = 3_000, replayExpirationMillis = 0), replay = 1)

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
        // the compat listener has empty defaults for the callbacks old Android versions require
        val listener = LocationListenerCompat { location ->
            val now = SystemClock.elapsedRealtime()
            if (location.provider == LocationManager.GPS_PROVIDER) lastGpsAt = now
            else if (!fused && now - lastGpsAt < 10_000) return@LocationListenerCompat
            trySend(location.toFix())
        }
        val providers = if (fused) listOf(LocationManager.FUSED_PROVIDER)
        else listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
        // high accuracy: with the default ("balanced") the fused provider leaves GPS off and
        // answers from Wi-Fi and cell towers, far too coarse to navigate by
        val request = LocationRequestCompat.Builder(1_000L)
            .setQuality(LocationRequestCompat.QUALITY_HIGH_ACCURACY)
            .setMinUpdateIntervalMillis(500L)
            .build()
        for (provider in providers) {
            if (!manager.allProviders.contains(provider)) continue
            try {
                LocationManagerCompat.requestLocationUpdates(manager, provider, request, listener, Looper.getMainLooper())
            } catch (_: IllegalArgumentException) {
                // the provider went away between the check and the request
            } catch (_: SecurityException) {
                // access was taken back in the same moment
            }
        }
        lastKnown()?.let { trySend(it) }
        awaitClose { manager.removeUpdates(listener) }
    }

    @SuppressLint("MissingPermission")
    override fun lastKnown(): Fix? {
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
    elapsedMs = elapsedRealtimeNanos / 1_000_000,
)
