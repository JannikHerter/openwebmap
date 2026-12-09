package org.openwebmap.app.core.timeline

import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM

/*
 * The timeline: where the phone was, as visits and trips (docs/research/2026-12-timeline.md).
 * Android only, no web counterpart: a browser can't record in the background. Plain Kotlin,
 * computed from the recorded points each time a day is shown (nothing derived is stored, so a
 * better rule here applies to the whole history at once).
 */

/** One recorded position. `timeMs`: when the device took it, wall clock (UTC milliseconds). */
data class TimelinePoint(
    val timeMs: Long,
    val at: LngLat,
    val accuracyM: Double? = null,
    val speedMps: Double? = null,
)

/**
 * How a trip was made, guessed from its speeds alone. Car, bus and train go at speeds that
 * overlap: they are one "vehicle" until the trip is matched to roads or rails.
 */
enum class TripMode { WALK, BIKE, VEHICLE, PLANE, UNKNOWN }

sealed interface Segment {
    val startMs: Long
    val endMs: Long
    val durationMs: Long get() = endMs - startMs
}

/** A stay at one place: `center` is the mean of its positions, `radiusM` how far they spread. */
data class Visit(
    override val startMs: Long,
    override val endMs: Long,
    val center: LngLat,
    val radiusM: Double,
    val points: Int,
) : Segment

/** A way from one place to the next: the positions on it, from the last of one visit to the first of the next. */
data class Trip(
    override val startMs: Long,
    override val endMs: Long,
    val points: List<TimelinePoint>,
    val distanceM: Double,
    val mode: TripMode,
) : Segment

/** No positions recorded (the recording was off, the phone too, or it moved without a fix). */
data class Gap(
    override val startMs: Long,
    override val endMs: Long,
    val from: LngLat?,
    val to: LngLat?,
) : Segment

/**
 * The thresholds of the stay detection: a visit is at least `minStayMs` within `radiusM` of
 * its middle (the stay-point detection of Li et al. 2008, with the middle of the points so
 * far instead of the first one; the same idea as Dawarich's, Reitti's and GeoPulse's).
 */
data class StayRules(
    val radiusM: Double = 100.0,
    val minStayMs: Long = 5 * 60_000L,
    /** Positions less precise than this are left out (a phone indoors without GPS: cell towers). */
    val maxAccuracyM: Double = 150.0,
    /** Longer without a position while moving: a gap, not a straight trip. */
    val maxTripGapMs: Long = 15 * 60_000L,
    /** At one place before and after, a time without positions counts as being there, up to this. */
    val maxStayGapMs: Long = 12 * 60 * 60_000L,
    /**
     * A "trip" between two visits at the same place is noise (a fix that jumped) if it is this
     * short, or has at most `maxExcursionFixes` positions of its own (while the phone stays
     * put, positions come minutes apart; once it moves, every few seconds).
     */
    val maxExcursionMs: Long = 3 * 60_000L,
    val maxExcursionFixes: Int = 2,
)

/**
 * The visits, trips and gaps of a run of points (any order, any length). Pure: the same points
 * give the same timeline.
 */
fun segment(input: List<TimelinePoint>, rules: StayRules = StayRules()): List<Segment> {
    val points = input
        .filter { (it.accuracyM ?: 0.0) <= rules.maxAccuracyM }
        .sortedBy { it.timeMs }
        .distinctBy { it.timeMs }
    if (points.isEmpty()) return emptyList()
    val stays = findStays(points, rules).map { trimEdges(points, it, rules) }
    val out = ArrayList<Segment>()
    var left = 0 // the last point of the place left (the first point before any visit)
    for (stay in stays) {
        if (stay.first > left) addMoving(out, points, left, stay.first, rules)
        out += visitOf(points, stay.first, stay.last)
        left = stay.last
    }
    if (points.size - 1 > left) addMoving(out, points, left, points.size - 1, rules)
    return mergeExcursions(out, rules)
}

/** Index ranges of the stays: grown from each point while the next lies near the middle so far. */
private fun findStays(points: List<TimelinePoint>, rules: StayRules): List<IntRange> {
    val stays = ArrayList<IntRange>()
    var i = 0
    while (i < points.size) {
        var sumLon = points[i].at.lon
        var sumLat = points[i].at.lat
        var j = i + 1
        while (j < points.size) {
            val n = j - i
            val middle = LngLat(sumLon / n, sumLat / n)
            if (distanceM(middle, points[j].at) > rules.radiusM) break
            if (points[j].timeMs - points[j - 1].timeMs > rules.maxStayGapMs) break
            sumLon += points[j].at.lon
            sumLat += points[j].at.lat
            j++
        }
        if (points[j - 1].timeMs - points[i].timeMs >= rules.minStayMs) {
            stays += i until j
            i = j
        } else {
            i++
        }
    }
    return stays
}

/**
 * A stay grown from the first point near the place includes the last bit of the way there and
 * the first of the way on (everything within the radius): those positions go to the trips, so a
 * trip is as long as it was and the visit begins on arrival.
 */
