package org.openwebmap.app.ui

import org.openwebmap.app.R
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.timeline.Segment
import org.openwebmap.app.core.timeline.Trip
import org.openwebmap.app.core.timeline.TripMode
import org.openwebmap.app.core.timeline.Visit
import org.openwebmap.app.core.timeline.VisitName
import org.openwebmap.app.map.Sketch
import java.time.LocalDate
import java.time.ZoneId

/** One day of the timeline on the screen (its panel). */
data class TimelineDay(
    val day: LocalDate,
    val load: Load = Load.LOADING,
    val segments: List<Segment> = emptyList(),
    /** Deletions already accounted for when reading these segments. */
    val deletionCount: Int = 0,
    /** Names of the visits found so far, by the visit's start. */
    val names: Map<Long, VisitName> = emptyMap(),
    /** The visit or trip picked in the list (its start): shown on the map. */
    val selected: Long? = null,
    /** Visits (their start) the phone has looked for a name for: one still without may be asked of the server. */
    val looked: Set<Long> = emptySet(),
    /** Visits (their start) whose name is being asked of the server. */
    val asking: Set<Long> = emptySet(),
)

/** The day's start and end (midnight to midnight in the phone's time zone), in ms. */
fun dayBounds(day: LocalDate, zone: ZoneId = ZoneId.systemDefault()): Pair<Long, Long> =
    day.atStartOfDay(zone).toInstant().toEpochMilli() to day.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()

/**
 * How much before the day's start the points are read: a visit begun the evening before (the
 * night at home) is recognised as one and shown from midnight.
 */
const val TIMELINE_LOOKBACK_MS = 12 * 60 * 60_000L

/**
 * How far past the day's end the points are read, as far as before its start: a trip across
 * midnight is measured to the edge, and a night without positions (a fused provider sends
 * none while the phone lies still) ends at midnight on both days.
 */
const val TIMELINE_LOOKAHEAD_MS = TIMELINE_LOOKBACK_MS

fun TripMode.color(): String = when (this) {
    TripMode.WALK -> "#16a34a"
    TripMode.BIKE -> "#0891b2"
    TripMode.VEHICLE -> "#2563eb"
    TripMode.PLANE -> "#7c3aed"
    TripMode.UNKNOWN -> "#6b7280"
}

val TripMode.icon: Int
    get() = when (this) {
        TripMode.WALK -> R.drawable.ic_walk
        TripMode.BIKE -> R.drawable.ic_bike
        TripMode.VEHICLE -> R.drawable.ic_car
        TripMode.PLANE -> R.drawable.ic_plane
        TripMode.UNKNOWN -> R.drawable.ic_directions
    }

val TripMode.label: Int
    get() = when (this) {
        TripMode.WALK -> R.string.timelineWalk
        TripMode.BIKE -> R.string.timelineBike
        TripMode.VEHICLE -> R.string.timelineVehicle
        TripMode.PLANE -> R.string.timelinePlane
        TripMode.UNKNOWN -> R.string.timelineMoving
    }

private const val VISIT_COLOR = "#dc2626"

/** The day drawn on the map: trips as lines in their mode's colour, visits as dots; the picked one wider. */
fun timelineSketch(day: TimelineDay): List<Sketch> =
    day.segments.mapNotNull { s ->
        when (s) {
            is Trip -> s.points.takeIf { it.size > 1 }?.let { points ->
                Sketch.Path(points.map { it.at }, "timeline", s.mode.color(), if (day.selected == s.startMs) 6f else 3.5f)
            }
            else -> null
        }
    } + day.segments.filterIsInstance<Visit>().map { Sketch.Dot(it.center, "timeline", VISIT_COLOR) }

/** The positions a segment covers, to fit the map to it. */
fun Segment.extent(): List<LngLat> = when (this) {
    is Trip -> points.map { it.at }
    is Visit -> listOf(center)
    is org.openwebmap.app.core.timeline.Gap -> listOfNotNull(from, to)
}
