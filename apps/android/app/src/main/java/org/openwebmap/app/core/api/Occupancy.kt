package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.openAt
import org.openwebmap.app.core.text.placeNow
import org.openwebmap.app.core.text.simpleSchedule
import java.time.DayOfWeek
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters
import java.util.TimeZone

/*
 * How busy a place is, from the counts its operator publishes (`/v1/occupancy`). A port of the
 * web app's place/occupancy.ts and the types of packages/shared ("VenueOccupancy"). Who counts
 * where is the places service's business: the app only looks up the place on the card.
 */

@Serializable
data class OccupancyLevel(val value: Int, val of: Int)

@Serializable
data class OccupancyReading(val updated: String, val until: String, val count: Int, val level: OccupancyLevel? = null)

@Serializable
data class VenueOccupancy(
    /** Whom to credit, with the licence. */
    val source: String,
    /** The venue's IANA time zone: the hours of [typical] are its local ones. */
    val timeZone: String,
    val live: OccupancyReading? = null,
    val typical: WeeklyOccupancy? = null,
) {
    val zone: ZoneId get() = runCatching { ZoneId.of(timeZone) }.getOrDefault(REGION_ZONE)

    /** A recent reading from the previous hour has no place on this hour's bar. */
    fun currentHourCount(now: Long): Int? = live?.takeIf {
        weekHour(Instant.parse(it.updated).toEpochMilli(), zone) == weekHour(now, zone)
    }?.count
}

@Serializable
private data class OccupancyResponse(val venues: Map<String, VenueOccupancy> = emptyMap())

/** "w10696509", as the service names an OSM object. */
fun osmKey(place: Place): String? {
    val type = place.osmType?.firstOrNull() ?: return null
    return place.osmId?.let { "$type$it" }
}

/** Counts are new every few minutes. Which venues have any hardly changes. */
private const val REUSE_MS = 60_000L
private const val REUSE_MISSING_MS = 600_000L

class OccupancyApi(private val http: Http, private val nowMs: () -> Long = System::currentTimeMillis) {
    private class Snapshot(var at: Long = 0, var venues: Map<String, VenueOccupancy>? = null)

    private val last = ServerCache(http) { Snapshot() }

    /**
     * The place's counts, null without any or without an answer. Every card asks for the same
     * list of all venues and picks its own here: the request doesn't say which place is open.
     */
    suspend fun of(place: Place): VenueOccupancy? {
        val key = osmKey(place) ?: return null
        val now = nowMs()
        val cache = last.current()
        val snapshot = cache.values
        synchronized(snapshot) {
            snapshot.venues?.let { if (now - snapshot.at < (if (key in it) REUSE_MS else REUSE_MISSING_MS)) return it[key] }
        }
        val res = try {
            http.getFromServer("/api/places/v1/occupancy", emptyList(), cache.server)
        } catch (_: ApiException) {
            return null
        }
        if (!res.ok || cache !== last.current()) return null
        val venues = runCatching { lenientJson.decodeFromString<OccupancyResponse>(res.body).venues }.getOrNull() ?: return null
        synchronized(snapshot) {
            snapshot.at = now
            snapshot.venues = venues
        }
        return venues[key]
    }
}

/** Sensors can count outside public hours: known closures are left out, and old readings. */
fun VenueOccupancy.forCard(place: Place, now: Long): VenueOccupancy? {
    val hours = place.tags["opening_hours"]?.let(::simpleSchedule)
    val clock = TimeZone.getTimeZone(zone)
    val fresh = live?.takeIf {
        val at = epochMs(it.updated) ?: return@takeIf false
        val until = epochMs(it.until) ?: return@takeIf false
        it.count >= 0 && now in at until until &&
            (hours == null || (openAt(hours, placeNow(now, clock)) && openAt(hours, placeNow(at, clock))))
    }
    val chart = typical?.takeIf { it.week.size == 7 && it.week.all { row -> row.size == 24 } }?.let {
        // Hours can depend on the season: each weekday's are those of its next date.
        val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
        it.copy(week = it.week.mapIndexed { day, row ->
            val slots = hours?.invoke(today.with(TemporalAdjusters.nextOrSame(DayOfWeek.of(day + 1))))
            row.mapIndexed { hour, value ->
                value?.takeIf { n -> n >= 0 && (slots == null || slots.any { slot -> slot.first <= hour * 60 + 59 && slot.last >= hour * 60 }) }
            }
        })
    }?.takeIf { hourRange(it) != null }
    return if (fresh == null && chart == null) null else copy(live = fresh, typical = chart)
}

private fun epochMs(iso: String) = runCatching { Instant.parse(iso).toEpochMilli() }.getOrNull()
