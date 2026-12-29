package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route

/*
 * Surface and road types along a route, and its traffic lights: a port of the breakdown part of
 * the web app's directions/routeDetails.ts (trace_attributes over the exact shape, see
 * `Router.roadBreakdown`).
 */

/** Share of the route per category, in metres (for the surface / road-type bars). */
data class BreakdownPart(val key: String, val meters: Double)

data class RoadBreakdown(
    val surface: List<BreakdownPart>,
    val roads: List<BreakdownPart>,
    /** On foot: metres per SAC hiking grade (`SAC_KEYS`). */
    val difficulty: List<BreakdownPart>,
    /** The hardest SAC grade on the way: 0 none, 1 = T1 … 6 = T6. */
    val hardestSac: Int,
    /** Traffic lights on the way, in metres along the route. */
    val signals: List<Double>,
    /** Height of the road on the way (cars; for the use of an electric one). */
    val heights: List<Height>,
)

@Serializable
internal data class VNode(val traffic_signal: Boolean? = null)

/** The edge attributes the breakdown reads (a trace_attributes edge). */
@Serializable
internal data class EdgeKinds(
    val surface: String? = null,
    /** OSM `sac_scale` of a path: 0 none, 1 = T1 hiking … 6 = T6 difficult alpine hiking. */
    val sac_scale: Int? = null,
    val road_class: String? = null,
    val use: String? = null,
    val cycle_lane: String? = null,
    /** km */
    val length: Double? = null,
    /** A traffic light at the end of the edge, in the direction of travel. */
    val traffic_signal: Boolean? = null,
    val end_node: VNode? = null,
    /** Metres above the sea; in a tunnel those of the mountain over it. */
    val mean_elevation: Double? = null,
    val tunnel: Boolean? = null,
)

/** The height in the middle of each edge (from `offsetM`), but not in tunnels. */
internal fun heightsOf(edges: List<EdgeKinds>, offsetM: Double): List<Height> {
    var along = offsetM
    return edges.mapNotNull { e ->
        val length = (e.length ?: 0.0) * 1000
        val middle = along + length / 2
        along += length
        e.mean_elevation?.takeIf { e.tunnel != true }?.let { Height(middle, it) }
    }
}

@Serializable
internal data class KindsTrace(val edges: List<EdgeKinds>? = null)

/** Signals this close together are one junction (e.g. both halves of a dual carriageway). */
private const val SAME_JUNCTION_M = 30.0

/**
 * Where the route meets a traffic light, in metres along it (from `offsetM`). Valhalla marks the
 * edge that ends at a light in the direction of travel; the node flag is rarely set, but read too.
 */
internal fun signalPositions(edges: List<EdgeKinds>, offsetM: Double): List<Double> {
    val out = ArrayList<Double>()
    var along = offsetM
    for (e in edges) {
        along += (e.length ?: 0.0) * 1000
        if (e.traffic_signal != true && e.end_node?.traffic_signal != true) continue
        val last = out.lastOrNull()
        if (last != null && along - last < SAME_JUNCTION_M) continue
        out += along
    }
    return out
}

val SURFACE_KEYS = listOf("paved", "compacted", "unpaved", "unknown")
val ROAD_KEYS_BIKE = listOf("cycleway", "quiet", "main", "path")
val ROAD_KEYS_CAR = listOf("motorway", "main", "local")

/** A stop this far from where the route reaches it was moved by the router: the UI says so. */
const val MISSED_STOP_M = 200.0

/**
 * A car's stop this far from its route may have been cut off by a live closure (Router.kt asks the
 * router). Nearer it is a walk from where a car can get to: a park, a pedestrian zone, or a closed
 * street with an open one beside it, where the way through the closure would be worse
 * (docs/architecture.md, "Cut off by a closure", with the measurements).
 */
const val CUT_OFF_M = 500.0

/**
 * A stop outside our countries (or at sea) and this far from its route has none of our roads: the
 * router took the nearest one, up to 35 km away, in another country (Kaliningrad's in Poland). In our
 * countries such a stop is a hut or a glacier, and the road nearest to it the right answer.
 */
const val NO_ROAD_M = 5000.0

/**
 * A stop the route doesn't get to: its position in the trip's points (0 = the start), what is left,
 * and that as a straight line, from where the route reaches it to the stop itself.
 */
data class MissedStop(val index: Int, val meters: Double, val line: List<LngLat>)

/**
 * The stops the route misses by `MISSED_STOP_M` or more, the worst first (web: routeDetails.ts
 * `missedStops`). The router takes the nearest way the trip may use, which can be far away: a
 * hike limited to T1 turns round 2 km below the Zugspitzplatt, a drive ends at the edge of a
 * forest. `stops` are the trip's points (start first, destination last); a null one isn't checked.
 */
