package org.openwebmap.app.core.nav

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.AlongPlace
import org.openwebmap.app.core.api.MISSED_STOP_M
import org.openwebmap.app.core.api.Router
import org.openwebmap.app.core.api.RoutingException
import org.openwebmap.app.core.api.SpeedLimit
import org.openwebmap.app.core.api.StopTime
import org.openwebmap.app.core.api.TrafficApi
import org.openwebmap.app.core.api.eventOnRoute
import org.openwebmap.app.core.api.snapAhead
import org.openwebmap.app.core.api.speedLimitAt
import org.openwebmap.app.core.api.stopShapeIndices
import org.openwebmap.app.core.api.staysS
import org.openwebmap.app.core.api.timesAhead
import org.openwebmap.app.core.api.visitsOf
import org.openwebmap.app.core.api.waits
import org.openwebmap.app.core.geo.LineIndex
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.geo.bearingDeg
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.model.CongestionSpan
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Lane
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Visit
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.SpeedLimitSpan
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TunnelEdge
import org.openwebmap.app.core.model.TrafficEventKind
import org.openwebmap.app.core.text.latinText
import org.openwebmap.app.core.text.AppStrings
import org.openwebmap.app.core.text.eventTitle
import org.openwebmap.app.core.text.distanceReading
import org.openwebmap.app.core.text.spokenInstruction
import org.openwebmap.app.core.text.tidyInstruction
import org.openwebmap.app.core.text.withDistance
import org.openwebmap.app.core.text.withOneLanguage
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min

/*
 * Turn-by-turn navigation: one session for the phone and the car screen. It follows the web
 * app's nav/Navigation.tsx rule for rule (same distances, same announcements, same live
 * traffic checks), without any Android class, so it runs in unit tests on virtual time.
 */

const val OFF_ROUTE_M = 50.0
/** After a way round a closure was turned down for its turn-off being too close: ask again soon. */
private const val CLOSURE_RECHECK_MS = 30_000L

/** A direction of travel is one from this speed on (below it a phone's compass says little). */
private const val HEADING_MIN_MPS = 3.0

/** The car's direction of travel, where the fix knows one. */
internal fun Fix.heading(): Double? = bearingDeg?.takeIf { (speedMps ?: 0.0) >= HEADING_MIN_MPS }

/** After "taking a faster route", the next turn waits its turn to be said instead of cutting in. */
private const val NOTICE_SPEECH_MS = 8_000L
private val RETRY_MS = longArrayOf(5_000, 10_000, 20_000, 40_000, 60_000)

/** Traffic reports on the route are looked up again this often while driving. */
private const val INCIDENTS_REFRESH_MS = 120_000L

/** The closures around the route (`CLOSURES_AROUND_M`) are looked up again this often: they are planned. */
private const val CLOSURES_AROUND_REFRESH_MS = 600_000L

/** How often a faster way is looked for (sooner in the simulation, to try it out). */
private const val FASTER_CHECK_MS = 180_000L
private const val FASTER_CHECK_SIMULATED_MS = 20_000L

/** How long "Faster route found" stays on the screen: time to read it and to go back. */
private const val FASTER_NOTICE_MS = 30_000L

/** The lanes of the next maneuver are shown from this far before it (web: Navigation.tsx). */
private const val LANES_SHOWN_M = 2_000.0

/** No fix for this long (tunnel, indoors, no satellites yet) is told to the driver. */
private const val GPS_WAITING_MS = 15_000L

enum class VoiceMode { FULL, ALERTS_ONLY, MUTED }

/** What speaks the instructions (Android: TextToSpeech with audio focus). */
interface Voice {
    /** `interrupt` false: after what is being said (a notice must not cut a turn short). */
    fun speak(text: String, interrupt: Boolean)
    val isSpeaking: Boolean
    fun stop()
}

data class Progress(
    val snap: Snap,
    /** The maneuver coming up (the arrival at the end). */
    val next: Maneuver?,
    val nextIndex: Int,
    /** The one after it, for "then …". */
    val after: Maneuver?,
    val distanceToNextM: Double,
    val remainingM: Double,
    /** Driving time. For the destination ETA use NavState.remainingS. */
    val remainingS: Double,
    /** Direction of the route at the position. */
    val bearingDeg: Double,
    /** Along the route since the start of the previous turn, excluding the departure. */
    val sinceTurnM: Double = Double.POSITIVE_INFINITY,
) {
    val onRoute: Boolean get() = snap.distanceM <= OFF_ROUTE_M
}

enum class RouteStatus { READY, REROUTING, FAILED }

/**
 * What a screen may show of the next turn. The phone, the car and the notification follow the
 * same rule: a turn with its distance only while positions come and the route is the one
 * being driven.
 */
enum class TurnShown {
    /** The next turn and how far it is. */
    LIVE,

    /** No position for a while (a tunnel): the turn of the last one, said to be that, without a distance. */
    LAST_KNOWN,

    /** A good position beside the route (a car park, a square): "make your way to the route". */
    TO_ROUTE,

    /** Arrived, a vague position beside the route, a new route on its way, or no position to come by itself. */
    NONE,
}

/** Why there is no position: access refused, location switched off, or none for a while. */
enum class GpsProblem { DENIED, UNAVAILABLE, WAITING }

sealed interface NavNotice {
    /** Switched to a route that is this much faster with the traffic of now. */
    data class Faster(val savingS: Double) : NavNotice

    /** Switched to a route round a closure ahead. */
    data object ClosedAhead : NavNotice
}

/** Simulated GPS along the route, for trying navigation out at a desk. */
data class Simulation(
    /** Leave the route once (150 m sideways from the 6th second on) to test rerouting. */
    val offRoute: Boolean = false,
    /** Times the route's own average speed. */
    val speedup: Double = 4.0,
)

/** Drawing only. Never count an estimated position towards turns, reroutes or arrival. */
data class TunnelRide(val exitM: Double, val speedMps: Double)

/** The last position can be just short of the portal. Follow only connected
 * edges at the entry speed capped by the lowest limit ahead (web: ride.ts). */
