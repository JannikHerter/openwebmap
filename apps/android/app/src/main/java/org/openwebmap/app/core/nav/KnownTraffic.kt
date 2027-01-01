package org.openwebmap.app.core.nav

import org.openwebmap.app.core.api.ExcludedSpot
import org.openwebmap.app.core.api.closesRoad
import org.openwebmap.app.core.api.closureSpots
import org.openwebmap.app.core.geo.LineIndex
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TrafficEventKind
import java.time.OffsetDateTime
import java.util.concurrent.ConcurrentHashMap

/*
 * The traffic the app last heard of around a trip, for while it hears nothing (offline mode, no
 * connection, a dead zone). A closure or roadworks are planned: they hold until their end time,
 * also offline. A jam's report is of its moment: it holds for a while, then it says nothing.
 * The phone's own router avoids the closures in it (`RoutingHttp`), as the server's router
 * does with the traffic service's.
 */

/** A report of the moment (a jam, an accident) still holds this long after it was heard of. */
const val LIVE_REPORT_KEEP_MS = 15 * 60_000L

/** A closure or roadworks heard of this long ago is dropped, end time or not. */
const val PLANNED_KEEP_MS = 24 * 60 * 60_000L

/**
 * The phone's router avoids at most this many closures, the nearest ones: three spots each,
 * within `max_exclude_locations` of valhalla-offline.json (150), with room for a request's own.
 */
const val PHONE_AVOIDED_CLOSURES = 40

/** How far around a route the closures are looked up that a detour could run into. */
const val CLOSURES_AROUND_M = 5_000

class KnownTraffic(private val nowMs: () -> Long = System::currentTimeMillis) {
    private class Heard(val event: TrafficEvent, val atMs: Long)

    // written by the session's lookups, read by the router's thread
    private val heard = ConcurrentHashMap<String, Heard>()

    /** Reports just heard of (a lookup's answer). */
    fun remember(events: List<TrafficEvent>) {
        val now = nowMs()
        for (e in events) heard[e.id] = Heard(e, now)
        prune(now)
    }

    /**
     * The closures around `line` (within `withinM`) as a lookup just answered: those of before
     * there that it no longer has were lifted. The answer of an older server, which looks only
     * 500 m around a route, forgets no more than what it saw.
     */
    internal fun rememberClosuresAround(line: LineIndex, withinM: Double, answer: List<TrafficEvent>) {
        val now = nowMs()
        val ids = answer.mapTo(HashSet()) { it.id }
        heard.entries.removeIf { (id, h) ->
            id !in ids && closesRoad(h.event) && h.event.geometry.points.any { line.near(it, withinM) != null }
        }
        for (e in answer) heard[e.id] = Heard(e, now)
        prune(now)
    }

    /** The time it goes by (the tests' virtual time). */
    fun now(): Long = nowMs()

    /** Whether the report `id` was heard of and still holds. */
    fun holds(id: String): Boolean = heard[id]?.let { holds(it.event, it.atMs, nowMs()) } == true

    /** Everything that still holds. */
    fun usable(): List<TrafficEvent> {
        val now = nowMs()
        return heard.values.filter { holds(it.event, it.atMs, now) }.map { it.event }
    }

    /** The closures that still hold, where the router must not go. */
    fun closures(): List<TrafficEvent> = usable().filter(::closesRoad)

    private fun prune(now: Long) {
        heard.entries.removeIf { !holds(it.value.event, it.value.atMs, now) }
    }
}

/** A report heard of at `heardAtMs` still says something at `nowMs`. */
internal fun holds(event: TrafficEvent, heardAtMs: Long, nowMs: Long): Boolean {
    val ends = event.endsAt?.let(::timeMs)
    if (ends != null && ends <= nowMs) return false
    val keep = when (event.kind) {
        TrafficEventKind.CLOSURE, TrafficEventKind.ROADWORKS -> PLANNED_KEEP_MS
        else -> LIVE_REPORT_KEEP_MS
    }
    return nowMs - heardAtMs <= keep
}

internal fun timeMs(iso: String): Long? = runCatching { OffsetDateTime.parse(iso).toInstant().toEpochMilli() }.getOrNull()

/**
 * Where the phone's router must not go: spots on the closures nearest `from`, at most `max` of
 * them. In both directions: a report's line is drawn one way whichever side is closed (the
 * server matches its directions onto the roads, the phone has only the line).
 */
fun phoneExclusions(closures: List<TrafficEvent>, from: LngLat, max: Int = PHONE_AVOIDED_CLOSURES): List<List<ExcludedSpot>> =
    closures
        .sortedBy { e -> e.geometry.points.minOfOrNull { distanceM(it, from) } ?: Double.MAX_VALUE }
        .take(max)
        .map { e -> closureSpots(e.geometry).map { it.copy(heading = null, headingTolerance = null) } }