fun missedStops(route: Route, stops: List<LngLat?>): List<MissedStop> {
    val reached = buildList {
        add(0 to route.shape.firstOrNull())
        for (m in route.maneuvers) m.stop?.let { add(it to route.shape.getOrNull(m.beginShapeIndex)) }
        add(stops.lastIndex to route.shape.lastOrNull())
    }
    return reached.mapNotNull { (index, at) ->
        val stop = stops.getOrNull(index) ?: return@mapNotNull null
        if (at == null) return@mapNotNull null
        MissedStop(index, distanceM(at, stop), listOf(at, stop)).takeIf { it.meters >= MISSED_STOP_M }
    }.sortedByDescending { it.meters }
}

/**
 * A stop for `missedStops` (web: `stopsToReach`). A round trip's are points on a circle, called
 * [roundTripPoint]: any way near them will do.
 */
fun Place.toReach(roundTripPoint: String): LngLat? = lngLat.takeUnless { isPin && name == roundTripPoint }

/**
 * What is left of the way to the stops and the destination during a trip, to be dotted on the map
 * (web: RouteLayer.tsx). The start is behind.
 */
fun gapsAhead(route: Route, waypoints: List<Place>, roundTripPoint: String = ""): List<List<LngLat>> =
    missedStops(route, waypoints.mapIndexed { i, w -> if (i == 0) null else w.toReach(roundTripPoint) }).map { it.line }

/** Parts of a hike by SAC grade: none (roads, plain paths), T1, T2, T3 or harder (4 series). */
val SAC_KEYS = listOf("sac0", "sac1", "sac2", "sac3")

/** An edge's part of a hike's difficulty bar. */
internal fun sacPart(e: EdgeKinds): String = SAC_KEYS[(e.sac_scale ?: 0).coerceIn(0, 3)]

/** The hardest SAC grade along the edges: 0 none, 1 = T1 … 6 = T6. */
internal fun hardestSac(edges: List<EdgeKinds>): Int = edges.maxOfOrNull { it.sac_scale ?: 0 } ?: 0

/** Valhalla surface → paved / compacted (gravel, fine) / unpaved (dirt, path) / unknown. */
fun surfaceClass(surface: String?): String = when (surface) {
    "paved_smooth", "paved", "paved_rough" -> "paved"
    "compacted", "gravel" -> "compacted"
    "dirt", "path", "impassable" -> "unpaved"
    else -> "unknown"
}

/** What kind of way an edge is, from a cyclist's/walker's or a driver's point of view. */
internal fun roadClass(e: EdgeKinds, motorised: Boolean): String {
    if (motorised) {
        return when (e.road_class) {
            "motorway", "trunk" -> "motorway"
            "primary", "secondary" -> "main"
            else -> "local"
        }
    }
    val paved = surfaceClass(e.surface) == "paved"
    // paths/tracks: asphalt ones (e.g. the Vennbahn, mapped as highway=path) are cycle paths,
    // unpaved ones are trails
    if (e.use in setOf("track", "path", "mountain_bike", "steps")) return if (paved && e.use != "steps") "cycleway" else "path"
    if (e.use == "cycleway" || e.cycle_lane == "dedicated" || e.cycle_lane == "separated" || e.use == "footway" || e.use == "pedestrian") return "cycleway"
    if (e.road_class in setOf("primary", "secondary", "trunk", "motorway")) return "main"
    return "quiet"
}

internal fun breakdownOf(edges: List<EdgeKinds>, keys: List<String>, classify: (EdgeKinds) -> String): List<BreakdownPart> {
    val meters = LinkedHashMap<String, Double>().apply { keys.forEach { put(it, 0.0) } }
    for (e in edges) {
        val key = classify(e)
        meters[key] = (meters[key] ?: 0.0) + (e.length ?: 0.0) * 1000
    }
    return keys.map { BreakdownPart(it, meters[it] ?: 0.0) }
}

/** Whether a costing drives (the web app's `isMotorised`). */
fun isMotorised(costing: String): Boolean = costing != "bicycle" && costing != "pedestrian"

/** The breakdown of a route's pieces (trace_attributes answers, with where each piece starts on the route). */
internal fun roadBreakdownOf(pieces: List<Pair<Double, List<EdgeKinds>>>, costing: String): RoadBreakdown {
    val edges = pieces.flatMap { it.second }
    val motorised = isMotorised(costing)
    return RoadBreakdown(
        surface = breakdownOf(edges, SURFACE_KEYS) { surfaceClass(it.surface) },
        roads = breakdownOf(edges, if (motorised) ROAD_KEYS_CAR else ROAD_KEYS_BIKE) { roadClass(it, motorised) },
        difficulty = breakdownOf(edges, SAC_KEYS, ::sacPart),
        hardestSac = hardestSac(edges),
        signals = pieces.flatMap { (offset, e) -> signalPositions(e, offset) },
        heights = pieces.flatMap { (offset, e) -> heightsOf(e, offset) },
    )
}
