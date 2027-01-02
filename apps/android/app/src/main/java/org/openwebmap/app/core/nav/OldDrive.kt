package org.openwebmap.app.core.nav

import org.openwebmap.app.core.api.closesRoad
import org.openwebmap.app.core.geo.LineIndex
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.angleDiff
import org.openwebmap.app.core.geo.bearingDeg
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TrafficEvent
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min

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

/** Moved this far, the direction from where the car was says where it is going (not GPS jitter). */
private const val MOVED_M = 10.0

/** … and up to this far: beyond it, from before a gap in the positions (a tunnel), it says little. */
private const val JUMP_M = 100.0

private const val ARRIVAL_M = 25.0

/** How far from the end of the route a fix may be to count as arrived. */
private const val ARRIVAL_RADIUS_M = 50.0

/** Fixes vaguer than this never announce arrival. */
private const val ARRIVAL_MAX_ACCURACY_M = 100.0

/** Close to the destination another way isn't worth looking for. */
private const val FASTER_MIN_REMAINING_M = 5_000.0

/**
 * The rules of a drive as they were before they moved to Rust ([CoreDrive]), for comparing the two.
 * Goes away with Progress.kt and TrafficAhead.kt once those are in use.
 */
class OldDrive(private var route: Route, private var waypoints: List<Place>) : DriveRules {
    override var stops: List<Double?> = emptyList()
        private set

    /** Per maneuver: 1 told early, 2 told. */
    private val told = HashMap<Int, Int>()
    private var arrived = false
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

    override var doubt = Doubt()
        private set

    /** The last position, and the gap before it (`signalAt`). */
    private var signal: Signal? = null

    /** The route is one asked from where the car was (a reroute, a faster way), not the planned trip's. */
    private var routeFromHere = false

    /** The car has been on the planned route since navigation started. */
    private var beenOnRoute = false

    private var lastAlong: Double? = null

    /** Where the car was when it had last moved `MOVED_M`, and in which direction it moved then. */
    private var movedFrom: LngLat? = null
    private var movedDeg: Double? = null
    private var cum = DoubleArray(0)
    private var placed: List<PlacedEvent> = emptyList()
    private var line: LineIndex? = null
    private var allAhead: List<EventAhead> = emptyList()
    private var fix: Fix? = null
    private var progress: Progress? = null

    /** Traffic reports announced already (kept across reroutes: the same jam once). */
    private val announced = HashSet<String>()

    /** Another way was asked for: with these closures ahead, from here, with so many stops reached. */
    private class Asked(val closures: List<TrafficEvent>, val remaining: List<LngLat>, val reached: Int)

    private var asked: Asked? = null

    init {
        // planned from where the car is: beside the road it begins on (a car park), asking
        // again from the same spot would only bring the same route
        reroutedFrom = waypoints.firstOrNull()?.takeIf { it.isMyLocation }?.lngLat
        begin()
    }

    private fun begin() {
        told.clear()
        arrived = false
        offRouteCount = 0
        reachedStops = 0
        doubt = Doubt()
        wrongWayCount = 0
        rejoinCount = 0
        lastAlong = null
        movedFrom = null
        movedDeg = null
        cum = cumulative(route.shape)
        stops = if (waypoints.size > 2) stopPositions(route, waypoints) else emptyList()
        placed = emptyList()
        line = null
        allAhead = emptyList()
        asked = null
        progress = null
    }

    override fun route(route: Route, waypoints: List<Place>, fix: Fix?): Progress? {
        // the stops asked about, as far as this route goes to them next
        val doubted = toCome().take(doubt.held + doubt.maybe)
        this.route = route
        this.waypoints = waypoints
        routeFromHere = true
        begin()
        // (the time before this route says nothing of a stop added with it)
        signal = null
        doubt = Doubt(maybe = doubted.zip(toCome()).takeWhile { (asked, next) -> asked == next }.size)
        // Asked from where the car is, it begins there: not at the nearest spot, which may be on
        // the way back beyond a stop when the car drove on away from it meanwhile.
        lastAlong = 0.0
        progress = fix?.let { progressAt(route, it) }
        return progress
    }

