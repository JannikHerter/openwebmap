package org.openwebmap.app.ui

import android.content.Context
import android.text.format.DateFormat
import android.text.format.DateUtils
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.openwebmap.app.R
import org.openwebmap.app.core.api.TransitItinerary
import org.openwebmap.app.core.geo.isElsewhere
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.Route
import java.time.Instant
import java.time.ZoneId
import java.util.Calendar
import java.util.Date
import java.util.Formatter
import java.util.Locale
import java.util.TimeZone
import kotlin.math.abs

/*
 * Times on the clock of the place they are about, marked "local time" where the phone's clock
 * shows another (web: lib/format.ts).
 */

@Composable
internal fun AppViewModel.currentMinute(): Long =
    clockMinutes.collectAsStateWithLifecycle(initialValue = now() / 60_000 * 60_000).value

/** The time of day as the device shows times (12 or 24 hours), on its own clock or on a zone's. */
internal fun clockTime(context: Context, at: Long, zone: ZoneId? = null): String =
    DateFormat.getTimeFormat(context).apply { if (zone != null) timeZone = TimeZone.getTimeZone(zone) }.format(Date(at))

private fun marked(context: Context, text: String, elsewhere: Boolean) =
    if (elsewhere) context.getString(R.string.localTime, text) else text

/** With its day, when that isn't today: "Mon 18:40". */
internal fun dayTime(context: Context, at: Long, zone: ZoneId, now: Long): String {
    fun day(at: Long) = Instant.ofEpochMilli(at).atZone(zone).toLocalDate()
    return if (day(at) == day(now)) clockTime(context, at, zone) else clockSpan(context, at, zone, now = now)
}

/** The time where it happens: "18:40", or "18:40 local time". */
internal fun localClock(context: Context, at: Long, zone: ZoneId): String =
    marked(context, clockTime(context, at, zone), isElsewhere(at, zone))

/** `DateUtils.formatDateTime` where it happens (`zone` null: on the phone's clock), marked like [localClock]. */
internal fun localDateTime(context: Context, at: Long, flags: Int, zone: ZoneId?): String {
    if (zone == null) return DateUtils.formatDateTime(context, at, flags)
    val text = DateUtils.formatDateRange(context, Formatter(StringBuilder(), Locale.getDefault()), at, at, flags, zone.id).toString()
    return marked(context, text, isElsewhere(at, zone))
}

/**
 * "17:50 – 18:26", with the day in front when it is not today's ("Mon 05:57 – 08:42"): the
 * next connection from a village may be the day after tomorrow's. Each end on the clock of its
 * place: `from` at the start, `to` at the end. Show the arrival day if it differs from departure.
 */
internal fun clockSpan(
    context: Context, start: Long, from: ZoneId, end: Long? = null, to: ZoneId = from,
    now: Long = System.currentTimeMillis(), nowZone: ZoneId = from,
): String {
    fun day(at: Long, zone: ZoneId) = Instant.ofEpochMilli(at).atZone(zone).toLocalDate()
    fun time(at: Long, zone: ZoneId, reference: Long, referenceZone: ZoneId): String {
        // Keep a 12-hour clock's AM/PM with its time when the heading wraps.
        val clock = clockTime(context, at, zone).replace(' ', '\u00a0')
        if (day(at, zone) == day(reference, referenceZone)) return clock
        // Further than a week away the weekday alone would be the wrong one's.
        if (abs(at - reference) > 6 * 24 * 3_600_000L) return "${mediumDate(context, at, zone)} $clock"
        val weekday = Calendar.getInstance(TimeZone.getTimeZone(zone)).apply { timeInMillis = at }
            .getDisplayName(Calendar.DAY_OF_WEEK, Calendar.SHORT, Locale.getDefault()).orEmpty()
        return "$weekday $clock"
    }
    val times = time(start, from, now, nowZone) + (end?.let { " – ${time(it, to, start, from)}" } ?: "")
    return marked(context, times, isElsewhere(start, from) || (end != null && isElsewhere(end, to)))
}

/** When a connection leaves and arrives, each on the clock there. */
internal fun clockSpan(context: Context, trip: TransitItinerary): String {
    val from = trip.legs.firstOrNull()?.let { zoneAt(it.from.lngLat) } ?: ZoneId.systemDefault()
    val to = trip.legs.lastOrNull()?.let { zoneAt(it.to.lngLat) } ?: from
    return clockSpan(context, trip.start, from, trip.end, to)
}

/** Each end of a route is on its own clock: Germany to Finland arrives on Finnish time. */
internal val Route.startZone: ZoneId get() = shape.firstOrNull()?.let(::zoneAt) ?: ZoneId.systemDefault()
internal val Route.endZone: ZoneId get() = shape.lastOrNull()?.let(::zoneAt) ?: ZoneId.systemDefault()

/** "12 Dec 2026", the day on the clocks of a zone. */
internal fun mediumDate(context: Context, at: Long, zone: ZoneId): String =
    DateFormat.getMediumDateFormat(context).apply { timeZone = TimeZone.getTimeZone(zone) }.format(Date(at))

/** Says so above times that aren't the phone's (a timetable has each stop's own). */
@Composable
internal fun LocalTimesNote(times: List<Pair<Long, ZoneId>>, modifier: Modifier = Modifier) {
    if (times.none { (at, zone) -> isElsewhere(at, zone) }) return
    Text(
        stringResource(R.string.localTimes),
        modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("localTimes"),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}
