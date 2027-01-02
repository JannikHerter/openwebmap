package org.openwebmap.app.core.model

import org.openwebmap.app.core.api.ForecastHour
import java.time.Instant

/*
 * The hours of a forecast, a port of the web app's weather/hours.ts.
 */

const val FORECAST_HOUR_MS = 3_600_000L

/** Less is "0 mm" when rounded. */
private const val MIN_HOUR_MM = 0.05

/** An hour as people read "15:00": the weather from three to four. */
data class HourAhead(
    /** When the hour begins (epoch ms). */
    val start: Long,
    val tempC: Double,
    val windKph: Double?,
    /** Of the hour that begins then. */
    val sky: String,
    val precipMm: Double?,
) {
    /** Enough rain or snow to name the amount. */
    val wet: Boolean get() = (precipMm ?: 0.0) >= MIN_HOUR_MM
}

/**
 * The forecast by the hour that begins. A [ForecastHour] has the temperature and the wind at its
 * time, but the rain and the sky of the hour before it: read as they are, a shower from three to
 * four would stand at four. So an hour takes its rain from the value at its end, and its
 * temperature from the one at its beginning. The hour that has begun already has no such value
 * any more: it takes both from its end, as the forecast's headline does.
 */
fun hoursAhead(hours: List<ForecastHour>, now: Long): List<HourAhead> {
    // Drop elapsed hours before pairing so the first hour agrees with the headline.
    val timed = hours.mapNotNull { h ->
        val end = runCatching { Instant.parse(h.time).toEpochMilli() }.getOrNull()
        if (end != null && end > now) end to h else null
    }
    return timed.mapIndexed { i, (at, end) ->
        val start = at - FORECAST_HOUR_MS
        val beginning = timed.getOrNull(i - 1)?.takeIf { it.first == start }?.second ?: end
        HourAhead(start, beginning.tempC, beginning.windKph, end.sky, end.precipMm)
    }
}