    /** Takes over a drive with so many stops of the route behind, last seen [alongM] along it. */
    fun goOn(reached: Int, doubt: Doubt, fromHere: Boolean, alongM: Double?, reports: List<TrafficEvent>) {
        reachedStops = reached
        this.doubt = doubt
        lastAlong = alongM
        routeFromHere = fromHere
        reports(reports)
    }

    override fun reports(reports: List<TrafficEvent>) {
        val line = line ?: LineIndex(route.shape, cum).also { line = it }
        placed = placeEvents(reports, line)
        allAhead = progress?.let { eventsAhead(placed, it.snap.alongM) }.orEmpty()
    }

    override fun close() = Unit

    /** The stops after the reached ones. */
    private fun toCome(): List<LngLat> = waypoints.dropLast(1).drop(1 + reachedStops).map { it.lngLat }

    override fun answered(visited: Boolean, asking: Boolean): Boolean {
        if (!doubt.any) return false
        // (the gap is talked about: the next new route doesn't ask again)
        signal = signal?.copy(gap = null)
        val passed = doubt.held > 0
        if (visited) reachedStops++
        doubt = when {
            !visited -> Doubt()
            passed -> doubt.copy(held = doubt.held - 1)
            else -> doubt.copy(maybe = doubt.maybe - 1)
        }
        // (not when the route goes on past the stop already, or still goes there)
        val another = visited != (passed && !asking)
        if (another) {
            offRouteCount = 0
            wrongWayCount = 0
            rejoinCount = 0
            reroutedFrom = fix?.lngLat
        }
        return another
    }

    /** Before a new route after a gap in the positions: was the car at the next stops meanwhile? */
    private fun askAfterGap() {
        val gap = signal?.gap ?: return
        signal = signal?.copy(gap = null)
        if (doubt.held > 0) return
        val visited = visitable(gap, toCome())
        if (visited > 0) doubt = Doubt(maybe = visited)
    }