internal fun tunnelRide(edges: List<TunnelEdge>, alongM: Double, speedMps: Double?): TunnelRide? {
    if (speedMps != null && speedMps < 2) return null
    var exitM = alongM
    var speed = speedMps ?: Double.POSITIVE_INFINITY
    for (edge in edges) {
        if (edge.toM <= exitM) continue
        val gap = if (exitM == alongM) max(15.0, 2 * (speedMps ?: 0.0)) else 1.0
        if (edge.fromM > exitM + gap) break
        exitM = edge.toM
        if (edge.kph != null) speed = min(speed, edge.kph / 3.6)
    }
    return if (exitM > alongM && speed.isFinite()) TunnelRide(exitM, speed) else null
}

/** An automatic charge can outlast the route it was planned on (adding a stop while parked). */
data class ChargingBreak(val at: LngLat, val ms: Long, val until: Long? = null) {
    fun leftMs(now: Long): Long = until?.let { (it - now).coerceIn(0, ms) } ?: ms
}

data class NavState(
    val route: Route,
    val waypoints: List<Place>,
    val options: RouteOptions,
    val fix: Fix? = null,
    val progress: Progress? = null,
    /** Stays set once the end of the route was reached, until navigation is ended. */
    val arrived: Boolean = false,
    val status: RouteStatus = RouteStatus.READY,
    val gps: GpsProblem? = null,
    val voiceMode: VoiceMode = VoiceMode.FULL,
    /** The limit at the current position, as soon as its part of the route is known. */
    val speedLimit: SpeedLimit? = null,
    val tunnels: List<TunnelEdge> = emptyList(),
    /**
     * The lanes before the next maneuver, where some are wrong for it (motorised modes, within
     * `LANES_SHOWN_M` of it, while following the route; web: Navigation.tsx `lanes`).
     */
    val lanes: List<Lane>? = null,
    /** The nearest traffic report ahead on the route. */
    val ahead: EventAhead? = null,
    val notice: NavNotice? = null,
    /** The route the faster one took the place of, as long as the notice of it is shown. */
    val oldRoute: OldRoute? = null,
    /** Busy stretches of the route now, for colouring its line. */
    val congestion: List<CongestionSpan> = emptyList(),
    val simulated: Boolean = false,
    /** A named landmark at the next turn ("at Aral"), from the map's POIs (web: Navigation.tsx `useLandmark`). */
    val landmark: String? = null,
    /**
     * The route asked for is the first one from where the car is, for a trip planned from
     * elsewhere: not a detour ("Recalculating"), the way to the trip ("Route from your
     * location"; web: Navigation.tsx `toTrip`).
     */
    val toTrip: Boolean = false,
    /** How many of the stops are still to come. */
    val stopsAhead: Int = max(0, waypoints.size - 2),
    val charge: ChargingBreak? = null,
    /** The steps shown and spoken. Keep the route itself for the lookups tied to it. */
    val maneuvers: List<Maneuver> = route.maneuvers,
    /**
     * "Were you at the bakery?": a stop the car may have been at without a position. It stays in
     * the trip until the driver answers (`NavigationSession.answerStop`; web: guide.ts `question`).
     */
    val question: Place? = null,
) {
    val muted: Boolean get() = voiceMode == VoiceMode.MUTED

    /** The route as the rules get it: with the steps that are shown and spoken. */
    internal val guidance: Route get() = route.copy(maneuvers = maneuvers)

    private val drivingS: Double get() = progress?.remainingS ?: route.timeS

    /**
     * What is left of the old route, while the car can simply stay on it: see `backToOldRoute`. Not
     * while a stop is in doubt: that rest may not lead there.
     */
    val wayBack: Route? by lazy {
        val p = progress?.takeIf { it.onRoute && !arrived && status == RouteStatus.READY && gps == null && question == null }
        if (oldRoute == null || p == null) null
        else wayBack(oldRoute, route, p.snap.alongM, p.remainingS, stopsBehind, fix?.speedMps)
    }

    internal val stopsBehind: Int get() = max(0, waypoints.size - 2) - stopsAhead

    internal val electric: Boolean get() = route.mode.motorised && options.electric

    /** Future stops only. A reroute starts partway through the trip with an unknown battery level. */
    val chargingMinutesLeft: Int
        get() = if (electric) waypoints.dropLast(1).takeLast(stopsAhead).sumOf { it.chargingMinutes } else 0

    val remainingS: Double get() = remainingAt(System.currentTimeMillis())

    fun remainingAt(now: Long): Double =
        if (arrived) 0.0 else drivingS + chargingMinutesLeft * 60 + (charge?.leftMs(now) ?: 0L) / 1000.0

    /** What the trip does at each of these waypoints. */
    fun visitsAt(places: List<Place>): List<Visit?> = visitsOf(places, electric)

    /** When the trip is at the stops still ahead and the destination, from here (the first one). */
    fun timesAhead(now: Long): List<StopTime> = timesAhead(drivingS, route.legTimesS, visitsAt(waypoints), stopsAhead, now)

    /** When it arrives: what is left to drive and to charge, and the stays at the stops ahead. */
    fun arrivesAt(now: Long): Long =
        if (arrived) now else timesAhead(now + (charge?.leftMs(now) ?: 0L)).last().arrive

    /** The signs here say miles per hour. */
    val mph: Boolean get() = speedLimit?.mph ?: (progress?.snap?.let { snap -> route.mph.any { snap.index in it } } == true)

    /** Typing on the phone requires a current, stationary fix. Unknown speed is not zero. */
    val canSearchStops: Boolean
        get() = route.mode.motorised && !arrived && status == RouteStatus.READY && gps == null &&
            progress?.onRoute == true && fix?.speedMps?.let { it in 0.0..0.5 } == true

    val tunnelRide: TunnelRide?
        get() {
            if (simulated || arrived || status != RouteStatus.READY || (gps != null && gps != GpsProblem.WAITING)) return null
            if (progress?.onRoute != true || fix == null || (fix.accuracyM ?: 0.0) >= OFF_ROUTE_M) return null
            return tunnelRide(tunnels, progress.snap.alongM, fix.speedMps)
        }

    val turnShown: TurnShown
        get() = when {
            arrived || status != RouteStatus.READY || progress?.next == null -> TurnShown.NONE
            // the turn of the last position, if that was on the route
            gps == GpsProblem.WAITING -> if (progress.onRoute) TurnShown.LAST_KNOWN else TurnShown.NONE
            gps != null -> TurnShown.NONE
            progress.onRoute -> TurnShown.LIVE
            // Beside the route the nearest turn is one of a road the car is not on. With a
            // good position that is a place to say where to go (the start of a trip in a
            // car park); a vague one may be anywhere.
            (fix?.accuracyM ?: 0.0) < OFF_ROUTE_M -> TurnShown.TO_ROUTE
            else -> TurnShown.NONE
        }

    /** Where to draw the position: on the route while the driver is on it. */
    val position: LngLat?
        get() = progress?.takeIf { it.onRoute }?.snap?.point ?: fix?.lngLat

    val destination: Place? get() = waypoints.lastOrNull()

    /** Straight line left at the end of guidance, with the same threshold as in planning. */
    val destinationGapM: Double? get() = route.destinationGapM(destination)

    /** Which side the destination is on, from Valhalla's arrival maneuver. */
    val arrivalSide: Side?
        get() = when (maneuvers.lastOrNull()?.type) {
            5 -> Side.RIGHT
            6 -> Side.LEFT
            else -> null
        }
}

