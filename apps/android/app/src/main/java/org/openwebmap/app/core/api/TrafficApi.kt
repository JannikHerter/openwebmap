package org.openwebmap.app.core.api

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LineIndex
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Snap
import org.openwebmap.app.core.geo.angleDiff
import org.openwebmap.app.core.geo.bboxOf
import org.openwebmap.app.core.geo.bearingDeg
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.geo.densify
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.geo.simplifyLine
import org.openwebmap.app.core.geo.snapToLine
import org.openwebmap.app.core.model.EventGeometry
import org.openwebmap.app.core.model.PlannedLeg
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TrafficEventKind
import java.util.Locale
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.roundToInt

/*
 * The traffic service's API (/api/traffic/v1, contract: packages/shared/src/index.ts). A port
 * of the web app's traffic/api.ts, flow.ts, grid.ts and the route matching of
 * useRouteIncidents.ts.
 */

/** Levels in the order the speeds refer to them by index (`FLOW_LEVELS`). */
enum class FlowLevel { FREE, MODERATE, SLOW, JAM, CLOSED }

/** A measured stretch of road with its current level, for the traffic layer. */
data class FlowSegment(val id: Long, val level: FlowLevel, val speedKph: Double, val coordinates: List<LngLat>)

/** Road shapes of the measured segments in a view; they change rarely, so the app keeps them. */
class FlowShapes(val epoch: String, val lines: Map<Long, List<LngLat>>)

@Serializable
internal data class PackedFlowShapes(
    val epoch: String = "",
    val precision: Int = 5,
    /** `[segment id, index into sources, encoded line]` */
    val features: List<JsonArray> = emptyList(),
)

@Serializable
internal data class FlowSpeedsResponse(
    val epoch: String = "",
    /** `[segment id, speed km/h, free-flow km/h or 0, index into FLOW_LEVELS]` */
    val speeds: List<List<Double>> = emptyList(),
)

/**
 * Grows a bbox to a grid of cells about two screen tiles wide at this zoom, so nearby views
 * share one request URL (and the traffic service's cache of finished answers).
 */
fun snapToGrid(bbox: BBox, zoom: Double): BBox {
    val cell = 720 / 2.0.pow(max(0.0, floor(zoom)))
    fun down(v: Double) = floor(v / cell) * cell
    fun up(v: Double) = ceil(v / cell) * cell
    fun round(v: Double) = (v * 1e4).roundToInt() / 1e4
    return BBox(round(down(bbox.west)), round(down(bbox.south)), round(up(bbox.east)), round(up(bbox.north)))
}

private fun JsonObject.string(key: String) = (this[key] as? JsonPrimitive)?.contentOrNull
private fun JsonObject.bool(key: String) = (this[key] as? JsonPrimitive)?.booleanOrNull ?: false

private fun position(e: JsonElement): LngLat? {
    val a = e as? JsonArray ?: return null
    val lon = (a.getOrNull(0) as? JsonPrimitive)?.doubleOrNull ?: return null
    val lat = (a.getOrNull(1) as? JsonPrimitive)?.doubleOrNull ?: return null
    return LngLat(lon, lat).takeIf { it.isValid }
}

private val KINDS = mapOf(
    "closure" to TrafficEventKind.CLOSURE,
    "roadworks" to TrafficEventKind.ROADWORKS,
    "jam" to TrafficEventKind.JAM,
    "slow-traffic" to TrafficEventKind.SLOW_TRAFFIC,
    "accident" to TrafficEventKind.ACCIDENT,
    "hazard" to TrafficEventKind.HAZARD,
)

