package org.openwebmap.app.core.model

import org.openwebmap.app.core.api.AirStation
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.isElsewhere
import org.openwebmap.app.core.geo.zoneAt
import java.time.Instant
import java.time.ZoneId

/*
 * The air quality layer's stations, a port of the web app's weather/air.ts.
 */

/** The levels of UBA's air quality index: 0 very good … 4 very poor. */
const val AIR_LEVEL_COUNT = 5

/** UBA's index colours, very good to very poor (web: air.ts AIR_COLORS, styles.css `.air-0` …). */
val AIR_COLORS = listOf("#50ccaa", "#50f0e6", "#f0e641", "#ff5050", "#960032")

/** Indicative PM2.5 only, separate from the five index colours. */
const val AIR_SENSOR_COLOR = "#805ad5"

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
    stations.filter {
        val valid = if (it.monitorId != null) it.monitorId > 0 && it.index == null else it.index != null && it.index in 0 until AIR_LEVEL_COUNT
        valid && it.lon.isFinite() && it.lat.isFinite()
    }.sortedBy { it.index }

/** The newest reading's time, for the legend's "Latest reading 14:00". */
fun newestReading(stations: List<AirStation>): String? = stations.maxOfOrNull { it.measuredAt }?.takeIf { it.isNotEmpty() }

/** No single local time when dots tied for latest are on different clocks. */
data class AirReadingTime(val atMs: Long, val zone: ZoneId?)

fun latestAirTime(stations: List<AirStation>): AirReadingTime? {
    val newest = newestReading(stations) ?: return null
    val at = epochMs(newest) ?: return null
    var zone: ZoneId? = null
    for (s in stations) {
        if (s.measuredAt != newest) continue
        val here = zoneAt(LngLat(s.lon, s.lat))
        if (zone != null && zone != here && isElsewhere(at, zone, here)) return AirReadingTime(at, null)
        zone = here
    }
    return AirReadingTime(at, zone)
}

/** Farther than this from every station, there is no network of stations we know. */
private const val NO_STATIONS_M = 100_000.0

/**
 * The layer's state for a view, from the stations we have (web: air.ts `airState`). Between two
 * stations of a network there is "nothing here"; where no network is near, no data.
 */
fun airState(stations: List<AirStation>?, failed: Boolean, view: BBox?, center: LngLat, nowMs: Long): LayerState? {
    if (stations == null) return if (failed) LayerState.Failed else LayerState.Loading
    if (view == null) return null
    if (stations.none { view.contains(LngLat(it.lon, it.lat)) }) {
        if (failed) return LayerState.Failed
        return if (stations.any { distanceM(center, LngLat(it.lon, it.lat)) < NO_STATIONS_M }) LayerState.Empty else LayerState.NotHere
    }
    val newest = newestReading(stations) ?: return null
    return if (epochMs(newest)?.let { nowMs - it > AIR_OLD_MS } == true) LayerState.Old(newest) else null
}