internal fun Route.destinationGapM(destination: Place?): Double? {
    val end = shape.lastOrNull() ?: return null
    return destination?.let { distanceM(end, it.lngLat) }?.takeIf { it >= MISSED_STOP_M }
}

// The router's last turn can already say "You have arrived" or name a side of the road.
// Give the phone, notification, car and voice the same neutral step on approach.
private fun Route.guidanceSteps(destination: Place?, strings: AppStrings): List<Maneuver> {
    val last = maneuvers.lastOrNull() ?: return maneuvers
    if (!last.isArrival || destinationGapM(destination) == null) return maneuvers
    return maneuvers.mapIndexed { i, step ->
        when (i) {
            // The previous spoken prompt can already include "Then you will arrive".
            maneuvers.lastIndex - 1 -> step.copy(verbalPre = step.verbalAlert)
            maneuvers.lastIndex -> step.copy(type = 4, instruction = strings.routeEnd, verbalPre = null, verbalAlert = null)
            else -> step
        }
    }
}

enum class Side { LEFT, RIGHT }

/** A proposed drive, kept separate from guidance until the driver chooses it. */
class StopPreview internal constructor(
    internal val original: Route,
    internal val reached: Int,
    internal val waypoints: List<Place>,
    val route: Route,
    val addedS: Double,
)

