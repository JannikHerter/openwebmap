package org.openwebmap.app.core.outing

import kotlinx.serialization.Serializable
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.model.Place
import java.util.Locale

/*
 * Hikes by public transport (GLOSSARY.md: Stage; #179): Stages of waymarked hiking routes a
 * trip from home reaches, or the Stages of one route picked on the map, from the transit
 * service (apps/transit/src/hikes.ts). Choosing one makes it the Tour of an Outing by public
 * transport: from its first stop along the route to its last (the route as a track to follow).
 * A port of the web app's outing/hikes.ts.
 */

@Serializable
data class StageEnd(
    val stopId: String,
    val name: String = "",
    val lat: Double,
    val lon: Double,
    /** From home to this stop by public transport (s); discovery only. */
    val travelS: Double? = null,
)

@Serializable
data class StageRoute(val id: String, val name: String = "", val ref: String? = null, val network: String? = null)

@Serializable
data class Stage(
    val route: StageRoute,
    val from: StageEnd,
    val to: StageEnd,
    val lengthM: Double,
    /** Metres up and down; both null when the service had no heights (then `hikeS` is flat). */
    val ascentM: Double? = null,
    val descentM: Double? = null,
    /** DIN 33466 on the route (s), the walks from and to the stops not included. */
    val hikeS: Double,
    /** The route between the two stops, encoded polyline precision 5. */
    val shape: String = "",
)

@Serializable
internal data class StagesDto(val stages: List<Stage> = emptyList())

/** A range in seconds. */
data class Span(val minS: Int, val maxS: Int)

/** How long a Stage may take (DIN, s): the choices offered, the middle one first. */
val STAGE_LENGTHS = listOf(Span(2 * 3600, 4 * 3600), Span(3 * 3600, 6 * 3600), Span(5 * 3600, 8 * 3600))

/** How long the trip there takes (s), discovery only: the nearer bands out of town. */
val TRAVEL_TIMES = listOf(Span(0, 3600), Span(3600, 2 * 3600), Span(2 * 3600, 3 * 3600))

/** A waymarked route picked on the map: its id (`r<relation>`), its name, and where it was tapped. */
data class HikesRoute(val id: String, val name: String, val at: LngLat)

/**
 * The request for Stages: of `route` around where it was tapped, or (without one) reached from
 * `home` leaving at `timeMs`, the start `travel` away.
 */
fun hikesRequest(length: Span, route: HikesRoute?, home: LngLat?, timeMs: Long?, travel: Span?): Pair<String, List<Pair<String, String>>> {
    val q = mutableListOf("min" to length.minS.toString(), "max" to length.maxS.toString())
    (route?.at ?: home)?.let {
        q += "lat" to "%.6f".format(Locale.ROOT, it.lat)
        q += "lon" to "%.6f".format(Locale.ROOT, it.lon)
    }
    if (route != null) {
        q += "id" to route.id
        return "/api/transit/v1/hikes/route" to q
    }
    if (timeMs != null) q += "time" to timeMs.toString()
    if (travel != null) {
        q += "travel" to travel.maxS.toString()
        if (travel.minS > 0) q += "mintravel" to travel.minS.toString()
    }
    return "/api/transit/v1/hikes" to q
}

/**
 * Stages couldn't be had. `unavailable`: the service has no hiking routes (503);
 * `unknownRoute`: it doesn't know the route (404: shorter than a Stage, or newer than its data).
 */
class HikesException(status: Int, cause: Throwable? = null) : Exception("hikes $status", cause) {
    val unavailable: Boolean = status == 503
    val unknownRoute: Boolean = status == 404
}

/** The Stage's line. */
fun stageLine(stage: Stage): List<LngLat> = decodePolyline(stage.shape, 5)

private fun stopPlace(end: StageEnd) = Place(id = "stop:${end.stopId}", name = end.name, lngLat = LngLat(end.lon, end.lat))

/**
 * The trip a Stage becomes: from its first stop to its last, along the route (a track: the
 * stops to and from the route are walked as the router finds).
 */
fun stageTrip(stage: Stage): Triple<Place, Place, List<LngLat>> {
    val from = stopPlace(stage.from)
    val to = stopPlace(stage.to)
    return Triple(from, to, listOf(from.lngLat) + stageLine(stage) + to.lngLat)
}
