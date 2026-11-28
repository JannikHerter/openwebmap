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
import org.openwebmap.app.core.api.Router
import org.openwebmap.app.core.api.RoutingException
import org.openwebmap.app.core.api.SpeedLimit
import org.openwebmap.app.core.api.TrafficApi
import org.openwebmap.app.core.api.speedLimitAt
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.geo.angleDiff
import org.openwebmap.app.core.geo.bearingDeg
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.model.CongestionSpan
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.SpeedLimitSpan
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.text.AppStrings
import org.openwebmap.app.core.text.eventTitle
import org.openwebmap.app.core.text.formatDistance
import org.openwebmap.app.core.text.tidyInstruction
import org.openwebmap.app.core.text.withDistance
import org.openwebmap.app.core.text.withOneLanguage
import java.util.Locale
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

/** Fixes in a row back on the route, driving along it, that call a pending reroute off. */
private const val REJOIN_FIXES = 2

/** Driving along the route: within this of its direction (a road that only crosses it is not). */
private const val ALONG_ROUTE_DEG = 60.0
private const val ARRIVAL_M = 25.0

/** How far from the destination itself a fix may be to count as arrived. */
private const val ARRIVAL_RADIUS_M = 50.0

/** Fixes vaguer than this never announce arrival. */
private const val ARRIVAL_MAX_ACCURACY_M = 100.0
private val RETRY_MS = longArrayOf(5_000, 10_000, 20_000, 40_000, 60_000)

/** Traffic reports on the route are looked up again this often while driving. */
private const val INCIDENTS_REFRESH_MS = 120_000L

/** How often a faster way is looked for (sooner in the simulation, to try it out). */
private const val FASTER_CHECK_MS = 180_000L
private const val FASTER_CHECK_SIMULATED_MS = 20_000L

/** Close to the destination another way isn't worth looking for. */
private const val FASTER_MIN_REMAINING_M = 5_000.0

/** How long "Faster route found" stays on the screen. */
private const val FASTER_NOTICE_MS = 15_000L

/** No fix for this long (tunnel, indoors, no satellites yet) is told to the driver. */
private const val GPS_WAITING_MS = 15_000L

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
    val remainingS: Double,
    /** Direction of the route at the position. */
    val bearingDeg: Double,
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

    /** Arrived, a new route on its way, or no position to come by itself. */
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

data class NavState(
    val route: Route,
    val waypoints: List<Place>,
    val options: RouteOptions,
    val fix: Fix? = null,
    val progress: Progress? = null,
    /** Stays set once the destination was reached, until navigation is ended. */
    val arrived: Boolean = false,
    val status: RouteStatus = RouteStatus.READY,
    val gps: GpsProblem? = null,
    val muted: Boolean = false,
    /** Null until the limits of this route are known (motorised modes only). */
    val speedLimit: SpeedLimit? = null,
    /** The nearest traffic report ahead on the route. */
    val ahead: EventAhead? = null,
    val notice: NavNotice? = null,
    /** Busy stretches of the route now, for colouring its line. */
    val congestion: List<CongestionSpan> = emptyList(),
    val simulated: Boolean = false,
) {
    val turnShown: TurnShown
        get() = when {
            arrived || status != RouteStatus.READY || progress?.next == null -> TurnShown.NONE
            gps == null -> TurnShown.LIVE
            gps == GpsProblem.WAITING -> TurnShown.LAST_KNOWN
            else -> TurnShown.NONE
        }

    /** Where to draw the position: on the route while the driver is on it. */
    val position: LngLat?
        get() = progress?.takeIf { it.onRoute }?.snap?.point ?: fix?.lngLat

    val destination: Place? get() = waypoints.lastOrNull()

    /** Which side the destination is on, from Valhalla's arrival maneuver. */
    val arrivalSide: Side?
        get() = when (route.maneuvers.lastOrNull()?.type) {
            5 -> Side.RIGHT
            6 -> Side.LEFT
            else -> null
        }
}

enum class Side { LEFT, RIGHT }

