package org.openwebmap.app.core.nav

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.text.withOneLanguage
import kotlin.math.max

/*
 * A drive as a file, to compare what was planned with what happened (docs/android.md#recorded-drives):
 * one JSON object per line, written as the drive goes on. What is there stays readable when the
 * app ends in the middle of it. Times are epoch milliseconds.
 */

const val DRIVE_LOG_VERSION = 1

@Serializable
sealed interface DriveLine {
    val at: Long
}

/** The first line: the trip as it was planned. Its route is the line after it. */
@Serializable
@SerialName("start")
data class DriveStart(
    override val at: Long,
    val version: Int,
    val app: String,
    val mode: TravelMode,
    val options: RouteOptions,
    val waypoints: List<Waypoint>,
    /** The arrival guidance showed at the start, stays and charging included. */
    val arrivesAt: Long,
) : DriveLine {
    @Serializable
    data class Waypoint(val name: String, val at: LngLat, val stayMin: Int? = null, val chargingMin: Int = 0)
}

/** The route from here on: the planned one, then each that took its place. */
@Serializable
@SerialName("route")
data class DriveRoute(
    override val at: Long,
    val timeS: Double,
    /** Without live traffic. */
    val baselineTimeS: Double? = null,
    val lengthM: Double,
    val arrivesAt: Long,
    /** Asked for because the car had left the route before. Else: a faster way, one round a closure, a stop added … */
    val reroute: Boolean = false,
    val onPhone: Boolean = false,
    val passesClosure: Boolean = false,
    val trafficIncomplete: Boolean = false,
    /** Encoded with 6 decimals. */
    val shape: String,
    val steps: List<Step>,
) : DriveLine {
    /** `from`, `to`: indexes of the shape's points. */
    @Serializable
    data class Step(val text: String, val lengthM: Double, val timeS: Double, val from: Int, val to: Int)
}

/** A position, and what guidance made of it. */
@Serializable
@SerialName("position")
data class DrivePosition(
    override val at: Long,
    val lon: Double,
    val lat: Double,
    val speedMps: Double? = null,
    val accuracyM: Double? = null,
    val bearingDeg: Double? = null,
    /** Along the route, and beside it. */
    val alongM: Double? = null,
    val besideM: Double? = null,
    /** What guidance showed: only while the car is on the route. */
    val arrivesAt: Long? = null,
    val limitKph: Int? = null,
) : DriveLine {
    val lngLat: LngLat get() = LngLat(lon, lat)
}

/** A new route is asked for, the asking failed, there is no position … */
@Serializable
@SerialName("status")
data class DriveStatus(override val at: Long, val route: RouteStatus, val gps: GpsProblem? = null) : DriveLine

/** Guidance switched to another way by itself; its route is a line of its own. */
@Serializable
@SerialName("switch")
data class DriveSwitch(override val at: Long, /** Null: round a closure. */ val savingS: Double? = null) : DriveLine

/** The last line, unless the app was ended before it. */
@Serializable
@SerialName("end")
data class DriveEnd(
    override val at: Long,
    val arrived: Boolean,
    /** When it is at the end of the route, by what guidance showed last. Null: never on the route. */
    val arrivesAt: Long? = null,
) : DriveLine

private val json = Json { ignoreUnknownKeys = true }

fun encodeDriveLine(line: DriveLine): String = json.encodeToString(DriveLine.serializer(), line)

/** Null: cut off when the app ended, or of a newer version. */
fun decodeDriveLine(text: String): DriveLine? = try {
    json.decodeFromString(DriveLine.serializer(), text)
} catch (_: SerializationException) {
    null
} catch (_: IllegalArgumentException) {
    null
}

