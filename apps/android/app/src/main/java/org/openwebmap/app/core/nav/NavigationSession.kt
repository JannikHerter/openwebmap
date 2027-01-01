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
import org.openwebmap.app.core.api.closesRoad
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
import org.openwebmap.app.core.geo.angleDiff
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
private const val OFF_ROUTE_FIXES = 3

/** Fixes in a row back on the route that call a pending reroute off. */
private const val REJOIN_FIXES = 5

/**
 * … which together stay on one side of its line: a road that crosses the route at a shallow
 * angle is near it for a while, but wanders from one side to the other.
 */
private const val REJOIN_DRIFT_M = 10.0

/** Fixes in a row driving against the route's direction on it: the car has turned round. */
private const val WRONG_WAY_FIXES = 5

/** Against the route: this far from its direction. */
private const val WRONG_WAY_DEG = 135.0

/**
 * Back on the route: this close to it (a parallel road 25 m away is not it; "off the route" is
 * 50 m), with a position at least this good.
 */
private const val REJOIN_M = 20.0

/** Driving along the route: within this of its direction (a road that only crosses it is not). */
private const val ALONG_ROUTE_DEG = 30.0

/**
 * Back on the route is driving along it: this far onwards over the fixes that count, unless
 * one of them has a direction of travel (a car that stands where its detour crosses the old
 * route is not back on it).
 */
private const val REJOIN_ADVANCE_M = 15.0

/** Positions jitter: this much backwards is still "onwards". */
private const val REJOIN_JITTER_M = 5.0

/** After a way round a closure was turned down for its turn-off being too close: ask again soon. */
private const val CLOSURE_RECHECK_MS = 30_000L

/** A direction of travel is one from this speed on (below it a phone's compass says little). */
private const val HEADING_MIN_MPS = 3.0

/** Moved this far, the direction from where the car was says where it is going (not GPS jitter). */
private const val MOVED_M = 10.0

/** … and up to this far: beyond it, from before a gap in the positions (a tunnel), it says little. */
private const val JUMP_M = 100.0

/** After "taking a faster route", the next turn waits its turn to be said instead of cutting in. */
private const val NOTICE_SPEECH_MS = 8_000L
private const val ARRIVAL_M = 25.0

/** How far from the end of the route a fix may be to count as arrived. */
private const val ARRIVAL_RADIUS_M = 50.0

/** Fixes vaguer than this never announce arrival. */
private const val ARRIVAL_MAX_ACCURACY_M = 100.0
private val RETRY_MS = longArrayOf(5_000, 10_000, 20_000, 40_000, 60_000)

/** Traffic reports on the route are looked up again this often while driving. */
private const val INCIDENTS_REFRESH_MS = 120_000L

/** The closures around the route (`CLOSURES_AROUND_M`) are looked up again this often: they are planned. */
private const val CLOSURES_AROUND_REFRESH_MS = 600_000L

/** How often a faster way is looked for (sooner in the simulation, to try it out). */
private const val FASTER_CHECK_MS = 180_000L
private const val FASTER_CHECK_SIMULATED_MS = 20_000L

/** Close to the destination another way isn't worth looking for. */
private const val FASTER_MIN_REMAINING_M = 5_000.0

