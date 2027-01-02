package org.openwebmap.app.core.nav

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.model.TravelMode

/** Slower than this is standing (a walk is faster). */
private const val STANDING_MPS = 0.5

/** Between two positions further apart in time nobody knows when the car was where. */
private const val GAP_MS = 30_000L

/** What a recorded drive shows in the list: from its first and last line. */
data class DriveSummary(
    /** The name of its file. */
    val id: String,
    val startedAt: Long,
    val destination: String?,
    val mode: TravelMode,
    val plannedArrival: Long,
    val arrived: Boolean,
    /** When it arrived, or would have by what guidance showed last. Null: unknown. */
    val arrival: Long?,
) {
    val lateS: Double? get() = arrival?.let { (it - plannedArrival) / 1000.0 }
}

fun summaryOf(id: String, start: DriveStart, last: DriveLine?): DriveSummary {
    val (arrived, arrival) = when (last) {
        is DriveEnd -> last.arrived to last.arrivesAt
        // the app was ended in the middle of the drive
        is DrivePosition -> false to last.arrivesAt
        else -> false to null
    }
    return DriveSummary(id, start.at, start.waypoints.lastOrNull()?.name, start.mode, start.arrivesAt, arrived, arrival)
}

/** How much later than planned (negative: earlier) guidance expected to arrive at this moment. */
data class Delay(val at: Long, val lateS: Double, val where: LngLat)

/** A step of a route that was driven from its beginning to its end. */
data class StepTime(val text: String, val lengthM: Double, val plannedS: Double, val actualS: Double)

class DriveComparison(
    val summary: DriveSummary,
    val plannedM: Double,
    val drivenM: Double,
    val standingS: Double,
    /** Routes that took the place of the planned one. */
    val newRoutes: Int,
    val delays: List<Delay>,
    val steps: List<StepTime>,
    val planned: List<LngLat>,
    val driven: List<LngLat>,
) {
    val plannedS: Double get() = (summary.plannedArrival - summary.startedAt) / 1000.0

    /** From the start to the arrival, for a drive ended before it the one expected then. */
    val actualS: Double? get() = summary.arrival?.let { (it - summary.startedAt) / 1000.0 }
}

/** Null: not a recorded drive, or it was cut off before its route. */
fun compareDrive(id: String, lines: List<DriveLine>): DriveComparison? {
    val start = lines.firstOrNull() as? DriveStart ?: return null
    val routes = lines.filterIsInstance<DriveRoute>()
    val plan = routes.firstOrNull() ?: return null
    val positions = lines.filterIsInstance<DrivePosition>()
    val last = lines.last()
    val summary = summaryOf(id, start, last as? DriveEnd ?: positions.lastOrNull { it.arrivesAt != null })
    return DriveComparison(
        summary = summary,
        plannedM = plan.lengthM,
        drivenM = drivenM(positions),
        standingS = positions.zipWithNext().sumOf { (a, b) ->
            if ((a.speedMps ?: 1.0) < STANDING_MPS && b.at - a.at <= GAP_MS) b.at - a.at else 0L
        } / 1000.0,
        newRoutes = routes.size - 1,
        delays = positions.mapNotNull { p -> p.arrivesAt?.let { Delay(p.at, (it - start.arrivesAt) / 1000.0, p.lngLat) } },
        steps = stepTimes(lines),
        planned = decodePolyline(plan.shape, 6),
        driven = positions.filter { (it.accuracyM ?: 0.0) < OFF_ROUTE_M }.map { it.lngLat },
    )
}

private fun stepTimes(lines: List<DriveLine>): List<StepTime> {
    val starts = lines.indices.filter { lines[it] is DriveRoute }
    return starts.flatMapIndexed { i, from ->
        val part = lines.subList(from + 1, starts.getOrElse(i + 1) { lines.size })
        stepTimes(lines[from] as DriveRoute, part)
    }
}

/** The steps of one route, by what was recorded until the next one took its place. */
private fun stepTimes(route: DriveRoute, lines: List<DriveLine>): List<StepTime> {
    val shape = decodePolyline(route.shape, 6)
    if (shape.size < 2) return emptyList()
    val cum = cumulative(shape)
    val on = lines.filterIsInstance<DrivePosition>().filter { it.alongM != null && (it.besideM ?: 0.0) <= OFF_ROUTE_M }
    val arrivedAt = (lines.lastOrNull() as? DriveEnd)?.takeIf { it.arrived }?.arrivesAt

    // the next step begins where the last one ended: each search goes on from the one before
    var next = 0

    /** When the car first came to this place along the route. */
    fun reached(m: Double): Long? {
        while (next < on.size && on[next].alongM!! < m) next++
        val b = on.getOrNull(next) ?: return null
        // (not for a trip begun somewhere along its route)
        if (next == 0) return route.at.takeIf { m <= 0 && b.alongM!! <= OFF_ROUTE_M }
        val a = on[next - 1]
        if (b.at - a.at > GAP_MS) return null
        return a.at + ((b.at - a.at) * (m - a.alongM!!) / (b.alongM!! - a.alongM)).toLong()
    }

    var begun = reached(0.0)
    return route.steps.mapNotNull { step ->
        if (step.to !in shape.indices || step.from !in 0 until step.to) return@mapNotNull null
        val from = begun
        // the arrival counts a little before the end of the route
        val crossed = reached(cum[step.to])
        val to = crossed ?: arrivedAt?.takeIf { step.to == shape.lastIndex }
        begun = crossed
        if (from == null || to == null) null
        else StepTime(step.text, step.lengthM, step.timeS, (to - from) / 1000.0)
    }
}
