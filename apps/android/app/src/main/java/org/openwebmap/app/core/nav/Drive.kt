package org.openwebmap.app.core.nav

import org.openwebmap.app.core.api.closesRoad
import org.openwebmap.app.core.engine.KeptCore
import org.openwebmap.app.core.engine.Reader
import org.openwebmap.app.core.engine.Writer
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.model.EventGeometry
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TrafficEventKind

/** What can be said now. */
data class Speech(val mode: VoiceMode, val speaking: Boolean, val nowMs: Long)

enum class Lost { OFF_ROUTE, WRONG_WAY, TO_TRIP }

/** What to do now. */
sealed interface DriveEvent {
    /** A turn is coming up; [index]: its maneuver. */
    data class Early(val index: Int, val metres: Double) : DriveEvent

    /** … is here. */
    data class Turn(val index: Int, val metres: Double) : DriveEvent

    /** [closed]: it may be called a closed road. */
    data class Report(val report: TrafficEvent, val metres: Double, val closed: Boolean) : DriveEvent

    /** A stop on the way is reached (1: the first). */
    data class Stop(val index: Int) : DriveEvent

    data object Arrived : DriveEvent
    data object RejoinTrack : DriveEvent

    /** Ask for a new route from here. */
    data class LostRoute(val why: Lost) : DriveEvent

    /** Back on the route while a new one is asked for: it holds again. */
    data object Back : DriveEvent
}

class DriveAnswer(
    /** How many of the trip's stops on the way are behind. */
    val reached: Int,
    val progress: Progress?,
    /** The nearest report to show. */
    val ahead: EventAhead?,
    val events: List<DriveEvent>,
)

/** Not the departure nor a stop. */
internal val Maneuver.isTurn: Boolean get() = beginShapeIndex > 0 && stop == null

/** Stops after the reached ones that the driver is asked about, as the car may have been there without a position. */
data class Doubt(
    /** The route has these behind it. */
    val held: Int = 0,
    /** These are still ahead on it. */
    val maybe: Int = 0,
) {
    val any: Boolean get() = held + maybe > 0
}

enum class OtherWay { NO, FASTER, CLOSURE }

sealed interface Verdict {
    data object Keep : Verdict

    /** A closure waits ahead, but this answer doesn't help: ask again soon. */
    data object AskSoon : Verdict

    /** [road]: round one that may be called a closed road. */
    data class RoundClosure(val road: Boolean) : Verdict

    data class Faster(val savingS: Double) : Verdict
}

/** The rules of a trip being driven: told each position, they say what to do. */
interface DriveRules {
    /** Where along the route each stop on the way is. */
    val stops: List<Double?>

    val doubt: Doubt

    /** The driver says whether the car was at the next stop, one in [doubt]. Whether a new route is needed from here. */
    fun answered(visited: Boolean, asking: Boolean): Boolean

    /** Another route, asked from where the car is; what `fix` means on it. */
    fun route(route: Route, waypoints: List<Place>, fix: Fix?): Progress?

    /** `asking`: a new route is asked for, or the asking failed. */
    fun moved(fix: Fix, asking: Boolean, speech: Speech): DriveAnswer

    fun reports(reports: List<TrafficEvent>)

    /** Whether to ask the router for another way. `onPhone`: the phone's own, which knows no jams. */
    fun wantsOther(onPhone: Boolean): OtherWay

    /** Whether to switch to the way that was asked for. */
    fun judge(found: FoundWay): Verdict

    /** The trip is over. */
    fun close()
}

class FoundWay(
    val shape: List<LngLat>,
    /** Not over a road closed at this hour or through a closure. */
    val usable: Boolean,
    /** Null: a time that can't be compared. */
    val timeS: Double?,
    /** Left on the current route with the traffic of now. */
    val remainingS: Double?,
    /** How much slower than the fastest route the driver's own choice was. */
    val chosenGapS: Double,
    val choseAlternative: Boolean,
)