class NavigationSession(
    /** Main-thread scope that outlives the screens (the application's). */
    private val scope: CoroutineScope,
    private val router: Router,
    private val traffic: TrafficApi,
    private val strings: AppStrings,
    private val voice: Voice,
) {
    private val _state = MutableStateFlow<NavState?>(null)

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

    /** The trip's waypoints when a new route was asked for: back on the route, they hold again. */
    private var plannedWaypoints: List<Place>? = null
    private var lastAlong: Double? = null
    private var cum = DoubleArray(0)
    private var speedLimits: List<SpeedLimitSpan>? = null
    private var onRoute: List<TrafficEvent> = emptyList()
    private var allAhead: List<EventAhead> = emptyList()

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
        muted: Boolean = false,
    ) {
        // a trip replacing a trip: straight from one to the other, without a moment of "no
        // trip" in between (listeners would report an end and a start, screens would close)
        cancelJobs()
        if (_state.value != null) voice.stop()
        announced.clear()
        chosenGapS = fastestTimeS?.let { max(0.0, route.timeS - it) } ?: 0.0
        choseAlternative = fastestTimeS != null
        retries = 0
        _state.value = NavState(route, waypoints, options, muted = muted, simulated = simulation != null)
        sessionJob = scope.launch {
            launch { watchGps() }
            if (simulation != null) launch { simulate(simulation) }
        }
        beginRoute(route)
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
        sessionJob = null
    }

    fun setMuted(muted: Boolean) {
        if (muted) voice.stop()
        _state.update { it?.copy(muted = muted) }
    }

    /** From the device: location access refused or switched off (null: fine again). */
    fun setGpsProblem(problem: GpsProblem?) {
        _state.update { it?.copy(gps = problem) }
    }

    private fun say(text: String?, interrupt: Boolean = true) {
        if (text.isNullOrBlank() || _state.value?.muted != false) return
        voice.speak(text, interrupt)
    }

    private fun beginRoute(route: Route) {
        spoken.clear()
        offRouteCount = 0
        rejoinCount = 0
        plannedWaypoints = null
        lastAlong = null
        cum = cumulative(route.shape)
        speedLimits = null
        onRoute = emptyList()
        allAhead = emptyList()
        routeJob?.cancel()
        routeJob = if (!route.mode.motorised) null else scope.launch {
            launch {
                speedLimits = try {
                    router.speedLimits(route)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
            }
            launch {
                while (true) {
                    // a failed lookup keeps the last answer
                    try {
                        onRoute = traffic.eventsOnRoute(route.shape)
                    } catch (_: ApiException) {
                    }
                    try {
                        val spans = router.congestion(route)
                        _state.update { if (it?.route === route) it.copy(congestion = spans) else it }
                    } catch (_: ApiException) {
                    }
                    delay(INCIDENTS_REFRESH_MS)
                }
            }
            launch { lookForFasterWay(route) }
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
        val progress = progressAt(route, fix)
        allAhead = progress?.let { eventsAhead(onRoute, route.shape, it.snap.alongM) } ?: emptyList()
        val shown = shownAhead(allAhead, route.shape)
        s = s.copy(
            progress = progress,
            ahead = shown.firstOrNull(),
            speedLimit = progress?.let { p -> speedLimits?.let { speedLimitAt(it, p.snap.alongM) } },
        )
        if (progress == null) {
            _state.value = s
            return
        }

        // Not only along the route: an off-route fix snaps to the end too (300 m past the
        // destination is "0 m to go" on the route). The fix must really be there, and precise.
        val fromEndM = distanceM(fix.lngLat, route.shape.last())
        val accuracy = fix.accuracyM ?: 0.0
        if (progress.remainingM < ARRIVAL_M && accuracy <= ARRIVAL_MAX_ACCURACY_M &&
            fromEndM <= max(ARRIVAL_RADIUS_M, accuracy)
        ) {
            _state.value = s.copy(arrived = true, ahead = null, notice = null)
            routeJob?.cancel()
            rerouteJob?.cancel()
            say(strings.arrived)
            return
        }
        _state.value = s

        // Only on the route: beside it the progress is the nearest spot on a road the car is
        // not on, and its next turn is not one to say on this one.
        if (progress.onRoute) {
            announceManeuver(route, progress, fix)
            announceStops(route, s.waypoints, progress)
            announceTraffic(shown, progress)
        }

        if (s.status == RouteStatus.READY) {
            // off the route for a few fixes in a row → a new route from here
            if (!progress.onRoute && accuracy < OFF_ROUTE_M) {
                if (++offRouteCount >= OFF_ROUTE_FIXES) {
                    offRouteCount = 0
                    rejoinCount = 0
                    plannedWaypoints = s.waypoints
                    say(strings.rerouting)
                    // stops already passed stay behind
                    reroute(rerouteWaypoints(here(fix.lngLat), route.shape, s.waypoints, progress.snap.alongM))
                }
            } else {
                offRouteCount = 0
            }
        } else if (progress.onRoute && accuracy < OFF_ROUTE_M && drivesAlong(fix, progress)) {
            // A new route is being asked for (or the asking failed), and the driver found the
            // way back onto this one: it holds again, whatever the router answers and also
            // when it never does (no network).
            if (++rejoinCount >= REJOIN_FIXES) {
                rerouteJob?.cancel()
                keepRoute()
            }
        } else {
            rejoinCount = 0
        }
    }

    /** Not across the route on another road: in its direction, where the fix knows its own. */
    private fun drivesAlong(fix: Fix, progress: Progress): Boolean {
        val heading = fix.bearingDeg ?: return true
        if ((fix.speedMps ?: 0.0) < 3.0) return true // a compass at walking pace says little
        return angleDiff(heading, progress.bearingDeg) <= ALONG_ROUTE_DEG
    }

    /** Ends a reroute without a new route: the one of before goes on. */
    private fun keepRoute() {
        val s = _state.value ?: return
        retries = 0
        rejoinCount = 0
        offRouteCount = 0
        _state.value = s.copy(status = RouteStatus.READY, waypoints = plannedWaypoints ?: s.waypoints)
    }

    private fun here(at: LngLat) = Place(id = "my-location", name = strings.myLocation, lngLat = at, isMyLocation = true)

    private fun progressAt(route: Route, fix: Fix): Progress? {
        val snap = snapAhead(route.shape, fix.lngLat, lastAlong, OFF_ROUTE_M) ?: return null
        if (snap.distanceM <= OFF_ROUTE_M) lastAlong = snap.alongM
        val total = cum.lastOrNull() ?: 0.0
        val nextIndex = route.maneuvers.indexOfFirst { it.beginShapeIndex > snap.index }
        val next = if (nextIndex >= 0) route.maneuvers[nextIndex] else route.maneuvers.lastOrNull()
        val after = if (nextIndex >= 0) route.maneuvers.getOrNull(nextIndex + 1) else null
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
        )
    }

    private fun announceManeuver(route: Route, progress: Progress, fix: Fix) {
        val next = progress.next ?: return
        val d = progress.distanceToNextM
        val speed = fix.speedMps ?: 13.0
        val key = "${route.id}:${progress.nextIndex}"
        if (d < max(60.0, speed * 7) && spoken.add("$key:pre")) {
            spoken.add("$key:alert")
            val text = withOneLanguage(next.verbalPre ?: next.instruction, next.streetNames, strings.language)
            say(tidyInstruction(text, strings.language))
        } else if (d < max(400.0, speed * 25) && d > 150 && spoken.add("$key:alert")) {
            // the early prompt says how far: the same words as at the turn could make drivers
            // turn into an earlier street
            next.verbalAlert?.let {
                say(withDistance(withOneLanguage(it, next.streetNames, strings.language), d, strings))
            }
        }
    }

    /** "Stop reached" for each intermediate stop on the way. */
    private fun announceStops(route: Route, waypoints: List<Place>, progress: Progress) {
        for (i in passedStops(route.shape, waypoints, progress.snap.alongM)) {
            if (!spoken.add("${route.id}:stop:$i")) continue
            // stops behind the start of this route (after a reroute) were announced before
            if (progress.snap.alongM > STOP_REACHED_M) say(strings.stopReached(waypoints[i].name))
        }
    }

    /** Each report ahead is announced once when it comes close. */
    private fun announceTraffic(shown: List<EventAhead>, progress: Progress) {
        val next = shown.firstOrNull { it.event.id !in announced && it.aheadM >= 100 && it.aheadM <= ANNOUNCE_M }
            ?: return
        // not over a turn instruction: wait until the next turn is not about to be announced,
        // and until nothing else is being said (a later fix tries again)
        val muted = _state.value?.muted ?: true
        if (progress.distanceToNextM < 400 || (voice.isSpeaking && !muted)) return
        announced += next.event.id
        say(
            strings.trafficAhead(
                eventTitle(next.event, strings),
                formatDistance(next.aheadM, Locale.forLanguageTag(strings.locale)),
            ),
        )
    }

    private fun reroute(waypoints: List<Place>) {
        val s = _state.value ?: return
        _state.value = s.copy(status = RouteStatus.REROUTING, waypoints = waypoints)
        rerouteJob?.cancel()
        rerouteJob = scope.launch {
            try {
                val route = router.liveRoute(waypoints.map { it.lngLat }, s.route.mode, s.options, "live-${++routeCounter}")
                retries = 0
                // The driver found the way back onto the route while the answer was on its
                // way (the last fix was on it; whether there is a position right now does not
                // matter): the route from where they had left it is not wanted any more.
                if (rejoinCount > 0) {
                    keepRoute()
                    return@launch
                }
                takeRoute(route, waypoints)
                // The only way from here is over a road closed to cars at this hour (the
                // destination lies in such a zone): better than no route, but said out loud.
                // The screens show it for as long as the route is the trip's.
                if (route.timeRestricted) say(strings.routeTimeRestricted, interrupt = false)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // back on the route: no new one is needed, so none is missing
                if (rejoinCount > 0) {
                    keepRoute()
                    return@launch
                }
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
                reroute(listOf(here(at)) + now.waypoints.drop(1))
            }
        }
    }

    /** Goes on with another route (a reroute, or a faster way found while driving). */
    private fun takeRoute(route: Route, waypoints: List<Place>) {
        val s = _state.value ?: return
        // the fastest way now: an earlier choice of an alternative no longer holds it back
        chosenGapS = 0.0
        choseAlternative = false
        _state.value = s.copy(
            route = route,
            waypoints = waypoints,
            status = RouteStatus.READY,
            progress = null,
            ahead = null,
            speedLimit = null,
            congestion = emptyList(),
        )
        beginRoute(route)
        // where we are on the new route, without waiting for the next fix
        s.fix?.let { fix ->
            val progress = progressAt(route, fix)
            _state.update { it?.copy(progress = progress) }
        }
    }

    /**
     * Now and then: would the router, with the traffic of now, take another way that is
     * clearly faster, or one round a closure ahead? Then switch to it (no tap needed while
     * driving) and say so.
     */
    private suspend fun lookForFasterWay(route: Route) {
        while (true) {
            delay(if (_state.value?.simulated == true) FASTER_CHECK_SIMULATED_MS else FASTER_CHECK_MS)
            val s = _state.value ?: return
            val p = s.progress ?: continue
            if (s.fix == null || s.status != RouteStatus.READY || !p.onRoute || s.arrived) continue
            // no position right now: the last one says nothing about where the car is
            if (s.gps != null) continue
            // a closure on the way ahead: any way round it, whatever the times say; also close
            // to the end
            val closures = closuresAhead(allAhead)
            if (closures.isEmpty() && p.remainingM < FASTER_MIN_REMAINING_M) continue
            val rest = rerouteWaypoints(here(p.snap.point), route.shape, s.waypoints, p.snap.alongM)
            if (rest.size < 2) continue
            val remainingShape = listOf(p.snap.point) + route.shape.drop(p.snap.index + 1)
            if (remainingShape.size < 2) continue
            // both with the traffic of now: the planned times of the current route say nothing
            // about a jam that built up on it since
            val (candidate, remainingS) = try {
                coroutineScope {
                    val fresh = async { router.liveRoute(rest.map { it.lngLat }, route.mode, s.options, "live-${++routeCounter}") }
                    val left = async {
                        try {
                            router.liveTimeS(remainingShape, route.mode, s.options)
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
            // the position was lost while asking: the answer starts where the car no longer is
            if (now.gps != null) continue
            // … or the car left the route, or is at or past where the other way branches off:
            // it must be on the stretch both share, with the turn-off as far ahead as a turn
            // is told (a ramp 30 m beside the motorway is not one the car can still take)
            val at = now.progress?.takeIf { it.onRoute }?.snap?.point ?: continue
            val speed = now.fix?.speedMps ?: 13.0
            if (!canStillFollow(candidate.shape, route.shape, at, max(60.0, speed * 7))) continue
            // a way that is closed to cars at this hour is never one to switch to unasked
            if (candidate.timeRestricted) continue
            val saving: Double? = when {
                closures.isNotEmpty() &&
                    avoidsClosures(closures, candidate.shape, remainingShape, !choseAlternative) ->
                    Double.POSITIVE_INFINITY
                // no way round (or the bridge is beside our road): faster by the times, if at all
                remainingS != null -> worthSwitching(remainingS, remainingShape, candidate.timeS, candidate.shape, chosenGapS)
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
                else strings.closedAheadSpoken,
                interrupt = false,
            )
            return
        }
    }

    private fun showNotice(notice: NavNotice) {
        _state.update { it?.copy(notice = notice) }
        noticeJob?.cancel()
        noticeJob = scope.launch {
            delay(FASTER_NOTICE_MS)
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
            if (quietMs >= GPS_WAITING_MS) _state.update { if (it?.gps == null && it?.arrived == false) it.copy(gps = GpsProblem.WAITING) else it }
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
