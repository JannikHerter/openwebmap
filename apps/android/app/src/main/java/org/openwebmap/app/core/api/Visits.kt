package org.openwebmap.app.core.api

import org.openwebmap.app.core.model.MAX_STAY_MIN
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.Visit
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/*
 * When a trip is at each of its stops (a port of the web app's directions/visits.ts). A stop's
 * visit belongs to the place in the list of stops, so it moves with it.
 */

/**
 * What the trip does at each of `places`: what was set there, and the planned charging of an
 * electric car (core/api/Ev.kt; the web app doesn't keep it with the stop) where no stay was.
 */
fun visitsOf(places: List<Place>, electric: Boolean): List<Visit?> = places.map { place ->
    val visit = place.visit
    if (!electric || place.plannedChargingMinutes == 0 || visit?.stayMin != null) visit
    else (visit ?: Visit()).copy(stayMin = place.plannedChargingMinutes)
}

/** Arrival and departure at a waypoint (epoch ms). */
data class StopTime(
    val arrive: Long,
    val leave: Long,
    /** After the time to be there by, a minute or more. */
    val lateS: Int? = null,
)

/**
 * Arrival and departure at every waypoint, from the time each leg takes. `visits`: one per
 * waypoint, those of the start and the destination don't count. Without a time (`planned`) the
 * trip leaves `now`. A trip that has to arrive by a time leaves the start and each stop as late
 * as it can.
 */
fun tripTimes(legsS: List<Double>, visits: List<Visit?>, planned: PlannedTime?, now: Long): List<StopTime> {
    fun stop(i: Int) = if (i in 1 until legsS.size) visits.getOrNull(i) else null
    fun stayMs(visit: Visit?) = (visit?.stayMin ?: 0) * 60_000L
    // the latest departures that still keep the arrival
    val latest = arrayOfNulls<Long>(legsS.size)
    var start = planned?.atMs ?: now
    if (planned?.arriveBy == true) {
        var at = planned.atMs
        for (i in legsS.indices.reversed()) {
            at -= (legsS[i] * 1000).toLong()
            latest[i] = at
            val visit = stop(i)
            at = min(at - stayMs(visit), visit?.arriveBy ?: at)
        }
        start = latest.firstOrNull() ?: start
    }
    val times = mutableListOf(StopTime(start, start))
    var at = start
    legsS.forEachIndexed { i, legS ->
        val arrive = at + (legS * 1000).toLong()
        val visit = stop(i + 1)
        val last = i == legsS.lastIndex
        at = if (last) arrive
        else max(max(arrive + stayMs(visit), visit?.leaveAfter ?: arrive), latest[i + 1] ?: arrive)
        val by = if (last) planned?.takeIf { it.arriveBy }?.atMs else visit?.arriveBy
        times += StopTime(arrive, at, lateness(arrive, by))
    }
    return times
}

private fun lateness(arrive: Long, by: Long?): Int? = by?.let { ((arrive - it) / 1000.0).roundToInt() }?.takeIf { it >= 60 }

/** The same for a trip by public transport, from the times of the ways between its stops. */
fun sectionTimes(sections: List<TransitSection>, visits: List<Visit?>, planned: PlannedTime?): List<StopTime> =
    listOf(sections.first().start.let { StopTime(it, it) }) + sections.mapIndexed { k, section ->
        val next = sections.getOrNull(k + 1)
        val by = if (next != null) visits.getOrNull(k + 1)?.arriveBy else planned?.takeIf { it.arriveBy }?.atMs
        StopTime(section.end, next?.start ?: section.end, lateness(section.end, by))
    }

/**
 * When a trip under way is at the stops still ahead: from here (the first one), with
 * `remainingS` left to drive. `legsS`: those of the whole route. `visits`: the trip's, up to the
 * destination's (those behind may be gone already). `ahead`: how many stops are still to come.
 */
fun timesAhead(remainingS: Double, legsS: List<Double?>, visits: List<Visit?>, ahead: Int, now: Long): List<StopTime> {
    val later = legsS.takeLast(ahead.coerceIn(0, max(0, legsS.size - 1))).map { it ?: 0.0 }
    return tripTimes(listOf(max(0.0, remainingS - later.sum())) + later, listOf(null) + visits.takeLast(later.size + 1), null, now)
}

/** Seconds to stay at each waypoint, as far as they don't depend on the clock. */
fun staysS(visits: List<Visit?>): List<Int> =
    visits.mapIndexed { i, visit -> if (i in 1 until visits.lastIndex) (visit?.stayMin ?: 0) * 60 else 0 }

/** Seconds spent at each waypoint. */
fun waits(times: List<StopTime>): List<Int> = times.map { ((it.leave - it.arrive) / 1000.0).roundToInt() }

/** The route's time per leg, if the router gave all of them. */
internal fun knownLegs(legTimesS: List<Double?>): List<Double>? = legTimesS.filterNotNull().takeIf { it.isNotEmpty() && it.size == legTimesS.size }

/** When a route is at each waypoint, if the router said how long each leg takes (web: valhalla.ts `routeTimes`). */
fun routeTimes(route: Route, visits: List<Visit?>, planned: PlannedTime?, now: Long): List<StopTime>? =
    knownLegs(route.legTimesS)?.let { tripTimes(it, visits, planned, now) }

private val MINUTE: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm'Z'").withZone(ZoneOffset.UTC)

/** `1-45,2-30`: the stop's index and its value, for shared links. */
private fun <T : Any> param(visits: List<Visit?>, value: (Visit) -> T?, text: (T) -> String): String =
    visits.mapIndexedNotNull { i, visit ->
        visit?.takeIf { i in 1 until visits.lastIndex }?.let(value)?.let { "$i-${text(it)}" }
    }.joinToString(",")

/** The visits of the stops on the way for a link: `stay`, `after` and `by`, those there are. */
fun visitParams(visits: List<Visit?>): List<Pair<String, String>> {
    // to the minute, as the fields have it
    val clock = { at: Long -> MINUTE.format(Instant.ofEpochMilli(at)) }
    return listOf(
        "stay" to param(visits, Visit::stayMin) { it.toString() },
        "after" to param(visits, Visit::leaveAfter, clock),
        "by" to param(visits, Visit::arriveBy, clock),
    ).filter { it.second.isNotEmpty() }
}

/** The visit at waypoint `index` of a shared link. What can't be read is left out. */
fun visitFrom(params: Map<String, String>, index: Int): Visit? {
    fun value(key: String) = params[key]?.split(',')?.firstOrNull { it.startsWith("$index-") }?.substringAfter('-')
    fun time(key: String) = value(key)?.let { runCatching { OffsetDateTime.parse(it).toInstant().toEpochMilli() }.getOrNull() }
    return Visit(value("stay")?.toIntOrNull()?.takeIf { it in 1..MAX_STAY_MIN }, time("after"), time("by")).takeUnless { it == Visit() }
}