/**
 * The rules shared with the web app (its nav/drive.ts): engine/crates/owm-core/src/nav/drive.rs has
 * them and the reasons for them, and `ask` there reads what is written here. On a phone that can't
 * load the library, or after a mistake in the core that the library caught, the old rules go on
 * with the drive from where it is.
 */
class CoreDrive(private var route: Route, private var waypoints: List<Place>) : DriveRules {
    private var reports: List<TrafficEvent> = emptyList()
    private var reached = 0

    /** The route is one asked from where the car was, not the planned trip's. */
    private var fromHere = false

    /** Where along the route the car was last for sure: not where out and back look the same. */
    private var alongM: Double? = null

    /** Where along the route the turn before maneuver [turnOf] is. */
    private var turnM = 0.0
    private var turnOf = -1
    private var kept: KeptCore? = KeptCore.open("drive", Writer().apply {
        u8(if (waypoints.firstOrNull()?.isMyLocation == true) 1 else 0)
        route(route, waypoints)
    })

    /** What goes on with the drive when the core can't. */
    private var old: OldDrive? = null

    override var stops: List<Double?> = askStops()
        private set

    override var doubt = Doubt()
        private set

    /** `op`: as `Drive::ask` in the core numbers them. Null: ask [old]. */
    private fun ask(op: Int, write: Writer.() -> Unit): Reader? {
        kept?.ask(Writer().apply { u8(op); write() })?.let { return it }
        kept = null
        return null
    }

    private fun old() = old ?: OldDrive(route, waypoints).also {
        old = it
        it.goOn(reached, doubt, fromHere, alongM, reports)
        stops = it.stops
    }

    private fun askStops(): List<Double?> =
        ask(6) {}?.let { r -> r.list { r.f64().takeUnless(Double::isNaN) } }.orEmpty()

    override fun route(route: Route, waypoints: List<Place>, fix: Fix?): Progress? {
        val answer = ask(3) {
            silent()
            u8(1)
            route(route, waypoints)
        }
        // (they begin with the route before this one: what is in doubt are stops of that trip)
        val rules = if (answer == null) old() else null
        this.route = route
        this.waypoints = waypoints
        reports = emptyList()
        reached = 0
        turnOf = -1
        fromHere = true
        alongM = 0.0
        if (answer == null) return rules!!.let {
            val progress = it.route(route, waypoints, fix)
            stops = it.stops
            doubt = it.doubt
            progress
        }
        stops = askStops()
        return answer(answer).progress
    }

    override fun moved(fix: Fix, asking: Boolean, speech: Speech): DriveAnswer {
        val answer = ask(0) {
            u8(speech.mode.ordinal + 1 + if (speech.speaking) 4 else 0)
            f64(speech.nowMs.toDouble())
            u8(if (asking) 1 else 0)
            point(fix.lngLat)
            for (value in listOf(fix.accuracyM, fix.speedMps, fix.bearingDeg)) f64(value ?: Double.NaN)
        }
        return answer?.let(::answer) ?: old().let { rules -> rules.moved(fix, asking, speech).also { doubt = rules.doubt } }
    }

    override fun answered(visited: Boolean, asking: Boolean): Boolean {
        val answer = ask(7) {
            u8(if (visited) 1 else 0)
            u8(if (asking) 1 else 0)
        } ?: return old().let { rules -> rules.answered(visited, asking).also { doubt = rules.doubt } }
        val another = answer.u8() == 1
        answer(answer)
        return another
    }

    override fun reports(reports: List<TrafficEvent>) {
        this.reports = reports
        ask(2) {
            silent()
            list(reports) { event ->
                text(event.id)
                val flags = listOf(
                    event.blocking,
                    closesRoad(event),
                    event.geometry is EventGeometry.Point,
                    event.kind == TrafficEventKind.CLOSURE,
                    event.rampOnly || event.ferry || event.advisory,
                )
                u8(flags.withIndex().sumOf { (bit, on) -> if (on) 1 shl bit else 0 })
                f64(event.endsAt?.let(::timeMs)?.toDouble() ?: Double.NaN)
                list(event.geometry.points) { point(it) }
                list(event.closedRoads) { road -> list(decodePolyline(road, 6)) { point(it) } }
            }
        } ?: old().reports(reports)
    }