class NavigationSession(
    /** Main-thread scope that outlives the screens (the application's). */
    private val scope: CoroutineScope,
    private val router: Router,
    private val traffic: TrafficApi,
    private val strings: AppStrings,
    private val voice: Voice,
    /**
     * What was heard of the traffic around the trip, for while nothing is heard: the closures
     * hold until their end, a jam's report for a while. The phone's router avoids its closures.
     */
    private val known: KnownTraffic = KnownTraffic(),
    /**
     * Whether routes come with the traffic of now. False while the app is offline (routes are
     * the phone's own, see `RoutingHttp`): then nothing is known that could make another way
     * faster, and asking the phone's router every few minutes only costs battery. Only a
     * closure ahead that is still known of is a reason to ask it (it avoids those).
     */
    private val trafficKnown: () -> Boolean = { true },
    /** The rules of a drive: the ones before they moved to Rust, until both have been compared. */
    private val rulesOf: (Route, List<Place>) -> DriveRules = ::OldDrive,
) {
    private val _state = MutableStateFlow<NavState?>(null)

    /** The map's POIs, for a landmark at the next turn: the phone's or the car's map, while one is there. */
    var landmarks: LandmarkLookup? = null

    // the landmark of which turn, what it is, and how often it was looked for (from afar, 400 m, 150 m)
    private var landmarkKey: String? = null
    private var landmarkName: String? = null
    private var landmarkAsked = 0

    /** The landmark at the next turn; looked for again as the car comes closer (the tiles around it may still have been loading). */
    private fun landmarkAt(route: Route, progress: Progress): String? {
        // (a route's id is not unique across trips: "live-1" of the next trip is another route)
        val key = "${route.id}:${System.identityHashCode(route.shape)}:${progress.nextIndex}"
        if (key != landmarkKey) {
            landmarkKey = key
            landmarkName = null
            landmarkAsked = 0
        }
        val d = progress.distanceToNextM
        val stage = if (d < 150) 2 else if (d < 400) 1 else 0
        if (landmarkName == null && stage >= landmarkAsked) {
            landmarkAsked = stage + 1
            val at = landmarkSpot(route, progress.next.takeIf { progress.nextIndex >= 0 }) ?: return null
            landmarkName = nearestLandmark(landmarks?.poisNear(at, LANDMARK_M).orEmpty(), at)
        }
        return landmarkName
    }

    /** Null while not navigating. */
    val state: StateFlow<NavState?> = _state.asStateFlow()

    private var sessionJob: Job? = null
    private var routeJob: Job? = null
    private var rerouteJob: Job? = null
    private var noticeJob: Job? = null

    /** Null while not navigating. */
    private var rules: DriveRules? = null

    /**
     * How many of the trip's intermediate stops are reached on the current route: what a reroute
     * leaves out. Reached stays reached, also after turning round, and a stop told as reached is not
     * driven back to.
     */
    private var reachedStops = 0

    /** The stop last asked about: asked aloud once. */
    private var askedAbout: LngLat? = null

    /** A turn prompt is queued behind what is being said (see NOTICE_SPEECH_MS). */
    private var queueTurns = false

    /** The trip's waypoints when a new route was asked for: back on the route, they hold again. */
    private var plannedWaypoints: List<Place>? = null
    private var speedLimits: List<SpeedLimitSpan>? = null
    private var laneMap: Map<Int, List<Lane>>? = null

    /** The traffic reports on the route. */
    private var onRoute: List<TrafficEvent> = emptyList()

    /** When the route's busy stretches were last heard of (`known`'s clock); null: not yet. */
    private var congestionAtMs: Long? = null

    // per trip
    /** How much slower the route the driver chose was than the fastest one at the start. */
    private var chosenGapS = 0.0
    private var choseAlternative = false
    private var retries = 0
    private var routeCounter = 0
    private var fixSeq = 0L

    val isActive: Boolean get() = _state.value != null

    /**
     * Starts navigating `route` (ending a trip in progress). `fastestTimeS`: the time of the
     * fastest route offered when the driver picked this one, if it was another.
     */
    fun start(
        route: Route,
        waypoints: List<Place>,
        options: RouteOptions,
        fastestTimeS: Double? = null,
        simulation: Simulation? = null,
        voiceMode: VoiceMode = VoiceMode.FULL,
    ) {
        // a trip replacing a trip: straight from one to the other, without a moment of "no
        // trip" in between (listeners would report an end and a start, screens would close)
        cancelJobs()
        if (_state.value != null) voice.stop()
        chosenGapS = fastestTimeS?.let { max(0.0, route.timeS - it) } ?: 0.0
        choseAlternative = fastestTimeS != null
        retries = 0
        askedAbout = null
        val state = NavState(
            route, waypoints, options, voiceMode = voiceMode, simulated = simulation != null,
            maneuvers = route.guidanceSteps(waypoints.lastOrNull(), strings),
        )
        _state.value = state
        sessionJob = scope.launch {
            launch { watchGps() }
            if (simulation != null) launch { simulate(simulation) }
        }
        rules = rulesOf(state.guidance, waypoints)
        beginRoute()
    }

    fun stop() {
        cancelJobs()
        if (_state.value != null) voice.stop()
        _state.value = null
    }

    private fun cancelJobs() {
        sessionJob?.cancel()
        routeJob?.cancel()
        rerouteJob?.cancel()
        noticeJob?.cancel()
        // its timer is gone with the notice
        queueTurns = false
        rules?.close()
        rules = null
        sessionJob = null
    }

    fun setVoiceMode(mode: VoiceMode) {
        val current = _state.value ?: return
        if (mode == current.voiceMode) return
        // Clear queued directions too, including while the speech engine is starting.
        if (mode == VoiceMode.MUTED || current.voiceMode == VoiceMode.FULL) voice.stop()
        _state.value = current.copy(voiceMode = mode)
    }

    /** From the device: location access refused or switched off (null: fine again). */
    fun setGpsProblem(problem: GpsProblem?) {
        _state.update { it?.copy(gps = problem, speedLimit = it.speedLimit.takeIf { problem == null }) }
    }

    /** Alerts are traffic reports, restrictions and traffic-driven route changes. Valhalla's
     * verbalAlert is an early turn instruction, so it follows ordinary guidance. */
    private fun say(text: String?, interrupt: Boolean = true, alert: Boolean = false) {
        val mode = _state.value?.voiceMode ?: return
        if (mode == VoiceMode.MUTED || (mode == VoiceMode.ALERTS_ONLY && !alert) || text.isNullOrBlank()) return
        // (a landmark or a stop may have a name in letters the voice doesn't read)
        voice.speak(latinText(text), interrupt)
    }

    private fun NavState.limitAt(position: Progress?): SpeedLimit? {
        if (position?.onRoute != true || status != RouteStatus.READY || gps != null || arrived) return null
        return speedLimits?.let { speedLimitAt(it, position.snap.alongM) }
    }

    private fun beginRoute() {
        // Restarting the same trip before the first fix can leave an equal, older route
        // in StateFlow. The traffic jobs check identity against that stored instance.
        val current = _state.value ?: return
        val route = current.route
        landmarkKey = null
        reachedStops = 0
        plannedWaypoints = null
        speedLimits = null
        laneMap = null
        onRoute = emptyList()
        congestionAtMs = null
        routeJob?.cancel()
        routeJob = if (!route.mode.motorised) null else scope.launch {
            launch {
                try {
                    router.speedLimits(route) { limits, tunnels ->
                        val s = _state.value ?: return@speedLimits
                        if (s.route !== route) return@speedLimits
                        speedLimits = limits
                        // The fix may have come first. Use its snap without counting it again
                        // towards a reroute or repeating a spoken instruction.
                        val limit = s.limitAt(s.progress)
                        _state.value = s.copy(speedLimit = limit?.takeIf { it.known } ?: s.speedLimit, tunnels = tunnels)
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // Keep the pieces already matched.
                }
            }
            launch {
                laneMap = try {
                    router.lanes(route)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
            }
            launch {
                val line = LineIndex(route.shape)
                // when the closures around the route were last looked up (`known`'s clock)
                var aroundAtMs: Long? = null
                while (true) {
                    if (!trafficKnown()) {
                        // offline: what still holds of what was heard (also on a route the
                        // phone found meanwhile, round the closures it knows of)
                        if (_state.value?.route === route) {
                            setReports(known.usable().filter { it.active && it.kind != TrafficEventKind.ROADWORKS && eventOnRoute(it, line) })
                            dropStale()
                        }
                        delay(INCIDENTS_REFRESH_MS)
                        continue
                    }
                    // a failed lookup keeps the last answer
                    try {
                        val found = traffic.eventsOnRoute(line)
                        known.remember(found)
                        if (trafficKnown() && _state.value?.route === route) setReports(found)
                    } catch (_: ApiException) {
                    }
                    // the closures a detour could run into, for when the phone has to find it
                    if (aroundAtMs.let { it == null || known.now() - it >= CLOSURES_AROUND_REFRESH_MS }) {
                        try {
                            known.rememberClosuresAround(line, CLOSURES_AROUND_M.toDouble(), traffic.closuresAround(route.shape, CLOSURES_AROUND_M))
                            aroundAtMs = known.now()
                        } catch (_: ApiException) {
                        }
                    }
                    try {
                        val spans = router.congestion(route)
                        // gone offline while asking: not drawn again
                        if (trafficKnown()) {
                            congestionAtMs = known.now()
                            _state.update { if (it?.route === route) it.copy(congestion = spans) else it }
                        }
                    } catch (_: ApiException) {
                    }
                    delay(INCIDENTS_REFRESH_MS)
                }
            }
            launch { lookForFasterWay(route) }
        }
    }

    /**
     * The app went offline (or online). Offline, what was heard of the traffic stays only while
     * it holds: a closure until its end, a jam's report and the busy stretches for
     * `LIVE_REPORT_KEEP_MS`. What no longer does goes at once, not with the next position (a
     * tunnel has none).
     */
    fun onTrafficKnownChanged() {
        if (trafficKnown()) return
        dropStale()
    }

    private fun setReports(reports: List<TrafficEvent>) {
        onRoute = reports
        rules?.reports(reports)
    }

    /** Of the reports heard of only what still holds. */
    private fun keepHolding() {
        val held = onRoute.filter { known.holds(it.id) }
        if (held.size < onRoute.size) setReports(held)
    }

    /** Offline: drops what was heard of the traffic and no longer holds. */
    private fun dropStale() {
        keepHolding()
        val kept = onRoute.mapTo(HashSet()) { it.id }
        val jamsOld = congestionAtMs.let { it == null || known.now() - it > LIVE_REPORT_KEEP_MS }
        _state.update { s ->
            if (s == null) return@update null
            var out = s
            if (jamsOld && out.congestion.isNotEmpty()) out = out.copy(congestion = emptyList())
            if (out.ahead != null && out.ahead.event.id !in kept) out = out.copy(ahead = null)
            out
        }
    }

    /** A fix from the device or the simulation. */
    fun onFix(fix: Fix) {
        val before = _state.value ?: return
        fixSeq++
        val route = before.route
        // access works again; "waiting" ends with the fix
        var s = before.copy(fix = fix, gps = null)
        if (s.arrived) {
            _state.value = s
            return
        }
        if (!trafficKnown()) {
            // offline: of the reports and the jams heard of, only what still holds, from this
            // position on (not only from the next look in two minutes)
            keepHolding()
            if (s.congestion.isNotEmpty() && congestionAtMs.let { it == null || known.now() - it > LIVE_REPORT_KEEP_MS }) {
                s = s.copy(congestion = emptyList())
            }
        }
        val rules = rules ?: return
        val heldBefore = rules.doubt.held
        val answer = rules.moved(fix, asking = s.status != RouteStatus.READY, Speech(s.voiceMode, voice.isSpeaking, known.now()))
        val progress = answer.progress
        // Guidance belongs to the road the car is on: beside the route, and while a new one
        // is asked for, the progress is only the nearest spot on a road it may not be on.
        // Its turns are then not spoken, and its traffic and speed limit not shown.
        val guided = progress != null && progress.onRoute && s.status == RouteStatus.READY
        s = s.copy(
            progress = progress,
            ahead = answer.ahead.takeIf { guided },
            speedLimit = s.limitAt(progress),
            lanes = progress?.takeIf { guided && it.distanceToNextM < LANES_SHOWN_M }?.let { p -> laneMap?.get(p.nextIndex) },
            landmark = progress?.takeIf { guided }?.let { landmarkAt(route, it) },
        )
        // the trip the stops are counted on, also while a new route is asked for
        val trip = plannedWaypoints ?: s.waypoints
        val reachedBefore = reachedStops
        reachedStops = answer.reached
        s = s.copy(
            stopsAhead = max(0, s.stopsAhead - (reachedStops + rules.doubt.held - reachedBefore - heldBefore)),
            question = stopInDoubt(trip),
            charge = chargingBreak(s, trip, reachedBefore, progress, fix),
        )
        if (DriveEvent.Arrived in answer.events) {
            s = s.copy(arrived = true, ahead = null, notice = null, oldRoute = null)
            routeJob?.cancel()
            rerouteJob?.cancel()
        }
        _state.value = s
        for (event in answer.events) act(event, s, trip, answer.events)
        askAboutStop()
    }

    /** The stop to ask the driver about: the next one of this trip, if the car may have been there. */
    private fun stopInDoubt(trip: List<Place>): Place? =
        if (rules?.doubt?.any == true) trip.dropLast(1).getOrNull(1 + reachedStops) else null

    /** "Were you at the bakery?", said once per stop. */
    private fun askAboutStop() {
        val stop = _state.value?.question ?: return
        if (stop.lngLat == askedAbout) return
        askedAbout = stop.lngLat
        say(strings.stopVisited(stop.name), interrupt = false)
    }

    /** The answer to `NavState.question` (nothing when that is about another stop by now). */
    fun answerStop(stop: Place, visited: Boolean) {
        val s = _state.value ?: return
        val fix = s.fix ?: return
        val rules = rules ?: return
        if (s.question != stop) return
        val trip = plannedWaypoints ?: s.waypoints
        val behindBefore = reachedStops + rules.doubt.held
        val another = rules.answered(visited, asking = s.status != RouteStatus.READY)
        if (visited) reachedStops++
        _state.value = s.copy(
            stopsAhead = max(0, s.stopsAhead - (reachedStops + rules.doubt.held - behindBefore)),
            question = stopInDoubt(trip),
        )
        askAboutStop()
        if (!another) return
        plannedWaypoints = trip
        _state.update { it?.copy(toTrip = false) }
        reroute(tripFrom(here(fix.lngLat), trip, reachedStops), fix.heading())
    }

    private fun act(event: DriveEvent, s: NavState, trip: List<Place>, all: List<DriveEvent>) {
        // right after "taking a faster route" the turn is said after it, not instead of it
        val interrupt = !queueTurns
        when (event) {
            is DriveEvent.Turn -> {
                val m = s.maneuvers.getOrNull(event.index) ?: return
                val text = withOneLanguage(m.verbalPre ?: m.instruction, m.streetNames, strings.language)
                say(withLandmark(spokenInstruction(tidyInstruction(text, strings.language), strings), s.landmark, strings::landmarkSpoken), interrupt)
            }
            // it says how far: the same words as at the turn could make drivers turn into an
            // earlier street
            is DriveEvent.Early -> s.maneuvers.getOrNull(event.index)?.let { m ->
                val text = m.verbalAlert ?: return
                say(withDistance(withOneLanguage(text, m.streetNames, strings.language), event.metres, strings), interrupt)
            }
            is DriveEvent.Report -> {
                val distance = strings.spokenDistance(distanceReading(event.metres, strings.distanceUnits))
                val road = event.report.road
                say(
                    when {
                        !event.closed -> strings.trafficAhead(eventTitle(event.report, strings), distance)
                        road.isNullOrEmpty() -> strings.roadClosedAhead(distance)
                        else -> strings.roadClosedAheadOn(road, distance)
                    },
                    alert = true,
                )
            }
            // said also from a car park beside the route; queued behind a turn prompt of this
            // same position, not cut off by it
            is DriveEvent.Stop -> trip.getOrNull(event.index)?.let { say(strings.stopReached(it.name), interrupt = false) }
            // nothing said is cut off by the arrival ("stop reached" may still be spoken)
            DriveEvent.Arrived -> {
                val message = s.destinationGapM?.let {
                    strings.routeEndsShort(strings.spokenDistance(distanceReading(it, strings.distanceUnits)))
                } ?: strings.arrived
                say(message, interrupt = false)
            }
            DriveEvent.RejoinTrack -> say(strings.toRoute)
            is DriveEvent.LostRoute -> {
                val fix = s.fix ?: return
                val toTrip = event.why == Lost.TO_TRIP
                plannedWaypoints = s.waypoints
                _state.value = s.copy(toTrip = toTrip)
                // after a "stop reached" of this same position, not cutting it off
                say(if (toTrip) strings.routeFromHere else strings.rerouting, interrupt = all.none { it is DriveEvent.Stop })
                // From here in the direction the car drives: turned round, the router turns it
                // back or finds another way. The stops reached stay behind (and only those).
                reroute(tripFrom(here(fix.lngLat), s.waypoints, reachedStops), fix.heading())
            }
            // A new route is being asked for (or the asking failed), and the driver found the
            // way back onto this one: it holds again, whatever the router answers and also
            // when it never does (no network).
            DriveEvent.Back -> {
                rerouteJob?.cancel()
                retries = 0
                val back = s.copy(status = RouteStatus.READY, waypoints = plannedWaypoints ?: s.waypoints)
                _state.value = back.copy(speedLimit = back.limitAt(back.progress))
            }
        }
    }

    /**
     * A charger can count as reached before the last turn. Keep the break in the
     * forecast until the car leaves, without putting the stop back in a reroute.
     */
    private fun chargingBreak(s: NavState, trip: List<Place>, before: Int, progress: Progress?, fix: Fix): ChargingBreak? {
        if (!s.electric || progress == null || (fix.accuracyM ?: 0.0) >= OFF_ROUTE_M) return s.charge
        val charge = if (reachedStops > before) {
            val stop = trip[reachedStops]
            if (stop.chargingMinutes == 0) return null
            ChargingBreak(stop.lngLat, stop.chargingMinutes * 60_000L)
        } else s.charge ?: return null

        val toStop = rules?.stops?.getOrNull(reachedStops - 1)?.minus(progress.snap.alongM)
        val approaching = progress.onRoute && toStop != null && toStop in -STOP_REACHED_M..STOP_APPROACH_M
        if (!approaching && distanceM(fix.lngLat, charge.at) > STOP_NEAR_M) return null

        // From the first slow fix (web: STANDING_MPS), or on reaching it if speed is unknown.
        return if (charge.until == null && (fix.speedMps ?: 0.0) < 2.0) charge.copy(until = known.now() + charge.ms) else charge
    }

    private fun here(at: LngLat) = Place(id = "my-location", name = strings.myLocation, lngLat = at, isMyLocation = true)

    private fun reroute(waypoints: List<Place>, headingDeg: Double?) {
        val s = _state.value ?: return
        _state.value = s.copy(status = RouteStatus.REROUTING, waypoints = waypoints, speedLimit = null)
        val reachedAsked = reachedStops
        rerouteJob?.cancel()
        rerouteJob = scope.launch {
            try {
                val route = router.liveRoute(
                    waypoints.map { it.lngLat }, s.route.mode, s.options, "live-${++routeCounter}", headingDeg, reroute = true,
                    waitsS = staysS(s.visitsAt(waypoints)),
                )
                retries = 0
                // a stop reached on the detour while the router worked: not one to go back to
                if (reachedStops > reachedAsked) {
                    var now = _state.value ?: return@launch
                    // (as after a failed answer: not from where the car was before it lost its
                    // position, but once it has one again)
                    while (now.gps != null) {
                        delay(RETRY_MS[0])
                        now = _state.value ?: return@launch
                    }
                    val at = now.fix?.lngLat ?: waypoints.first().lngLat
                    reroute(tripFrom(here(at), plannedWaypoints ?: now.waypoints, reachedStops), now.fix?.heading())
                    return@launch
                }
                // (A driver who is back on the old route for good has called this request off
                // in onFix. Anything less is no reason to throw the answer away: if the car is
                // not on the new route either, the next positions ask again from where it is.)
                takeRoute(route, waypoints)
                // The only way from here is over a road closed to cars at this hour (the
                // destination lies in such a zone): better than no route, but said out loud.
                // The screens show it for as long as the route is the trip's.
                if (route.timeRestricted) say(strings.routeTimeRestricted, interrupt = false, alert = true)
                // likewise the only way over a closed road (roadworks on the one road there)
                else if (route.passesClosure) say(strings.routePassesClosure, interrupt = false, alert = true)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // no connection, or no way from here: try again from where we are then, less
                // and less often
                _state.update { it?.copy(status = RouteStatus.FAILED) }
                delay(RETRY_MS[min(retries, RETRY_MS.size - 1)])
                retries++
                var now = _state.value ?: return@launch
                // not from where the car was before it lost its position (a tunnel): wait
                // until there is one again
                while (now.gps != null) {
                    delay(RETRY_MS[0])
                    now = _state.value ?: return@launch
                }
                val at = now.fix?.lngLat ?: waypoints.first().lngLat
                // replaces this job (which ends here: nothing suspends after this call)
                // the trip as it is now: a stop reached on the detour meanwhile stays behind
                reroute(tripFrom(here(at), plannedWaypoints ?: now.waypoints, reachedStops), now.fix?.heading())
            }
        }
    }

    /**
     * Adds a stop to the trip being driven (a place found along the route), where it comes along
     * the route: before the first stop still ahead that comes later (web: alongRoute.ts
     * `insertIndex`). The new route is asked from where the car is while guidance goes on with
     * the current one, and taken when it is there, as a faster way is: driving on along the old
     * route meanwhile is no "back on the route" that would leave the stop out. False (and the
     * trip as it was) when there is no route to it, or the trip changed meanwhile. `alongM`:
     * where the search found it along the route `measuredOn` (web: the found place's `alongM`),
     * so a place on the way back of a route that doubles back is not placed on the way out; on
     * another route (a faster one taken since, a reroute) the place is placed on the current one,
     * ahead of the car. The stops still ahead count where the route reaches them (the router's leg
     * ends, as "stop reached" counts them), not where the line passes them: a stop whose entrance
     * the route comes to after a loop is not taken for one passed earlier.
     */
    suspend fun addStop(stop: Place, alongM: Double? = null, measuredOn: Route? = null): Boolean {
        val plan = routeWithStop(stop, alongM, measuredOn) ?: return false
        // a stop reached while the router worked would be driven back to: asked again without it
        if (reachedStops != plan.reached) return addStop(stop, alongM, measuredOn)
        takeRoute(plan.route, plan.waypoints)
        return true
    }

    suspend fun previewStop(found: AlongPlace, measuredOn: Route): StopPreview? {
        val s = _state.value ?: return null
        if (!s.canSearchStops || s.route !== measuredOn || found.alongM < s.progress!!.snap.alongM) return null
        return routeWithStop(found.place, found.alongM, measuredOn)
    }

    fun acceptStop(plan: StopPreview): Boolean {
        val s = _state.value ?: return false
        if (!s.canSearchStops || s.route !== plan.original || reachedStops != plan.reached) return false
        if (distanceM(s.progress!!.snap.point, plan.waypoints.first().lngLat) > STOP_REACHED_M) return false
        takeRoute(plan.route, plan.waypoints)
        return true
    }

    private suspend fun routeWithStop(stop: Place, alongM: Double?, measuredOn: Route?): StopPreview? {
        val s = _state.value ?: return null
        if (s.arrived || s.status != RouteStatus.READY) return null
        val at = s.position ?: return null
        val reachedAsked = reachedStops
        val trip = tripFrom(here(at), s.waypoints, reachedAsked)
        val carAlongM = s.progress?.takeIf { it.onRoute }?.snap?.alongM ?: 0.0
        val stopAlongM = alongM?.takeIf { measuredOn === s.route } ?: snapAhead(s.route.shape, carAlongM, stop.lngLat) ?: return null
        // before the first stop still ahead that the route reaches later (trip: here, those stops, the destination)
        val later = rules?.stops.orEmpty().drop(reachedAsked).indexOfFirst { it != null && it > stopAlongM }
        val index = if (later >= 0) later + 1 else trip.size - 1
        val waypoints = trip.toMutableList().apply { add(index, stop) }
        val route = try {
            router.liveRoute(
                waypoints.map { it.lngLat }, s.route.mode, s.options, "live-${++routeCounter}", s.fix?.heading(),
                waitsS = staysS(s.visitsAt(waypoints)), underway = true,
            )
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return null
        }
        val now = _state.value ?: return null
        // ended, rerouted or switched to a faster way meanwhile: that trip is not this one
        if (now.route !== s.route || now.status != RouteStatus.READY || now.arrived) return null
        // Compare driving time only. Planned charging breaks are unchanged.
        return StopPreview(s.route, reachedAsked, waypoints, route, route.timeS - (s.progress?.remainingS ?: s.route.timeS))
    }

    /** Goes on with another route (a reroute, or a faster way found while driving). */
    private fun takeRoute(route: Route, waypoints: List<Place>) {
        val s = _state.value ?: return
        // the fastest way now: an earlier choice of an alternative no longer holds it back
        chosenGapS = 0.0
        choseAlternative = false
        val next = s.copy(
            route = route,
            maneuvers = route.guidanceSteps(waypoints.lastOrNull(), strings),
            waypoints = waypoints,
            stopsAhead = max(0, waypoints.size - 2),
            status = RouteStatus.READY,
            progress = null,
            ahead = null,
            speedLimit = null,
            tunnels = emptyList(),
            lanes = null,
            congestion = emptyList(),
            // of the route before
            notice = s.notice.takeUnless { it is NavNotice.Faster },
            oldRoute = null,
        )
        _state.value = next
        // where we are on the new route, without waiting for the next fix
        val progress = rules?.route(next.guidance, waypoints, s.fix)
        beginRoute()
        _state.update { it?.copy(progress = progress, speedLimit = it.limitAt(progress), question = stopInDoubt(waypoints)) }
    }

    /**
     * Now and then: would the router, with the traffic of now, take another way that is
     * clearly faster, or one round a closure ahead? Then switch to it (no tap needed while
     * driving) and say so.
     */
    private suspend fun lookForFasterWay(route: Route) {
        var soon = false
        while (true) {
            val usual = if (_state.value?.simulated == true) FASTER_CHECK_SIMULATED_MS else FASTER_CHECK_MS
            delay(if (soon) min(usual, CLOSURE_RECHECK_MS) else usual)
            soon = false
            val s = _state.value ?: return
            val p = s.progress ?: continue
            if (s.fix == null || s.status != RouteStatus.READY || !p.onRoute || s.arrived) continue
            // no position right now: the last one says nothing about where the car is
            if (s.gps != null) continue
            val online = trafficKnown()
            val rules = rules ?: return
            val wants = rules.wantsOther(onPhone = !online)
            if (wants == OtherWay.NO) continue
            val reachedAsked = reachedStops
            val rest = tripFrom(here(p.snap.point), s.waypoints, reachedAsked)
            if (rest.size < 2) continue
            val remainingShape = listOf(p.snap.point) + route.shape.drop(p.snap.index + 1)
            if (remainingShape.size < 2) continue
            // both with the traffic of now: the planned times of the current route say nothing
            // about a jam that built up on it since. And with the stays ahead: a jam behind a
            // long one is gone by then, on both
            val waitsS = waits(s.timesAhead(System.currentTimeMillis()))
            val (candidate, remainingS) = try {
                coroutineScope {
                    // in the direction the route runs here: a way that starts by turning round
                    // is not one for a moving car
                    val fresh = async {
                        router.liveRoute(rest.map { it.lngLat }, route.mode, s.options, "live-${++routeCounter}", p.bearingDeg, waitsS = waitsS, underway = true)
                    }
                    val left = async {
                        try {
                            val stops = stopShapeIndices(route.maneuvers, p.snap.index)
                            // (from the end: a stop counts as reached a little before its point on the route)
                            router.liveTimeS(remainingShape, route.mode, s.options, stops, waitsS = waitsS.dropLast(1).takeLast(stops.size))
                        } catch (_: ApiException) {
                            null
                        }
                    }
                    fresh.await() to left.await()
                }
            } catch (_: RoutingException) {
                continue // no answer: keep the route, try again next time
            } catch (_: ApiException) {
                continue
            }
            val now = _state.value ?: return
            // the route changed while asking: nothing to switch
            if (now.route !== route || now.status != RouteStatus.READY || now.arrived) continue
            // gone offline (or back online) while asking: the closures and times asked with
            // are of before
            if (trafficKnown() != online) continue
            // the position was lost while asking: the answer starts where the car no longer is
            if (now.gps != null) continue
            val verdict = rules.judge(
                FoundWay(
                    shape = candidate.shape,
                    // a way that is closed to cars at this hour, or through a closure, is never one to
                    // switch to unasked
                    usable = !candidate.timeRestricted && !candidate.passesClosure,
                    // Not the times of the phone's own router (the server gave no answer): it knows no
                    // traffic, so its way only looks faster than ours with the jams of now.
                    timeS = candidate.timeS.takeUnless { candidate.onPhone || candidate.speedIncomplete || candidate.trafficIncomplete },
                    remainingS = remainingS,
                    chosenGapS = chosenGapS,
                    choseAlternative = choseAlternative,
                ),
            )
            soon = verdict == Verdict.AskSoon
            val notice = when (verdict) {
                is Verdict.Faster -> NavNotice.Faster(verdict.savingS)
                is Verdict.RoundClosure -> NavNotice.ClosedAhead
                else -> continue
            }
            // the way just looked up, as it is: asking again could bring another one.
            // This ends this job (takeRoute starts the checks for the new route).
            takeRoute(candidate, rest)
            // (one that is closed ahead is none to go back to)
            showNotice(notice, (notice as? NavNotice.Faster)?.let { OldRoute(route, s.waypoints, reachedAsked, p.snap.alongM, it.savingS) })
            say(
                if (notice is NavNotice.Faster) strings.fasterRouteSpoken(Math.round(notice.savingS / 60).toInt())
                else if (verdict == Verdict.RoundClosure(road = true)) strings.closedAheadSpoken
                else strings.closureAheadSpoken,
                interrupt = false,
                alert = true,
            )
            return
        }
    }

    /**
     * The driver wants the route from before the faster one: its rest is taken as any other route.
     * It counts as the driver's own choice, slower by what the switch had saved, so the same
     * faster way isn't taken again at the next look. False once the two have parted.
     */
    fun backToOldRoute(): Boolean {
        val s = _state.value ?: return false
        val old = s.oldRoute ?: return false
        val rest = s.wayBack ?: return false
        val here = here(s.progress!!.snap.point)
        noticeJob?.cancel()
        queueTurns = false
        takeRoute(rest, tripFrom(here, old.waypoints, old.reached + s.stopsBehind))
        chosenGapS = old.savingS
        choseAlternative = true
        // (also cuts "taking a faster route" short)
        say(strings.backToOldRoute, alert = true)
        return true
    }

    private fun showNotice(notice: NavNotice, oldRoute: OldRoute?) {
        _state.update { it?.copy(notice = notice, oldRoute = oldRoute) }
        queueTurns = true
        noticeJob?.cancel()
        noticeJob = scope.launch {
            delay(NOTICE_SPEECH_MS)
            queueTurns = false
            delay(FASTER_NOTICE_MS - NOTICE_SPEECH_MS)
            _state.update { it?.copy(notice = null, oldRoute = null) }
        }
    }

    private suspend fun watchGps() {
        var seen = fixSeq
        var quietMs = 0L
        while (true) {
            delay(5_000)
            if (fixSeq != seen) {
                seen = fixSeq
                quietMs = 0
                continue
            }
            quietMs += 5_000
            if (quietMs >= GPS_WAITING_MS) _state.update {
                if (it?.gps == null && it?.arrived == false) it.copy(gps = GpsProblem.WAITING, speedLimit = null) else it
            }
        }
    }

    /** Drives along whatever route is current; after a reroute, along the new one. */
    private suspend fun simulate(simulation: Simulation) {
        var detourDone = false
        while (true) {
            val route = _state.value?.route ?: return
            val line = cumulative(route.shape)
            val total = line.lastOrNull() ?: 0.0
            val avgSpeed = route.lengthM / max(1.0, route.timeS)
            val detour = simulation.offRoute && !detourDone
            var along = 0.0
            var tick = 0
            while (_state.value?.route === route) {
                delay(1000)
                if (_state.value?.route !== route) break
                tick++
                along = min(total, along + avgSpeed * simulation.speedup)
                val point = pointAlong(route.shape, line, along).point
                if (detour && tick >= 6) {
                    detourDone = true
                    // 150 m east of the route: well beyond the 50 m off-route threshold
                    val dLon = 150 / (111_320 * cos(point.lat * PI / 180))
                    onFix(Fix(LngLat(point.lon + dLon, point.lat), avgSpeed, 5.0))
                    continue
                }
                onFix(Fix(point, avgSpeed, 5.0))
                if (along >= total) return
            }
        }
    }
}
