package org.openwebmap.app.core.text

import org.openwebmap.app.core.engine.Writer
import org.openwebmap.app.core.engine.askCore
import org.openwebmap.app.core.geo.countryAt
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.Place
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.util.Locale

/*
 * What an OSM `opening_hours` value means is decided in Rust, for both apps
 * (engine/crates/owm-core/src/hours). Here, as in the web app's place/openingHours.ts: the clock of
 * the place, the country for its holidays, and what the answers mean on that clock.
 */

/** UNKNOWN: "by appointment", or after the known hours of "18:00+". In the Rust code's order. */
enum class OpenState { CLOSED, OPEN, UNKNOWN }

/** Minutes after midnight, [to] exclusive. Not [sure]: only perhaps open. */
data class OpenRange(val from: Int, val to: Int, val sure: Boolean = true)

/** The opening times of a date at the place. */
data class DayHours(val date: LocalDate, val ranges: List<OpenRange>)

/** [nextChange]: when [state] changes (epoch ms), if within eight days. [week]: from today on, if asked for. */
class OpeningHours(val state: OpenState, val nextChange: Long?, val week: List<DayHours>)

private const val DAY = 24 * 60
/** The days whose clock the request names: today and the eight looked ahead. */
private const val CLOCK_DAYS = 9
private val HOLIDAYS = Regex("\\b(?:PH|SH)\\b|ferien|feiertag", RegexOption.IGNORE_CASE)

/** Whether the place is open at a moment, on its own clock. Null without hours, or with some nobody can read. */
fun Place.openingHours(atMs: Long = System.currentTimeMillis(), week: Boolean = false, zone: ZoneId = zoneAt(lngLat)): OpeningHours? {
    val value = tags["opening_hours"] ?: return null
    val now = Instant.ofEpochMilli(atMs).atZone(zone)
    val today = now.toLocalDate()
    val request = Writer().apply {
        i32(1)
        i32(today.toEpochDay().toInt())
        i32(now.hour * 60 + now.minute)
        for (d in 0L until CLOCK_DAYS) i32(today.plusDays(d).atTime(LocalTime.NOON).atZone(zone).offset.totalSeconds / 60)
        i32(1)
        i32(0)
        // (the borders are only looked at for a value that needs them)
        text((country ?: if (HOLIDAYS in value) countryAt(lngLat) else null).orEmpty())
        text(state.orEmpty())
        f64(lngLat.lon)
        f64(lngLat.lat)
        text(value)
        u8(if (week) 1 else 0)
    }
    val answer = askCore("hours", request) ?: return null
    val state = OpenState.entries.getOrNull(answer.u8()) ?: return null
    val next = answer.i32().takeIf { it >= 0 }
    return OpeningHours(
        state,
        next?.let { today.plusDays((it / DAY).toLong()).atTime(it % DAY / 60, it % 60).atZone(zone).toInstant().toEpochMilli() },
        List(if (week) 7 else 0) { d ->
            DayHours(today.plusDays(d.toLong()), answer.list { OpenRange(answer.i32(), answer.i32(), answer.u8() == 1) })
        },
    )
}

/** "08:00" for minutes after midnight; the end of a day is "24:00" (web: `clock`). */
fun hoursClock(minutes: Int): String =
    if (minutes >= DAY) "24:00" else String.format(Locale.ROOT, "%02d:%02d", minutes / 60, minutes % 60)