/** Turns the states of one drive into lines. */
class DriveLog(
    private val app: String,
    private val language: String,
    private val now: () -> Long,
    /** How long ago the device took a position. */
    private val ageMs: (Fix) -> Long,
    private val write: (DriveLine) -> Unit,
) {
    private var last: NavState? = null
    private var lastAt = Long.MIN_VALUE
    private var arrivesAt: Long? = null
    private var ended = false

    private fun put(line: DriveLine) {
        lastAt = line.at
        write(line)
    }

    fun on(state: NavState) {
        if (ended) return
        val before = last
        last = state
        // a clock set back during the drive must not turn the order round
        val at = max(now(), lastAt)
        if (before == null) {
            put(
                DriveStart(
                    at, DRIVE_LOG_VERSION, app = app, mode = state.route.mode, options = state.options, arrivesAt = plannedArrival(state, at),
                    waypoints = state.waypoints.map { DriveStart.Waypoint(it.name, it.lngLat, it.visit?.stayMin, it.chargingMinutes) },
                ),
            )
        }
        if (before?.route !== state.route) put(routeLine(state, at, reroute = before != null && before.status != RouteStatus.READY))
        if (before != null && state.notice != null && state.notice != before.notice) {
            put(DriveSwitch(at, (state.notice as? NavNotice.Faster)?.savingS))
        }
        if ((before?.status ?: RouteStatus.READY) != state.status || before?.gps != state.gps) put(DriveStatus(at, state.status, state.gps))
        val fix = state.fix
        if (fix != null && fix !== before?.fix) {
            // (some phones stamp positions with another clock, far ahead of this one)
            put(position(state, fix, max(at - ageMs(fix).coerceAtLeast(0), lastAt)))
        }
        if (state.arrived) end()
    }

    /** Of the whole route, also if guidance has already placed the car somewhere along it. */
    private fun plannedArrival(state: NavState, at: Long) = state.copy(progress = null).arrivesAt(at)

    private fun routeLine(state: NavState, at: Long, reroute: Boolean): DriveRoute {
        val route: Route = state.route
        return DriveRoute(
            at, route.timeS, route.baselineTimeS, route.lengthM, plannedArrival(state, at), reroute,
            route.onPhone, route.passesClosure, route.trafficIncomplete,
            shape = encodePolyline(route.shape, 6),
            steps = state.maneuvers.map {
                DriveRoute.Step(withOneLanguage(it.instruction, it.streetNames, language), it.lengthM, it.timeS, it.beginShapeIndex, it.endShapeIndex)
            },
        )
    }

    private fun position(state: NavState, fix: Fix, at: Long): DrivePosition {
        // beside the route the time left is that of a road the car is not on
        val arrives = state.arrivesAt(at).takeIf { state.progress?.onRoute == true && state.status == RouteStatus.READY }
        arrives?.let { arrivesAt = it }
        val snap = state.progress?.snap
        return DrivePosition(
            at, fix.lngLat.lon, fix.lngLat.lat, fix.speedMps, fix.accuracyM, fix.bearingDeg,
            snap?.alongM, snap?.distanceM, arrives, state.speedLimit?.kph,
        )
    }

    /** The driver ended it, or it arrived. Later calls change nothing. */
    fun end() {
        val state = last ?: return
        if (ended) return
        ended = true
        val at = max(now(), lastAt)
        // Guidance counts the arrival a little before the end of the route: with the time planned
        // for the rest, or every drive would look some seconds faster than its plan.
        val arrival = if (state.arrived) at + ((state.progress?.remainingS ?: 0.0) * 1000).toLong() else arrivesAt
        put(DriveEnd(at, state.arrived, arrival))
    }
}

/** How much was driven: a standing car's positions wander, so only steps of some metres count. */
internal fun drivenM(positions: List<DrivePosition>): Double {
    var total = 0.0
    var from: DrivePosition? = null
    for (p in positions) {
        if ((p.accuracyM ?: 0.0) >= OFF_ROUTE_M) continue
        val d = from?.let { distanceM(it.lngLat, p.lngLat) }
        if (d == null) from = p
        else if (d >= 10) {
            total += d
            from = p
        }
    }
    return total
}