    override fun wantsOther(onPhone: Boolean): OtherWay =
        ask(4) { u8(if (onPhone) 1 else 0) }?.let { OtherWay.entries[it.u8()] } ?: old().wantsOther(onPhone)

    override fun judge(found: FoundWay): Verdict {
        val r = ask(5) {
            f64(found.timeS ?: Double.NaN)
            f64(found.remainingS ?: Double.NaN)
            f64(found.chosenGapS)
            u8(if (found.choseAlternative) 0 else 1)
            u8(if (found.usable) 1 else 0)
            list(found.shape) { point(it) }
        } ?: return old().judge(found)
        return when (r.u8()) {
            1 -> Verdict.AskSoon
            2 -> Verdict.RoundClosure(road = false)
            4 -> Verdict.RoundClosure(road = true)
            3 -> Verdict.Faster(r.f64())
            else -> Verdict.Keep
        }
    }

    override fun close() {
        kept?.close()
        kept = null
    }

    /** Along the route since the turn before the next one; that one's place is only worked out once. */
    private fun sinceTurnM(next: Int, snap: Snap): Double {
        val turn = route.maneuvers.getOrNull(next - 1)?.takeIf(Maneuver::isTurn) ?: return Double.POSITIVE_INFINITY
        if (turnOf != next) {
            turnOf = next
            val from = turn.beginShapeIndex.coerceAtMost(snap.index)
            turnM = snap.alongM - lineLength(route.shape.subList(from, snap.index + 1) + snap.point)
        }
        return snap.alongM - turnM
    }

    private fun answer(r: Reader): DriveAnswer {
        reached = r.i32()
        doubt = Doubt(held = r.i32(), maybe = r.i32())
        alongM = r.f64().takeUnless(Double::isNaN)
        var ahead: EventAhead? = null
        val progress = if (r.u8() == 0) null else {
            val index = r.i32()
            val next = r.i32()
            val snap = Snap(index, LngLat(r.f64(), r.f64()), r.f64(), r.f64())
            val progress = Progress(
                snap = snap,
                next = route.maneuvers.getOrNull(next) ?: route.maneuvers.lastOrNull(),
                nextIndex = next,
                after = if (next >= 0) route.maneuvers.getOrNull(next + 1) else null,
                distanceToNextM = r.f64(),
                remainingM = r.f64(),
                remainingS = r.f64(),
                bearingDeg = r.f64(),
                sinceTurnM = sinceTurnM(next, snap),
            )
            val report = reports.getOrNull(r.i32())
            val aheadM = r.f64()
            ahead = report?.let { EventAhead(it, aheadM) }
            progress
        }
        val events = r.list {
            val kind = r.u8()
            val index = r.i32()
            val metres = r.f64()
            when (kind) {
                0 -> DriveEvent.Early(index, metres)
                1 -> DriveEvent.Turn(index, metres)
                2, 7 -> DriveEvent.Report(reports[index], metres, closed = kind == 7)
                3 -> DriveEvent.Stop(index)
                4 -> DriveEvent.Arrived
                5 -> DriveEvent.LostRoute(Lost.entries[index])
                8 -> DriveEvent.RejoinTrack
                else -> DriveEvent.Back
            }
        }
        return DriveAnswer(reached, progress, ahead, events)
    }

    private companion object {
        /** Nothing can be said now: what is due stays due (also the time doesn't matter). */
        fun Writer.silent() {
            u8(0)
            f64(0.0)
        }

        fun Writer.route(route: Route, waypoints: List<Place>) {
            f64(route.timeS)
            list(route.shape) { point(it) }
            list(route.maneuvers) { m: Maneuver ->
                i32(m.beginShapeIndex)
                i32(m.stop ?: 0)
                f64(m.lengthM)
                f64(m.timeS)
                u8(if (m.verbalAlert.isNullOrBlank()) 0 else 1)
            }
            list(waypoints) { point(it.lngLat) }
            u8(if (route.id == "track") 1 else 0)
        }
    }
}
