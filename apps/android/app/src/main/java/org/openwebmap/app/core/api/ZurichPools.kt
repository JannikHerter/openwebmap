package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.PLACE_ZONE
import org.openwebmap.app.core.text.openAt
import org.openwebmap.app.core.text.placeNow
import org.openwebmap.app.core.text.simpleSchedule
import java.time.DayOfWeek
import java.time.Instant
import java.time.temporal.TemporalAdjusters

/** Match only the pool itself. The platform and bike station at Oerlikon share its name. */
fun zurichPoolId(place: Place): String? = if (place.osmType != "way") null else when (place.osmId) {
    19844188L -> "SSD-2" // Bläsi
    124012394L -> "SSD-3" // Bungertwies
    10696509L -> "SSD-4" // City
    31579170L -> "SSD-5" // Käferberg
    55700729L -> "SSD-6" // Leimbach
    37919724L -> "SSD-7" // Oerlikon
    else -> null
}

@Serializable
data class PoolReading(val updated: String, val count: Int, val level: Int)

@Serializable
data class PoolOccupancy(val live: PoolReading? = null, val typical: WeeklyOccupancy? = null) {
    /** A recent reading from the previous hour has no place on this hour's bar. */
    fun currentHourCount(now: Long): Int? = live?.takeIf {
        weekHour(Instant.parse(it.updated).toEpochMilli()) == weekHour(now)
    }?.count
}

/** The city counts outside public hours too. Mask known closures and expire old readings. */
fun PoolOccupancy.forCard(place: Place, now: Long): PoolOccupancy? {
    val hours = place.tags["opening_hours"]?.let(::simpleSchedule)
    val fresh = live?.takeIf {
        val at = runCatching { Instant.parse(it.updated).toEpochMilli() }.getOrNull() ?: return@takeIf false
        it.level in 1..4 && it.count >= 0 && now - at in 0L until 30 * 60_000L &&
            (hours == null || (openAt(hours, placeNow(now)) && openAt(hours, placeNow(at))))
    }
    val chart = typical?.takeIf { it.id == zurichPoolId(place) && it.week.size == 7 && it.week.all { row -> row.size == 24 } }?.let {
        // Hours can depend on the season: each weekday's are those of its next date.
        val today = Instant.ofEpochMilli(now).atZone(PLACE_ZONE.toZoneId()).toLocalDate()
        it.copy(week = it.week.mapIndexed { day, row ->
            val slots = hours?.invoke(today.with(TemporalAdjusters.nextOrSame(DayOfWeek.of(day + 1))))
            row.mapIndexed { hour, value ->
                value?.takeIf { n -> n >= 0 && (slots == null || slots.any { slot -> slot.first <= hour * 60 + 59 && slot.last >= hour * 60 }) }
            }
        })
    }?.takeIf { hourRange(it) != null }
    return if (fresh == null && chart == null) null else PoolOccupancy(fresh, chart)
}

/** One city-wide snapshot through our gateway, with the selected pool picked on the phone. */
suspend fun fetchPool(http: Http, id: String): PoolOccupancy? {
    val res = try {
        http.get("/api/places/v1/zurich-pools")
    } catch (_: ApiException) {
        return null
    }
    if (!res.ok) return null
    return runCatching { lenientJson.decodeFromString<Map<String, PoolOccupancy>>(res.body)[id] }.getOrNull()
}