private fun trimEdges(points: List<TimelinePoint>, stay: IntRange, rules: StayRules): IntRange {
    // no way there before the first stay of the points, no way on after the last
    val trimStart = stay.first > 0
    val trimEnd = stay.last < points.size - 1
    var first = stay.first
    var last = stay.last
    // the middle moves as the edges are cut off: again until it holds
    run {
        repeat(8) {
            val center = centerOf(points, first, last)
            fun outside(p: TimelinePoint) = distanceM(center, p.at) > maxOf(rules.radiusM * EDGE_SHARE, p.accuracyM ?: 0.0)
            val before = first to last
            while (trimStart && first < last && outside(points[first])) first++
            while (trimEnd && last > first && outside(points[last])) last--
            if (before == (first to last)) return@run
        }
    }
    // too little left to be a stay: as it was
    return if (points[last].timeMs - points[first].timeMs >= rules.minStayMs) first..last else stay
}

/** How far from a visit's middle (a share of the radius) its first and last positions may be. */
private const val EDGE_SHARE = 0.3

/**
 * Where the time between points[from] and points[to] was spent: each position weighs as long as
 * the phone stayed until the next (up to 5 min). Positions come every few seconds while moving
 * and minutes apart while still, so a plain mean would lean toward the way there.
 */
private fun centerOf(points: List<TimelinePoint>, from: Int, to: Int): LngLat {
    var lon = 0.0
    var lat = 0.0
    var total = 0.0
    for (k in from..to) {
        val w = if (k < to) (points[k + 1].timeMs - points[k].timeMs).coerceIn(1_000L, MAX_WEIGHT_MS).toDouble() else 1_000.0
        lon += points[k].at.lon * w
        lat += points[k].at.lat * w
        total += w
    }
    return LngLat(lon / total, lat / total)
}

private const val MAX_WEIGHT_MS = 5 * 60_000L

private fun visitOf(points: List<TimelinePoint>, from: Int, to: Int): Visit {
    val part = points.subList(from, to + 1)
    val center = centerOf(points, from, to)
    val spread = part.map { distanceM(center, it.at) }.sorted()
    // the spread of most of the positions: one far fix doesn't make the place larger
    val radius = spread[((spread.size - 1) * 0.9).toInt()]
    return Visit(part.first().timeMs, part.last().timeMs, center, radius, part.size)
}

/**
 * The way from points[from] to points[to] (both ends included: the last position of the place
 * left and the first of the place reached), split where no position came for too long.
 */
private fun addMoving(out: MutableList<Segment>, points: List<TimelinePoint>, from: Int, to: Int, rules: StayRules) {
    if (to <= from) return
    var start = from
    for (k in from + 1..to) {
        val gap = points[k].timeMs - points[k - 1].timeMs
        if (gap > rules.maxTripGapMs) {
            if (k - 1 > start) out += tripOf(points.subList(start, k))
            out += Gap(points[k - 1].timeMs, points[k].timeMs, points[k - 1].at, points[k].at)
            start = k
        }
    }
    if (to > start) out += tripOf(points.subList(start, to + 1))
}

private fun tripOf(part: List<TimelinePoint>): Trip {
    var length = 0.0
    for (k in 1 until part.size) length += distanceM(part[k - 1].at, part[k].at)
    return Trip(part.first().timeMs, part.last().timeMs, part.toList(), length, guessMode(part))
}

/**
 * Two visits at the same place with a short "trip" between are one: indoors a fix jumps a few
 * hundred metres and back. Also a gap between visits at one place (recording was off a while).
 */
private fun mergeExcursions(segments: List<Segment>, rules: StayRules): List<Segment> {
    val out = ArrayList<Segment>()
    for (s in segments) {
        out += s
        while (out.size >= 3) {
            val b = out[out.size - 1] as? Visit ?: break
            val between = out[out.size - 2]
            val a = out[out.size - 3] as? Visit ?: break
            val short = (between is Trip && (between.durationMs <= rules.maxExcursionMs || between.points.size - 2 <= rules.maxExcursionFixes)) ||
                (between is Gap && between.durationMs <= rules.maxStayGapMs)
            if (!short || distanceM(a.center, b.center) > rules.radiusM) break
            repeat(3) { out.removeAt(out.size - 1) }
            val n = a.points + b.points
            out += Visit(
                a.startMs, b.endMs,
                LngLat((a.center.lon * a.points + b.center.lon * b.points) / n, (a.center.lat * a.points + b.center.lat * b.points) / n),
                maxOf(a.radiusM, b.radiusM), n,
            )
        }
    }
    return out
}

/**
 * The mode of a trip from the speeds between its positions (the reported ones when the
 * device gives them): the typical speed and a high one, so a walk with a sprint for the bus
 * stays a walk and a bike ride with a stop at a light stays a ride.
 */
