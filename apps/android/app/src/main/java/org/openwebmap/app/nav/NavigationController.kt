package org.openwebmap.app.nav

import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.nav.GpsProblem
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.NavigationSession
import org.openwebmap.app.core.nav.Simulation
import org.openwebmap.app.data.Settings
import org.openwebmap.app.location.LocationProvider

/**
 * Starts and ends navigation for the phone and the car screen alike: the one session, the
 * device's position fed into it, and the foreground service that keeps both alive while the
 * app is not on the screen.
 */
class NavigationController(
    private val context: Context,
    private val scope: CoroutineScope,
    private val session: NavigationSession,
    private val location: LocationProvider,
    private val voice: TtsVoice,
    private val settings: Settings,
) {
    val state: StateFlow<NavState?> get() = session.state
    private var locationJob: Job? = null

    fun start(
        route: Route,
        waypoints: List<Place>,
        options: RouteOptions,
        fastestTimeS: Double? = null,
        simulation: Simulation? = null,
    ) {
        session.start(route, waypoints, options, fastestTimeS, simulation, muted = settings.prefs.value.voiceMuted)
        locationJob?.cancel()
        locationJob = if (simulation != null) null else scope.launch {
            launch { location.fixes.collect(session::onFix) }
            // access can be taken away (or location switched off) in the middle of a trip
            while (true) {
                val problem = when {
                    !location.hasPermission -> GpsProblem.DENIED
                    !location.isEnabled -> GpsProblem.UNAVAILABLE
                    else -> null
                }
                val shown = session.state.value?.gps
                if (problem != null) session.setGpsProblem(problem)
                else if (shown == GpsProblem.DENIED || shown == GpsProblem.UNAVAILABLE) session.setGpsProblem(null)
                delay(3_000)
            }
        }
        try {
            ContextCompat.startForegroundService(context, Intent(context, NavigationService::class.java))
        } catch (e: RuntimeException) {
            // Android refuses a foreground service started from the background (e.g. a
            // navigation intent while the phone is locked): navigation still runs while the
            // app or the car screen is visible
            Log.w("OpenWebMap", "navigation service not started", e)
        }
    }

    fun stop() {
        locationJob?.cancel()
        locationJob = null
        session.stop()
        voice.release()
        context.stopService(Intent(context, NavigationService::class.java))
    }

    fun setMuted(muted: Boolean) {
        settings.update { it.copy(voiceMuted = muted) }
        session.setMuted(muted)
    }

    /** Location access was just granted: fixes start flowing. */
    fun onPermissionChanged() {
        location.onPermissionChanged()
    }
}
