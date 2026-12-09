package org.openwebmap.app.core.model

import org.openwebmap.app.core.api.AirStation
import java.time.Instant

/*
 * The air quality layer's stations, a port of the web app's weather/air.ts.
 */

/** The levels of UBA's air quality index: 0 very good … 4 very poor. */
const val AIR_LEVEL_COUNT = 5

/** UBA's index colours, very good to very poor (web: air.ts AIR_COLORS, styles.css `.air-0` …). */
val AIR_COLORS = listOf("#50ccaa", "#50f0e6", "#f0e641", "#ff5050", "#960032")

/** A reading older than this is drawn faded (Belgium's come about two hours late). */
const val AIR_OLD_MS = 2 * 3_600_000L

private fun epochMs(iso: String): Long? = runCatching { Instant.parse(iso).toEpochMilli() }.getOrNull()

/** The reading is older than AIR_OLD_MS at `nowMs` (a time we can't read: not, as the web app's NaN). */
fun isOldReading(s: AirStation, nowMs: Long): Boolean = epochMs(s.measuredAt)?.let { nowMs - it > AIR_OLD_MS } ?: false

/**
 * The stations the map draws: unknown levels and coordinates left out, the worst level last so
 * it is drawn on top where dots overlap.
 */
fun mapAirStations(stations: List<AirStation>): List<AirStation> =
    stations.filter { it.index in 0 until AIR_LEVEL_COUNT && it.lon.isFinite() && it.lat.isFinite() }.sortedBy { it.index }

/** The newest reading's time, for the legend's "Latest reading 14:00". */
fun newestReading(stations: List<AirStation>): String? = stations.maxOfOrNull { it.measuredAt }?.takeIf { it.isNotEmpty() }
