package org.openwebmap.app.nav

import android.content.Context
import org.openwebmap.app.core.nav.parkedOnArrival
import org.openwebmap.app.core.nav.parkedOnEnd
import android.content.Intent
import android.util.Log
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import org.openwebmap.app.core.api.AlongPlace
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.CarFuel
import org.openwebmap.app.core.model.FollowedTrack
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.nav.GpsProblem
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.NavigationSession
import org.openwebmap.app.core.nav.Simulation
import org.openwebmap.app.core.nav.StopPreview
import org.openwebmap.app.core.nav.VoiceMode
import org.openwebmap.app.core.outing.OutingSettings
import org.openwebmap.app.data.Settings
import org.openwebmap.app.location.GUIDANCE_MAX_ACCURACY_M
import org.openwebmap.app.location.GUIDANCE_MAX_AGE_MS
import org.openwebmap.app.location.LocationProvider
import org.openwebmap.app.location.ageMs

/** What the phone planned, independent of reroutes, passed stops and the activity's lifetime. */
class PhonePlan(
    val from: Place?, val via: List<Place>, val to: Place,
    val routes: List<Route>, val selectedRoute: Int, val routesFrom: LngLat?, val routeServer: String?,
    val linkOptions: RouteOptions?, val linkFuel: CarFuel?, val tripOnly: Boolean, val track: FollowedTrack?,
    val tripTime: Long?, val arriveBy: Boolean, val outing: OutingSettings?,
)

/**
 * Starts and ends navigation for the phone and the car screen alike: the one session, the
 * device's position fed into it, and the foreground service that keeps both alive while the
 * app is not on the phone's screen.
 */