/** How long "Faster route found" stays on the screen. */
private const val FASTER_NOTICE_MS = 15_000L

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
    /** The steps shown and spoken. Keep the route itself for the lookups tied to it. */
    val maneuvers: List<Maneuver> = route.maneuvers,
    /**
     * "Were you at the bakery?": a stop the car may have been at without a position. It stays in
     * the trip until the driver answers (`NavigationSession.answerStop`; web: Navigation.tsx `question`).
     */
    val question: Place? = null,
) {
    val muted: Boolean get() = voiceMode == VoiceMode.MUTED

    private val drivingS: Double get() = progress?.remainingS ?: route.timeS

    private val electric: Boolean get() = route.mode.motorised && options.electric

    /** As planned, also after a reroute: it starts partway through the trip with an unknown battery level. */
    val chargingMinutesLeft: Int
        get() = if (electric) waypoints.dropLast(1).takeLast(stopsAhead).sumOf { it.chargingMinutes } else 0

    val remainingS: Double
        get() = if (arrived) 0.0 else drivingS + chargingMinutesLeft * 60

    /** What the trip does at each of these waypoints. */
    fun visitsAt(places: List<Place>): List<Visit?> = visitsOf(places, electric)

    /** When the trip is at the stops still ahead and the destination, from here (the first one). */
    fun timesAhead(now: Long): List<StopTime> = timesAhead(drivingS, route.legTimesS, visitsAt(waypoints), stopsAhead, now)

    /** When it arrives: what is left to drive and to charge, and the stays at the stops ahead. */
    fun arrivesAt(now: Long): Long = if (arrived) now else timesAhead(now).last().arrive

    /** The signs here say miles per hour. */
    val mph: Boolean get() = progress?.snap?.let { snap -> route.mph.any { snap.index in it } } == true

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

    // per route
    private val spoken = HashSet<String>()
    private var offRouteCount = 0

    /** While a new route is asked for: fixes in a row that are back on the old one. */
    private var rejoinCount = 0

    /** Where along the route the last of them was: back on it means driving on along it. */
    private var rejoinAlong = 0.0

    /** Where along the route the first of them was. */
    private var rejoinFrom = 0.0

    /** One of them had a direction of travel, along the route. */
    private var rejoinHeading = false

    /** How far to the left and right of the route's line they were (metres, right positive). */
    private var rejoinSideMin = 0.0
    private var rejoinSideMax = 0.0

    /** Fixes in a row on the route but driving against it. */
    private var wrongWayCount = 0

    /** Where the last new route was asked from, until the car is on a route again. */
    private var reroutedFrom: LngLat? = null

    /**
     * How many of the trip's intermediate stops are reached on the current route (`stopsReached`).
     * The same count is what "stop reached" is said for and what a reroute leaves out: reached
     * stays reached, also after turning round, and a stop told as reached is not driven back to.
     */
    private var reachedStops = 0

    /** How many after them the route has behind it, without a sign that the car was there (`StopCount.held`). */
    private var heldStops = 0

    /** How many after them are still ahead on the route, but the car may have been there without a position. */
    private var maybeStops = 0

    /** The last position, and the gap before it (`signalAt`). */
    private var signal: Signal? = null

    /** The stop last asked about: asked aloud once. */
    private var askedAbout: LngLat? = null

    /** The route is one asked from where the car was (a reroute, a faster way), not the planned trip's. */
    private var routeFromHere = false

    /** The car has been on the planned route since navigation started. */
    private var beenOnRoute = false

    /** A turn prompt is queued behind what is being said (see NOTICE_SPEECH_MS). */
    private var queueTurns = false

    /** The trip's waypoints when a new route was asked for: back on the route, they hold again. */
    private var plannedWaypoints: List<Place>? = null
    private var lastAlong: Double? = null

    /** Where the car was when it had last moved `MOVED_M`, and in which direction it moved then. */
    private var movedFrom: LngLat? = null
    private var movedDeg: Double? = null
    private var cum = DoubleArray(0)
    private var stops: List<Double?> = emptyList()
    private var speedLimits: List<SpeedLimitSpan>? = null
    private var laneMap: Map<Int, List<Lane>>? = null
    private var onRoute: List<PlacedEvent> = emptyList()
    private var allAhead: List<EventAhead> = emptyList()

    /** When the route's busy stretches were last heard of (`known`'s clock); null: not yet. */
    private var congestionAtMs: Long? = null

    // per trip
    /** Traffic reports announced already (kept across reroutes: the same jam once). */
    private val announced = HashSet<String>()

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
        // planned from where the car is: beside the road it begins on (a car park), asking
        // again from the same spot would only bring the same route
        reroutedFrom = waypoints.firstOrNull()?.takeIf { it.isMyLocation }?.lngLat
        announced.clear()
        routeFromHere = false
        beenOnRoute = false
        chosenGapS = fastestTimeS?.let { max(0.0, route.timeS - it) } ?: 0.0
        choseAlternative = fastestTimeS != null
        retries = 0
        signal = null
        askedAbout = null
        _state.value = NavState(
            route, waypoints, options, voiceMode = voiceMode, simulated = simulation != null,
            maneuvers = route.guidanceSteps(waypoints.lastOrNull(), strings),
        )
        sessionJob = scope.launch {
            launch { watchGps() }
            if (simulation != null) launch { simulate(simulation) }
        }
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
        reroutedFrom = null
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
        val waypoints = current.waypoints
        spoken.clear()
        landmarkKey = null
        offRouteCount = 0
        reachedStops = 0
        heldStops = 0
        maybeStops = 0
        wrongWayCount = 0
        rejoinCount = 0
        plannedWaypoints = null
        lastAlong = null
        movedFrom = null
        movedDeg = null
        cum = cumulative(route.shape)
        stops = if (waypoints.size > 2) stopPositions(route, waypoints) else emptyList()
        speedLimits = null
        laneMap = null
        onRoute = emptyList()
        allAhead = emptyList()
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
                val line = LineIndex(route.shape, cum)
                // when the closures around the route were last looked up (`known`'s clock)
                var aroundAtMs: Long? = null
                while (true) {
                    if (!trafficKnown()) {
                        // offline: what still holds of what was heard (also on a route the
                        // phone found meanwhile, round the closures it knows of)
                        if (_state.value?.route === route) {
                            onRoute = placeEvents(
                                known.usable().filter { it.active && it.kind != TrafficEventKind.ROADWORKS && eventOnRoute(it, line) },
                                line,
                            )
                            dropStale()
                        }
                        delay(INCIDENTS_REFRESH_MS)
                        continue
                    }
                    // a failed lookup keeps the last answer
                    try {
                        val found = traffic.eventsOnRoute(line)
                        known.remember(found)
                        if (trafficKnown() && _state.value?.route === route) onRoute = placeEvents(found, line)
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

    /** Offline: drops what was heard of the traffic and no longer holds. */
    private fun dropStale() {
        onRoute = onRoute.filter { known.holds(it.event.id) }
        val kept = onRoute.mapTo(HashSet()) { it.event.id }
        allAhead = allAhead.filter { it.event.id in kept }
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
        val lastAlongM = lastAlong
        val progress = progressAt(s, fix)
        if ((fix.accuracyM ?: 0.0) < OFF_ROUTE_M) signal = signalAt(signal, fix.lngLat, known.now())
        if (!trafficKnown()) {
            // offline: of the reports and the jams heard of, only what still holds, from this
            // position on (not only from the next look in two minutes)
            onRoute = onRoute.filter { known.holds(it.event.id) }
            if (s.congestion.isNotEmpty() && congestionAtMs.let { it == null || known.now() - it > LIVE_REPORT_KEEP_MS }) {
                s = s.copy(congestion = emptyList())
            }
        }
        allAhead = progress?.let { eventsAhead(onRoute, it.snap.alongM) } ?: emptyList()
        val shown = shownAhead(allAhead, route.shape)
        // Guidance belongs to the road the car is on: beside the route, and while a new one
        // is asked for, the progress is only the nearest spot on a road it may not be on.
        // Its turns are then not spoken, and its traffic and speed limit not shown.
        val guided = progress != null && progress.onRoute && s.status == RouteStatus.READY
        s = s.copy(
            progress = progress,
            ahead = shown.firstOrNull().takeIf { guided },
            speedLimit = s.limitAt(progress),
            lanes = progress?.takeIf { guided && it.distanceToNextM < LANES_SHOWN_M }?.let { p -> laneMap?.get(p.nextIndex) },
            landmark = progress?.takeIf { guided }?.let { landmarkAt(route, it) },
        )
        if (progress == null) {
            _state.value = s
            return
        }

        val accuracy = fix.accuracyM ?: 0.0
        // the stops reached: along the route only while following it (a new one on its way:
        // a position snapped to the old route beyond a stop says nothing), close to the next
        // one also on a detour (also with the fix that arrives: the last stop is still said)
        val trip = plannedWaypoints ?: s.waypoints
        val reachedBefore = reachedStops
        val behindBefore = reachedStops + heldStops
        fun found(alongM: Double?) = stopsReached(
            route, trip, reachedStops,
            alongM,
            fix.lngLat.takeIf { accuracy < OFF_ROUTE_M },
            fromHere = routeFromHere,
            // on a stretch of the route (also while a new one is asked): close to a stop counts
            // only shortly before it along the route, not from an earlier stretch passing by
            onRouteM = progress.snap.alongM.takeIf { progress.onRoute },
            positions = stops,
        )
        val count = countStops(
            StopCount(reachedStops, heldStops),
            // (a fix as vague as the route is wide says nothing of either: 100 m of error can
            // put it beyond a stop the car is still short of)
            found(progress.snap.alongM.takeIf { progress.onRoute && s.status == RouteStatus.READY && accuracy < OFF_ROUTE_M }),
            found(null),
            route.shape, cum, stops, lastAlongM, progress.snap,
        )
        reachedStops = count.n
        heldStops = count.held
        if (reachedStops > reachedBefore || heldStops > 0) maybeStops = 0

        s = s.copy(stopsAhead = max(0, s.stopsAhead - (reachedStops + heldStops - behindBefore)), question = stopInDoubt(trip))

        // Not only along the route: an off-route fix snaps to the end too (300 m past the
        // destination is "0 m to go" on the route). The fix must really be there, and precise.
        val fromEndM = distanceM(fix.lngLat, route.shape.last())
        // … and the route must be the one being driven: while a new one is asked for, its end
        // may be across a canal from the road the car is on.
        // And the fix must be on the route: one that snaps to its end from the other bank, too
        // vague to ask for a new route, is not an arrival.
        if (s.status == RouteStatus.READY && progress.onRoute && progress.remainingM < ARRIVAL_M &&
            accuracy <= ARRIVAL_MAX_ACCURACY_M && fromEndM <= max(ARRIVAL_RADIUS_M, accuracy)
        ) {
            _state.value = s.copy(arrived = true, ahead = null, notice = null, question = null)
            routeJob?.cancel()
            rerouteJob?.cancel()
            // a stop reached with this same fix first; and nothing said is cut off by the
            // arrival (a "stop reached" of a fix before may still be spoken)
            announceStops(route, trip, reachedBefore, reachedStops)
            val message = s.destinationGapM?.let {
                strings.routeEndsShort(strings.spokenDistance(distanceReading(it, strings.distanceUnits)))
            } ?: strings.arrived
            say(message, interrupt = false)
            return
        }
        _state.value = s

        // (not from a fix as vague as the route is wide: it may lie on the way back, or 100 m
        // ahead, and a turn said early is not said again when the car gets there)
        if (guided && accuracy < OFF_ROUTE_M) {
            announceManeuver(route, progress, fix, s.landmark)
            announceTraffic(shown, progress)
        }
        // said also from a car park beside the route; queued behind a turn prompt of this
        // same position, not cut off by it
        announceStops(route, trip, reachedBefore, reachedStops)
        askAboutStop()

        if (s.status == RouteStatus.READY) {
            // On the route's road, but driving back along it (turned round on a two-way road):
            // every fix still lies on the route, and its next turn is now behind the car.
            val against = progress.onRoute && heading(fix)?.let { angleDiff(it, progress.bearingDeg) > WRONG_WAY_DEG } == true
            wrongWayCount = if (against) wrongWayCount + 1 else 0
            if (wrongWayCount >= WRONG_WAY_FIXES) {
                wrongWayCount = 0
                offRouteCount = 0
                rejoinCount = 0
                reroutedFrom = fix.lngLat
                plannedWaypoints = s.waypoints
                _state.value = s.copy(toTrip = false)
                // after a "stop reached" of this same position, not cutting it off
                say(strings.rerouting, interrupt = reachedStops == reachedBefore)
                // from here in the direction the car drives: the router turns it round, or
                // finds another way
                askAfterGap(s)
                reroute(tripFrom(here(fix.lngLat), s.waypoints, reachedStops), heading(fix))
                return
            }
            // off the route for a few fixes in a row → a new route from here
            if (!progress.onRoute && accuracy < OFF_ROUTE_M) {
                val asked = reroutedFrom
                if (asked != null && distanceM(asked, fix.lngLat) < OFF_ROUTE_M) {
                    // Asked from this spot already, and this route was the answer: it begins
                    // on the nearest road, and the car stands beside that (a square, a field,
                    // a large car park). Asking again would bring it again, every few seconds.
                    offRouteCount = 0
                } else if (++offRouteCount >= OFF_ROUTE_FIXES) {
                    offRouteCount = 0
                    rejoinCount = 0
                    reroutedFrom = fix.lngLat
                    plannedWaypoints = s.waypoints
                    val toTrip = !routeFromHere && !beenOnRoute && s.waypoints.firstOrNull()?.isMyLocation == false
                    _state.value = s.copy(toTrip = toTrip)
                    say(if (toTrip) strings.routeFromHere else strings.rerouting, interrupt = reachedStops == reachedBefore)
                    // the stops reached stay behind (and only those)
                    askAfterGap(s)
                    reroute(tripFrom(here(fix.lngLat), s.waypoints, reachedStops), heading(fix))
                }
            } else {
                offRouteCount = 0
                if (progress.onRoute) {
                    reroutedFrom = null
                    if (accuracy < OFF_ROUTE_M) beenOnRoute = true
                }
            }
        } else if (isBackOn(route, s.waypoints, fix, progress, accuracy)) {
            // A new route is being asked for (or the asking failed), and the driver found the
            // way back onto this one: it holds again, whatever the router answers and also
            // when it never does (no network).
            val side = sideOf(route, progress, fix)
            if (rejoinCount == 0) {
                rejoinFrom = progress.snap.alongM
                rejoinHeading = false
                rejoinSideMin = side
                rejoinSideMax = side
            }
            rejoinAlong = max(rejoinAlong.takeIf { rejoinCount > 0 } ?: 0.0, progress.snap.alongM)
            rejoinSideMin = min(rejoinSideMin, side)
            rejoinSideMax = max(rejoinSideMax, side)
            if (heading(fix) != null) rejoinHeading = true
            if (++rejoinCount >= REJOIN_FIXES && drivingAlong()) {
                rerouteJob?.cancel()
                // on the planned route now: leaving it again is a detour
                beenOnRoute = true
                keepRoute()
            }
        } else {
            rejoinCount = 0
        }
    }

    /** The car's direction of travel, where the fix knows one. */
    private fun heading(fix: Fix): Double? = fix.bearingDeg?.takeIf { (fix.speedMps ?: 0.0) >= HEADING_MIN_MPS }

    /**
     * Whether a fix is evidence that the car is back on the route it left: on its line (not on
     * a road beside it), driving in its direction (not across it) and onwards along it, and
     * not past a stop that was still to come.
     */
    private fun isBackOn(route: Route, waypoints: List<Place>, fix: Fix, progress: Progress, accuracyM: Double): Boolean {
        if (progress.snap.distanceM > REJOIN_M || accuracyM > REJOIN_M) return false
        val heading = heading(fix)
        if (heading != null && angleDiff(heading, progress.bearingDeg) > ALONG_ROUTE_DEG) return false
        if (rejoinCount > 0 && progress.snap.alongM < rejoinAlong - REJOIN_JITTER_M) return false
        // wandering across the route's line: a road that crosses it at a shallow angle
        if (rejoinCount > 0) {
            val side = sideOf(route, progress, fix)
            if (max(rejoinSideMax, side) - min(rejoinSideMin, side) > REJOIN_DRIFT_M) return false
        }
        // no stop left out on the way back: none behind the point of rejoining that was not
        // reached (before leaving, or on the detour); and none ahead of it that was reached on
        // the detour (the old route would lead back to it)
        val planned = plannedWaypoints ?: waypoints
        return lastStopBehind(route, planned, progress.snap.alongM) == reachedStops + heldStops
    }

    /**
     * The fixes back on the route show the car driving along it: one of them had a direction
     * of travel (checked against the route's), or together they moved onwards. Standing at a
     * red light where the detour crosses the old route shows neither.
     */
    private fun drivingAlong() = rejoinCount > 0 && (rejoinHeading || rejoinAlong - rejoinFrom >= REJOIN_ADVANCE_M)

    /** How far a fix is to the right (positive) or left of the route's line, in metres. */
    private fun sideOf(route: Route, progress: Progress, fix: Fix): Double {
        val a = route.shape[progress.snap.index]
        val b = route.shape.getOrNull(progress.snap.index + 1) ?: return 0.0
        val kx = cos(a.lat * PI / 180)
        val cross = (b.lon - a.lon) * kx * (fix.lngLat.lat - a.lat) - (b.lat - a.lat) * (fix.lngLat.lon - a.lon) * kx
        return if (cross > 0) -progress.snap.distanceM else progress.snap.distanceM
    }

    /** Ends a reroute without a new route: the one of before goes on. */
    private fun keepRoute() {
        val s = _state.value ?: return
        retries = 0
        rejoinCount = 0
        offRouteCount = 0
        val back = s.copy(status = RouteStatus.READY, waypoints = plannedWaypoints ?: s.waypoints)
        _state.value = back.copy(speedLimit = back.limitAt(back.progress))
    }

    private fun here(at: LngLat) = Place(id = "my-location", name = strings.myLocation, lngLat = at, isMyLocation = true)

    private fun progressAt(state: NavState, fix: Fix): Progress? {
        val route = state.route
        val maneuvers = state.maneuvers
        // the direction the car moves: the device's, else from where it was
        // (a jump, after a gap in the positions, says little of it; nor a move within the
        // position's error: drift while standing)
        // A fix as vague as the route is wide moves neither the last spot along it nor where
        // the car came from: snapped onto the way back, it would have the next precise one
        // matched there too (beyond a stop the car is still short of)
        val precise = (fix.accuracyM ?: 0.0) < OFF_ROUTE_M
        val from = movedFrom
        val movedM = from?.let { distanceM(it, fix.lngLat) }
        if (precise && (movedM == null || movedM >= max(MOVED_M, 2 * (fix.accuracyM ?: 0.0)))) {
            movedDeg = if (from != null && movedM!! <= JUMP_M) bearingDeg(from, fix.lngLat) else null
            movedFrom = fix.lngLat
        }
        val last = lastAlong
        val deg = heading(fix) ?: movedDeg
        val first = if (last == null) firstSnap(route.shape, fix.lngLat, OFF_ROUTE_M, fix.accuracyM ?: 0.0, deg) else null
        // (the direction decides only near a stop, where the route may turn back, and after a gap)
        val snap = first?.snap
            ?: snapAhead(route.shape, fix.lngLat, last, OFF_ROUTE_M, deg, turnsAlongM = stops, metres = cum, reached = reachedStops, accuracyM = fix.accuracyM ?: 0.0)
            ?: return null
        if (snap.distanceM <= OFF_ROUTE_M && precise && !(first?.unsure ?: snap.unsure)) lastAlong = snap.alongM
        val total = cum.lastOrNull() ?: 0.0
        val nextIndex = maneuvers.indexOfFirst { it.beginShapeIndex > snap.index }
        val next = if (nextIndex >= 0) maneuvers[nextIndex] else maneuvers.lastOrNull()
        val after = if (nextIndex >= 0) maneuvers.getOrNull(nextIndex + 1) else null
        val distanceToNext = next?.let { max(0.0, (cum.getOrNull(it.beginShapeIndex) ?: total) - snap.alongM) } ?: 0.0
        val remainingM = max(0.0, total - snap.alongM)
        val a = route.shape[snap.index]
        val b = route.shape.getOrNull(snap.index + 1) ?: a
        return Progress(
            snap = snap,
            next = next,
            nextIndex = nextIndex,
            after = after,
            distanceToNextM = distanceToNext,
            remainingM = remainingM,
            remainingS = remainingTime(route, nextIndex, distanceToNext, remainingM, total),
            bearingDeg = bearingDeg(a, b),
            sinceTurnM = maneuvers.getOrNull(nextIndex - 1)?.takeIf { it.beginShapeIndex > 0 && it.stop == null }
                ?.let { cum.getOrNull(it.beginShapeIndex) }?.let { snap.alongM - it } ?: Double.POSITIVE_INFINITY,
        )
    }

    private fun announceManeuver(route: Route, progress: Progress, fix: Fix, landmark: String?) {
        val next = progress.next ?: return
        val d = progress.distanceToNextM
        val speed = fix.speedMps ?: 13.0
        // (a route's id is not unique across trips: "live-1" of the next trip is another route)
        val key = "${route.id}:${System.identityHashCode(route.shape)}:${progress.nextIndex}"
        // right after "taking a faster route" the turn is said after it, not instead of it
        val interrupt = !queueTurns
        if (d < max(60.0, speed * 7) && spoken.add("$key:pre")) {
            spoken.add("$key:alert")
            val text = withOneLanguage(next.verbalPre ?: next.instruction, next.streetNames, strings.language)
            say(withLandmark(spokenInstruction(tidyInstruction(text, strings.language), strings), landmark, strings::landmarkSpoken), interrupt)
        } else if (d < earlyPromptM(speed) && d > 150 && spoken.add("$key:alert")) {
            // the early prompt says how far: the same words as at the turn could make drivers
            // turn into an earlier street
            next.verbalAlert?.let {
                say(withDistance(withOneLanguage(it, next.streetNames, strings.language), d, strings), interrupt)
            }
        }
    }

    /** How far ahead a turn is first told. */
    private fun earlyPromptM(speedMps: Double) = max(400.0, speedMps * 25)

    /** "Stop reached" for each intermediate stop reached with this position. */
    private fun announceStops(route: Route, waypoints: List<Place>, before: Int, now: Int) {
        for (i in before + 1..now) {
            if (!spoken.add("${route.id}:stop:$i")) continue
            waypoints.getOrNull(i)?.let { say(strings.stopReached(it.name), interrupt = false) }
        }
    }

    /** The stop to ask the driver about: the next one of this trip, if the car may have been there. */
    private fun stopInDoubt(trip: List<Place>): Place? =
        if (heldStops + maybeStops > 0) trip.subList(1, max(1, trip.size - 1)).getOrNull(reachedStops) else null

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
        val at = s.fix?.lngLat ?: return
        if (s.question != stop) return
        val trip = plannedWaypoints ?: s.waypoints
        val passed = heldStops > 0
        val behindBefore = reachedStops + heldStops
        if (visited) {
            reachedStops++
            if (passed) heldStops-- else maybeStops--
        } else {
            heldStops = 0
            maybeStops = 0
        }
        _state.value = s.copy(question = stopInDoubt(trip), stopsAhead = max(0, s.stopsAhead - (reachedStops + heldStops - behindBefore)))
        askAboutStop()
        // the route goes on past the stop already, or to it
        if (if (passed) visited && s.status == RouteStatus.READY else !visited) return
        offRouteCount = 0
        wrongWayCount = 0
        rejoinCount = 0
        reroutedFrom = at
        plannedWaypoints = trip
        _state.update { it?.copy(toTrip = false) }
        reroute(tripFrom(here(at), trip, reachedStops), heading(s.fix))
    }

    /** Before a new route after a gap in the positions: was the car at the next stops meanwhile? */
    private fun askAfterGap(s: NavState) {
        val gap = signal?.gap ?: return
        signal = signal?.copy(gap = null)
        if (heldStops > 0) return
        val visited = visitable(gap, s.waypoints.subList(1, max(1, s.waypoints.size - 1)).drop(reachedStops))
        if (visited == 0) return
        maybeStops = visited
        _state.update { it?.copy(question = stopInDoubt(s.waypoints)) }
        askAboutStop()
    }

    /** Each report ahead is announced once when it comes close. */
    private fun announceTraffic(shown: List<EventAhead>, progress: Progress) {
        val mode = _state.value?.voiceMode ?: return
        // A report still ahead when sound comes back hasn't been announced yet.
        if (mode == VoiceMode.MUTED) return
        val next = reportToSay(shown, announced, known.now()) ?: return
        // Leave room for a spoken turn. In alerts only, waiting for the turn could mean
        // passing the hazard without hearing about it.
        if ((mode == VoiceMode.FULL && progress.distanceToNextM < 400) || voice.isSpeaking) return
        announced += recordsOf(next, shown)
        val event = next.event
        val distance = strings.spokenDistance(distanceReading(next.aheadM, strings.distanceUnits))
        val road = event.road
        say(
            when {
                !isClosedRoad(event) -> strings.trafficAhead(eventTitle(event, strings), distance)
                road.isNullOrEmpty() -> strings.roadClosedAhead(distance)
                else -> strings.roadClosedAheadOn(road, distance)
            },
            alert = true,
        )
    }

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
                    reroute(tripFrom(here(at), plannedWaypoints ?: now.waypoints, reachedStops), now.fix?.let(::heading))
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
                reroute(tripFrom(here(at), plannedWaypoints ?: now.waypoints, reachedStops), now.fix?.let(::heading))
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
        val later = stops.drop(reachedAsked).indexOfFirst { it != null && it > stopAlongM }
        val index = if (later >= 0) later + 1 else trip.size - 1
        val waypoints = trip.toMutableList().apply { add(index, stop) }
        val route = try {
            router.liveRoute(
                waypoints.map { it.lngLat }, s.route.mode, s.options, "live-${++routeCounter}", s.fix?.let(::heading),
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
        routeFromHere = true
        // the stops asked about, when this route goes to them next
        val doubted = (plannedWaypoints ?: s.waypoints).drop(1 + reachedStops).take(heldStops + maybeStops)
            .takeIf { it == waypoints.drop(1).take(it.size) }.orEmpty()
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
            question = doubted.firstOrNull(),
        )
        _state.value = next
        beginRoute()
        maybeStops = doubted.size
        // Asked from where the car is, it begins there: not at the nearest spot, which may be on
        // the way back beyond a stop when the car drove on away from it meanwhile.
        lastAlong = 0.0
        // where we are on the new route, without waiting for the next fix
        s.fix?.let { fix ->
            val progress = progressAt(next, fix)
            _state.update { it?.copy(progress = progress, speedLimit = it.limitAt(progress)) }
        }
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
            // a new route would go back to a stop this one has behind it: not before the answer
            if (heldStops > 0) continue
            val online = trafficKnown()
            // a closure on the way ahead: any way round it, whatever the times say; also close
            // to the end. Offline the phone's router avoids the long ones too (the server only
            // where it can), and it is asked for nothing else: it knows no jams.
            val closures = if (online) closuresAhead(allAhead) else allAhead.filter { closesRoad(it.event) && it.aheadM > 0 }.map { it.event }
            if (!online && closures.isEmpty()) continue
            if (closures.isEmpty() && p.remainingM < FASTER_MIN_REMAINING_M) continue
            val rest = tripFrom(here(p.snap.point), s.waypoints, reachedStops)
            val reachedAsked = reachedStops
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
            // a stop reached while asking: the answer goes to it again (asked anew, soon if a
            // closure waits ahead)
            if (reachedStops != reachedAsked || heldStops > 0) {
                soon = closures.isNotEmpty()
                continue
            }
            // gone offline (or back online) while asking: the closures and times asked with
            // are of before
            if (trafficKnown() != online) continue
            // the position was lost while asking: the answer starts where the car no longer is
            if (now.gps != null) continue
            // … or the car left the route, or is at or past where the other way branches off:
            // it must be on the stretch both share, onwards from here, with the turn-off as
            // far ahead as a turn is first told: time to hear of the change and to change
            // lanes (a ramp 30 m beside the motorway is not one the car can still take)
            val at = now.progress?.takeIf { it.onRoute }?.snap?.point ?: continue
            val speed = now.fix?.speedMps ?: 13.0
            if (!canStillFollow(candidate.shape, route.shape, at, earlyPromptM(speed))) {
                // In a town the way round a closure often leaves at the next junction: too
                // close this time, but a closure does not wait three minutes. From further
                // on the answer may leave the route far enough ahead.
                soon = closures.isNotEmpty()
                continue
            }
            // a way that is closed to cars at this hour, or through a closure, is never one to
            // switch to unasked
            if (candidate.timeRestricted || candidate.passesClosure) continue
            val saving: Double? = when {
                closures.isNotEmpty() &&
                    avoidsClosures(closures, candidate.shape, remainingShape, !choseAlternative) ->
                    Double.POSITIVE_INFINITY
                // no way round (or the bridge is beside our road): faster by the times, if at all.
                // Not by the phone's own router's times (the server gave no answer): it knows
                // no traffic, so its way only looks faster than ours with the jams of now
                remainingS != null && !candidate.onPhone && !candidate.speedIncomplete && !candidate.trafficIncomplete ->
                    worthSwitching(remainingS, remainingShape, candidate.timeS, candidate.shape, chosenGapS)
                else -> null
            }
            if (saving == null) continue
            val notice = if (saving.isInfinite()) NavNotice.ClosedAhead else NavNotice.Faster(saving)
            // the way just looked up, as it is: asking again could bring another one.
            // This ends this job (takeRoute starts the checks for the new route).
            takeRoute(candidate, rest)
            showNotice(notice)
            say(
                if (notice is NavNotice.Faster) strings.fasterRouteSpoken(Math.round(notice.savingS / 60).toInt())
                else if (closures.any(::isClosedRoad)) strings.closedAheadSpoken
                else strings.closureAheadSpoken,
                interrupt = false,
                alert = true,
            )
            return
        }
    }

    private fun showNotice(notice: NavNotice) {
        _state.update { it?.copy(notice = notice) }
        queueTurns = true
        noticeJob?.cancel()
        noticeJob = scope.launch {
            delay(NOTICE_SPEECH_MS)
            queueTurns = false
            delay(FASTER_NOTICE_MS - NOTICE_SPEECH_MS)
            _state.update { it?.copy(notice = null) }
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