    override fun moved(fix: Fix, asking: Boolean, speech: Speech): DriveAnswer {
        this.fix = fix
        val events = ArrayList<DriveEvent>()
        val lastAlongM = lastAlong
        val progress = progressAt(route, fix)
        if ((fix.accuracyM ?: 0.0) < OFF_ROUTE_M) signal = signalAt(signal, fix.lngLat, speech.nowMs)
        this.progress = progress
        allAhead = progress?.let { eventsAhead(placed, it.snap.alongM) } ?: emptyList()
        val shown = shownAhead(allAhead, route.shape)
        fun answer() = DriveAnswer(reachedStops, progress, shown.firstOrNull(), events)
        if (progress == null || arrived) return answer()

        val accuracy = fix.accuracyM ?: 0.0
        val reachedBefore = reachedStops
        fun found(alongM: Double?) = stopsReached(
            route, waypoints, reachedStops,
            alongM,
            fix.lngLat.takeIf { accuracy < OFF_ROUTE_M },
            fromHere = routeFromHere,
            // on a stretch of the route (also while a new one is asked): close to a stop counts
            // only shortly before it along the route, not from an earlier stretch passing by
            onRouteM = progress.snap.alongM.takeIf { progress.onRoute },
            positions = stops,
        )
        val count = countStops(
            StopCount(reachedStops, doubt.held),
            // (a fix as vague as the route is wide says nothing of either: 100 m of error can
            // put it beyond a stop the car is still short of)
            found(progress.snap.alongM.takeIf { progress.onRoute && !asking && accuracy < OFF_ROUTE_M }),
            found(null),
            route.shape, cum, stops, lastAlongM, progress.snap,
        )
        reachedStops = count.n
        doubt = Doubt(count.held, doubt.maybe.takeIf { count.n == reachedBefore && count.held == 0 } ?: 0)
        val stopsNow = (reachedBefore + 1..reachedStops).map(DriveEvent::Stop)

        // Not only along the route: an off-route fix snaps to the end too (300 m past the
        // destination is "0 m to go" on the route). The fix must really be there, and precise.
        val fromEndM = distanceM(fix.lngLat, route.shape.last())
        if (!asking && progress.onRoute && progress.remainingM < ARRIVAL_M &&
            accuracy <= ARRIVAL_MAX_ACCURACY_M && fromEndM <= max(ARRIVAL_RADIUS_M, accuracy)
        ) {
            arrived = true
            doubt = Doubt()
            events += stopsNow
            events += DriveEvent.Arrived
            return answer()
        }

        // (not from a fix as vague as the route is wide: it may lie on the way back, or 100 m
        // ahead, and a turn said early is not said again when the car gets there)
        if (progress.onRoute && !asking && accuracy < OFF_ROUTE_M) {
            announceManeuver(progress, fix, events)
            announceTraffic(shown, progress, speech, events)
        }
        events += stopsNow

        // A matched track has only its ends as pins. Rerouting would discard the path.
        if (route.id == "track") {
            if (accuracy >= OFF_ROUTE_M) return answer()
            if (progress.onRoute) offRouteCount = 0
            else if (++offRouteCount == OFF_ROUTE_FIXES) {
                told.clear()
                events += DriveEvent.RejoinTrack
            }
            return answer()
        }

        if (!asking) {
            // On the route's road, but driving back along it (turned round on a two-way road):
            // every fix still lies on the route, and its next turn is now behind the car.
            val against = progress.onRoute && fix.heading()?.let { angleDiff(it, progress.bearingDeg) > WRONG_WAY_DEG } == true
            wrongWayCount = if (against) wrongWayCount + 1 else 0
            if (wrongWayCount >= WRONG_WAY_FIXES) {
                wrongWayCount = 0
                offRouteCount = 0
                rejoinCount = 0
                reroutedFrom = fix.lngLat
                askAfterGap()
                events += DriveEvent.LostRoute(Lost.WRONG_WAY)
                return answer()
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
                    askAfterGap()
                    val toTrip = !routeFromHere && !beenOnRoute && waypoints.firstOrNull()?.isMyLocation == false
                    events += DriveEvent.LostRoute(if (toTrip) Lost.TO_TRIP else Lost.OFF_ROUTE)
                }
            } else {
                offRouteCount = 0
                if (progress.onRoute) {
                    reroutedFrom = null
                    if (accuracy < OFF_ROUTE_M) beenOnRoute = true
                }
            }
        } else if (isBackOn(route, fix, progress, accuracy)) {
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
            if (fix.heading() != null) rejoinHeading = true
            if (++rejoinCount >= REJOIN_FIXES && drivingAlong()) {
                // on the planned route now: leaving it again is a detour
                beenOnRoute = true
                rejoinCount = 0
                offRouteCount = 0
                events += DriveEvent.Back
            }
        } else {
            rejoinCount = 0
        }
        return answer()
    }

    /**
     * Whether a fix is evidence that the car is back on the route it left: on its line (not on
     * a road beside it), driving in its direction (not across it) and onwards along it, and
     * not past a stop that was still to come.
     */
    private fun isBackOn(route: Route, fix: Fix, progress: Progress, accuracyM: Double): Boolean {
        if (progress.snap.distanceM > REJOIN_M || accuracyM > REJOIN_M) return false
        val heading = fix.heading()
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
        return lastStopBehind(route, waypoints, progress.snap.alongM) == reachedStops + doubt.held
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

    private fun progressAt(route: Route, fix: Fix): Progress? {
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
        val deg = fix.heading() ?: movedDeg
        val first = if (last == null) firstSnap(route.shape, fix.lngLat, OFF_ROUTE_M, fix.accuracyM ?: 0.0, deg) else null
        // (the direction decides only near a stop, where the route may turn back, and after a gap)
        val snap = first?.snap
            ?: snapAhead(route.shape, fix.lngLat, last, OFF_ROUTE_M, deg, turnsAlongM = stops, metres = cum, reached = reachedStops, accuracyM = fix.accuracyM ?: 0.0)
            ?: return null
        if (snap.distanceM <= OFF_ROUTE_M && precise && !(first?.unsure ?: snap.unsure)) lastAlong = snap.alongM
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
            sinceTurnM = route.maneuvers.getOrNull(nextIndex - 1)?.takeIf(Maneuver::isTurn)
                ?.let { cum.getOrNull(it.beginShapeIndex) }?.let { snap.alongM - it } ?: Double.POSITIVE_INFINITY,
        )
    }

    private fun announceManeuver(progress: Progress, fix: Fix, events: MutableList<DriveEvent>) {
        if (progress.next == null) return
        val d = progress.distanceToNextM
        val speed = fix.speedMps ?: 13.0
        val before = told[progress.nextIndex] ?: 0
        if (d < max(60.0, speed * 7) && before < 2) {
            told[progress.nextIndex] = 2
            events += DriveEvent.Turn(progress.nextIndex, d)
        } else if (d < earlyPromptM(speed) && d > 150 && before < 1 && !progress.next.verbalAlert.isNullOrBlank()) {
            told[progress.nextIndex] = 1
            events += DriveEvent.Early(progress.nextIndex, d)
        }
    }

    /** Each report ahead is announced once when it comes close. */
    private fun announceTraffic(shown: List<EventAhead>, progress: Progress, speech: Speech, events: MutableList<DriveEvent>) {
        val mode = speech.mode
        // A report still ahead when sound comes back hasn't been announced yet.
        if (mode == VoiceMode.MUTED) return
        val next = reportToSay(shown, announced, speech.nowMs) ?: return
        // Leave room for a spoken turn. In alerts only, waiting for the turn could mean
        // passing the hazard without hearing about it.
        if (mode == VoiceMode.FULL && (progress.distanceToNextM < 400 || events.isNotEmpty()) || speech.speaking) return
        announced += recordsOf(next, shown)
        events += DriveEvent.Report(next.event, next.aheadM, isClosedRoad(next.event))
    }

    override fun wantsOther(onPhone: Boolean): OtherWay {
        asked = null
        if (route.id == "track") return OtherWay.NO
        // a new route would go back to a stop this one has behind it: not before the answer
        if (doubt.held > 0) return OtherWay.NO
        val p = progress?.takeIf { it.onRoute && !arrived } ?: return OtherWay.NO
        // a closure on the way ahead: any way round it, whatever the times say; also close
        // to the end. Offline the phone's router avoids the long ones too (the server only
        // where it can), and it is asked for nothing else: it knows no jams.
        val closures = if (!onPhone) closuresAhead(allAhead) else allAhead.filter { closesRoad(it.event) && it.aheadM > 0 }.map { it.event }
        if (closures.isEmpty() && (onPhone || p.remainingM < FASTER_MIN_REMAINING_M)) return OtherWay.NO
        asked = Asked(closures, listOf(p.snap.point) + route.shape.drop(p.snap.index + 1), reachedStops)
        return if (closures.isEmpty()) OtherWay.FASTER else OtherWay.CLOSURE
    }

    override fun judge(found: FoundWay): Verdict {
        val asked = asked ?: return Verdict.Keep
        this.asked = null
        val soon = if (asked.closures.isEmpty()) Verdict.Keep else Verdict.AskSoon
        // a stop reached while asking: the answer goes to it again (asked anew, soon if a
        // closure waits ahead)
        if (reachedStops != asked.reached || doubt.held > 0) return soon
        val at = progress?.takeIf { it.onRoute && !arrived }?.snap?.point ?: return Verdict.Keep
        // the car must be on the stretch both share, onwards from here, with the turn-off as
        // far ahead as a turn is first told: time to hear of the change and to change
        // lanes (a ramp 30 m beside the motorway is not one the car can still take)
        val speed = fix?.speedMps ?: 13.0
        // In a town the way round a closure often leaves at the next junction: too
        // close this time, but a closure does not wait three minutes. From further
        // on the answer may leave the route far enough ahead.
        if (!canStillFollow(found.shape, route.shape, at, earlyPromptM(speed))) return soon
        if (!found.usable) return Verdict.Keep
        if (asked.closures.isNotEmpty() && avoidsClosures(asked.closures, found.shape, asked.remaining, !found.choseAlternative)) {
            return Verdict.RoundClosure(asked.closures.any(::isClosedRoad))
        }
        // no way round (or the bridge is beside our road): faster by the times, if at all
        if (found.timeS == null || found.remainingS == null) return Verdict.Keep
        return worthSwitching(found.remainingS, asked.remaining, found.timeS, found.shape, found.chosenGapS)
            ?.let(Verdict::Faster) ?: Verdict.Keep
    }

    /** How far ahead a turn is first told. */
    private fun earlyPromptM(speedMps: Double) = max(400.0, speedMps * 25)
}
