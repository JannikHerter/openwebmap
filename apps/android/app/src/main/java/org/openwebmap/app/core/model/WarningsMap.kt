package org.openwebmap.app.core.model

import org.openwebmap.app.core.api.MapWarning
import org.openwebmap.app.core.api.WARNINGS_MAP_PRECISION
import org.openwebmap.app.core.api.WarningGap
import org.openwebmap.app.core.api.WarningShape
import org.openwebmap.app.core.api.WarningsMapAnswer
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.countryAt
import org.openwebmap.app.core.geo.decodePolyline
import java.time.Instant
import java.time.ZoneId
import kotlin.math.max
import kotlin.math.min

/*
 * The weather warnings layer's data, a port of the web app's weather/warningsMap.ts
 * (docs/data-sources/weather.md#on-the-map).
 */

/** Drawn from moderate to extreme: the more severe one lies on top. */
val WARNING_SEVERITIES = listOf("moderate", "severe", "extreme")
val WARNING_COLORS = listOf("#f2b705", "#f0700a", "#c8102e")

class WarningArea(val polygons: Polygons) {
    val box: BBox

    init {
        var (west, south, east, north) = BBox(180.0, 90.0, -180.0, -90.0)
        for (rings in polygons) for (p in rings.firstOrNull().orEmpty()) {
            west = min(west, p.lon)
            south = min(south, p.lat)
            east = max(east, p.lon)
            north = max(north, p.lat)
        }
        box = BBox(west, south, east, north)
    }

    /** Inside the outer ring of one of its polygons and in no hole of it. */
    fun contains(at: LngLat): Boolean = box.contains(at) && polygons.any { rings ->
        var inside = false
        for (ring in rings) for (i in 1 until ring.size) {
            val a = ring[i - 1]
            val b = ring[i]
            if ((a.lat > at.lat) != (b.lat > at.lat) && at.lon < (b.lon - a.lon) * (at.lat - a.lat) / (b.lat - a.lat) + a.lon) inside = !inside
        }
        inside
    }

    /** Whether any of it is in the view: an edge of it, or all of the view lies inside. */
    fun inView(view: BBox): Boolean {
        if (box.west > view.east || box.east < view.west || box.south > view.north || box.north < view.south) return false
        val edge = polygons.any { rings -> rings.any { ring -> (1 until ring.size).any { crosses(ring[it - 1], ring[it], view) } } }
        return edge || contains(LngLat((view.west + view.east) / 2, (view.south + view.north) / 2))
    }
}

/** Whether a line from a to b touches the box (Liang–Barsky). */
private fun crosses(a: LngLat, b: LngLat, box: BBox): Boolean {
    var from = 0.0
    var to = 1.0
    /** Cuts the line where it leaves this side; false: all of it is outside. */
    fun cut(d: Double, room: Double): Boolean {
        if (d == 0.0) return room >= 0
        if (d < 0) from = max(from, room / d) else to = min(to, room / d)
        return true
    }
    return cut(a.lon - b.lon, a.lon - box.west) && cut(b.lon - a.lon, box.east - a.lon) &&
        cut(a.lat - b.lat, a.lat - box.south) && cut(b.lat - a.lat, box.north - a.lat) && from <= to
}

/** `from`, `to`: when it holds (ms); one without an end stays until its service takes it back. */
class DrawnWarning(val warning: MapWarning, val area: WarningArea, val from: Long, val to: Long) {
    val level get() = WARNING_SEVERITIES.indexOf(warning.severity)

    fun holdsIn(span: WarningSpan) = from < span.to && to > span.from
}

class DrawnGap(val gap: WarningGap, val area: WarningArea) {
    /** On land its map is complete: it isn't hatched. */
    val isCoast get() = gap.why == "coast"
}

class WarningsData(val warnings: List<DrawnWarning>, val gaps: List<DrawnGap>, val checked: Map<String, String>)

private fun areaOf(shape: WarningShape) = WarningArea(shape.map { rings -> rings.map { decodePolyline(it, WARNINGS_MAP_PRECISION) } })

private fun epochMs(iso: String?): Long? = iso?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }

fun readWarnings(answer: WarningsMapAnswer): WarningsData {
    val shapes = answer.shapes.map(::areaOf)
    return WarningsData(
        answer.warnings.mapNotNull { w ->
            val area = shapes.getOrNull(w.shape) ?: return@mapNotNull null
            DrawnWarning(w, area, epochMs(w.onset) ?: Long.MIN_VALUE, epochMs(w.expires) ?: Long.MAX_VALUE)
        },
        answer.gaps.map { DrawnGap(it, areaOf(it.shape)) },
        answer.checked,
    )
}

/** A time to look at: now, the rest of today, or one of the next days (ms, `to` not included). */
data class WarningSpan(val from: Long, val to: Long)

/** Now, today and the next two days, on this device's clock. Services rarely warn further ahead. */
fun warningSpansAt(nowMs: Long, zone: ZoneId = ZoneId.systemDefault()): List<WarningSpan> {
    val today = Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate()
    fun midnight(days: Long) = today.plusDays(days).atStartOfDay(zone).toInstant().toEpochMilli()
    return listOf(
        WarningSpan(nowMs, nowMs + 1),
        WarningSpan(nowMs, midnight(1)),
        WarningSpan(midnight(1), midnight(2)),
        WarningSpan(midnight(2), midnight(3)),
    )
}

/**
 * `gaps`: the countries in the view whose warnings aren't all there, by code. `coast`: those where
 * only some for the coast or the sea are missing.
 */
data class WarningsLook(val state: LayerState?, val gaps: List<String>, val coast: List<String> = emptyList())

/**
 * What a view shows at a time. With one of the gaps in view, "nothing here" would be a claim we
 * can't make, nor where the `center` is not in a country we know.
 */
fun WarningsData.lookAt(
    view: BBox,
    center: LngLat,
    span: WarningSpan,
    known: (LngLat) -> Boolean = { countryAt(it) != null },
): WarningsLook {
    val missing = gaps.filter { it.area.inView(view) }
    val state = when {
        warnings.any { it.holdsIn(span) && it.area.inView(view) } -> null
        missing.any { !it.isCoast && it.area.contains(center) } -> LayerState.NotHere
        missing.isNotEmpty() -> null
        else -> if (known(center)) LayerState.Empty else LayerState.NotHere
    }
    val (coast, others) = missing.partition { it.isCoast }
    return WarningsLook(state, others.map { it.gap.country }, coast.map { it.gap.country })
}

/** MeteoAlarm's terms: at most ten minutes from its feeds to the user. */
private const val OLD_MS = 10 * 60_000L

/** Since when the data is too old: our copy (`atMs`), or what the server had of MeteoAlarm by then. */
fun oldSince(checked: Map<String, String>, atMs: Long, nowMs: Long): Long? =
    min(atMs, epochMs(checked["meteoalarm"]) ?: atMs).takeIf { nowMs - it > OLD_MS }

/** The warnings at a point in a time, the most severe first, and the gap it is in. */
data class WarningsAt(val warnings: List<MapWarning>, val gap: WarningGap?)

fun WarningsData.at(at: LngLat, span: WarningSpan) = WarningsAt(
    // (the server sends the most severe last, as they are drawn)
    warnings.filter { it.holdsIn(span) && it.area.contains(at) }.map { it.warning }.reversed(),
    gaps.firstOrNull { it.area.contains(at) }?.gap,
)