class NavigationController(
    private val context: Context,
    private val scope: CoroutineScope,
    private val session: NavigationSession,
    private val location: LocationProvider,
    private val voice: TtsVoice,
    private val settings: Settings,
    private val recorder: DriveRecorder,
) {
    val state: StateFlow<NavState?> get() = session.state
    var phonePlan: PhonePlan? = null
        private set
    private var locationJob: Job? = null

    /** Car screens connected: they need the position while the phone shows something else. */
    private val carSessions = MutableStateFlow(0)

    /** Bumped when location access changes, so the need for the service is looked at again. */
    private val permission = MutableStateFlow(0)

    /** A live location share runs: it needs the positions with the app in the background too. */
    private val liveSharing = MutableStateFlow(false)

    /** Whether the service shows the share (no trip under way). */
    val sharingLive: StateFlow<Boolean> get() = liveSharing

    fun setLiveSharing(on: Boolean) {
        liveSharing.value = on
    }

    /**
     * Whether the foreground service should run: during a trip by GPS (until arrival) and
     * while a car screen is connected. Android counts an app that is only on the car's screen
     * as in the background, where it gets no positions without such a service.
     */
    val serviceWanted: StateFlow<Boolean> = combine(session.state, carSessions, permission, liveSharing) { nav, cars, _, live ->
        location.hasPermission && (cars > 0 || live || (nav != null && !nav.simulated && !nav.arrived))
    }.stateIn(scope, SharingStarted.Eagerly, false)

    private val _serviceRefused = MutableStateFlow(false)

    /**
     * Android did not let the service start (begun from the background, e.g. from the car with
     * the phone locked): navigation only runs while the app is on the phone's screen.
     */
    val serviceRefused: StateFlow<Boolean> = _serviceRefused.asStateFlow()

    /** No voice on this device for the language: directions are shown, not spoken. */
    val voiceUnavailable: StateFlow<Boolean> get() = voice.unavailable

    /** The service is in the foreground (it says so itself, and when it is gone). */
    private var serviceRunning = false

    private fun startService() {
        try {
            ContextCompat.startForegroundService(context, Intent(context, NavigationService::class.java))
        } catch (e: RuntimeException) {
            // Android 12+: not from the background (the car asked while the phone is locked)
            Log.w("OpenWebMap", "navigation service not started", e)
            onServiceRefused()
        }
    }

    fun onServiceStarted() {
        serviceRunning = true
        _serviceRefused.value = false
    }

    fun onServiceStopped() {
        serviceRunning = false
    }

    /** Android said no, here or inside the service (no location access in the background). */
    fun onServiceRefused() {
        serviceRunning = false
        _serviceRefused.value = serviceWanted.value
    }

    /**
     * Tries the service again if it is wanted and not running: called when the app comes to
     * the phone's screen (from where Android allows the start) and when location comes back.
     */
    fun retryService() {
        if (serviceWanted.value && !serviceRunning) startService()
    }

    /**
     * Notifications were just allowed: the running service shows its notification again (it
     * was posted while they were not, and would only return with the next change of the turn).
     */
    fun onNotificationsAllowed() {
        if (serviceWanted.value && serviceRunning) startService()
    }

    init {
        scope.launch {
            serviceWanted.collect { wanted -> if (wanted) startService() else _serviceRefused.value = false }
        }
        // arrived: the trip stays on the screen until it is ended, but nothing tracks the
        // position any more
        scope.launch {
            session.state.map { it?.arrived == true }.distinctUntilChanged().collect { arrived ->
                if (arrived) {
                    locationJob?.cancel()
                    locationJob = null
                    // arrived by car or motorbike: remember where it is parked
                    session.state.value?.let { parkedOnArrival(it, System.currentTimeMillis()) }?.let { spot -> settings.update { it.copy(parked = spot) } }
                }
            }
        }
    }

    fun start(
        route: Route,
        waypoints: List<Place>,
        options: RouteOptions,
        fastestTimeS: Double? = null,
        simulation: Simulation? = null,
        phonePlan: PhonePlan? = null,
    ) {
        this.phonePlan = phonePlan
        val mode = settings.prefs.value.voiceMode
        // (a trip may take the place of another one)
        recorder.end()
        session.start(route, waypoints, options, fastestTimeS, simulation, voiceMode = mode)
        if (settings.prefs.value.recordDrives && simulation == null) recorder.begin(session.state)
        if (mode == VoiceMode.ALERTS_ONLY) voice.prepare()
        locationJob?.cancel()
        locationJob = if (simulation != null) null else scope.launch {
            launch {
                location.fixes.collect { fix ->
                    // not a position remembered from earlier (it could announce a turn, or the
                    // arrival, before GPS has found the car), and not a vague one (a cell tower)
                    val usable = fix.ageMs() <= GUIDANCE_MAX_AGE_MS && (fix.accuracyM ?: 0.0) <= GUIDANCE_MAX_ACCURACY_M
                    if (usable) session.onFix(fix)
                }
            }
            // access can be taken away (or location switched off) in the middle of a trip
            while (true) {
                val problem = when {
                    // approximate access is not enough to guide by (its positions are
                    // dropped as too vague): say what is missing instead of "waiting for GPS"
                    !location.hasPrecisePermission -> GpsProblem.DENIED
                    !location.isEnabled -> GpsProblem.UNAVAILABLE
                    else -> null
                }
                val shown = session.state.value?.gps
                if (problem != null) session.setGpsProblem(problem)
                else if (shown == GpsProblem.DENIED || shown == GpsProblem.UNAVAILABLE) {
                    // allowed again, but there is no position yet: "waiting" until a fix clears it
                    session.setGpsProblem(GpsProblem.WAITING)
                    // location is back: so may be the service that needs it
                    retryService()
                }
                delay(3_000)
            }
        }
    }

    fun stop() {
        phonePlan = null
        // ended near the destination by car: that's where it's parked
        session.state.value?.let { parkedOnEnd(it, System.currentTimeMillis()) }?.let { spot -> settings.update { it.copy(parked = spot) } }
        locationJob?.cancel()
        locationJob = null
        recorder.end()
        session.stop()
        voice.release()
    }

    /** Adds a stop to the trip being driven (see `NavigationSession.addStop`). */
    suspend fun addStop(stop: Place, alongM: Double? = null, measuredOn: Route? = null): Boolean =
        session.addStop(stop, alongM, measuredOn)

    fun setVoiceMode(mode: VoiceMode) {
        settings.update {
            if (mode == VoiceMode.MUTED) it.copy(voiceMuted = true)
            else it.copy(voiceMuted = false, alertsOnly = mode == VoiceMode.ALERTS_ONLY)
        }
        session.setVoiceMode(mode)
        if (mode == VoiceMode.ALERTS_ONLY && state.value != null) voice.prepare()
    }

    /** The car's single button toggles the chosen guidance on and off. */
    fun toggleMute() {
        val current = state.value ?: return
        setVoiceMode(if (current.muted) settings.prefs.value.unmutedMode else VoiceMode.MUTED)
    }

    suspend fun previewStop(found: AlongPlace, route: Route) = session.previewStop(found, route)

    fun acceptStop(plan: StopPreview) = session.acceptStop(plan)

    /** The answer to "Were you at the bakery?" (`NavState.question`). */
    fun answerStop(stop: Place, visited: Boolean) = session.answerStop(stop, visited)

    fun backToOldRoute() = session.backToOldRoute()

    /** Location access was just granted: fixes start flowing. */
    fun onPermissionChanged() {
        location.onPermissionChanged()
        permission.update { it + 1 }
    }

    /** A car screen connected or went away (each connect is matched by one disconnect). */
    fun onCarConnected() = carSessions.update { it + 1 }
    fun onCarDisconnected() = carSessions.update { maxOf(0, it - 1) }
}
