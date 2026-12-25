package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import org.openwebmap.app.core.geo.LngLat
import java.util.Locale

/*
 * Port of apps/web/src/reach/transitArea.ts: where public transport gets one in time, leaving some
 * time within an hour, one area per time step (apps/transit/src/reach.ts).
 */

/** The minutes the area by public transport offers (web: state.tsx `REACH_TRANSIT_MINUTES`). */
val REACH_TRANSIT_MINUTES = listOf(30, 45, 60, 90)

/** The minutes on offer, and the one of them for what was chosen, maybe for another way to travel (web: state.tsx). */
fun reachChoice(transit: Boolean, minutes: Int): Pair<List<Int>, Int> {
    val offered = if (transit) REACH_TRANSIT_MINUTES else REACH_MINUTES
    return offered to (offered.firstOrNull { it >= minutes } ?: 60)
}

/** The steps shown for a time: its thirds. */
fun reachSteps(minutes: Int): List<Int> = (1..3).map { minutes * it / 3 }

/** From when one may leave, for an hour: the time chosen, else now in steps of five minutes, so that asking again gets the same answer. */
fun leavingFrom(chosen: Long?, now: Long): Long {
    val step = 5 * 60_000L
    return chosen ?: ((now + step - 1) / step * step)
}

enum class NoTransitArea { NO_STOPS, NO_DEPARTURES, OUTSIDE_TIMETABLE }

/** The largest step first, each with a point on its edge for its label. */
data class TransitArea(
    val steps: List<Step>,
    /** Why there is no area. */
    val none: NoTransitArea? = null,
    /** With OUTSIDE_TIMETABLE: the days there are timetables of, epoch ms. */
    val timetable: LongRange? = null,
) {
    data class Step(val minutes: Int, val polygons: List<Rings>, val label: LngLat)
}

@Serializable
internal data class TransitAreaDto(
    val features: List<Feature>,
    val none: String? = null,
    val timetable: Range? = null,
    /** Read apart ([creditsOf]). */
    val credits: JsonElement? = null,
) {
    @Serializable
    data class Range(val from: Long, val until: Long)

    @Serializable
    data class Feature(val properties: Properties, val geometry: Geometry)

    @Serializable
    data class Properties(val contour: Int, val label: List<Double>)

    @Serializable
    data class Geometry(val coordinates: List<List<List<List<Double>>>>)

    fun area() = TransitArea(
        features.map { f ->
            val polygons = f.geometry.coordinates.map { rings -> rings.map { ring -> ring.map { (lon, lat) -> LngLat(lon, lat) } } }
            TransitArea.Step(f.properties.contour, polygons, f.properties.label.let { (lon, lat) -> LngLat(lon, lat) })
        },
        when (none) {
            "no-stops" -> NoTransitArea.NO_STOPS
            "no-departures" -> NoTransitArea.NO_DEPARTURES
            "outside-timetable" -> NoTransitArea.OUTSIDE_TIMETABLE
            else -> null
        },
        timetable?.let { it.from..it.until },
    )
}

internal fun transitAreaQuery(at: LngLat, minutes: Int, time: Long, regionalOnly: Boolean): List<Pair<String, String>> = buildList {
    add("lat" to "%.6f".format(Locale.ROOT, at.lat))
    add("lon" to "%.6f".format(Locale.ROOT, at.lon))
    add("time" to time.toString())
    add("contours" to reachSteps(minutes).joinToString(","))
    if (regionalOnly) add("transitModes" to REGIONAL_MODES.joinToString(","))
}