fun guessMode(points: List<TimelinePoint>): TripMode {
    val speeds = ArrayList<Double>()
    var judged = 0.0
    var unjudged = 0.0
    var unjudgedS = 0.0
    for (k in 1 until points.size) {
        val dt = (points[k].timeMs - points[k - 1].timeMs) / 1000.0
        val step = distanceM(points[k - 1].at, points[k].at)
        // far apart in time, the straight line says little of the speed
        if (dt <= 0 || dt > 120) {
            unjudged += step
            unjudgedS += maxOf(dt, 0.0)
            continue
        }
        judged += step
        speeds += points[k].speedMps ?: (step / dt)
    }
    // most of the way between positions minutes apart (the recording woke late): the speeds of
    // the rest (often the wobble at the place reached) say nothing of it
    if (unjudged > judged) {
        return if (unjudgedS > 0 && unjudged / unjudgedS > PLANE_MPS) TripMode.PLANE else TripMode.UNKNOWN
    }
    if (speeds.size < 3) {
        // too few positions: the average over the whole way, if there is one
        val dt = (points.last().timeMs - points.first().timeMs) / 1000.0
        if (points.size < 2 || dt <= 0) return TripMode.UNKNOWN
        val v = distanceM(points.first().at, points.last().at) / dt
        return if (v > PLANE_MPS) TripMode.PLANE else TripMode.UNKNOWN
    }
    speeds.sort()
    val typical = speeds[speeds.size / 2]
    val high = speeds[((speeds.size - 1) * 0.9).toInt()]
    return when {
        high > PLANE_MPS -> TripMode.PLANE
        typical <= WALK_TYPICAL_MPS && high <= WALK_HIGH_MPS -> TripMode.WALK
        typical <= BIKE_TYPICAL_MPS && high <= BIKE_HIGH_MPS -> TripMode.BIKE
        else -> TripMode.VEHICLE
    }
}

// 7 and 11 km/h; 23 and 32 km/h (a fast e-bike); 250 km/h is faster than the trains here go
// most of the time but slower than a plane soon after take-off
private const val WALK_TYPICAL_MPS = 2.0
private const val WALK_HIGH_MPS = 3.0
private const val BIKE_TYPICAL_MPS = 6.5
private const val BIKE_HIGH_MPS = 9.0
// 360 km/h: no train here is that fast (ICE and Thalys run at up to 300–320 km/h)
private const val PLANE_MPS = 100.0

/**
 * The part of a timeline between `fromMs` and `toMs` (a day): visits and gaps cut at the
 * edges, trips to their positions in it (and the one just outside each edge, so the line
 * reaches the edge).
 */
fun clip(segments: List<Segment>, fromMs: Long, toMs: Long): List<Segment> = segments.mapNotNull { s ->
    if (s.endMs <= fromMs || s.startMs >= toMs) return@mapNotNull null
    val start = maxOf(s.startMs, fromMs)
    val end = minOf(s.endMs, toMs)
    when (s) {
        is Visit -> s.copy(startMs = start, endMs = end)
        is Gap -> s.copy(startMs = start, endMs = end)
        is Trip -> {
            if (s.startMs >= fromMs && s.endMs <= toMs) return@mapNotNull s
            val first = (s.points.indexOfFirst { it.timeMs >= fromMs } - 1).coerceAtLeast(0)
            val last = s.points.indexOfLast { it.timeMs <= toMs }.let { if (it < 0) s.points.size - 1 else (it + 1).coerceAtMost(s.points.size - 1) }
            val part = s.points.subList(first, last + 1).toMutableList()
            // a step across an edge ends at the edge: where the phone was then (on the straight line)
            if (part.size >= 2 && part[0].timeMs < fromMs) part[0] = between(part[0], part[1], fromMs)
            if (part.size >= 2 && part.last().timeMs > toMs) part[part.size - 1] = between(part[part.size - 2], part.last(), toMs)
            val length = (1 until part.size).sumOf { distanceM(part[it - 1].at, part[it].at) }
            s.copy(startMs = start, endMs = end, points = part, distanceM = length)
        }
    }
}

/** The position at `timeMs` on the straight line from `a` to `b`. */
private fun between(a: TimelinePoint, b: TimelinePoint, timeMs: Long): TimelinePoint {
    val f = (timeMs - a.timeMs).toDouble() / (b.timeMs - a.timeMs)
    return TimelinePoint(timeMs, LngLat(a.at.lon + (b.at.lon - a.at.lon) * f, a.at.lat + (b.at.lat - a.at.lat) * f))
}

/** What a day adds up to: time and distance per mode, and how many places. */
data class DaySummary(
    val visits: Int,
    val distanceM: Map<TripMode, Double>,
    val movingMs: Long,
) {
    val totalDistanceM: Double get() = distanceM.values.sum()
}

fun summarize(segments: List<Segment>): DaySummary {
    val trips = segments.filterIsInstance<Trip>()
    return DaySummary(
        visits = segments.count { it is Visit },
        distanceM = trips.groupBy { it.mode }.mapValues { (_, t) -> t.sumOf { it.distanceM } },
        movingMs = trips.sumOf { it.durationMs },
    )
}