/** One GeoJSON feature of the events API; null if it has no usable geometry or id. */
internal fun parseEvent(feature: JsonElement): TrafficEvent? {
    val f = feature as? JsonObject ?: return null
    val p = f["properties"] as? JsonObject ?: return null
    val g = f["geometry"] as? JsonObject ?: return null
    val geometry = when (g.string("type")) {
        "Point" -> g["coordinates"]?.let(::position)?.let { EventGeometry.Point(it) }
        "LineString" -> (g["coordinates"] as? JsonArray)?.mapNotNull(::position)
            ?.takeIf { it.isNotEmpty() }?.let { EventGeometry.Line(it) }
        else -> null
    } ?: return null
    val id = p.string("id") ?: return null
    return TrafficEvent(
        id = id,
        source = p.string("source") ?: "",
        kind = KINDS[p.string("kind")] ?: TrafficEventKind.OTHER,
        title = p.string("title") ?: "",
        description = (p["description"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty(),
        road = p.string("road"),
        direction = p.string("direction"),
        startsAt = p.string("startsAt"),
        endsAt = p.string("endsAt"),
        // one without `active` counts as in force now
        active = (p["active"] as? JsonPrimitive)?.booleanOrNull ?: true,
        blocking = p.bool("blocking"),
        delayMinutes = (p["delayMinutes"] as? JsonPrimitive)?.doubleOrNull?.roundToInt(),
        measure = p.string("measure"),
        cause = p.string("cause"),
        rampOnly = p.bool("rampOnly"),
        updatedAt = p.string("updatedAt"),
        geometry = geometry,
        routable = p.bool("routable"),
        penalized = p.bool("penalized"),
        notPlaced = p.bool("notPlaced"),
        averageSpeedKph = (p["averageSpeedKph"] as? JsonPrimitive)?.doubleOrNull?.roundToInt(),
        maxSpeedKph = (p["maxSpeedKph"] as? JsonPrimitive)?.doubleOrNull?.roundToInt(),
        advisory = p.bool("advisory"),
        closedRoads = (p["closedRoads"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty(),
    )
}

private fun parseEvents(body: String): List<TrafficEvent> {
    val root = runCatching { lenientJson.parseToJsonElement(body) }.getOrNull() as? JsonObject
        ?: throw ApiException("traffic events: unreadable answer")
    return (root["features"] as? JsonArray).orEmpty().mapNotNull(::parseEvent)
}

private const val MAX_DISTANCE_M = 40.0

/**
 * Where the route turns into a reported road, the road before the turn is as near to the line's
 * first point. This far along the line, only the road after it is.
 */
private const val PAST_TURN_M = 100.0

/**
 * A route on a closed road has the same shape there, from the same road network. Other roads run
 * as near as 4 m to it (a slip road behind its barrier).
 */
private const val SAME_ROAD_M = 3.0

/** On the closed road for this long, or for half of a shorter one: not where two roads fork. */
private const val SHARED_M = 50.0

/** More than `SAME_ROAD_M`, in degrees. */
private const val PAD = 1e-4

/**
 * A closure the router applies now: blocked, or (a long one) avoided where it can be. Not a
 * recommendation, nor what is only planned.
 */
fun closesRoad(e: TrafficEvent): Boolean =
    e.kind == TrafficEventKind.CLOSURE && e.active && !e.advisory && (e.blocking || e.penalized)

/** Whether an event lies on the route and holds for its direction (see `geometryOnRoute`). */
internal fun eventOnRoute(event: TrafficEvent, route: LineIndex): Boolean = geometryOnRoute(event, route) != null

/**
 * An event's geometry in driving order if it lies on the route and holds for its direction, else
 * null. Where the traffic service names the closed road (`closedRoads`), the route has to drive
 * along it: each of its stretches has a direction, while the publisher's line is drawn from
 * whichever end (one line for a two-way road closed both ways) and as near to an open road beside
 * it. Without it the line decides: at least two of its points on the route, in driving order, so a
 * route that joins or leaves the road midway counts too. `during` gets where on the route that is,
 * and can turn it down (web: `routeEventGeometry`).
 */
internal fun geometryOnRoute(event: TrafficEvent, route: LineIndex, during: (Double, Double) -> Boolean = { _, _ -> true }): EventGeometry? {
    val geometry = event.geometry
    if (geometry !is EventGeometry.Line || event.closedRoads.isEmpty()) return geometry.takeIf { lineOnRoute(it, route, during) }
    val road = event.closedRoads.asSequence().map { decodePolyline(it, 6) }
        .firstOrNull { road -> drivenAlong(route.shape, road).any { during(it.start, it.endInclusive) } } ?: return null
    val (from, to) = listOf(geometry.coordinates.firstOrNull(), geometry.coordinates.lastOrNull())
        .map { end -> end?.let { snapToLine(road, it)?.alongM } ?: 0.0 }
    return if (from <= to) geometry else EventGeometry.Line(geometry.coordinates.reversed())
}

/** The stretches of the route on the closed roads, each in the road's direction, in order. */
internal fun closedStretches(route: List<LngLat>, closedRoads: List<String>): List<ClosedFloatingPointRange<Double>> {
    val out = ArrayList<ClosedFloatingPointRange<Double>>()
    for (s in closedRoads.flatMap { drivenAlong(route, decodePolyline(it, 6)) }.sortedBy { it.start }) {
        val last = out.lastOrNull()
        // closer together than this they are one
        if (last != null && s.start <= last.endInclusive + SHARED_M) out[out.lastIndex] = last.start..maxOf(last.endInclusive, s.endInclusive)
        else out += s
    }
    return out
}

/**
 * Where the route drives along a closed road (one of `closedRoads`), in its direction, in metres
 * along the route. Follows the route, not the road: a route can use the same road there and back.
 */
internal fun drivenAlong(route: List<LngLat>, road: List<LngLat>): List<ClosedFloatingPointRange<Double>> {
    if (road.size < 2) return emptyList()
    val line = LineIndex(road)
    val needed = minOf(SHARED_M, lineLength(road) / 2)
    val box = bboxOf(road)
    val out = ArrayList<ClosedFloatingPointRange<Double>>()
    // where the route came onto the road, and how far it has driven since
    var from: Double? = null
    var driven = 0.0
    var passed = 0.0 // the route up to the piece looked at
    for (i in 1 until route.size) {
        val a = route[i - 1]
        val b = route[i]
        val length = distanceM(a, b)
        if (maxOf(a.lon, b.lon) < box.west - PAD || minOf(a.lon, b.lon) > box.east + PAD ||
            maxOf(a.lat, b.lat) < box.south - PAD || minOf(a.lat, b.lat) > box.north + PAD
        ) {
            from = null
            passed += length
            continue
        }
        val steps = maxOf(1, ceil(length / 5).toInt())
        for (k in 0..steps) {
            val f = k.toDouble() / steps
            val alongM = line.near(LngLat(a.lon + (b.lon - a.lon) * f, a.lat + (b.lat - a.lat) * f), SAME_ROAD_M)?.alongM
            if (k > 0) driven += length / steps
            val start = from
            if (alongM == null || start == null || abs(alongM - start - driven) > driven * 0.2 + 1) {
                from = alongM
                driven = 0.0
            } else if (driven > 0 && driven >= needed) {
                val end = passed + length * f
                val last = out.lastOrNull()
                if (last != null && last.start >= end - driven - 1) out[out.lastIndex] = last.start..end
                else out += (end - driven)..end
            }
        }
        passed += length
    }
    return out
}

private fun lineOnRoute(geometry: EventGeometry, route: LineIndex, during: (Double, Double) -> Boolean): Boolean {
    val coords = geometry.points
    // Only the first and last matches decide. A jam can follow the same road for hundreds
    // of vertices between them, none of which needs a nearest-point search.
    for (i in coords.indices) {
        val first = route.near(coords[i], MAX_DISTANCE_M) ?: continue
        if (coords.size == 1) return during(first.alongM, first.alongM)
        val last = (coords.lastIndex downTo i + 1).firstNotNullOfOrNull { route.near(coords[it], MAX_DISTANCE_M) }
            ?: return false
        if (last.alongM <= first.alongM || !during(first.alongM, last.alongM)) return false
        // Same driving direction (excludes the opposite carriageway).
        return sameDirection(coords[i], coords[i + 1], route, first) ||
            sameDirectionPastTurn(coords.subList(i, coords.size), route)
    }
    return false
}

private fun sameDirection(from: LngLat, to: LngLat, route: LineIndex, at: Snap): Boolean =
    angleDiff(bearingDeg(from, to), bearingDeg(route.shape[at.index], route.shape[at.index + 1])) < 60

private fun sameDirectionPastTurn(line: List<LngLat>, route: LineIndex): Boolean {
    val cum = cumulative(line)
    if (cum.last() < PAST_TURN_M) return false
    val (point, index) = pointAlong(line, cum, PAST_TURN_M)
    val snap = route.near(point, MAX_DISTANCE_M) ?: return false
    return sameDirection(line[index], line[index + 1], route, snap)
}

/** Up to this many points per request (the service takes 20,000 characters of polyline). */
private const val ALONG_POINTS = 1500
/** Leave room below the 1,500 km limit for rounding each point to polyline5. */
private const val ALONG_METRES = 1_450_000.0

private fun alongPieces(shape: List<LngLat>): List<List<LngLat>> {
    // Split long straights well below the limit. Equal steps in degrees have different
    // lengths, and the server indexes every grid cell in each segment's bounding box.
    val line = densify(simplifyLine(shape, 20.0), 10_000.0)
    val metres = cumulative(line)
    val pieces = ArrayList<List<LngLat>>()
    var start = 0
    while (start < line.lastIndex) {
        val limit = metres[start] + ALONG_METRES
        val stop = minOf(line.size, start + ALONG_POINTS)
        var end = start + 1
        while (end + 1 < stop && metres[end + 1] <= limit) end++
        pieces += line.subList(start, end + 1)
        start = end // share the boundary point so no part of the road goes unchecked
    }
    return pieces
}

/** A traffic feed and how it is doing (packages/shared `SourceStatus`): the web app's TrafficPanel. */
@Serializable
data class SourceStatus(
    val id: String = "",
    /** In the publisher's language; ours where we have one (`sourceTitle`). */
    val name: String = "",
    val country: String = "",
    val publisher: String = "",
    val license: String = "",
    val homepage: String = "",
    val lastSuccessAt: String? = null,
    val lastError: String? = null,
    val itemCount: Int = 0,
    /** Items placed on the road network (used for routing). */
    val matchedCount: Int = 0,
)

@Serializable
data class LiveTrafficStats(val enabled: Boolean = false, val edgesWithTraffic: Int = 0, val closedEdges: Int = 0)

@Serializable
data class SourcesResponse(val sources: List<SourceStatus> = emptyList(), val liveTraffic: LiveTrafficStats = LiveTrafficStats())

/** How often the sources panel asks again while it is open (web: TrafficPanel's 30 s). */
const val SOURCES_REFRESH_MS = 30_000L

class TrafficApi(private val http: Http) {
    internal val serverUrl: String get() = http.serverUrl

    private fun bboxParam(b: BBox) =
        listOf(b.west, b.south, b.east, b.north).joinToString(",") { "%.4f".format(Locale.ROOT, it) }

    /** What the map draws in a view: kind, flags and a line thinned for the zoom, no texts. */
    suspend fun events(bbox: BBox, zoom: Double): List<TrafficEvent> {
        val res = http.get(
            "/api/traffic/v1/events",
            listOf("bbox" to bboxParam(bbox), "zoom" to floor(zoom).toInt().toString(), "brief" to "1"),
        )
        if (!res.ok) throw ApiException("traffic events: HTTP ${res.status}")
        return parseEvents(res.body)
    }

    /** Where the traffic data comes from and how fresh it is (`/v1/sources`); null without an answer. */
    suspend fun sources(): SourcesResponse? {
        val res = try {
            http.get("/api/traffic/v1/sources")
        } catch (_: ApiException) {
            return null
        }
        if (!res.ok) return null
        return runCatching { lenientJson.decodeFromString<SourcesResponse>(res.body) }.getOrNull()
            // a homepage to open only over https
            ?.let { r -> r.copy(sources = r.sources.map { if (it.homepage.startsWith("https://")) it else it.copy(homepage = "") }) }
    }

    /** One event in full (title, texts, times), for the details of a brief one. */
    suspend fun event(id: String): TrafficEvent {
        val res = http.get("/api/traffic/v1/events/${java.net.URLEncoder.encode(id, "UTF-8").replace("+", "%20")}")
        if (!res.ok) throw ApiException("traffic event: HTTP ${res.status}")
        return runCatching { lenientJson.parseToJsonElement(res.body) }.getOrNull()?.let(::parseEvent)
            ?: throw ApiException("traffic event: unreadable answer")
    }

    /**
     * Traffic events near a route, in full (the service checks each event against the
     * line). The shape is simplified to 20 m and sent in pieces if it is long.
     */
    suspend fun eventsAlong(shape: List<LngLat>, withinM: Int = 100, activeOnly: Boolean = true, closing: Boolean = false): List<TrafficEvent> = coroutineScope {
        alongPieces(shape).map { piece ->
            async {
                val res = http.get(
                    "/api/traffic/v1/events/along",
                    buildList {
                        add("line" to encodePolyline(piece, 5))
                        add("within" to withinM.toString())
                        if (activeOnly) add("active" to "1")
                        // only the closures the router applies (and then up to 5 km around)
                        if (closing) add("closing" to "1")
                    },
                )
                if (!res.ok) throw ApiException("traffic events along: HTTP ${res.status}")
                parseEvents(res.body)
            }
        }.awaitAll().flatten().distinctBy { it.id }
    }

    /**
     * The closures in force within `withinM` of a route: those a detour could run into. (A
     * server from before `closing` looks only 500 m around it and answers every report there.)
     */
    suspend fun closuresAround(shape: List<LngLat>, withinM: Int): List<TrafficEvent> =
        eventsAlong(shape, withinM, closing = true).filter(::closesRoad)

    /**
     * The reports that matter for driving a route now: active, on the route in its direction,
     * and not plain roadworks notices (the web app's "traffic on this route").
     */
    suspend fun eventsOnRoute(shape: List<LngLat>): List<TrafficEvent> = eventsOnRoute(LineIndex(shape))

    internal suspend fun eventsOnRoute(line: LineIndex): List<TrafficEvent> =
        eventsAlong(line.shape).filter {
            it.active && it.kind != TrafficEventKind.ROADWORKS && eventOnRoute(it, line)
        }

    /**
     * Ask for the whole schedule. A departure snapshot misses work starting on the way.
     * Match each leg separately so a road used again after a stay gets a second check.
     * The reports' lines come in driving order, for the spots a detour leaves out.
     */
    suspend fun plannedOnRoute(shape: List<LngLat>, legs: List<PlannedLeg>): List<TrafficEvent> {
        val events = eventsAlong(shape, activeOnly = false)
        if (events.isEmpty()) return emptyList()
        val whole by lazy(LazyThreadSafetyMode.NONE) { LineIndex(shape) }
        class Drive(val leg: PlannedLeg, points: List<LngLat>, val begin: Double) {
            private val metres = cumulative(points)
            private val line = LineIndex(points, metres)
            val length = metres.last()

            // Summaries have no turns. Interpolate by distance within the drive, never over a stay.
            fun at(m: Double) = leg.leave + ((leg.arrive - leg.leave) * m.coerceIn(0.0, length) / length.coerceAtLeast(0.001)).toLong()
            fun onLeg(event: TrafficEvent, start: Long, end: Long) =
                if (start > leg.arrive || end < leg.leave) null
                else geometryOnRoute(event, line) { from, to -> start <= at(to) && end >= at(from) }
            fun acrossStop(start: Long, end: Long, from: Double, to: Double) =
                from < begin + length && to > begin && start <= at(to - begin) && end >= at(from - begin)
        }
        var offset = 0.0
        val checks = legs.mapIndexed { i, leg ->
            val points = shape.subList(legs.getOrNull(i - 1)?.endIndex ?: 0, leg.endIndex + 1)
            Drive(leg, points, offset).also { offset += it.length }
        }
        return events.mapNotNull { event ->
            if (event.kind != TrafficEventKind.CLOSURE && event.kind != TrafficEventKind.ROADWORKS) return@mapNotNull null
            // Same inclusive bounds and missing start rule as the traffic service's plannedAt.
            val start = parseTime(event.startsAt) ?: if (event.active) Long.MIN_VALUE else return@mapNotNull null
            val end = parseTime(event.endsAt) ?: Long.MAX_VALUE
            val geometry = checks.firstNotNullOfOrNull { it.onLeg(event, start, end) }
                // A publisher may give just the ends, one on either side of a stop.
                ?: if (legs.size > 1 && event.geometry.points.size == 2) {
                    geometryOnRoute(event, whole) { from, to -> checks.any { it.acrossStop(start, end, from, to) } }
                } else null
            geometry?.let { event.copy(geometry = it) }
        }.sortedByDescending { it.kind == TrafficEventKind.CLOSURE }
    }

    private fun flowQuery(bbox: BBox, zoom: Double) =
        listOf("bbox" to bboxParam(bbox), "zoom" to floor(zoom).toInt().toString())

    /** Road shapes of the measured segments in a view (as polylines: a third of GeoJSON). */
    suspend fun flowShapes(bbox: BBox, zoom: Double): FlowShapes {
        val res = http.get("/api/traffic/v1/flow/shapes", flowQuery(bbox, zoom) + ("format" to "polyline"))
        if (!res.ok) throw ApiException("traffic flow shapes: HTTP ${res.status}")
        val packed = runCatching { lenientJson.decodeFromString<PackedFlowShapes>(res.body) }.getOrNull()
            ?: throw ApiException("traffic flow shapes: unreadable answer")
        val lines = HashMap<Long, List<LngLat>>(packed.features.size)
        for (f in packed.features) {
            val id = (f.getOrNull(0) as? JsonPrimitive)?.doubleOrNull?.toLong() ?: continue
            val line = (f.getOrNull(2) as? JsonPrimitive)?.contentOrNull ?: continue
            lines[id] = decodePolyline(line, packed.precision)
        }
        return FlowShapes(packed.epoch, lines)
    }

    /**
     * The current speeds in a view, put on the shapes the app has. Null: the shapes are out of
     * date for these speeds (the service reassigned ids, or sources added measuring sites): fetch
     * them again.
     */
    suspend fun flow(bbox: BBox, zoom: Double, shapes: FlowShapes): List<FlowSegment>? =
        joinFlow(shapes, flowSpeeds(bbox, zoom))

    internal suspend fun flowSpeeds(bbox: BBox, zoom: Double): FlowSpeedsResponse {
        val res = http.get("/api/traffic/v1/flow/speeds", flowQuery(bbox, zoom))
        if (!res.ok) throw ApiException("traffic flow speeds: HTTP ${res.status}")
        return runCatching { lenientJson.decodeFromString<FlowSpeedsResponse>(res.body) }.getOrNull()
            ?: throw ApiException("traffic flow speeds: unreadable answer")
    }
}

internal fun joinFlow(shapes: FlowShapes, speeds: FlowSpeedsResponse): List<FlowSegment>? {
    if (shapes.epoch != speeds.epoch) return null
    val out = ArrayList<FlowSegment>()
    var missing = 0
    for (s in speeds.speeds) {
        val id = s.getOrNull(0)?.toLong() ?: continue
        val level = s.getOrNull(3)?.toInt()?.let { FlowLevel.entries.getOrNull(it) } ?: continue
        val line = shapes.lines[id]
        if (line == null) {
            missing++
            continue
        }
        out += FlowSegment(id, level, s.getOrNull(1) ?: 0.0, line)
    }
    if (missing > max(20.0, speeds.speeds.size * 0.02)) return null
    return out
}

