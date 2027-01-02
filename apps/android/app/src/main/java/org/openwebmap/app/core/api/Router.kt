package org.openwebmap.app.core.api

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.openwebmap.app.core.geo.LineIndex
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.servedRegion
import org.openwebmap.app.core.geo.bearingDeg
import org.openwebmap.app.core.geo.chunkShape
import org.openwebmap.app.core.geo.countryAt
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.geo.densify
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.drivesOnLeft
import org.openwebmap.app.core.geo.signsInMph
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.geo.inClosedArea
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.geo.snapToLine
import org.openwebmap.app.core.geo.trackShape
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.importer.MAX_TRACK_M
import org.openwebmap.app.core.model.BikeType
import org.openwebmap.app.core.model.CongestionLevel
import org.openwebmap.app.core.model.CongestionSpan
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.ManeuverSign
import org.openwebmap.app.core.model.ElevationProfile
import org.openwebmap.app.core.model.EventGeometry
import org.openwebmap.app.core.model.Lane
import org.openwebmap.app.core.model.PlannedLeg
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.SAC_LEVELS
import org.openwebmap.app.core.model.SpeedLimitSpan
import org.openwebmap.app.core.model.TunnelEdge
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.model.Visit
import org.openwebmap.app.core.model.WalkType
import org.openwebmap.app.core.text.latinText
import org.openwebmap.app.core.text.listInBothScripts
import org.openwebmap.app.core.text.namesInBothScripts
import org.openwebmap.app.core.text.spokenNames
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.abs
import kotlin.math.roundToInt

/*
 * Routing (/api/route: Valhalla). A port of the web app's directions/valhalla.ts,
 * routeTraffic.ts and the speed limits and lanes of routeDetails.ts: the same requests, so the same
 * routes, times and live-traffic handling.
 */

@Serializable
internal data class VSignElement(val text: String = "")

@Serializable
internal data class VSign(
    val exit_number_elements: List<VSignElement>? = null,
    val exit_branch_elements: List<VSignElement>? = null,
    val exit_toward_elements: List<VSignElement>? = null,
    val exit_name_elements: List<VSignElement>? = null,
)

@Serializable
internal data class VManeuver(
    val type: Int = 0,
    val instruction: String = "",
    val verbal_pre_transition_instruction: String? = null,
    val verbal_transition_alert_instruction: String? = null,
    val street_names: List<String>? = null,
    /** Where the street changes its name after the turn. */
    val begin_street_names: List<String>? = null,
    val length: Double = 0.0,
    val time: Double = 0.0,
    val begin_shape_index: Int = 0,
    val end_shape_index: Int = 0,
    val roundabout_exit_count: Int? = null,
    val sign: VSign? = null,
    val highway: Boolean = false,
    /** [verbal_pre_transition_instruction] ends with the next turn ("Then …"). */
    val verbal_multi_cue: Boolean = false,
    /** Degrees from north on the road before and after the turn. */
    val bearing_before: Int? = null,
    val bearing_after: Int? = null,
)

@Serializable
internal data class VLeg(
    val shape: String = "",
    val maneuvers: List<VManeuver> = emptyList(),
    val summary: VSummary? = null,
    val elevation: List<Double>? = null,
    val elevation_interval: Double? = null,
) {
    // The offline fallback checks the shape before accepting a reply. The route and the
    // wheelchair check can then use the exact same points, decoded once.
    val points by lazy { decodePolyline(shape, 6) }

    /** Set by us: the roads of a walk's leg (`busyRoads`), which its labels need too. */
    @Transient var edges: List<VEdge>? = null

    /** Set by us: `edges` are the whole leg's, from the graph on the phone that found it. */
    @Transient var ownEdges = false
}

@Serializable
internal data class VAdmin(val country_code: String = "")

@Serializable
internal data class VCrossing(val from_admin_index: Int, val to_admin_index: Int, val begin_shape_index: Int, val end_shape_index: Int)

@Serializable
internal data class VSummary(
    val length: Double = 0.0,
    val time: Double = 0.0,
    val has_toll: Boolean = false,
    val has_highway: Boolean = false,
    val has_ferry: Boolean = false,
    val admins: List<VAdmin> = emptyList(),
    val admin_crossings: List<VCrossing> = emptyList(),
)

@Serializable
internal data class VTrip(
    val legs: List<VLeg> = emptyList(),
    val summary: VSummary = VSummary(),
    @kotlinx.serialization.Transient val speedIncomplete: Boolean = false,
    @Transient val wheelchairEnds: List<Int> = emptyList(),
)

@Serializable
internal data class VAlternate(val trip: VTrip? = null)

@Serializable
internal data class VResponse(
    @kotlinx.serialization.Transient val missingTraffic: String? = null,
    /** Set by us: a truck's stops are on a road nearby, after "no path" to the stops themselves. */
    @kotlinx.serialization.Transient val movedStops: Boolean = false,
    /** Set by us: the car route only exists outside the time restrictions in force now. */
    @kotlinx.serialization.Transient val ignoredTime: Boolean = false,
    /** Set by us: the car route only exists through a live closure. */
    @kotlinx.serialization.Transient val passesClosure: Boolean = false,
    /** Set by us: a car's stops (their indexes) that only a road nearby can stand in for. */
    @kotlinx.serialization.Transient val nearby: List<Int> = emptyList(),
    /** Set by us: how many stretches of busy road without a sidewalk the walk keeps. */
    @kotlinx.serialization.Transient val busyRoads: Int = 0,
    /** Set by us: a walk's roads, or the way round them, got no answer: shown, but not kept for later. */
    @kotlinx.serialization.Transient val unchecked: Boolean = false,
    /** Set by us: the phone's own router answered (`HttpResponse.local`). */
    @kotlinx.serialization.Transient val local: Boolean = false,
    /** Only the graph that found this trip and its alternatives can offer this lookup. */
    @kotlinx.serialization.Transient val phoneRoads: PhoneRoads? = null,
    @kotlinx.serialization.Transient val bikeGraph: PhoneGraph? = null,
    val trip: VTrip? = null,
    val alternates: List<VAlternate>? = null,
    val error: String? = null,
    val error_code: Int? = null,
)

private fun VResponse.trafficIncomplete(route: Route): Boolean {
    val missing = missingTraffic ?: return false
    return missing != "none" && (missing == "*" || route.countries.isEmpty() || missing.split(',').any { it in route.countries })
}

private fun refuseClosed(stops: List<LngLat>) {
    if (stops.any { inClosedArea(it, servedRegion.value.countries) }) throw RoutingException("a stop is in a closed area", noRoute = true)
}

/** Why no route came back. */
class RoutingException(
    message: String,
    /** The router found no way (no path, nothing routable near a point). */
    val noRoute: Boolean = false,
    /** Longer than the router allows for this mode (e.g. walking more than 100 km). */
    val tooFar: Boolean = false,
    cause: Throwable? = null,
) : Exception(message, cause) {
    /** The limit the router named with it: less than `routeLimitM` while it has no lower bounds. */
    // "Path distance exceeds the max distance limit: 1500000 meters without lower bounds …"
    val limitM: Double? = if (tooFar) TOO_FAR_LIMIT.find(message)?.groupValues?.get(1)?.toDouble() else null
}

private val TOO_FAR_LIMIT = Regex("limit: (\\d+) meters")

/** The names that a maneuver's instruction may have in it. */
private fun VManeuver.names(): List<String> = street_names.orEmpty() + begin_street_names.orEmpty() +
    listOfNotNull(sign?.exit_branch_elements, sign?.exit_toward_elements, sign?.exit_name_elements).flatten().map { it.text }

private fun toSign(sign: VSign?): ManeuverSign? {
    if (sign == null) return null
    // the same road can be listed twice ("B 75", "B 75"): once is enough
    fun texts(els: List<VSignElement>?) = els.orEmpty().map { it.text }.filter { it.isNotEmpty() }.distinct()
    val out = ManeuverSign(
        exitNumber = texts(sign.exit_number_elements).firstOrNull(),
        branch = texts(sign.exit_branch_elements).take(3),
        toward = texts(sign.exit_toward_elements).take(3),
        name = texts(sign.exit_name_elements).firstOrNull(),
    )
    return out.takeIf { it.exitNumber != null || it.name != null || it.branch.isNotEmpty() || it.toward.isNotEmpty() }
}

/** Keep the parsed answer when RoutingHttp checks it before deciding on a fallback. */
internal class ValidatedRouteResponse(response: HttpResponse, val decoded: VResponse) :
    HttpResponse(response.status, response.body, response.local, missingTraffic = response.missingTraffic)

internal typealias PhoneRoads = suspend (RoadLookup) -> RoadsAlong?

/** A trace_attributes request to the graph that found the route, and to nothing else (null: no answer). */
internal typealias PhoneTrace = suspend (String) -> HttpResponse?

/** A download's path identifies its build, even when two regions cover the same ride. */
internal class PhoneGraph(val path: String, val trace: PhoneTrace)

internal class PhoneRouteResponse(
    response: HttpResponse, retriedWithoutClosures: Boolean = false, val graph: PhoneGraph, val roads: PhoneRoads,
) : HttpResponse(response.status, response.body, local = true, retriedWithoutClosures = retriedWithoutClosures)

// Estimate replies can include the whole list of turns on older servers. Skip
// those fields while reading and keep the two numbers as JSON until validated.
@Serializable
private class VEstimate(val trip: Trip) {
    @Serializable class Trip(val legs: List<Leg>, val summary: Summary)
    @Serializable class Leg(val shape: String, val summary: VSummary? = null)
    @Serializable class Summary(val length: JsonPrimitive, val time: JsonPrimitive)
}

private fun metric(value: JsonElement?): Double? = (value as? JsonPrimitive)?.takeUnless { it.isString }
    ?.doubleOrNull?.takeIf { it.isFinite() && it >= 0.0 }

/** A summary still needs a drawable line and usable metrics. Only directions need turns. */
internal fun validatedRoute(response: HttpResponse, summaryOnly: Boolean = false): ValidatedRouteResponse? = runCatching {
    if (summaryOnly) {
        val trip = lenientJson.decodeFromString<VEstimate>(response.body).trip
        val length = metric(trip.summary.length) ?: return null
        val time = metric(trip.summary.time) ?: return null
        // A single segment establishes that there is a route. No need to
        // allocate every coordinate of a journey we won't be drawing.
        if (trip.legs.none { decodePolyline(it.shape, 6, limit = 2).size == 2 }) return null
        val decoded = VTrip(trip.legs.map { VLeg(shape = it.shape, summary = it.summary) }, VSummary(length, time))
        return ValidatedRouteResponse(response, VResponse(trip = decoded))
    }
    val root = lenientJson.parseToJsonElement(response.body).jsonObject
    val raw = root["trip"] as? JsonObject ?: return null
    val summary = raw["summary"] as? JsonObject ?: return null
    // Real numbers, including a trip of length zero, rather than values filled in by defaults.
    if (metric(summary["length"]) == null || metric(summary["time"]) == null) return null
    var turns = false
    for (leg in (raw["legs"] as? JsonArray).orEmpty()) {
        for (m in ((leg as? JsonObject)?.get("maneuvers") as? JsonArray).orEmpty()) {
            if (m !is JsonObject || metric(m["type"]) == null || metric(m["begin_shape_index"]) == null) return null
            turns = true
        }
    }
    if (!turns) return null
    val decoded = lenientJson.decodeFromJsonElement<VResponse>(root)
    // Joining legs skips their first point, so one-point legs alone give no drawable line.
    if (decoded.trip?.legs.orEmpty().none { it.points.size >= 2 }) return null
    ValidatedRouteResponse(response, decoded)
}.getOrNull()

/** Points looked up on a stretch without a country. */
private const val STRETCH_SAMPLES = 40

/** A stretch of a leg in one country (null: not known), from a point of its shape on. */
private class CountryStretch(val start: Int, val country: String?)

/**
 * The countries along a leg. Some graphs leave a country blank (Austria on Zürich–Bregenz): that
 * stretch is looked up in the borders. A stretch is in one country, so the one most of it is
 * in: right at a border a few points can come out on the wrong side.
 */
private fun VLeg.countriesAlong(): List<CountryStretch> {
    val admins = summary?.admins.orEmpty()
    val crossings = summary?.admin_crossings.orEmpty()
    return (0..crossings.size).map { i ->
        val entry = crossings.getOrNull(i - 1)
        val exit = crossings.getOrNull(i)
        val start = entry?.end_shape_index ?: 0
        val code = admins.getOrNull(entry?.to_admin_index ?: exit?.from_admin_index ?: 0)?.country_code
        if (code == null || code.isNotBlank()) return@map CountryStretch(start, code?.lowercase())
        val end = exit?.begin_shape_index ?: points.lastIndex
        if (start !in points.indices || end !in start..points.lastIndex) return@map CountryStretch(start, null)
        val step = maxOf(1, (end - start) / STRETCH_SAMPLES)
        val most = (start..end step step).mapNotNull { countryAt(points[it]) }
            .groupingBy { it }.eachCount().maxByOrNull { it.value }
        CountryStretch(start, most?.key)
    }
}

internal fun toRoute(trip: VTrip, id: String, mode: TravelMode, costing: String = mode.costing, arriveAtStop: (Int) -> String): Route {
    val shape = ArrayList<LngLat>()
    val maneuvers = ArrayList<Maneuver>()
    // Valhalla lists all areas visited on each leg, including a trip out of a country and back;
    // the start's country first, which it may leave blank
    val countries = LinkedHashSet<String>()
    val mph = ArrayList<IntRange>()
    val roads = LinkedHashMap<String, Double>()
    val roadCountries = HashMap<String, String>()
    trip.legs.forEachIndexed { legIndex, leg ->
        val along = leg.countriesAlong()
        along.mapNotNullTo(countries) { it.country }
        leg.summary?.admins?.mapNotNullTo(countries) { it.country_code.lowercase().ifBlank { null } }
        val lastLeg = legIndex == trip.legs.size - 1
        val offset = if (shape.isNotEmpty()) shape.size - 1 else 0
        val legShape = leg.points
        shape.addAll(if (shape.isNotEmpty()) legShape.drop(1) else legShape)
        along.forEachIndexed { i, stretch ->
            val end = along.getOrNull(i + 1)?.start ?: legShape.lastIndex
            if (signsInMph(stretch.country)) mph += stretch.start + offset until end + offset
        }
        val turns = if (isMotorised(costing)) withoutKinks(leg.maneuvers) else leg.maneuvers
        for ((i, m) in turns.withIndex()) {
            val arrival = m.type == 4 || m.type == 5 || m.type == 6
            // the end of a leg before the last is a stop, not "you have arrived at your
            // destination" (navigation announces stops itself)
            val stop = !lastLeg && arrival
            if (stop && id == "track") continue // a gap in a trace is not a stop
            // a stretch nobody knows the country of (the British bases on Cyprus) is like the last one's
            val country = along.lastOrNull { it.country != null && it.start <= m.begin_shape_index }?.country
            val names = m.street_names.orEmpty()
            val sign = toSign(m.sign)
            // an instruction may name the next turn's street too: "Then …", "Enter X and take the exit onto Y"
            val named = m.names() + turns.getOrNull(i + 1)?.names().orEmpty()
            fun spoken(text: String?) = text.takeUnless { stop }?.let { spokenNames(it, named, country) }
            val before = m.verbal_pre_transition_instruction ?: m.instruction.takeIf { latinText(it) != it }
            names.firstOrNull()?.let(::labelName)?.let {
                roads[it] = (roads[it] ?: 0.0) + m.length * 1000
                if (country != null && latinText(it) != it) roadCountries[it] = country
            }
            maneuvers += Maneuver(
                type = m.type,
                instruction = if (stop) arriveAtStop(legIndex + 1) else namesInBothScripts(m.instruction, named, country),
                stop = if (stop) legIndex + 1 else null,
                verbalPre = spoken(before),
                verbalAlert = spoken(m.verbal_transition_alert_instruction),
                streetNames = listInBothScripts(names, country),
                lengthM = m.length * 1000,
                timeS = m.time,
                beginShapeIndex = m.begin_shape_index + offset,
                endShapeIndex = m.end_shape_index + offset,
                roundaboutExit = m.roundabout_exit_count?.takeIf { it > 0 },
                driveOnLeft = drivesOnLeft(country),
                sign = sign?.copy(
                    branch = listInBothScripts(sign.branch, country),
                    toward = listInBothScripts(sign.toward, country),
                ),
                highway = m.highway,
            )
        }
    }
    // an answer without a line (no legs, an empty shape) is no route: nothing to draw or drive
    if (shape.size < 2) throw RoutingException("route without a shape", noRoute = true)
    // "via" = names of the longest stretches
    val via = roads.entries.sortedByDescending { it.value }.take(2).map { it.key }
    return Route(
        id = id,
        mode = mode,
        costing = costing,
        shape = shape,
        maneuvers = maneuvers,
        lengthM = trip.summary.length * 1000,
        timeS = trip.summary.time,
        legTimesS = if (id == "track") listOf(trip.summary.time) else trip.legs.map { leg -> leg.summary?.time?.takeIf { it.isFinite() && it > 0 } },
        speedIncomplete = trip.speedIncomplete,
        wheelchairEnds = trip.wheelchairEnds,
        hasToll = trip.summary.has_toll,
        hasHighway = trip.summary.has_highway,
        hasFerry = trip.summary.has_ferry,
        crossesBorder = countries.size > 1,
        countries = countries,
        roadCountries = if (countries.size > 1) roadCountries else emptyMap(),
        mph = mph,
        via = via,
        roads = roads,
        elevation = toElevation(trip),
    )
}

/**
 * A stop the vehicle can't get to, because the road nearest to it is too low or closed (a car
 * to the Stephansdom in Vienna: a driveway 1.5 m high; a truck to Berlin Hbf: its car park,
 * 2 m high, and a closed forecourt): the stop on a road this near it may use, and not in a
 * tunnel (a ramp under the station) or on a motorway. Valhalla allows up to 200 m
 * (service_limits.max_radius). Web: valhalla.ts `NEARBY`.
 */
private const val NEARBY_M = 150

private fun JsonObjectBuilder.stopSearch(nearby: Boolean, passing: Boolean = false) {
    if (nearby) put("radius", NEARBY_M)
    // A stop far from every road would be put on a ferry line, however far away:
    // 6 km across Tenerife without its roads were 2,626 km, to Huelva and back.
    putJsonObject("search_filter") {
        if (!passing) put("exclude_ferry", true)
        if (nearby) {
            put("exclude_tunnel", true)
            put("exclude_ramp", true)
            put("max_road_class", "primary")
        }
    }
}

/** Sample spacing for elevation profiles (Valhalla `elevation_interval`). */
private const val ELEVATION_INTERVAL_M = 30.0

/** Median of 5 neighbouring samples (150 m at our interval): removes one- or two-sample spikes. */
fun smoothHeights(heights: List<Double>): List<Double> = heights.indices.map { i ->
    val window = heights.subList(maxOf(0, i - 2), minOf(heights.size, i + 3)).sorted()
    window[window.size / 2]
}

/**
 * Climb and descent with a small hysteresis, so 1 m of noise in the terrain model on flat
 * land doesn't add up to "200 m climbing".
 */
fun climb(heights: List<Double>, thresholdM: Double = 3.0): Pair<Int, Int> {
    var ascent = 0.0
    var descent = 0.0
    var ref = heights.firstOrNull() ?: return 0 to 0
    for (h in heights) {
        val d = h - ref
        if (d >= thresholdM) {
            ascent += d
            ref = h
        } else if (d <= -thresholdM) {
            descent -= d
            ref = h
        }
    }
    return Math.round(ascent).toInt() to Math.round(descent).toInt()
}

internal fun toElevation(trip: VTrip): ElevationProfile? {
    val total = trip.summary.length * 1000
    if (total <= 0) return null
    val distances = ArrayList<Double>()
    val heights = ArrayList<Double>()
    var offset = 0.0
    for ((index, leg) in trip.legs.withIndex()) {
        val interval = leg.elevation_interval ?: ELEVATION_INTERVAL_M
        val samples = leg.elevation
        // -500 (or less) = no elevation data for that point
        if (samples.isNullOrEmpty() || samples.any { !(it > -400) }) return null
        // The last sample is at the stop, often less than a full interval away. The trip
        // total and the individual leg lengths can round separately.
        val end = if (index == trip.legs.lastIndex) total else minOf(total, offset + (leg.summary?.length ?: 0.0) * 1000)
        samples.forEachIndexed { i, h ->
            distances += if (i == samples.lastIndex) end else minOf(end, offset + i * interval)
            heights += h
        }
        offset = end
    }
    if (heights.size < 2) return null
    // spikes (a bridge over a valley reads as the valley floor) and noise on flat land would
    // add up to "125 m climbing" between Amsterdam and Utrecht
    val (ascent, descent) = climb(smoothHeights(heights), 5.0)
    return ElevationProfile(distances, heights, ascent, descent)
}

private val LIVE_SPEEDS = listOf("freeflow", "constrained", "predicted", "current")

/** Valhalla's costing for a mode and the vehicle or bike chosen (web: valhalla.ts `costingFor`). */
fun costingFor(mode: TravelMode, options: RouteOptions): String =
    if (mode == TravelMode.CAR) options.vehicle.costing else mode.costing

// Valhalla bicycle types: Road 25 km/h, Hybrid ("city") 18, Cross 20, Mountain 16 by default
private fun JsonObjectBuilder.bike(type: BikeType) {
    when (type) {
        BikeType.CITY -> put("bicycle_type", "Hybrid")
        BikeType.ROAD -> {
            put("bicycle_type", "Road")
            put("use_roads", 0.6)
        }
        BikeType.MOUNTAIN -> {
            put("bicycle_type", "Mountain")
            put("avoid_bad_surfaces", 0.0)
        }
        // pedelecs assist up to 25 km/h; hills matter much less
        BikeType.EBIKE -> {
            put("bicycle_type", "Hybrid")
            put("cycling_speed", 22)
            put("use_hills", 0.8)
        }
    }
}

/**
 * A hike: mountain paths up to the chosen SAC level (Valhalla's default is T1), forest and field
 * tracks rather than roads, and climbs taken as they come. `use_hills` only changes which way is
 * chosen, not the walking time (web: valhalla.ts `hiking`).
 */
private fun JsonObjectBuilder.hiking(difficulty: Int) {
    put("max_hiking_difficulty", difficulty.coerceIn(SAC_LEVELS))
    put("use_hills", 0.8)
}

/** Valhalla `costing_options` for a request (web: valhalla.ts `costingOptions`). */
internal fun costingOptions(mode: TravelMode, options: RouteOptions, live: Boolean): JsonObject {
    val ferry = if (options.avoidFerries) 0.0 else 0.5
    return buildJsonObject {
        putJsonObject(costingFor(mode, options)) {
            put("use_ferry", ferry)
            when (mode) {
                TravelMode.CAR -> {
                    put("use_tolls", if (options.avoidTolls) 0.0 else 0.5)
                    // Valhalla's neutral default; 1 made it leave and rejoin motorways at exits
                    put("use_highways", if (options.avoidHighways) 0.0 else 0.5)
                    // "current" = live traffic written by the traffic service into Valhalla
                    putJsonArray("speed_types") { (if (live) LIVE_SPEEDS else LIVE_SPEEDS.dropLast(1)).forEach { add(it) } }
                    // fuel-saving: Valhalla plans (and times) the trip at no more than 100 km/h
                    if (options.eco && options.vehicle.supportsEco) put("top_speed", 100)
                    if (options.vehicle == Vehicle.TRUCK) {
                        if (options.invalidTruck) throw RoutingException("Invalid truck dimensions")
                        put("height", options.truckHeightM)
                        put("weight", options.truckWeightT)
                    }
                }
                TravelMode.BIKE -> {
                    bike(options.bikeType)
                    options.routeSpeed(mode)?.let { put("cycling_speed", it) }
                }
                TravelMode.WALK -> when {
                    options.wheelchair -> put("type", "wheelchair")
                    else -> {
                        // Valhalla otherwise weighs the road and the parallel footway equally.
                        put("walkway_factor", 0.75)
                        put("sidewalk_factor", 0.85)
                        put("use_tracks", 0.8)
                        if (options.walkType == WalkType.HIKE) hiking(options.hikeDifficulty)
                        options.routeSpeed(mode)?.let { put("walking_speed", it) }
                    }
                }
            }
        }
    }
}

private val REF = Regex("^(A|B|E|N|L|K|S|St|R|M) ?\\d+[a-z]?$")
private val EUROPEAN_REF = Regex("^E ?\\d")
private val BUSY = setOf("trunk", "primary", "secondary")

/** A road's name as the labels write it: "B 31" → "B31". */
internal fun labelName(name: String): String = if (REF.matches(name)) name.replaceFirst(" ", "") else name

/** The roads along a route: its label and the metres on each road. */
internal data class RoadsAlong(val via: List<String>, val roads: Map<String, Double>, val local: Boolean)

/** Retry through the same transport. A fresh attempt elsewhere starts with the exact line again. */
private suspend fun matchedTrace(body: JsonObject, post: suspend (String) -> HttpResponse?): HttpResponse? {
    currentCoroutineContext().ensureActive()
    var res = post(body.toString()) ?: return null
    // `walk_or_snap` falls back to map matching inside Valhalla. If even that fails, try
    // plain map matching once more (the shape is a route, so it always lies on roads).
    if (res.status == 400 && (body["shape_match"] as? JsonPrimitive)?.content == "walk_or_snap") {
        val code = runCatching { lenientJson.decodeFromString<VResponse>(res.body).error_code }.getOrNull()
        if (code == EDGE_WALK_FAILED) {
            currentCoroutineContext().ensureActive()
            res = post(JsonObject(body + ("shape_match" to JsonPrimitive("map_snap"))).toString()) ?: return null
        }
    }
    return res.takeIf { it.ok }
}

private fun edgesOf(reply: HttpResponse): List<VEdge>? =
    runCatching { lenientJson.decodeFromString<VTrace>(reply.body).edges }.getOrNull()

/**
 * A broken match can return only the first stretch. Allow for rounded edge lengths as in
 * adjustMotorwayTime.
 */
private fun coversLine(edges: List<VEdge>, lengthKm: Double): Boolean =
    edges.isNotEmpty() && edges.all { it.length != null && it.length.isFinite() && it.length >= 0 } &&
        abs(edges.sumOf { it.length ?: 0.0 } - lengthKm) <= maxOf(0.01, lengthKm * 0.01)

/**
 * Maneuver street names miss long "stay on" stretches. Ask for the roads along the whole
 * shape, so an unusable match on the phone can still be tried on the server.
 */
internal class RoadLookup(val body: JsonObject, private val lengthKm: Double, val previewScope: CoroutineScope?) {
    suspend fun match(onPhone: Boolean = false, post: suspend (String) -> HttpResponse?): RoadsAlong? {
        val reply = matchedTrace(body, post) ?: return null
        return edgesOf(reply)?.let { along(it, onPhone, reply.local) }
    }

    fun along(edges: List<VEdge>, onPhone: Boolean, local: Boolean = false): RoadsAlong? {
        if (onPhone && !coversLine(edges, lengthKm)) return null
        val byName = LinkedHashMap<String, Double>()
        var total = 0.0
        for (e in edges) {
            val len = e.length ?: 0.0
            total += len
            // prefer the road number (A 57) over a street name when an edge has both
            val names = e.names.orEmpty()
            val name = names.firstOrNull { REF.matches(it) } ?: names.firstOrNull() ?: continue
            if (onPhone && name.isBlank()) return null
            byName[name] = (byName[name] ?: 0.0) + len
        }
        // a complete match on unnamed roads is still a match
        if (onPhone && byName.values.none { it > 0 }) return RoadsAlong(emptyList(), emptyMap(), local = true)
        val roads = LinkedHashMap<String, Double>()
        for ((name, km) in byName) {
            val label = labelName(name)
            roads[label] = (roads[label] ?: 0.0) + km * 1000
        }
        return RoadsAlong(pickVia(byName, total), roads, onPhone || local)
    }
}

private fun sameLabel(a: List<String>, b: List<String>) = a.size == b.size && a.sorted() == b.sorted()

/**
 * Labels that tell the routes apart (valhalla.ts distinctVia): an alternative labelled like an
 * earlier route ("via B31, B33" twice) leads with the road it has most of to itself ("via
 * B27, B31"), when that is at least 1 km and 5 % of it. Earlier routes keep their labels.
 */
internal fun distinctVia(routes: List<Route>): List<Route> {
    val out = ArrayList<Route>()
    for (shown in routes) {
        // A primary label can change after the alternatives were shown. Compare the roads
        // found on each route again, without keeping a rename made for the provisional label.
        val route = shown.originalVia?.let { shown.copy(via = it, originalVia = null) } ?: shown
        if (route.roads.isEmpty() || out.none { sameLabel(it.via, route.via) }) {
            out.add(route)
            continue
        }
        var own: String? = null
        var most = maxOf(1000.0, 0.05 * route.lengthM)
        for ((name, m) in route.roads) {
            // European route numbers double the national ones (see pickVia)
            if (EUROPEAN_REF.containsMatchIn(name)) continue
            val elsewhere = out.maxOfOrNull { it.roads[name] ?: 0.0 } ?: 0.0
            if (m - elsewhere >= most) {
                own = name
                most = m - elsewhere
            }
        }
        val via = own?.let { o -> (listOf(o) + route.via.filter { it != o }).take(2) } ?: route.via
        out.add(if (out.any { sameLabel(it.via, via) }) route else route.copy(via = via, originalVia = route.via))
    }
    return out
}

/** Picks the most important roads for a "via …" label from per-road lengths. */
internal fun pickVia(lengthByName: Map<String, Double>, total: Double): List<String> {
    val entries = lengthByName.entries.sortedByDescending { it.value }
    // European route numbers (E 35) duplicate the national ref (A 3): use them only if alone
    val national = entries.filterNot { EUROPEAN_REF.containsMatchIn(it.key) }
    val pool = national.ifEmpty { entries }
    return pool
        .filterIndexed { i, e -> i == 0 || e.value >= total * 0.1 }
        .take(2)
        .map { labelName(it.key) }
}

/** Live speed as a share of the usual one → how busy (null: flowing normally). */
internal fun congestionLevel(currentKph: Double, normalKph: Double): CongestionLevel? {
    if (!(normalKph > 0) || !(currentKph >= 0)) return null
    val ratio = currentKph / normalKph
    return when {
        ratio >= 0.75 -> null
        ratio >= 0.5 -> CongestionLevel.MODERATE
        ratio >= 0.25 -> CongestionLevel.SLOW
        else -> CongestionLevel.JAM
    }
}

@Serializable
internal data class VSpeeds(val current_flow: Double? = null, val no_flow: Double? = null)

@Serializable
internal data class VEndNode(val admin_index: Int? = null)

@Serializable
internal data class VEdge(
    val tunnel: Boolean? = null,
    val names: List<String>? = null,
    val length: Double? = null,
    val begin_shape_index: Int? = null,
    val end_shape_index: Int? = null,
    val speeds_non_faded: VSpeeds? = null,
    /** km/h, or "unlimited" */
    val speed_limit: JsonElement? = null,
    val end_node: VEndNode? = null,
    val use: String? = null,
    val road_class: String? = null,
    val sidewalk: String? = null,
)

@Serializable
internal data class VCell(
    val time: Double? = null,
    val begin_lon: Double? = null,
    val begin_lat: Double? = null,
    val end_lon: Double? = null,
    val end_lat: Double? = null,
)

@Serializable
internal data class VMatrix(
    val sources_to_targets: List<List<VCell>> = emptyList(),
    val sources: List<LngLat?> = emptyList(),
    val targets: List<LngLat?> = emptyList(),
)

@Serializable
internal data class VTrace(val shape: String? = null, val edges: List<VEdge>? = null, val admins: List<VAdmin> = emptyList())

// The decoder accepts quoted numbers and booleans. Check the JSON types before
// trusting a turn's position or telling the driver which lanes lead on. One step that
// fails the check loses its own lanes, not those of the up to 150 km around it.
@Serializable
internal data class OsrmLane(val indications: List<String>? = null, val valid: JsonPrimitive? = null, val valid_indication: String? = null) {
    /** Null if the answer doesn't say where the lane goes or whether it leads on. */
    fun lane(): Lane? {
        val leadsOn = valid?.takeUnless { it.isString }?.booleanOrNull ?: return null
        return Lane(indications ?: return null, leadsOn, valid_indication?.takeIf { it.isNotEmpty() })
    }
}

@Serializable
internal data class OsrmIntersection(val location: List<JsonPrimitive> = emptyList(), val lanes: List<OsrmLane>? = null) {
    /** Where it is and its lanes. Null if either is malformed: with a lane left out, the others would show in the wrong place. */
    fun turn(): Pair<LngLat, List<Lane>>? {
        val (lon, lat) = location.takeIf { it.size == 2 }?.map { it.takeUnless(JsonPrimitive::isString)?.doubleOrNull ?: return null } ?: return null
        val point = LngLat(lon, lat).takeIf { it.isValid } ?: return null
        return point to lanes.orEmpty().map { it.lane() ?: return null }
    }
}

@Serializable
internal data class OsrmStep(val intersections: List<OsrmIntersection> = emptyList()) {
    /** The turn the step begins with; null for a step that can't be used. */
    fun turn(): Pair<LngLat, List<Lane>>? = intersections.firstOrNull()?.turn()
}

@Serializable
internal data class OsrmLeg(val steps: List<OsrmStep> = emptyList())

@Serializable
internal data class OsrmMatching(val legs: List<OsrmLeg> = emptyList())

@Serializable
internal data class OsrmTrace(val code: String, val matchings: List<OsrmMatching>) {
    /** The turns of the steps that can be used, in order. */
    @Transient
    val turns: List<Pair<LngLat, List<Lane>>> = matchings.flatMap { it.legs }.flatMap { it.steps }.mapNotNull { it.turn() }
    init { require(code == "Ok" && turns.isNotEmpty()) }
}

private val osrmJson = Json { ignoreUnknownKeys = true }

/** Reuse the trace decoded while deciding whether to fall back to the phone. */
internal class ValidatedLaneResponse(response: HttpResponse, val trace: OsrmTrace) :
    HttpResponse(response.status, response.body, response.local)

/** A match needs a step we can locate. A road with no lane guidance is still a match. */
internal fun validatedLanes(response: HttpResponse): ValidatedLaneResponse? = runCatching {
    ValidatedLaneResponse(response, osrmJson.decodeFromString<OsrmTrace>(response.body))
}.getOrNull()

/** A maneuver's lanes are those of an OSRM step that begins this close to it. */
private const val LANE_MATCH_M = 15.0

/**
 * Lanes before the route's maneuvers, by maneuver index, from trace_route answers in OSRM format
 * (web: routeDetails.ts `lanesOf`). OSRM step i's first intersection holds the lanes for its
 * turn; only where some lanes are wrong (all valid says nothing). Matched by position: chunked
 * and multi-leg traces don't line up one to one with the maneuvers.
 */
internal fun lanesAtManeuvers(traces: List<OsrmTrace?>, route: Route): Map<Int, List<Lane>> {
    val atManeuvers = traces.flatMap { it?.turns.orEmpty() }.filter { (_, lanes) -> lanes.any { !it.valid } }
    val out = LinkedHashMap<Int, List<Lane>>()
    route.maneuvers.forEachIndexed { i, m ->
        val point = route.shape.getOrNull(m.beginShapeIndex) ?: return@forEachIndexed
        atManeuvers.firstOrNull { distanceM(it.first, point) < LANE_MATCH_M }?.let { (_, lanes) ->
            out[i] = if (m.driveOnLeft) lanes.map { it.copy(driveOnLeft = true) } else lanes
        }
    }
    return out
}

/** Busy stretches from trace_attributes edges and the shape they index into. */
internal fun congestionSpans(edges: List<VEdge>, shape: List<LngLat>): List<CongestionSpan> {
    class Span(val level: CongestionLevel, val from: Int, var to: Int)
    val spans = ArrayList<Span>()
    for (e in edges) {
        val current = e.speeds_non_faded?.current_flow ?: continue
        val normal = e.speeds_non_faded.no_flow ?: continue
        val from = e.begin_shape_index ?: continue
        val to = e.end_shape_index ?: continue
        val level = congestionLevel(current, normal) ?: continue
        if (to <= from) continue
        val last = spans.lastOrNull()
        if (last != null && last.level == level && last.to == from) last.to = to
        else spans += Span(level, from, to)
    }
    // an index beyond the shape: what is there of the stretch (the web app's `slice`)
    return spans
        .filter { it.from >= 0 && it.from < shape.size }
        .map { CongestionSpan(it.level, shape.subList(it.from, minOf(it.to + 1, shape.size))) }
        .filter { it.coordinates.size >= 2 }
}

/** Use the matched shape for the portals. Rounded edge lengths can drift by
 * many metres along a long route. As on the web, reject a match on another road. */
private fun VTrace.tunnels(points: List<LngLat>, offset: Double): List<TunnelEdge> {
    val encoded = shape ?: return emptyList()
    if (edges == null || edges.none { it.tunnel == true }) return emptyList()
    val matched = runCatching { decodePolyline(encoded, 6) }.getOrNull() ?: return emptyList()
    val distances = cumulative(matched)
    val route = cumulative(points)
    if (matched.indices.any { distanceM(matched[it], pointAlong(points, route, distances[it]).point) > 2 }) return emptyList()
    return edges.mapNotNull { edge ->
        if (edge.tunnel != true) return@mapNotNull null
        val from = distances.getOrNull(edge.begin_shape_index ?: -1) ?: return@mapNotNull null
        val to = distances.getOrNull(edge.end_shape_index ?: -1) ?: return@mapNotNull null
        if (to <= from) return@mapNotNull null
        TunnelEdge(offset + from, offset + to, edge.limitKph())
    }
}

private fun VEdge.limitKph(): Int? =
    (speed_limit as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull?.takeIf { it > 0 && it < 200 }?.roundToInt()

/** Converts trace_attributes edges into speed-limit spans (metres along the route). */
internal fun speedLimitSpans(edges: List<VEdge>, offsetM: Double, admins: List<VAdmin> = emptyList()): List<SpeedLimitSpan> {
    val units = admins.map { admin -> admin.country_code.takeIf { it.isNotBlank() }?.let { signsInMph(it.lowercase()) } }
    fun atEnd(i: Int) = edges.getOrNull(i)?.end_node?.admin_index?.let { units.getOrNull(it) }
    val spans = ArrayList<SpeedLimitSpan>()
    var along = offsetM
    for ((i, e) in edges.withIndex()) {
        val len = (e.length ?: 0.0) * 1000
        val raw = e.speed_limit as? JsonPrimitive
        val unlimited = raw?.isString == true && raw.content == "unlimited"
        val kph = e.limitKph()
        val from = along
        along += len
        if (unlimited || kph != null) {
            // An admin crossing is an entire edge. Use the side whose limit continues over it.
            // If both or neither match, omit the sign. Missing node countries use the route.
            val before = atEnd(i - 1)
            val after = atEnd(i)
            val mph = when {
                before == null || after == null -> null
                before == after -> before
                else -> {
                    val sameBefore = raw == edges[i - 1].speed_limit
                    val sameAfter = raw == edges.getOrNull(i + 1)?.speed_limit
                    if (sameBefore == sameAfter) continue
                    if (sameBefore) before else after
                }
            }
            val last = spans.lastOrNull()
            // merge consecutive edges with the same limit
            if (last != null && last.kph == kph && last.mph == mph && abs(last.toM - from) < 1) {
                spans[spans.size - 1] = last.copy(toM = along)
            } else {
                spans += SpeedLimitSpan(from, along, kph, mph)
            }
        }
    }
    return spans
}

/** Speed limit at a position; `known` false where the map has no limit for the road. */
data class SpeedLimit(val known: Boolean, val kph: Int?, val mph: Boolean? = null)

fun speedLimitAt(spans: List<SpeedLimitSpan>, alongM: Double): SpeedLimit {
    val span = spans.firstOrNull { alongM >= it.fromM && alongM < it.toM }
    return SpeedLimit(span != null, span?.kph, span?.mph)
}

/**
 * Valhalla's `date_time` for a piece of a route that begins at `from`, reached `afterS` from
 * now, on the clock there. Valhalla takes whole minutes; within the first half minute "now" is
 * exact. (Web: routeTraffic.ts, departure.)
 */
internal fun departure(nowMs: Long, afterS: Double, from: LngLat): JsonObject = buildJsonObject {
    if (afterS < 30) {
        put("type", 0)
    } else {
        val atMs = Math.round((nowMs + afterS * 1000) / 60_000.0) * 60_000
        put("type", 1)
        put("value", valhallaDateTime(atMs, zoneAt(from)))
    }
}

private val VALHALLA_TIME = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm")

/** Intermediate stops, relative to the first vertex of the shape we are tracing. */
internal fun stopShapeIndices(maneuvers: List<Maneuver>, fromIndex: Int = 0): List<Int> =
    maneuvers.mapNotNull { m ->
        if (m.stop != null && m.beginShapeIndex > fromIndex) m.beginShapeIndex - fromIndex else null
    }

/** `trip.summary.time` of an answer, if it has one (an answer without a time is not "0 s"). */
private fun tripTime(body: String): Double? = runCatching {
    val data = lenientJson.parseToJsonElement(body).jsonObject
    // A split trace puts the rest in alternates. Never compare a partial time.
    if (!(data["alternates"] as? JsonArray).isNullOrEmpty()) return null
    val trip = data["trip"] as? JsonObject
    ((trip?.get("summary") as? JsonObject)?.get("time") as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull
}.getOrNull()

/** Valhalla's "exact route match failed" (edge walk) error. */
private const val EDGE_WALK_FAILED = 443

/**
 * Valhalla's `max_distance` per costing (scripts/data/valhalla-limits.sh), straight line. Cars,
 * trucks and motorcycles: the server's (`ServedRegion.roadLimitM`).
 */
private val COSTING_LIMIT_M = mapOf(
    "motor_scooter" to 300_000.0,
    "bicycle" to 450_000.0,
    "pedestrian" to 300_000.0,
)

/**
 * A ride beyond this is a search of seconds even with the router's lower bounds (ADR 0023), so
 * only someone who opens the Bike tab gets one, without the extra searches for alternatives. The
 * router refuses it when the bounds don't fit (`required_beyond` in valhalla-limits.sh): they
 * are made for Valhalla's speeds of the four bikes (km/h) and help from 0.85 to 1.4 times that
 * (web: valhalla.ts).
 */
private const val FAR_RIDE_M = 300_000.0
private val BIKE_KPH = mapOf(BikeType.CITY to 18, BikeType.EBIKE to 22, BikeType.ROAD to 25, BikeType.MOUNTAIN to 16)

/** The router's distance limit for a mode in metres ("at most 300 km as the crow flies"). */
fun routeLimitM(mode: TravelMode, options: RouteOptions): Double {
    val usual = BIKE_KPH.getValue(options.bikeType)
    val speed = options.routeSpeed(mode)
    if (mode == TravelMode.BIKE && speed != null && (speed < 0.85 * usual || speed > 1.4 * usual)) return FAR_RIDE_M
    return COSTING_LIMIT_M[costingFor(mode, options)] ?: servedRegion.value.roadLimitM
}

/**
 * From this far on (straight line) a bike or walking search can take the router seconds (web:
 * valhalla.ts, with the measurements).
 */
private const val LONG_SEARCH_M = 40_000.0

/** How the router's queue sees this trip if nobody waits for it: null, not at all (always by car). */
private fun backgroundSearch(mode: TravelMode, waypoints: List<LngLat>): BackgroundSearch? = when {
    isSlowSearch(mode, waypoints) -> BackgroundSearch.FAR
    mode != TravelMode.CAR && lineLength(waypoints) > LONG_SEARCH_M -> BackgroundSearch.LONG
    else -> null
}

/** Valhalla maneuver types a wheelchair can't take (elevators, type 39, are fine): steps, escalator. */
private val STEPS = setOf(40, 41)

/** Only a path right beside the steps. A car's 150 m search could pick a different entrance. */
private const val STEP_SEARCH_M = 5

/** Radius only adds candidates. Check where each leg really went before dropping the warning. */
private fun VTrip.reachesSameStops(previous: VTrip, waypoints: List<LngLat>, ends: List<Int>): Boolean {
    fun same(i: Int, before: LngLat?, after: LngLat?): Boolean {
        if (before == null || after == null) return false
        if (i !in ends) return before == after
        return distanceM(before, after) <= STEP_SEARCH_M && distanceM(waypoints[i], after) <= STEP_SEARCH_M
    }
    if (legs.size != waypoints.lastIndex || legs.size != previous.legs.size || tripHasSteps(this)) return false
    if (summary.length <= 0 || summary.time <= 0) return false
    return legs.indices.all { i ->
        val leg = legs[i]
        val points = leg.points
        val before = previous.legs[i].points
        val arrival = leg.maneuvers.lastOrNull()
        points.size >= 2 && leg.maneuvers.firstOrNull()?.begin_shape_index == 0 &&
            leg.maneuvers.all { it.type > 0 && it.instruction.isNotEmpty() } &&
            arrival != null && arrival.type in 4..6 && arrival.begin_shape_index == points.lastIndex &&
            same(i, before.firstOrNull(), points.first()) && same(i + 1, before.lastOrNull(), points.last())
    }
}

/** Valhalla's limit on `exclude_locations` as the web app keeps it. */
private const val MAX_EXCLUDED = 20

/** A car trip planned ahead: leaving at `atMs`, or arriving by it. */
data class PlannedTime(val atMs: Long, val arriveBy: Boolean = false)

/** Each detour has its own leg durations, and a wait until a time on the clock can change too. */
private fun VTrip.plannedLegs(planned: PlannedTime, visits: List<Visit?>): List<PlannedLeg> {
    val durations = if (legs.size > 1) knownLegs(legs.map { it.summary?.time?.takeIf { s -> s.isFinite() && s >= 0 } }) else null
    val times = tripTimes(durations ?: listOf(summary.time), visits, planned, planned.atMs)
    if (durations == null) return listOf(PlannedLeg(legs.sumOf { it.points.lastIndex }, times.first().leave, times.last().arrive))
    var end = 0
    return legs.mapIndexed { i, leg ->
        end += leg.points.lastIndex
        PlannedLeg(end, times[i].leave, times[i + 1].arrive)
    }
}

/** Both of these options would require extra lookups for each departure. */
fun RouteOptions.canCompareDepartures(): Boolean = !avoidPlanned && routeSpeed(TravelMode.CAR) == null

internal fun laterDepartureTimes(fromMs: Long): List<Long> = listOf(30, 60, 120).map { fromMs + it * 60_000L }

/** Only a failed lookup is worth asking for again. */
sealed interface DepartureEstimate {
    data class Duration(val seconds: Double) : DepartureEstimate
    data object Unavailable : DepartureEstimate
    data object Failed : DepartureEstimate
}

/**
 * Valhalla reads `date_time` as local time without a zone: at the start for a departure, at the
 * destination for an arrival, whatever zone the phone is in.
 */
internal fun valhallaDateTime(ms: Long, zone: ZoneId): String = VALHALLA_TIME.format(Instant.ofEpochMilli(ms).atZone(zone))

/**
 * Spots along a scheduled closure for `exclude_locations`, in its driving direction: a
 * quarter, half and three quarters in, since one spot only excludes the road it snaps to and a
 * closure can run over several (web: valhalla.ts `closureSpots`).
 */
fun closureSpots(geometry: EventGeometry): List<ExcludedSpot> {
    if (geometry is EventGeometry.Point) return listOf(ExcludedSpot(geometry.at.lon, geometry.at.lat))
    val line = geometry.points
    if (line.size < 2) return emptyList()
    val picks = listOf(0.25, 0.5, 0.75).map { f -> minOf(line.size - 2, Math.floor((line.size - 1) * f).toInt()) }.distinct()
    return picks.map { i ->
        ExcludedSpot(line[i].lon, line[i].lat, Math.round(bearingDeg(line[i], line[i + 1])).toInt().mod(360), headingTolerance = 45)
    }
}

/**
 * The same on the closed roads where they are known: the published line can be on the other
 * carriageway or drawn in reverse.
 */
internal fun closureSpots(event: TrafficEvent): List<ExcludedSpot> {
    if (event.closedRoads.isEmpty()) return closureSpots(event.geometry)
    return event.closedRoads.flatMap {
        val road = decodePolyline(it, 6)
        // The first vertex can be a junction. Excluding it can also close the approach.
        val metres = cumulative(road)
        listOf(0.25, 0.5, 0.75).map { f ->
            val (at, i) = pointAlong(road, metres, f * metres.last())
            ExcludedSpot(at.lon, at.lat, Math.round(bearingDeg(road[i], road[i + 1])).toInt().mod(360), headingTolerance = 45)
        }
    }
}

/**
 * A closure cutting off a stop is likely near it. Allow one whole report at a time,
 * starting with the nearest, with at most two extra searches online or on the phone.
 */
internal fun closureExceptions(groups: List<List<ExcludedSpot>>, stops: List<LngLat>, line: LineIndex? = null): List<Int> =
    if (groups.size < 2) emptyList() else groups.indices.filter { i ->
        line == null || groups[i].any { line.near(LngLat(it.lon, it.lat), 40.0) != null }
    }.sortedBy { i ->
        groups[i].minOf { spot -> stops.minOf { distanceM(LngLat(spot.lon, spot.lat), it) } }
    }.take(2)

/** Whether a route still has steps or escalators (no step-free way was found). */
fun hasSteps(route: Route): Boolean = route.maneuvers.any { it.type in STEPS }

private fun tripHasSteps(trip: VTrip) = trip.legs.any { leg -> leg.maneuvers.any { it.type in STEPS } }

/**
 * From this far on (straight line) a bike or walking search can need longer than the usual
 * deadline: up to 16 s alone on openwebmap.org (web: valhalla.ts `SLOW_SEARCH_M`, with the
 * measurements).
 */
private const val SLOW_SEARCH_M = 100_000.0

/** Whether the router may need longer than the usual deadline for this trip (never by car). */
internal fun isSlowSearch(mode: TravelMode, waypoints: List<LngLat>): Boolean =
    mode != TravelMode.CAR && lineLength(waypoints) > SLOW_SEARCH_M

// Auto waits for these details before enabling Start. Include any retries in one budget.
private const val ROUTE_DETAIL_WAIT_MS = 5_000L

/** How far from each stop the trip starts, stops or ends (straight line). */
private fun missedBy(waypoints: List<LngLat>, trip: VTrip): List<Double> = waypoints.mapIndexed { i, stop ->
    val at = if (i == 0) trip.legs.firstOrNull()?.points?.firstOrNull() else trip.legs.getOrNull(i - 1)?.points?.lastOrNull()
    if (at == null) 0.0 else distanceM(stop, at)
}

/** Keep the stops missed by the route whose time the tab would show, including after a tab switch. */
data class ModeTime(val seconds: Double, val missed: List<Int> = emptyList())

internal fun Route.modeTime(points: List<LngLat>) = ModeTime(timeS, missedStops(this, points).map { it.index })

/** A sign may be on the other side of a junction from the cycle lane. */
private const val JUNCTION_TOLERANCE_M = 25.0

/** Take the first pass within reach. On a loop a later pass can come even closer. */
private fun junctionDistances(points: List<LngLat>, trip: VTrip): List<Double> {
    val leg = trip.legs.singleOrNull()?.takeIf { it.maneuvers.isNotEmpty() && it.points.size >= 2 }
        ?: throw RoutingException("Incomplete junction route", noRoute = true)
    val line = leg.points
    var segment = 0
    var from = 0.0
    return points.mapIndexed { i, point ->
        if (i == 0) return@mapIndexed distanceM(point, line.first())
        if (i == points.lastIndex) return@mapIndexed distanceM(point, line.last())
        while (segment < line.lastIndex) {
            val snap = snapToLine(line.subList(segment, segment + 2), point, from)
            if (snap != null && snap.distanceM <= JUNCTION_TOLERANCE_M) {
                from = snap.alongM // another number can be on the same segment
                return@mapIndexed snap.distanceM
            }
            segment++
            from = 0.0
        }
        Double.POSITIVE_INFINITY
    }
}

private fun turnsBack(before: List<LngLat>, after: List<LngLat>): Boolean {
    val from = before.lastOrNull { distanceM(it, before.last()) > 1 }
    val to = after.firstOrNull { distanceM(it, after.first()) > 1 }
    return from != null && to != null && distanceM(from, to) <= 1
}

/** Only the phone's mode tabs may keep a complete, untimed preview. */
internal class RoutePreview(val routes: List<Route>, val reusable: Boolean)

/**
 * One Bike tab in the phone planner. Read only the time until the tab is opened.
 * The estimate and the selected route run on different workers. Never wait for an
 * estimate here: a foreground request must be free to pass a queued one.
 */
internal class BikeTab(val requestedAt: Long) {
    @Volatile private var reply: Pair<JsonObject, String>? = null
    val ready: Boolean get() = reply != null

    fun remember(body: JsonObject, response: HttpResponse) {
        if (!response.local && response.ok) reply = body to response.body
    }

    fun directions(body: JsonObject): VResponse? {
        val (sent, response) = reply ?: return null
        if (body != sent) return null
        // The estimate already verified the summary. Decode directly, as for a fresh ride.
        val data = runCatching { lenientJson.decodeFromString<VResponse>(response) }.getOrNull() ?: return null
        // A time can be valid even when the directions are incomplete. Give the
        // normal request its chance, including when just an alternative is broken.
        fun complete(trip: VTrip?): Boolean {
            val leg = trip?.legs?.singleOrNull() ?: return false
            val heights = leg.elevation ?: return false
            return trip.summary.length > 0 && trip.summary.time > 0 && leg.points.size >= 2 &&
                leg.maneuvers.size >= 2 && leg.maneuvers.last().type in 4..6 &&
                leg.maneuvers.all {
                    it.type > 0 && it.instruction.isNotBlank() && it.begin_shape_index in leg.points.indices &&
                        it.end_shape_index in it.begin_shape_index..leg.points.lastIndex
                } && heights.size >= 2 && heights.all { it > -400 }
        }
        if (!complete(data.trip) || data.alternates.orEmpty().any { !complete(it.trip) }) return null
        return data
    }
}

class Router(
    private val http: Http,
    /** BCP-47 tag for Valhalla's instructions ("de-DE"). */
    private val locale: () -> String,
    /** Reports for live detours and trips planned ahead. */
    private val traffic: TrafficApi? = null,
    /** "Arrive at stop 2" in the UI language. */
    private val arriveAtStop: (Int) -> String,
) {
    /**
     * A mode tab can use the phone's estimate. A comparison or an extra alternative cannot.
     * `speculative`: nobody is waiting for the answer, so a long search leaves the router to
     * those who are ([BackgroundSearch]).
     */
    private enum class Purpose(val serverOnly: Boolean = false, val estimate: Boolean = false, val speculative: Boolean = false) {
        DIRECTIONS,
        /** Keep the turn at each numbered junction in one continuous leg. */
        JUNCTIONS,
        /** The driver left the route and waits for this one alone. */
        REROUTE,
        MODE_TIME(estimate = true, speculative = true),

        /** Only looked up when somebody taps for it on a place card, who then waits. */
        PLACE_TIME(estimate = true),
        COMPARISON(serverOnly = true, estimate = true),
        DEPARTURE(serverOnly = true, estimate = true),
        ALTERNATIVE(serverOnly = true, speculative = true),
    }

    private suspend fun <T> routeDetail(onPhone: Boolean = false, lookup: suspend () -> T?): T? = try {
        if (onPhone) lookup() else withTimeoutOrNull(ROUTE_DETAIL_WAIT_MS) { lookup() }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    private suspend fun request(
        waypoints: List<LngLat>,
        mode: TravelMode,
        options: RouteOptions,
        live: Boolean,
        alternates: Int,
        timed: Boolean = true,
        headingDeg: Double? = null,
        exclude: List<ExcludedSpot> = emptyList(),
        purpose: Purpose = Purpose.DIRECTIONS,
        planned: PlannedTime? = null,
        /** Costing options over the chosen ones (Alternatives.kt `reweighed`). */
        weights: Map<String, Double> = emptyMap(),
        /** The heights along a bike or walking route (always with alternates: routes to show). */
        elevation: Boolean = false,
        /** The stops (their indexes) to put on a road nearby (`NEARBY_M`). */
        nearby: List<Int> = emptyList(),
        /** A path right beside the steps at these ends ([withoutSteps]). */
        wheelchairEnds: List<Int> = emptyList(),
        /** Live closures don't stop the route (it still keeps the jams). */
        throughClosures: Boolean = false,
        /** Only walks with at most this many stretches of busy road (`busyRoads`). */
        maxBusyRoads: Int? = null,
        /** On "no path now" (closures, opening hours, a stop no car gets to), ask in other ways. */
        retries: Boolean = purpose != Purpose.ALTERNATIVE,
        bikeTab: BikeTab? = null,
        /** Seconds spent at each waypoint. */
        waitsS: List<Int> = emptyList(),
        /** The first waypoint is where the user is on the way, not a stop: no reason to refuse. */
        underway: Boolean = false,
        /** The first and the last waypoint are points of a route (`tripTime`), not stops. */
        alongRoute: Boolean = false,
    ): VResponse {
        currentCoroutineContext().ensureActive()
        // (they can be on a ferry)
        fun passing(i: Int) = if (i == 0) underway || alongRoute else alongRoute && i == waypoints.lastIndex
        refuseClosed(if (underway) waypoints.drop(1) else waypoints)
        val costing = costingFor(mode, options)
        val speed = options.routeSpeed(mode)?.takeIf { mode == TravelMode.CAR }
        // As on the web, keep the line and travel time but don't generate spoken directions
        // for estimates. The motorway speed adjustment still uses individual maneuver times.
        // A ride kept for the tap has them too: only its summary is decoded for the tab.
        val checkSteps = purpose == Purpose.PLACE_TIME && mode == TravelMode.WALK && options.wheelchair
        val summaryOnly = purpose.estimate && speed == null && !checkSteps
        val body = buildJsonObject {
            putJsonArray("locations") {
                waypoints.forEachIndexed { i, p ->
                    add(
                        buildJsonObject {
                            put("lon", p.lon)
                            put("lat", p.lat)
                            // a moving car: the road in its direction is preferred, so the
                            // route does not begin with a U-turn or on the opposite carriageway
                            if (i == 0 && headingDeg != null) {
                                put("heading", Math.round(headingDeg).toInt().mod(360))
                                put("heading_tolerance", 60)
                            }
                            // stops are stops: a leg ends there, and turning round is allowed
                            // (a stop in a dead end). Valhalla's "break_through" makes the leg
                            // but forbids the U-turn
                            put("type", if (purpose == Purpose.JUNCTIONS && i > 0 && i < waypoints.lastIndex) "via" else "break")
                            // the clock of the next leg moves on by it: that leg gets the usual
                            // traffic of then, and today's jams fade out as they do along a long
                            // drive (Valhalla: within an hour)
                            if (mode == TravelMode.CAR && timed) waitsS.getOrNull(i)?.takeIf { it > 0 }?.let { put("waiting", it) }
                            stopSearch(i in nearby, passing(i))
                            if (i in wheelchairEnds) put("radius", STEP_SEARCH_M)
                        },
                    )
                }
            }
            put("costing", costing)
            val costingOptions = costingOptions(mode, options, live)
            put(
                "costing_options",
                if (weights.isEmpty() && !throughClosures) costingOptions
                else buildJsonObject {
                    putJsonObject(costing) {
                        costingOptions[costing]?.jsonObject?.forEach { (k, v) -> put(k, v) }
                        weights.forEach { (k, v) -> put(k, v) }
                        if (throughClosures) put("ignore_closures", true)
                    }
                },
            )
            putJsonObject("directions_options") {
                put("units", "kilometers")
                put("language", locale())
            }
            if (summaryOnly && bikeTab == null) put("directions_type", "none")
            // For the border notice. A ride kept for the tap has to be the same request.
            if (!purpose.estimate || bikeTab != null) put("admin_crossings", true)
            if (exclude.isNotEmpty()) {
                putJsonArray("exclude_locations") {
                    for (spot in exclude) {
                        add(
                            buildJsonObject {
                                put("lon", spot.lon)
                                put("lat", spot.lat)
                                spot.heading?.let { put("heading", it) }
                                spot.headingTolerance?.let { put("heading_tolerance", it) }
                            },
                        )
                    }
                }
            }
            // only supported for routes without intermediate stops
            if (waypoints.size == 2 && alternates > 0) put("alternates", alternates)
            // the heights along the way, for the previews of bike and walking routes
            if (mode != TravelMode.CAR && (alternates > 0 || elevation)) put("elevation_interval", ELEVATION_INTERVAL_M.toInt())
            // type 0 = leave now (live and time-dependent speeds), 1 = depart at, 2 = arrive by
            if (mode == TravelMode.CAR && timed) {
                putJsonObject("date_time") {
                    if (planned == null) {
                        put("type", 0)
                    } else {
                        put("type", if (planned.arriveBy) 2 else 1)
                        put("value", valhallaDateTime(planned.atMs, zoneAt(if (planned.arriveBy) waypoints.last() else waypoints.first())))
                    }
                }
            }
        }
        if (purpose == Purpose.DIRECTIONS) bikeTab?.directions(body)?.let { return it }
        suspend fun post() =
            if (purpose.serverOnly) http.postJsonToServer("/api/route/route", body.toString()) else http.postJson("/api/route/route", body.toString())
        val res = try {
            val queue = if (purpose.speculative) backgroundSearch(mode, waypoints) else null
            when {
                queue != null -> withContext(queue) { post() }
                // a far ride or walk: with the time the router needs for it (OkHttpApi `slowSearches`)
                isSlowSearch(mode, waypoints) -> withContext(SlowSearch) { post() }
                else -> post()
            }
        } catch (e: ApiException) {
            throw RoutingException(e.message ?: "routing failed", cause = e)
        }
        // A cancelled gateway call can still deliver a response. Avoid decoding
        // it, especially before a no-path retry or a motorway speed lookup.
        currentCoroutineContext().ensureActive()
        if (res.status == 429) throw RoutingException("too many requests", cause = TooManyRequestsException())
        // The small place summary has no room for Directions' warnings. Never retry a
        // failed trip through closures, outside opening hours or to a road nearby.
        if (purpose == Purpose.PLACE_TIME && (!res.ok || res.retriedWithoutClosures)) throw RoutingException("No place estimate")
        val decoded = when {
            res is ValidatedRouteResponse -> res.decoded
            // Outside downloaded regions the HTTP layer passes the answer through. A missing
            // time would otherwise default to zero and the whole trip would look like a delay.
            purpose.estimate && res.ok -> validatedRoute(res, summaryOnly)?.decoded
            else -> runCatching { lenientJson.decodeFromString<VResponse>(res.body) }.getOrNull()
        } ?: throw RoutingException("routing failed: HTTP ${res.status}")
        val data = if (res.retriedWithoutClosures) decoded.copy(passesClosure = true) else decoded
        // A different stop or an untimed fallback would answer a different question.
        if (purpose == Purpose.DEPARTURE && data.error_code == 442) throw RoutingException("no path at departure", noRoute = true)
        suspend fun fallback(through: VResponse): VResponse {
            val detour = if (through.local) null else routeDetail {
                avoidOtherClosures(through, waypoints) { spots ->
                    try {
                        request(
                            waypoints, mode, options, live, alternates = 0, headingDeg = headingDeg, exclude = exclude + spots,
                            purpose = purpose, planned = planned, weights = weights, elevation = elevation, nearby = nearby,
                            throughClosures = true, retries = false, waitsS = waitsS, underway = underway,
                        ).takeUnless { it.local }
                    } catch (e: RoutingException) {
                        if (!e.noRoute) throw e
                        null
                    }
                }
            }
            return (detour ?: through).copy(passesClosure = true)
        }
        if (data.error_code == 442 && mode == TravelMode.CAR && purpose != Purpose.JUNCTIONS) {
            suspend fun again(withTime: Boolean, stops: List<Int> = nearby, closures: Boolean = throughClosures, retry: Boolean = false) = try {
                request(
                    waypoints, mode, options, live, alternates, timed = withTime, headingDeg = headingDeg, exclude = exclude, purpose = purpose,
                    planned = planned, weights = weights, elevation = elevation, nearby = stops, throughClosures = closures, retries = retry,
                    waitsS = waitsS, underway = underway, alongRoute = alongRoute,
                ).takeIf { it.trip != null }
            } catch (e: RoutingException) {
                // only the router's "no path" is an answer to go on from: a lost connection says
                // nothing about the stops, and must not move one
                if (!e.noRoute) throw e
                null
            }
            // a truck's stop that only low or closed roads lead to: from and to a road nearby.
            // Before the tries below (which try nearby again themselves)
            if (costing == "truck" && nearby.isEmpty() && !(throughClosures && exclude.isNotEmpty())) {
                again(timed, stops = waypoints.indices.toList())?.let { return it.copy(movedStops = true) }
            }
            if (timed && retries) {
                // without the time, Valhalla ignores opening hours and live closures. It also
                // says "no path" in milliseconds then, instead of seconds: first, to know if
                // there is any way
                val untimed = again(withTime = false)
                if (untimed != null) {
                    // the only way there is closed (roadworks on the one road into a village):
                    // the way through the closure, still timed with today's jams, and said so
                    if (live && !throughClosures) {
                        val through = try {
                            again(withTime = true, closures = true)
                        } catch (_: RoutingException) {
                            null
                        }
                        if (through != null) return fallback(through)
                    }
                    // a start or destination in a pedestrian zone only open to cars at certain
                    // hours: no path now. The route outside those hours beats "no route found".
                    return untimed.copy(ignoredTime = true)
                }
                // never any way for a car: from and to a road nearby. Not round `exclude`: a stop
                // behind a planned closure stays, and the route says the closure can't be avoided
                if (costing != "truck" && nearby.isEmpty() && exclude.isEmpty()) {
                    val stops = unreachableStops(waypoints, mode, options, headingDeg, purpose, underway)
                    if (stops.isNotEmpty()) {
                        again(withTime = true, stops = stops, retry = true)?.let { return it.copy(nearby = stops) }
                    }
                }
            }
        }
        if (!res.ok || data.trip == null) {
            // 442 = no path, 171 = no suitable edges near location, 154 = too long for the mode
            throw RoutingException(
                data.error ?: "routing failed: HTTP ${res.status}",
                noRoute = data.error_code == 442 || data.error_code == 171 || data.error_code == 443,
                tooFar = data.error_code == 154,
            )
        }
        val missed = if (purpose == Purpose.JUNCTIONS) junctionDistances(waypoints, data.trip) else missedBy(waypoints, data.trip)
        if (purpose == Purpose.JUNCTIONS && missed.any { it > JUNCTION_TOLERANCE_M })
            throw RoutingException("Missed junction", noRoute = true)
        // The same closure can also come back as a route from the far side of it, without a word:
        // the router moves a stop that hardly any roads can be reached from to the nearest road
        // that leads on. (The phone's own router knows no live closures.)
        if (mode == TravelMode.CAR && live && timed && retries && !throughClosures && !res.local) {
            if (missed.any { it >= CUT_OFF_M }) {
                val through = routeDetail {
                    request(
                        waypoints, mode, options, live, alternates, headingDeg = headingDeg, exclude = exclude, purpose = purpose,
                        planned = planned, weights = weights, elevation = elevation, nearby = nearby, throughClosures = true, retries = false,
                        waitsS = waitsS, underway = underway, alongRoute = alongRoute,
                    )
                }
                val reached = through?.takeIf { !it.local }?.trip?.let { missedBy(waypoints, it) }
                if (reached != null && missed.indices.any { missed[it] >= CUT_OFF_M && reached[it] <= missed[it] / 2 }) {
                    // (the place card can't show the warning)
                    if (purpose == Purpose.PLACE_TIME) throw RoutingException("No place estimate", noRoute = true)
                    return fallback(through)
                }
            }
        }
        // (only the ends: a round trip's points on its circle can be at sea, any way near them will do)
        if (listOf(0, waypoints.lastIndex).any { missed[it] >= NO_ROAD_M && !passing(it) && countryAt(waypoints[it]) !in servedRegion.value.countries }) {
            throw RoutingException("no road near a stop", noRoute = true)
        }
        if (purpose == Purpose.MODE_TIME) bikeTab?.remember(body, res)
        val onPhone = res as? PhoneRouteResponse
        val result = when {
            res.local -> data.copy(local = true, phoneRoads = onPhone?.roads, bikeGraph = if (mode == TravelMode.BIKE) onPhone?.graph else null)
            mode == TravelMode.CAR && live && res.missingTraffic != null -> data.copy(missingTraffic = res.missingTraffic)
            else -> data
        }
        // (not for estimates of the time, nor a long walk: a second search takes seconds there,
        // and never came out clean)
        if (mode == TravelMode.WALK && !purpose.estimate && lineLength(waypoints) <= LONG_SEARCH_M && (exclude.isEmpty() || maxBusyRoads != null)) {
            // no answer must not cost anyone a route: it counts as fine
            val checks = coroutineScope {
                (listOf(data.trip) + data.alternates.orEmpty().map { it.trip }).map { trip ->
                    async { trip?.let { routeDetail(res.local) { busyRoads(it, res.local, onPhone?.graph?.trace) } } }
                }.awaitAll()
            }
            val spots = checks.first().orEmpty()
            fun upTo(most: Int) = data.alternates?.filterIndexed { i, _ -> checks[i + 1].orEmpty().size <= most }
            var original = result.copy(unchecked = null in checks, busyRoads = spots.size, alternates = upTo(maxBusyRoads ?: spots.size))
            if (maxBusyRoads != null && spots.size > maxBusyRoads) return original.copy(trip = null)
            // One attempt. With more than this none ever came out clean: only MAX_EXCLUDED can be left out.
            if (maxBusyRoads == null && spots.size in 1..3 * MAX_EXCLUDED) {
                val limit = maxAlternativeTimeS(data.trip.summary.time)
                val next = routeDetail(res.local) {
                    try {
                        request(waypoints, mode, options, live, alternates, headingDeg = headingDeg,
                            exclude = spots.take(MAX_EXCLUDED), planned = planned, elevation = elevation, maxBusyRoads = 0, underway = underway,
                            purpose = purpose)
                    } catch (e: RoutingException) {
                        // no way round is an answer too
                        if (e.noRoute) VResponse() else throw e
                    }
                }
                original = original.copy(unchecked = original.unchecked || next == null || next.unchecked || next.local != res.local)
                // Keep the original if this cuts off a stop or makes a long detour.
                val ways = next?.copy(unchecked = original.unchecked, busyRoads = 0, alternates = listOf(VAlternate(next.trip)) + next.alternates.orEmpty())
                for (response in listOfNotNull(ways, original.copy(busyRoads = 0, alternates = upTo(0)))) {
                    val choices = response.alternates.orEmpty().filter { it.trip != null }
                    val found = choices.firstOrNull {
                        it.trip!!.summary.time <= limit && !(options.wheelchair && tripHasSteps(it.trip))
                    } ?: continue
                    return response.copy(trip = found.trip, alternates = choices.filter { it !== found })
                }
            }
            return original
        }
        if (speed == null) return result
        // Native alternatives (no stops) must all be ready to drive together.
        // Share the HTTP client's five slots instead of queuing every trip at once.
        if (!res.local && !data.alternates.isNullOrEmpty()) return coroutineScope {
            val slots = Semaphore(5)
            val primary = async { adjustMotorwayTime(data.trip, speed, live, serverOnly = true, slots) }
            val others = data.alternates.map { alt ->
                async { VAlternate(alt.trip?.let { adjustMotorwayTime(it, speed, live, serverOnly = true, slots) }) }
            }
            result.copy(trip = primary.await(), alternates = others.awaitAll())
        }
        // Live directions share the work with the comparison without traffic. Stop previews
        // while driving ask for several routes at once, and the check for a faster way runs
        // in the background: those match one leg at a time.
        val parallel = when {
            planned != null || purpose == Purpose.REROUTE -> 4
            purpose == Purpose.DIRECTIONS && alternates == 0 -> 1
            else -> 2
        }
        return result.copy(
            trip = adjustMotorwayTime(data.trip, speed, live, serverOnly = !res.local, parallel = parallel),
            // Only phone alternatives remain here. Keep them in order on the single offline router.
            alternates = data.alternates?.map { VAlternate(it.trip?.let { t -> adjustMotorwayTime(t, speed, live, serverOnly = !res.local) }) },
        )
    }

    /** Valhalla lifts all closures together. Put the others back and check the new line (web: avoidOtherClosures). */
    private suspend fun avoidOtherClosures(
        through: VResponse, waypoints: List<LngLat>, ask: suspend (List<ExcludedSpot>) -> VResponse?,
    ): VResponse? {
        val traffic = traffic ?: return null
        val trip = through.trip ?: return null
        val line = LineIndex(trip.legs.flatMap { it.points })
        fun spotsOn(event: TrafficEvent, route: LineIndex): List<ExcludedSpot> =
            closedRoadsOn(event, route)?.let { closureSpots(event.copy(closedRoads = it)) }.orEmpty()
        val closures = traffic.closuresAround(line.shape, 100).filter { it.blocking }
        val groups = closures.map { it to spotsOn(it, line) }.filter { it.second.isNotEmpty() }
        val missed = missedBy(waypoints, trip)
        for (allowed in closureExceptions(groups.map { it.second }, waypoints)) {
            val others = groups.filterIndexed { i, _ -> i != allowed }
            val next = ask(others.flatMap { it.second }.take(MAX_EXCLUDED)) ?: continue
            val found = next.trip ?: continue
            // A stop on the far side of the closure is no detour.
            val off = missedBy(waypoints, found)
            if (off.indices.any { off[it] > maxOf(MISSED_STOP_M, missed[it]) }) continue
            val driven = LineIndex(found.legs.flatMap { it.points })
            if (driven.shape.size >= 2 && closures.none { it != groups[allowed].first && spotsOn(it, driven).isNotEmpty() }) return next
        }
        return null
    }

    /**
     * The middle of each stretch where a walk follows a busy road without a mapped sidewalk.
     * Not where the limit is 50 or less: in towns a missing tag says little about the pavement
     * (web: valhalla.ts `busyRoads`). Null: no answer.
     */
    private suspend fun busyRoads(trip: VTrip, onPhone: Boolean, own: PhoneTrace?): List<ExcludedSpot>? = coroutineScope {
        val legs = trip.legs.map { leg -> async { busyRoads(leg, onPhone, own) } }.awaitAll()
        if (null in legs) null else legs.filterNotNull().flatten()
    }

    private suspend fun busyRoads(leg: VLeg, onPhone: Boolean, own: PhoneTrace?): List<ExcludedSpot>? {
        val spots = ArrayList<ExcludedSpot>()
        val body = buildJsonObject {
            put("encoded_polyline", leg.shape)
            put("costing", "pedestrian")
            put("shape_match", "walk_or_snap")
            filters(
                "edge.names", "edge.use", "edge.sidewalk", "edge.road_class", "edge.speed_limit", "edge.length",
                "edge.begin_shape_index", "edge.end_shape_index",
            )
        }
        // the graph that found the walk knows its roads: no wait for a server that is out of reach
        val found = own?.let { matchedTrace(body, it) }?.let(::edgesOf)
            ?.takeIf { coversLine(it, leg.summary?.length ?: (lineLength(leg.points) / 1000)) }
        val edges = found ?: trace("trace_attributes", body, serverOnly = !onPhone)?.edges
        if (edges.isNullOrEmpty()) return null
        leg.edges = edges
        leg.ownEdges = found != null
        for (e in edges) {
            // Leave short links at crossings alone. Exclude inside each edge, away from junctions.
            if (e.use != "road" || e.sidewalk != "none" || (e.length ?: 0.0) < 0.04) continue
            if (e.road_class !in BUSY) continue
            val limit = (e.speed_limit as? JsonPrimitive)?.doubleOrNull ?: 0.0
            if (limit > 0 && limit <= 50) continue
            val start = e.begin_shape_index ?: continue
            val end = e.end_shape_index?.coerceAtMost(leg.points.lastIndex) ?: continue
            if (end <= start) continue
            val line = leg.points.subList(start, end + 1)
            val cum = cumulative(line)
            val point = pointAlong(line, cum, cum.last() / 2).point
            spots += ExcludedSpot(point.lon, point.lat)
        }
        return spots
    }

    /**
     * The stops a car never gets to or away from: the fewest (their indexes) that have to be on a
     * road nearby (`NEARBY_M`) for a route to exist. Empty when there is none even so. The other
     * stops stay: free to choose, the router starts 70 m from the door to save a minute. Asked
     * without the time, so a stop that is only closed now counts as reachable and gets its note
     * (web: valhalla.ts `unreachableStops`).
     */
    private suspend fun unreachableStops(
        waypoints: List<LngLat>,
        mode: TravelMode,
        options: RouteOptions,
        headingDeg: Double?,
        purpose: Purpose,
        underway: Boolean,
        checkOriginal: Boolean = false,
    ): List<Int> {
        suspend fun found(nearby: List<Int>) = try {
            request(
                // (whether there is a route, not how long it takes)
                waypoints, mode, options.copy(speeds = emptyMap()), live = false, alternates = 0, timed = false, headingDeg = headingDeg,
                purpose = if (purpose.serverOnly) Purpose.COMPARISON else Purpose.MODE_TIME, nearby = nearby, retries = false,
                underway = underway,
            ).trip != null
        } catch (e: RoutingException) {
            if (!e.noRoute) throw e
            false
        }
        // Unlike ordinary routing, optimisation hasn't tried the exact stops without time
        // restrictions yet. A temporary closure alone must never move a stop.
        if (checkOriginal && found(emptyList())) return emptyList()
        val all = waypoints.indices.toList()
        if (!found(all)) return emptyList()
        var stops = all
        for (i in all) {
            val fewer = stops - i
            if (fewer.isNotEmpty() && found(fewer)) stops = fewer
        }
        return stops
    }

    /**
     * Valhalla's wheelchair profile still takes escalators (and sometimes steps): route again
     * around them, a few times. If there's no way round, the route keeps them and says so
     * (web: valhalla.ts `withoutSteps`).
     */
    private suspend fun withoutSteps(first: VResponse, waypoints: List<LngLat>, mode: TravelMode, options: RouteOptions, underway: Boolean = false): VResponse {
        var best = first
        val avoided = ArrayList<ExcludedSpot>()
        suspend fun ask(ends: List<Int> = emptyList()) = request(
            waypoints, mode, options, live = true, alternates = 0, exclude = avoided, elevation = true, underway = underway,
            wheelchairEnds = ends, weights = if (ends.isEmpty()) emptyMap() else mapOf("elevator_penalty" to 0.0),
        )
        repeat(3) {
            val trip = best.trip ?: return best
            val spots = trip.legs.flatMap { leg ->
                leg.maneuvers.filter { it.type in STEPS }.mapNotNull { leg.points.getOrNull(it.begin_shape_index) }
            }
            if (spots.isEmpty() || avoided.size + spots.size > MAX_EXCLUDED) return best
            avoided += spots.map { ExcludedSpot(it.lon, it.lat) }
            val next = try {
                ask()
            } catch (e: RoutingException) {
                // Excluding the very way the pin snapped to can leave no path. Once, let the
                // same pin find a path beside it, without penalising lifts over escalators.
                if (!e.noRoute) return best
                val ends = buildList {
                    val start = trip.legs.first()
                    val end = trip.legs.last()
                    if (start.points.isNotEmpty() && start.maneuvers.any { it.type in STEPS && it.begin_shape_index == 0 } &&
                        distanceM(start.points.first(), waypoints.first()) <= STEP_SEARCH_M
                    ) add(0)
                    if (end.points.isNotEmpty() && end.maneuvers.any { it.type in STEPS && it.end_shape_index == end.points.lastIndex } &&
                        distanceM(end.points.last(), waypoints.last()) <= STEP_SEARCH_M
                    ) add(waypoints.lastIndex)
                }
                if (ends.isEmpty()) return best
                val nearby = routeDetail(best.local) { ask(ends) } ?: return best
                val detour = nearby.trip?.takeIf { it.reachesSameStops(trip, waypoints, ends) } ?: return best
                return nearby.copy(trip = detour.copy(wheelchairEnds = ends))
            }
            if (next.trip == null) return best
            best = next
        }
        return best
    }

    /** The last drive with stops: changing a time there needs no request to know its legs. */
    private class LastLegs(val waypoints: List<LngLat>, val options: Any, val legsS: List<Double>)

    @Volatile private var lastLegs: LastLegs? = null

    private fun legsOptions(options: RouteOptions): Any =
        costingOptions(TravelMode.CAR, options, live = true) to options.routeSpeed(TravelMode.CAR)

    /**
     * How long the car stands at each waypoint, for the router: one request then plans every leg
     * from its own departure. A stay is known. The wait until a chosen time depends on when the
     * car gets there: known from the last answer for the same trip, else from one short request
     * (web: valhalla.ts `withWaits`).
     */
    private suspend fun waitsAt(waypoints: List<LngLat>, options: RouteOptions, planned: PlannedTime?, visits: List<Visit?>): List<Int> {
        val stays = staysS(visits)
        // (a time to be there by moves a departure only on the way to an arrival)
        val moves = visits.filterIndexed { i, _ -> i in 1 until visits.lastIndex }
            .any { it?.leaveAfter != null || (planned?.arriveBy == true && it?.arriveBy != null) }
        if (!moves) return stays
        // ("your location" moves a little between two changes)
        val known = lastLegs?.takeIf {
            it.waypoints.drop(1) == waypoints.drop(1) && distanceM(it.waypoints.first(), waypoints.first()) < 200 &&
                it.options == legsOptions(options)
        }?.legsS
        val legsS = known ?: routeDetail {
            request(
                waypoints, TravelMode.CAR, options, live = planned == null, alternates = 0, purpose = Purpose.COMPARISON,
                planned = planned, waitsS = stays,
            ).trip?.let { trip -> knownLegs(trip.legs.map { it.summary?.time }) }
        } ?: return stays
        return waits(tripTimes(legsS, visits, planned, System.currentTimeMillis()))
    }

    /**
     * The best route and up to two alternatives. For cars with live traffic; the first route
     * also gets its time without traffic ("12 min slower than usual") and all get "via" labels
     * from the roads actually driven (both best effort: a route comes back without them).
     */
    suspend fun routes(
        waypoints: List<LngLat>,
        mode: TravelMode,
        options: RouteOptions,
        /** A car trip planned ahead: no live traffic, the closures scheduled then (avoided if asked). */
        planned: PlannedTime? = null,
        /** The screen's current preview job. It can keep a server fallback alive until Start. */
        previewScope: CoroutineScope? = null,
        /** Ask for alternatives to a lone route only if the caller still wants them. */
        findMore: (suspend (Route) -> Boolean)? = null,
        /**
         * Returns once the routes of [onReady] are on the screen. Asking for alternatives and
         * comparing them waits for it, the road names don't: on a slow phone that work would
         * delay the first route. Not called for a trip that gets no alternatives, unless
         * [explainClosures] has a usual route to compare.
         */
        awaitShown: (suspend () -> Unit)? = null,
        /** Android Auto's budget for [moreAlternatives], independent of the primary labels. */
        withinMs: Long? = null,
        /** The phone can show either the labels or the alternatives while waiting for the other. */
        onProgress: (suspend (List<Route>) -> Unit)? = null,
        /** The phone's directions panel can show why a drive goes another way. */
        explainClosures: Boolean = false,
        /**
         * These routes are ready to drive while their road names and the time without traffic
         * are being looked up. Later updates keep their order, shapes and maneuvers and
         * can append alternatives.
         */
        onReady: (suspend (List<Route>) -> Unit)? = null,
    ): List<Route> = preview(waypoints, mode, options, planned, previewScope, findMore, awaitShown, withinMs, onProgress, explainClosures, onReady).routes

    /** [routes], and whether all of it arrived. */
    internal suspend fun preview(
        waypoints: List<LngLat>,
        mode: TravelMode,
        options: RouteOptions,
        planned: PlannedTime? = null,
        previewScope: CoroutineScope? = null,
        findMore: (suspend (Route) -> Boolean)? = null,
        awaitShown: (suspend () -> Unit)? = null,
        withinMs: Long? = null,
        onProgress: (suspend (List<Route>) -> Unit)? = null,
        explainClosures: Boolean = false,
        onReady: (suspend (List<Route>) -> Unit)? = null,
        bikeTab: BikeTab? = null,
        /** What happens at each waypoint (core/api/Visits.kt), for a car trip's departures. */
        visits: List<Visit?> = emptyList(),
    ): RoutePreview = coroutineScope {
        // today's jams and closures say nothing about a later trip
        val plannedCar = planned?.takeIf { mode == TravelMode.CAR }
        val straight = waypoints.zipWithNext { a, b -> distanceM(a, b) }.sum()
        // beyond the router's limit for this mode it answers 400 anyway: don't ask
        val costing = costingFor(mode, options)
        if (straight > routeLimitM(mode, options)) {
            throw RoutingException("too far for $costing", tooFar = true)
        }
        val waitsS = if (mode == TravelMode.CAR && visits.any { it != null }) waitsAt(waypoints, options, plannedCar, visits) else emptyList()
        val avoid = if (plannedCar != null && options.avoidPlanned) closuresToAvoid(waypoints, mode, options, plannedCar, waitsS, visits) else Avoid()
        // Enqueue the route to drive before its optional comparison, then let both run
        // together. A planned trip and the other modes don't need the extra request.
        val primary = if (mode != TravelMode.CAR || plannedCar != null) null else async(start = CoroutineStart.UNDISPATCHED) {
            request(waypoints, mode, options, live = true, alternates = 2, waitsS = waitsS)
        }
        val baseline = if (primary == null) null else async {
            routeDetail {
                request(waypoints, mode, options, live = false, alternates = 0, purpose = Purpose.COMPARISON, waitsS = waitsS)
                    .takeIf { !it.local && it.trip?.speedIncomplete == false && it.trip.summary.time.let { s -> s.isFinite() && s >= 0 } }
            }
        }
        // closures that can't be avoided (the only way in): the normal route, and say so
        var avoidFailed = false
        var live = primary?.await() ?: if (avoid.spots.isEmpty()) {
            request(waypoints, mode, options, live = plannedCar == null, alternates = 2, planned = plannedCar, bikeTab = bikeTab, waitsS = waitsS)
        } else {
            try {
                currentCoroutineContext().ensureActive()
                avoid.checked ?: request(waypoints, mode, options, live = false, alternates = 0, exclude = avoid.spots, planned = plannedCar, nearby = avoid.nearby, waitsS = waitsS)
            } catch (e: RoutingException) {
                if (!e.noRoute) throw e
                avoidFailed = true
                request(waypoints, mode, options, live = false, alternates = 2, planned = plannedCar, waitsS = waitsS)
            }
        }
        if (mode == TravelMode.WALK && options.wheelchair) live = withoutSteps(live, waypoints, mode, options)
        val all = listOfNotNull(live.trip) + live.alternates.orEmpty().mapNotNull { it.trip }
        // wheelchair: an alternative over steps or an escalator is no alternative
        val trips = if (mode == TravelMode.WALK && options.wheelchair) all.filterIndexed { i, t -> i == 0 || !tripHasSteps(t) } else all
        val routes = trips.mapIndexed { i, trip ->
            val route = toRoute(trip, "r$i", mode, costing, arriveAtStop)
            val schedule = plannedCar?.let { trip.plannedLegs(it, visits) }.orEmpty()
            route.copy(
                timeRestricted = live.ignoredTime,
                passesClosure = live.passesClosure,
                trafficIncomplete = live.trafficIncomplete(route),
                nearbyStops = live.nearby,
                busyRoads = live.busyRoads,
                onPhone = live.local,
                bikeTrace = live.bikeGraph?.trace,
                departAt = schedule.firstOrNull()?.leave,
                plannedLegs = schedule,
                plannedAvoided = if (plannedCar != null && options.avoidPlanned && !avoidFailed) avoid.closures else null,
                plannedImpossible = plannedCar != null && options.avoidPlanned && avoidFailed,
                plannedIncomplete = avoid.incomplete,
            )
        }
        // Compare only when live traffic and the requested motorway speed were available.
        val compareTime = !live.local && live.trip?.speedIncomplete != true && routes.firstOrNull()?.trafficIncomplete != true
        if (!compareTime) baseline?.cancel()
        if (mode == TravelMode.CAR && waypoints.size > 2) routes.firstOrNull()?.let { knownLegs(it.legTimesS) }?.let {
            lastLegs = LastLegs(waypoints, legsOptions(options), it)
        }
        val ready = if (onReady == null) null else distinctVia(routes).also { onReady(it) }
        val probe = findMore?.takeIf { routes.size == 1 && !live.local }
        // Queue the primary label before any probes, even on a busy dispatcher.
        val start = if (probe == null) CoroutineStart.DEFAULT else CoroutineStart.UNDISPATCHED
        val names = trips.mapIndexed { i, trip ->
            // One fallback is enough to find out if guidance can reach the speed-limit endpoint.
            async(start = start) { roadsFor(trip, costing, live, previewScope.takeIf { mode.motorised && i == 0 }) }
        }
        suspend fun labelled(): RoutePreview {
            val vias = names.awaitAll()
            // Compare only two answers from the same router, whichever might have fallen back.
            val baselineTime = if (compareTime) baseline?.await()?.trip?.summary?.time else null
            val enriched = routes.mapIndexed { i, route ->
                val along = vias[i]?.takeIf { it.via.isNotEmpty() }
                if (along == null && (i != 0 || baselineTime == null)) return@mapIndexed route
                route.copy(
                    via = along?.via ?: route.via,
                    roads = along?.roads ?: route.roads,
                    // the baseline may take another road; only the best route's total is compared
                    baselineTimeS = if (i == 0) baselineTime else null,
                )
            }.let(::distinctVia)
            // A lone route's alternatives are still being looked for. A failed road lookup can
            // leave convincing labels from the turns. Neither should prevent a retry on return.
            val reusable = !mode.motorised && planned == null && !live.local && !live.unchecked && waypoints.size == 2 &&
                !(mode == TravelMode.WALK && options.wheelchair) && routes.size in 2..MAX_ROUTES &&
                live.alternates.orEmpty().all { it.trip != null } &&
                vias.all { it != null && !it.local && it.via.isNotEmpty() } &&
                routes.all {
                    it.lengthM > 0 && it.timeS > 0 && it.elevation != null &&
                        it.maneuvers.size >= 2 && it.maneuvers.last().isArrival
                }
            return RoutePreview(if (ready != null && ready == enriched) ready else enriched, reusable)
        }
        val closure = if (!explainClosures || baseline == null || !compareTime || live.ignoredTime || live.passesClosure) null else async {
            val usual = baseline.await()?.takeUnless { it.ignoredTime }?.trip
            if (usual == null || usual.legs.map { it.shape } == trips.first().legs.map { it.shape }) return@async null
            awaitShown?.invoke()
            routeDetail { avoidedClosure(waypoints, options, routes.first(), usual) }
        }
        // The explanation comes last: names and alternatives are shown without waiting for it.
        suspend fun explained(choices: List<Route>): List<Route> {
            if (closure == null) return choices
            if (!closure.isCompleted && choices !== ready) onProgress?.invoke(choices)
            val avoided = closure.await() ?: return choices
            return choices.mapIndexed { i, route -> if (i == 0) route.copy(avoidedClosure = avoided) else route }
        }
        if (probe == null) return@coroutineScope labelled().let { RoutePreview(explained(it.routes), it.reusable) }

        // Choosing alternatives needs the line, maneuvers and times, never the road names.
        // Publish from this coroutine alone, so the two answers can't overwrite each other.
        val details = async { labelled().routes }
        val more = async {
            // Three exclusions, plus two different weightings on foot or by bike. Keep the
            // previous order when the requests would compete for slots or each probe can
            // need several more traces for a personal motorway speed.
            val probes = if (mode == TravelMode.CAR) 3 else 5
            val motorwaySpeed = mode == TravelMode.CAR && options.routeSpeed(mode) != null
            // Look before the wait: the screen asks for the traffic and warnings along the
            // route as it shows it. Those short requests are no reason to wait for slow names.
            val overlap = !motorwaySpeed && http.canOverlapAlternatives(probes)
            if (mayHaveAlternatives(routes, waypoints, options, planned)) awaitShown?.invoke()
            if (!overlap) details.await()
            if (probe(routes.single())) moreAlternatives(routes, waypoints, options, planned, withinMs) else emptyList()
        }
        if (onProgress != null) select<Unit> {
            details.onAwait { if (it !== ready) onProgress(it) }
            more.onAwait { if (it.isNotEmpty()) onProgress(routes + it) }
        }
        val primaryRoutes = details.await()
        val extra = more.await()
        RoutePreview(explained(if (extra.isEmpty()) primaryRoutes else distinctVia(primaryRoutes + extra)), reusable = false)
    }

    /**
     * The usual route can differ because of a jam. Require a directed stretch closed on that
     * route and absent from the live one, then check that lifting only closures (keeping live
     * speeds) puts the drive back on that stretch. A point can't establish road or direction.
     */
    private suspend fun avoidedClosure(
        waypoints: List<LngLat>, options: RouteOptions, route: Route, usual: VTrip,
    ): TrafficEvent? {
        val traffic = traffic ?: return null
        val line = toRoute(usual, "comparison", TravelMode.CAR) { "" }.shape
        val closures = traffic.closuresAround(line, 100)
        if (closures.isEmpty()) return null
        val baseline = LineIndex(line)
        val driven = LineIndex(route.shape)
        val candidates = closures.filter { it.blocking && hasAvoidedStretch(it, baseline, driven) }
        if (candidates.isEmpty()) return null
        val through = request(
            waypoints, TravelMode.CAR, options, live = true, alternates = 2,
            // the same trip: from and to the same roads nearby
            purpose = Purpose.COMPARISON, nearby = route.nearbyStops, throughClosures = true, retries = false,
        )
        // Live speeds can insert extra vertices even along the exact same road.
        if (through.local || through.trip == null) return null
        val unblocked = LineIndex(toRoute(through.trip, "probe", TravelMode.CAR) { "" }.shape)
        return candidates.sortedBy { it.rampOnly }.firstOrNull { hasAvoidedStretch(it, baseline, driven, unblocked) }
    }

    /**
     * A ramp can run beside the closed road. Look for a stretch clear of the drive, including
     * between junctions when the feed gives just the ends. A two-way closure may be drawn
     * only once, so compare progress in both directions. The probe must follow the same
     * stretch in the same direction as the usual route.
     */
    private fun hasAvoidedStretch(event: TrafficEvent, baseline: LineIndex, driven: LineIndex, probe: LineIndex? = null): Boolean {
        val points = densify(event.geometry.points, 20.0)
        // A closed exit can hug the main road at the fork. Require half the length clear
        // of the drive, so the two junctions don't rule out a short city block.
        val clear = BooleanArray(points.size) { driven.near(points[it], 40.0) == null }
        var clearLength = 0.0
        for (i in 1 until points.size) {
            if (clear[i - 1] && clear[i]) clearLength += distanceM(points[i - 1], points[i])
        }
        val needed = (clearLength / 2).coerceIn(16.0, 100.0)
        var start = 0
        var along = 0.0
        var probeAlong = 0.0
        for (i in points.indices) {
            val snap = baseline.near(points[i], 8.0)
            val other = probe?.near(points[i], 8.0)
            if (!clear[i] || snap == null || (probe != null && other == null)) {
                start = i + 1
            } else {
                if (i > start) {
                    val distance = distanceM(points[start], points[i])
                    if (distance < needed) continue
                    val ratio = (snap.alongM - along) / distance
                    val otherRatio = other?.let { (it.alongM - probeAlong) / distance } ?: ratio
                    if (abs(ratio) in 0.8..1.2 && abs(otherRatio) in 0.8..1.2 && ratio * otherRatio > 0) return true
                }
                start = i
                along = snap.alongM
                probeAlong = other?.alongM ?: 0.0
            }
        }
        return false
    }

    private data class Avoid(
        val spots: List<ExcludedSpot> = emptyList(),
        val closures: Int = 0,
        val incomplete: Boolean = false,
        val nearby: List<Int> = emptyList(),
        /** The way round these spots that met no other closure: the route to show. */
        val checked: VResponse? = null,
    )

    /**
     * Closures scheduled at the trip's time that the normal route would run into. The new route
     * can meet others, so this looks a few times (web: valhalla.ts `closuresToAvoid`).
     */
    private suspend fun closuresToAvoid(
        waypoints: List<LngLat>, mode: TravelMode, options: RouteOptions, planned: PlannedTime, waitsS: List<Int>, visits: List<Visit?>,
    ): Avoid {
        val traffic = traffic ?: return Avoid()
        val spots = LinkedHashSet<Pair<String, ExcludedSpot>>()
        val closures = HashSet<String>()
        var incomplete = false
        var nearby = emptyList<Int>()
        var checked: VResponse? = null
        for (round in 0 until 3) {
            if (spots.size >= MAX_EXCLUDED) break
            val exclude = spots.map { it.second }
            val data = try {
                request(waypoints, mode, options, live = false, alternates = 0, exclude = exclude, planned = planned, nearby = nearby, waitsS = waitsS)
            } catch (_: RoutingException) {
                null
            }
            val trip = data?.trip ?: break
            // (a request round closures doesn't look for these stops itself)
            if (nearby.isEmpty()) nearby = data.nearby
            val shape = toRoute(trip, "probe", mode, costingFor(mode, options)) { "" }.shape
            val events = try {
                traffic.plannedOnRoute(shape, trip.plannedLegs(planned, visits))
            } catch (_: ApiException) {
                incomplete = true
                null
            }
            for (e in events.orEmpty()) {
                // only what the router would enforce then, not display-only reports
                if (!e.routable) continue
                val found = closureSpots(e)
                if (found.isNotEmpty()) closures += e.id
                // the way round can come back onto a closure from its other end
                found.mapTo(spots) { e.id to it }
            }
            if (spots.size > exclude.size) continue
            // Asking again would bring the same answer. Not when a lookup failed, or the phone
            // stood in for the server (its "no path" can move a truck's stops): then it may help.
            if (exclude.isNotEmpty() && events != null && !data.local && !data.movedStops && !data.ignoredTime && !trip.speedIncomplete) checked = data
            break
        }
        return Avoid(spots.take(MAX_EXCLUDED).map { it.second }, closures.size, incomplete, nearby, checked)
    }

    /** One mode, leaving now, without alternatives or a traffic comparison. */
    suspend fun placeDuration(from: LngLat, to: LngLat, mode: TravelMode, options: RouteOptions, meeting: Boolean = false): Double? {
        if (distanceM(from, to) > routeLimitM(mode, options)) return null
        return try {
            val trip = request(listOf(from, to), mode, options, live = true, alternates = 0, purpose = Purpose.PLACE_TIME, retries = !meeting).trip ?: return null
            // A meeting time must reach both pins even by car. There's no warning about the last metres.
            if (meeting || mode != TravelMode.CAR) {
                val points = trip.legs.single().points
                if (distanceM(from, points.first()) >= MISSED_STOP_M || distanceM(to, points.last()) >= MISSED_STOP_M) return null
                if (mode == TravelMode.WALK && options.wheelchair && tripHasSteps(trip)) return null
            }
            trip.summary.time.takeIf { it.isFinite() && it > 0 }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
    }

    /**
     * One summary for Steps. Keep the router's answer even when it found no route.
     * `nearby`: the selected route's stops on a road nearby, the later trips' too. `waitsS`: the
     * seconds at its stops, not part of the times.
     */
    suspend fun departureDuration(
        waypoints: List<LngLat>, options: RouteOptions, atMs: Long, nearby: List<Int> = emptyList(), waitsS: List<Int> = emptyList(),
    ): DepartureEstimate {
        require(options.canCompareDepartures())
        return routeDetail {
            try {
                val route = request(
                    waypoints, TravelMode.CAR, options, live = false, alternates = 0, purpose = Purpose.DEPARTURE,
                    planned = PlannedTime(atMs), nearby = nearby, waitsS = waitsS,
                )
                route.takeUnless { it.local }?.trip?.summary?.time?.let { DepartureEstimate.Duration(it) }
            } catch (e: RoutingException) {
                if (!e.noRoute && !e.tooFar) throw e
                DepartureEstimate.Unavailable
            }
        } ?: DepartureEstimate.Failed
    }

    /**
     * How long the trip takes by car, bike and on foot, for the mode tabs (web: valhalla.ts
     * `fetchModeDuration`): null where a mode has no route (or the router no answer), `skip`
     * (the mode whose routes are asked for anyway) left out. Each request calls [onTime]
     * as it finishes, so the tabs needn't wait for the slowest one.
     */
    internal suspend fun modeDurations(
        waypoints: List<LngLat>,
        options: RouteOptions,
        skip: TravelMode?,
        planned: PlannedTime? = null,
        bikeTab: BikeTab? = null,
        onTime: suspend (TravelMode, ModeTime?) -> Unit = { _, _ -> },
    ): Map<TravelMode, ModeTime?> = coroutineScope {
        val straight = waypoints.zipWithNext { a, b -> distanceM(a, b) }.sum()
        TravelMode.entries.filter { it != skip }.map { m ->
            m to async {
                // beyond the router's limit for this mode it answers 400 anyway: don't ask
                val time = if (straight > routeLimitM(m, options) || m == TravelMode.BIKE && straight > FAR_RIDE_M) null
                else try {
                    // a trip planned ahead: as its car route is asked (no live traffic then)
                    val carPlanned = planned?.takeIf { m == TravelMode.CAR }
                    val ride = bikeTab?.takeIf { m == TravelMode.BIKE }
                    request(
                        waypoints, m, options, live = carPlanned == null, alternates = if (ride == null) 0 else 2,
                        purpose = Purpose.MODE_TIME, planned = carPlanned, bikeTab = ride,
                    ).trip?.let { trip ->
                        // Even a summary has each leg's line. The points were decoded in request.
                        val gaps = missedBy(waypoints, trip)
                        ModeTime(trip.summary.time, gaps.indices.filter { gaps[it] >= MISSED_STOP_M })
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
                currentCoroutineContext().ensureActive()
                onTime(m, time)
                time
            }
        }.associate { (m, time) -> m to time.await() }
    }

    /**
     * Routes without stops: the alternatives Valhalla didn't give (it gave one route in
     * `listed`, the answer of `routes`), found by asking again with one spot of the best route
     * excluded, and for bikes and walks also weighed another way, a few requests in parallel
     * (Alternatives.kt). With their "via" labels; ids go on
     * from the listed ones. Best effort: nothing when a request fails, and nothing for routes
     * the phone's own router computed (no traffic, and its battery). A car trip planned ahead
     * ([planned], as given to `routes`) asks at that time, without live traffic; none when its
     * planned closures are avoided (only those along the best route were looked up).
     *
     * `withinMs`: how long to look, for a caller that waits with the route already found (Android
     * Auto's preview): a stalled request must not hold it back until the HTTP timeout. When the
     * time is up before the routes are picked, there are none. After that they are returned, and
     * those whose road names are late keep the names from their maneuvers.
     */
    suspend fun moreAlternatives(
        listed: List<Route>,
        waypoints: List<LngLat>,
        options: RouteOptions,
        planned: PlannedTime? = null,
        withinMs: Long? = null,
    ): List<Route> = try {
        val found = mutableListOf<Route>()
        if (withinMs == null) findAlternatives(listed, waypoints, options, planned, found)
        else withTimeoutOrNull(withinMs) { findAlternatives(listed, waypoints, options, planned, found) }
        distinctVia(listed + found).drop(listed.size)
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        // an answer that can't be read (no usable shape …) is no alternative, and must not
        // take the routes already shown with it
        emptyList()
    }

    // only when the router gave one route (over 500 km it gives a choice itself)
    private fun mayHaveAlternatives(listed: List<Route>, waypoints: List<LngLat>, options: RouteOptions, planned: PlannedTime?): Boolean {
        val best = listed.singleOrNull() ?: return false
        return waypoints.size == 2 && !best.timeRestricted && !best.passesClosure && !best.trafficIncomplete && !best.onPhone &&
            (planned == null || !options.avoidPlanned)
    }

    /** Puts the routes into [found] as soon as they are picked, then each one's road names: a timeout keeps what is there. */
    private suspend fun findAlternatives(
        listed: List<Route>, waypoints: List<LngLat>, options: RouteOptions, planned: PlannedTime?, found: MutableList<Route>,
    ): Unit = coroutineScope {
        if (!mayHaveAlternatives(listed, waypoints, options, planned)) return@coroutineScope
        val best = listed.single()
        val mode = best.mode
        if (mode == TravelMode.BIKE && lineLength(waypoints) > FAR_RIDE_M) return@coroutineScope
        val wheelchair = mode == TravelMode.WALK && options.wheelchair
        // A probe that snaps back to the same steps won't avoid them either.
        if (wheelchair && (hasSteps(best) || best.wheelchairEnds.isNotEmpty())) return@coroutineScope
        val costing = costingFor(mode, options)
        // the spots, and bike and walking trips weighed another way too
        val asks = exclusionSpots(best, mode = mode).map { listOf(it) to emptyMap<String, Double>() } +
            reweighed(mode).map { emptyList<ExcludedSpot>() to it }
        val answers = asks.map { (exclude, weights) ->
            async {
                try {
                    request(
                        waypoints, mode, options, live = planned == null, alternates = 0, exclude = exclude, purpose = Purpose.ALTERNATIVE,
                        planned = planned, weights = weights, elevation = true, nearby = best.nearbyStops,
                        // an alternative to a walk takes no more busy roads than the best route does
                        maxBusyRoads = best.busyRoads,
                    )
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
            }
        }.awaitAll()
        val candidates = answers.mapNotNull { data ->
            // only possible outside the time restrictions in force, or the phone answered: no
            // alternative to offer next to the server's routes; wheelchair: none over steps
            val trip = data?.trip?.takeIf { !data.ignoredTime && !data.local && !(wheelchair && tripHasSteps(it)) }
                ?: return@mapNotNull null
            // one answer that can't be read leaves the others; a line, a length and a time to
            // compare (missing ones read as 0)
            val route = try {
                toRoute(trip, "candidate", mode, costing, arriveAtStop)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }?.takeIf { it.shape.size >= 2 && it.lengthM > 0 && it.timeS > 0 } ?: return@mapNotNull null
            if (data.trafficIncomplete(route)) return@mapNotNull null
            trip to route
        }
        // by identity: two spots can give the same route, which is offered once
        val picked = pickAlternatives(listed, candidates.map { it.second }, mode).map { r -> candidates.first { it.second === r } }
        picked.mapIndexedTo(found) { i, (trip, route) ->
            val schedule = planned?.let { trip.plannedLegs(it, emptyList()) }.orEmpty()
            route.copy(
                id = "r${listed.size + i}",
                nearbyStops = best.nearbyStops,
                departAt = schedule.firstOrNull()?.leave,
                plannedLegs = schedule,
            )
        }
        picked.mapIndexed { i, (trip, route) ->
            async {
                val along = roadsFor(trip, costing)?.takeIf { it.via.isNotEmpty() }
                if (along != null) found[i] = found[i].copy(via = along.via, roads = along.roads)
            }
        }.awaitAll()
    }

    /**
     * One route with live traffic and nothing else: for rerouting, and for navigation asking
     * now and then whether today's traffic makes another way faster.
     */
    suspend fun liveRoute(
        waypoints: List<LngLat>,
        mode: TravelMode,
        options: RouteOptions,
        id: String,
        /** The car's direction of travel at the first waypoint, if it is moving. */
        headingDeg: Double? = null,
        /** A drive planned for a time (an Outing's): no live traffic, the usual one then. */
        planned: PlannedTime? = null,
        /** With the heights along a bike or walking route (a designed Tour's DIN 33466 time). */
        elevation: Boolean = false,
        /** The driver left the route and waits for this answer. */
        reroute: Boolean = false,
        /** Seconds at each waypoint, for a drive's later legs. */
        waitsS: List<Int> = emptyList(),
        /** From where the user is on the way, as in [request]. */
        underway: Boolean = reroute,
    ): Route {
        var data = request(
            waypoints, mode, options, live = planned == null, alternates = 0, headingDeg = headingDeg, planned = planned, elevation = elevation,
            purpose = if (reroute) Purpose.REROUTE else Purpose.DIRECTIONS, waitsS = waitsS, underway = underway,
        )
        // a reroute in a wheelchair goes round steps as the first route did
        if (mode == TravelMode.WALK && options.wheelchair) data = withoutSteps(data, waypoints, mode, options, underway)
        val route = toRoute(data.trip ?: throw RoutingException("no route", noRoute = true), id, mode, costingFor(mode, options), arriveAtStop)
        return route.copy(
            timeRestricted = data.ignoredTime, passesClosure = data.passesClosure, trafficIncomplete = data.trafficIncomplete(route),
            nearbyStops = data.nearby, onPhone = data.local, bikeTrace = data.bikeGraph?.trace,
        )
    }

    /**
     * The best order of the stops in between (start and destination stay), from Valhalla's
     * optimized_route: the waypoints' indexes in the new order (web: valhalla.ts
     * `optimizeStopOrder`).
     */
    suspend fun optimizeStopOrder(waypoints: List<LngLat>, mode: TravelMode, options: RouteOptions): List<Int> {
        val costing = costingFor(mode, options)
        suspend fun ask(nearby: List<Int> = emptyList()): HttpResponse {
            val body = buildJsonObject {
                putJsonArray("locations") {
                    waypoints.forEachIndexed { i, p ->
                        add(buildJsonObject {
                            put("lon", p.lon)
                            put("lat", p.lat)
                            stopSearch(i in nearby)
                        })
                    }
                }
                put("costing", costing)
                put("costing_options", costingOptions(mode, options, live = true))
            }
            return try {
                http.postJson("/api/route/optimized_route", body.toString())
            } catch (e: ApiException) {
                throw RoutingException(e.message ?: "optimisation failed", cause = e)
            }
        }
        var res = ask()
        if (!res.ok && mode == TravelMode.CAR && costing != "truck") {
            val code = runCatching { lenientJson.decodeFromString<VResponse>(res.body).error_code }.getOrNull()
            if (code == 442) {
                val nearby = unreachableStops(
                    waypoints, mode, options, headingDeg = null, purpose = if (res.local) Purpose.MODE_TIME else Purpose.COMPARISON,
                    underway = false, checkOriginal = true,
                )
                if (nearby.isNotEmpty()) res = ask(nearby)
            }
        }
        val order = runCatching {
            val trip = (lenientJson.parseToJsonElement(res.body) as JsonObject)["trip"] as JsonObject
            (trip["locations"] as kotlinx.serialization.json.JsonArray).map {
                ((it as JsonObject)["original_index"] as JsonPrimitive).content.toInt()
            }
        }.getOrNull()
        if (!res.ok || order == null || order.size != waypoints.size || order.toSet() != waypoints.indices.toSet()) {
            throw RoutingException("optimisation failed: HTTP ${res.status}")
        }
        return order
    }

    private suspend fun trace(path: String, body: JsonObject, serverOnly: Boolean = false): VTrace? =
        traceResponse(path, body, serverOnly)?.let { runCatching { lenientJson.decodeFromString<VTrace>(it.body) }.getOrNull() }

    /** The answer of a trace_* request over a route's shape (null: not matched). */
    private suspend fun traceResponse(path: String, body: JsonObject, serverOnly: Boolean = false): HttpResponse? {
        val url = "/api/route/$path"
        return matchedTrace(body) { payload ->
            if (serverOnly) http.postJsonToServer(url, payload) else http.postJson(url, payload)
        }?.takeUnless { serverOnly && it.local }
    }

    private fun JsonObjectBuilder.filters(vararg attributes: String) {
        putJsonObject("filters") {
            put("attributes", buildJsonArray { attributes.forEach { add(it) } })
            put("action", "include")
        }
    }

    private suspend fun roadsFor(
        trip: VTrip, costing: String, source: VResponse? = null, previewScope: CoroutineScope? = null,
    ): RoadsAlong? {
        val leg = trip.legs.singleOrNull() ?: return null
        // trace_attributes is limited to 200 km: longer routes keep the maneuver labels
        if (trip.summary.length > 195) return null
        return routeDetail(source?.local == true) {
            val body = buildJsonObject {
                put("encoded_polyline", leg.shape)
                put("shape_match", "walk_or_snap")
                put("costing", costing)
                filters("edge.names", "edge.length")
            }
            val lookup = RoadLookup(body, trip.summary.length, previewScope)
            val phone = source?.phoneRoads
            // A walk's roads are known from `busyRoads`. If its own graph has no name for them, the
            // server may have one. Any other answer already is the usual lookup's: don't ask again.
            val known = leg.edges?.let { lookup.along(it, onPhone = leg.ownEdges) }
            if (known != null && (!leg.ownEdges || known.via.isNotEmpty())) known
            else if (phone != null) phone(lookup)
            else lookup.match { http.postJson("/api/route/trace_attributes", it) }
        }
    }

    /**
     * Web: motorway.ts. top_speed can only cap the router's speed. Replace just the
     * driving seconds on unrestricted motorways, leaving turns and live traffic intact.
     * For a server trip, matching on the phone could miss live speeds and queue work
     * ahead of a real offline route. Keep both matching attempts on the server.
     */
    private suspend fun adjustMotorwayTime(
        trip: VTrip, speed: Double, live: Boolean, serverOnly: Boolean, shared: Semaphore? = null, parallel: Int = 1,
    ): VTrip {
        if (!trip.summary.has_highway) return trip
        val byLeg = trip.legs.map { chunkShape(it.points) }
        val longest = byLeg.maxOfOrNull { it.size } ?: 0
        val slots = shared ?: Semaphore(maxOf(parallel, longest))
        suspend fun match(points: List<LngLat>) = try {
            trace("trace_attributes", buildJsonObject {
                put("encoded_polyline", encodePolyline(points, 6))
                put("shape_match", "walk_or_snap")
                put("costing", "auto")
                if (live) putJsonObject("date_time") { put("type", 0) }
                filters("edge.length", "edge.road_class", "edge.use", "edge.speed_limit", "edge.speeds_non_faded")
            }, serverOnly)?.edges
        } catch (_: ApiException) {
            null
        }
        // Keep the phone's single router and its server fallback in leg order. When
        // one leg already needs more requests, keep the old per-leg batches too.
        val start = if (serverOnly && longest <= parallel) CoroutineStart.DEFAULT else CoroutineStart.LAZY
        val matches = coroutineScope {
            byLeg.map { chunks ->
                chunks.map { points ->
                    async(start = start) { slots.withPermit { match(points) } }
                }
            }.map { it.awaitAll() }
        }
        var time = trip.summary.time
        var incomplete = false
        val legs = trip.legs.mapIndexed { legIndex, leg ->
            val chunks = byLeg[legIndex]
            val parts = matches[legIndex]
            // Skip just the missing stretch, advancing by its length so later chunks
            // still line up. A broken match can return only the first stretch.
            val edges = parts.flatMapIndexed { index, part ->
                val km = lineLength(chunks[index]) / 1000
                if (!part.isNullOrEmpty() && abs(part.sumOf { it.length ?: 0.0 } - km) <= maxOf(0.01, km * 0.01)) part
                else {
                    incomplete = true
                    listOf(VEdge(length = km))
                }
            }
            val turns = leg.maneuvers.toMutableList()
            var legDelta = 0.0
            var along = 0.0
            var i = 0
            var end = turns.firstOrNull()?.length ?: 0.0
            for (edge in edges) {
                val km = edge.length ?: continue
                along += km
                val normal = edge.speeds_non_faded?.no_flow ?: continue
                if (edge.road_class != "motorway" || edge.use != "road" || (edge.speed_limit as? JsonPrimitive)?.content != "unlimited" ||
                    normal <= 0 || (live && edge.speeds_non_faded.current_flow != null)
                ) continue
                while (i < turns.lastIndex && end < along - km / 2) end += turns[++i].length
                val turn = turns.getOrNull(i)
                val delta = (km * 3600 * (1 / speed - 1 / normal)).coerceAtLeast(-(turn?.time ?: time))
                if (turn != null) turns[i] = turn.copy(time = turn.time + delta)
                time += delta
                legDelta += delta
            }
            // When all stretches are limited or have live speeds, keep the decoded line.
            if (turns == leg.maneuvers && legDelta == 0.0) leg else leg.copy(
                maneuvers = turns,
                summary = leg.summary?.let { if (it.time > 0) it.copy(time = it.time + legDelta) else it },
            )
        }
        return trip.copy(legs = legs, summary = trip.summary.copy(time = time), speedIncomplete = incomplete)
    }

    private fun liveTrace(points: List<LngLat>, costing: String, vararg attributes: String) = buildJsonObject {
        put("encoded_polyline", encodePolyline(points, 6))
        put("shape_match", "walk_or_snap")
        put("costing", costing)
        putJsonObject("costing_options") {
            putJsonObject(costing) { putJsonArray("speed_types") { LIVE_SPEEDS.forEach { add(it) } } }
        }
        putJsonObject("date_time") { put("type", 0) }
        filters(*attributes)
    }

    /** The busy stretches of a car route now (empty when nothing is known or it all flows). */
    suspend fun congestion(route: Route): List<CongestionSpan> = coroutineScope {
        chunkShape(route.shape).map { points ->
            async {
                val data = try {
                    trace(
                        "trace_attributes",
                        liveTrace(points, route.costing, "shape", "edge.speeds_non_faded", "edge.begin_shape_index", "edge.end_shape_index"),
                    )
                } catch (_: ApiException) {
                    null
                }
                // the indexes refer to the matched shape (map matching may add or drop points)
                val shape = data?.shape?.let { decodePolyline(it, 6) } ?: points
                data?.edges?.let { congestionSpans(it, shape) } ?: emptyList()
            }
        }.awaitAll().flatten()
    }

    /**
     * Directions through the numbers themselves (web: fetchJunctionRoute). "via" allows a U-turn
     * and keeps its instruction. Matching a line again can cut off the whole trip up a spur.
     * Valhalla takes ten locations at a time, sharing the last with the next request.
     */
    suspend fun junctionRoute(points: List<LngLat>, mode: TravelMode, options: RouteOptions): Route {
        suspend fun plan(avoid: List<LngLat>): Route = coroutineScope {
            val parts = buildList {
                var i = 0
                while (i < points.lastIndex) {
                    var end = minOf(i + 9, points.lastIndex)
                    // Move a break up to three numbers earlier, at most seven requests for 40 numbers.
                    if (end < points.lastIndex) {
                        while (end > i + 6 && avoid.any { distanceM(it, points[end]) <= JUNCTION_TOLERANCE_M }) end--
                    }
                    val section = points.subList(i, end + 1)
                    add(async {
                        request(section, mode, options, live = false, alternates = 0, timed = false, purpose = Purpose.JUNCTIONS, elevation = true)
                    })
                    i = end
                }
            }.awaitAll()
            val trips = parts.map { it.trip ?: throw RoutingException("No junction route", noRoute = true) }
            val lines = trips.map { it.legs.single().points }
            val joins = lines.zipWithNext()
            val gap = joins.any { (a, b) -> distanceM(a.last(), b.first()) > 1 }
            if (avoid.isEmpty() && (gap || joins.any { (a, b) -> turnsBack(a, b) })) {
                // Retry once, keeping the old breaks and the other reversals inside a request.
                val breaks = lines.flatMapIndexed { part, line ->
                    line.filterIndexed { i, _ ->
                        if (i == line.lastIndex) part < lines.lastIndex
                        else i > 0 && distanceM(line[i - 1], line[i + 1]) <= 1
                    }
                }
                try {
                    return@coroutineScope plan(breaks)
                } catch (e: RoutingException) {
                    // A connected ride still has the next section's departure instruction.
                    if (gap) throw e
                }
            }
            if (gap) throw RoutingException("Disconnected junction route", noRoute = true)
            if (lines.sumOf { lineLength(it) } > MAX_TRACK_M)
                throw RoutingException("Junction route exceeds limit: ${MAX_TRACK_M.toInt()} meters", tooFar = true)
            val route = toRoute(joinTrips(trips), "track", mode, costingFor(mode, options), arriveAtStop)
            // A single trace of the joined line needs the same graph for every section.
            val graph = parts.first().bikeGraph?.takeIf { own -> parts.all { it.bikeGraph?.path == own.path } }
            return@coroutineScope route.copy(onPhone = parts.any { it.local }, bikeTrace = graph?.trace)
        }
        return plan(emptyList())
    }

    /**
     * The roads along an imported track (map matching; web: valhalla.ts `fetchTrackRoute`). Long
     * tracks are thinned for the request.
     */
    suspend fun trackRoute(track: List<LngLat>, mode: TravelMode, options: RouteOptions): Route {
        // (in between it may lead through one)
        refuseClosed(listOfNotNull(track.firstOrNull(), track.lastOrNull()))
        val shape = trackShape(track)
        val costing = costingFor(mode, options)
        val res = try {
            http.postJson(
                "/api/route/trace_route",
                buildJsonObject {
                    putJsonArray("shape") {
                        shape.forEach { p ->
                            add(
                                buildJsonObject {
                                    put("lon", p.lon)
                                    put("lat", p.lat)
                                },
                            )
                        }
                    }
                    put("costing", costing)
                    put("costing_options", costingOptions(mode, options, false))
                    put("shape_match", "map_snap")
                    put("admin_crossings", true)
                    putJsonObject("directions_options") {
                        put("units", "kilometers")
                        put("language", locale())
                    }
                    // on foot and by bike with heights: a Stage's time is DIN 33466 (Outing.kt tourDuration)
                    if (mode != TravelMode.CAR) put("elevation_interval", ELEVATION_INTERVAL_M.toInt())
                }.toString(),
            ).also { it.checkShare() }
        } catch (e: ApiException) {
            throw RoutingException(e.message ?: "track", cause = e)
        }
        val data = runCatching { lenientJson.decodeFromString<VResponse>(res.body) }.getOrNull()
        val trip = data?.trip
        if (!res.ok || trip == null) throw RoutingException(data?.error ?: "track: HTTP ${res.status}", noRoute = res.status == 400)
        val whole = connectTrace(shape, trip, data.alternates.orEmpty(), mode, options)
        val speed = options.routeSpeed(mode)?.takeIf { mode == TravelMode.CAR }
        val timed = if (speed == null) whole else adjustMotorwayTime(whole, speed, live = false, serverOnly = !res.local)
        val route = toRoute(timed, "track", mode, costing, arriveAtStop)
        // Even a single, successful match can silently leave out one end of the track.
        if (shape.isEmpty() || distanceM(shape.first(), route.shape.first()) >= MISSED_STOP_M ||
            distanceM(shape.last(), route.shape.last()) >= MISSED_STOP_M
        ) throw RoutingException("Incomplete track", noRoute = true)
        return route
    }

    /** A split trace puts the rest of the track in alternates, in travel order. Route short
     * gaps between the matched ends, refusing a partial trip if they cannot be connected. */
    private suspend fun connectTrace(
        shape: List<LngLat>, first: VTrip, rest: List<VAlternate>, mode: TravelMode, options: RouteOptions,
    ): VTrip {
        fun failed(): Nothing = throw RoutingException("Disconnected track", noRoute = true)
        if (rest.size > 4) failed()
        // Longer steps in the file may be straight roads. Account for each in order:
        // Valhalla can also silently drop an isolated point, even the destination.
        val straight = ArrayDeque<List<LngLat>>()
        for (i in 1 until shape.size) {
            val from = shape[i - 1]
            val to = shape[i]
            if (distanceM(from, to) > 2000) straight.add(listOf(from, to))
        }
        if (straight.size > rest.size) failed()
        if (rest.isEmpty()) return first
        val trips = mutableListOf(first)
        for (alternate in rest) {
            val trip = alternate.trip ?: failed()
            val from = trips.last().legs.lastOrNull()?.points?.lastOrNull() ?: failed()
            val to = trip.legs.firstOrNull()?.points?.firstOrNull() ?: failed()
            val ends = listOf(from, to)
            val gap = distanceM(from, to)
            // Allow rounding and repeated endpoints, in order. No bend or backtracking.
            fun sameStep(line: List<LngLat>): Boolean {
                val end = line.indexOfFirst { distanceM(from, it) > 1 }
                return end > 0 && line.drop(end).all { distanceM(to, it) <= 1 }
            }
            if (gap > 5000 || (gap > 2000 && !sameStep(straight.removeFirstOrNull().orEmpty()))) failed()
            val link = request(
                ends, mode, if (mode == TravelMode.CAR) options.copy(speeds = emptyMap()) else options,
                live = false, alternates = 0, timed = false, retries = false, elevation = mode != TravelMode.CAR,
            ).trip ?: failed()
            val leg = link.legs.singleOrNull() ?: failed()
            if (leg.points.isEmpty() || link.summary.length > 5 || missedBy(ends, link).any { it > 20 }) failed()
            if (gap > 2000 && !sameStep(leg.points)) failed()
            trips += link
            trips += trip
        }
        if (straight.isNotEmpty()) failed()
        return joinTrips(trips)
    }

    private fun joinTrips(trips: List<VTrip>): VTrip {
        return VTrip(
            trips.flatMap { it.legs },
            VSummary(
                length = trips.sumOf { it.summary.length },
                time = trips.sumOf { it.summary.time },
                has_toll = trips.any { it.summary.has_toll },
                has_highway = trips.any { it.summary.has_highway },
                has_ferry = trips.any { it.summary.has_ferry },
            ),
        )
    }

    /** The area reachable from `at` within `minutes` (web: isochrone.ts `fetchIsochrone`). */
    suspend fun isochrone(at: LngLat, minutes: Int, mode: TravelMode, options: RouteOptions): List<Rings> {
        val res = try {
            http.postJson("/api/route/isochrone", isochroneBody(at, minutes, mode, options).toString()).also { it.checkShare() }
        } catch (e: ApiException) {
            throw RoutingException(e.message ?: "isochrone", cause = e)
        }
        val error = runCatching { lenientJson.decodeFromString<VResponse>(res.body).error }.getOrNull()
        return parseIsochrone(res.body)?.takeIf { res.ok } ?: throw RoutingException(error ?: "isochrone failed: HTTP ${res.status}")
    }

    /**
     * Seconds for a trip through these points, the first and the last one of a route, on roads open
     * now: a time through a closure would need the note that says so. Null when there is no such way, or no answer (web: `tripTime`).
     */
    suspend fun tripTime(waypoints: List<LngLat>, mode: TravelMode, options: RouteOptions, live: Boolean): Double? = try {
        request(waypoints, mode, options, live, alternates = 0, purpose = Purpose.MODE_TIME, retries = false, alongRoute = true).trip?.summary?.time
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    /**
     * How long each source takes to each target (`sources_to_targets`), in seconds; null where
     * the router found no way. It misses some a route finds, to and from the service areas of
     * motorways above all. Throws ApiException when the router doesn't answer.
     */
    suspend fun travelTimes(
        sources: List<LngLat>, targets: List<LngLat>, mode: TravelMode, options: RouteOptions, live: Boolean = true,
        meeting: Boolean = false,
    ): List<List<Double?>> {
        fun at(p: LngLat) = buildJsonObject {
            put("lon", p.lon)
            put("lat", p.lat)
            if (meeting) stopSearch(nearby = false)
        }
        val res = http.postJson(
            "/api/route/sources_to_targets",
            buildJsonObject {
                putJsonArray("sources") { sources.forEach { add(at(it)) } }
                putJsonArray("targets") { targets.forEach { add(at(it)) } }
                put("costing", costingFor(mode, options))
                put("costing_options", costingOptions(mode, options, live))
            }.toString(),
        )
        if (!res.ok) throw ApiException("travel times: HTTP ${res.status}")
        val data = runCatching { lenientJson.decodeFromString<VMatrix>(res.body) }.getOrNull() ?: throw ApiException("travel times: no matrix")
        val rows = data.sources_to_targets
        if (!meeting) return rows.map { row -> row.map { it.time } }
        if (rows.size != sources.size || rows.any { it.size != targets.size }) throw ApiException("incomplete meeting matrix")
        // The driving matrix gives the actual road per pair. On foot and by bike it can give only
        // the road per pin. Don't count a trip to a distant road as reaching the meeting place.
        fun reached(pin: LngLat, lon: Double?, lat: Double?) =
            lon != null && lat != null && distanceM(pin, LngLat(lon, lat)) < MISSED_STOP_M
        return rows.mapIndexed { i, row ->
            val start = data.sources.getOrNull(i)
            row.mapIndexed { j, cell ->
                val end = data.targets.getOrNull(j)
                cell.time?.takeIf {
                    it.isFinite() && it >= 0 &&
                        reached(sources[i], cell.begin_lon ?: start?.lon, cell.begin_lat ?: start?.lat) &&
                        reached(targets[j], cell.end_lon ?: end?.lon, cell.end_lat ?: end?.lat)
                }
            }
        }
    }

    /**
     * Surface and road types along a route and its traffic lights (web: routeDetails.ts
     * `fetchRoadBreakdown`); null when a piece can't be matched.
     */
    suspend fun roadBreakdown(route: Route, hikeDifficulty: Int? = null): RoadBreakdown? = coroutineScope {
        // A ride spanning different downloads has no single graph. Never send it to the server.
        if (route.mode == TravelMode.BIKE && route.onPhone && route.bikeTrace == null) return@coroutineScope null
        val post: suspend (String) -> HttpResponse? = route.bikeTrace ?: { body -> http.postJson("/api/route/trace_attributes", body) }
        // leg by leg: a hike up and back down matched as one line went astray at the turnaround
        val stops = stopShapeIndices(route.maneuvers)
        val chunks = chunkShape(route.shape, breaks = stops)
        val offsets = chunks.runningFold(0.0) { at, points -> at + lineLength(points) }
        val pieces = chunks.map { points ->
            async {
                try {
                    matchedTrace(
                        buildJsonObject {
                            put("encoded_polyline", encodePolyline(points, 6))
                            put("shape_match", "walk_or_snap")
                            put("costing", route.costing)
                            // a hike's SAC limit: matched with it, so the edges are the ones the route took
                            if (hikeDifficulty != null) {
                                putJsonObject("costing_options") { putJsonObject("pedestrian") { put("max_hiking_difficulty", hikeDifficulty) } }
                            }
                            filters(
                                "edge.surface", "edge.sac_scale", "edge.road_class", "edge.use", "edge.cycle_lane", "edge.length",
                                "edge.traffic_signal", "node.traffic_signal",
                                *(if (isMotorised(route.costing)) arrayOf("edge.mean_elevation", "edge.tunnel") else emptyArray()),
                            )
                        },
                        post,
                    )?.let { runCatching { lenientJson.decodeFromString<KindsTrace>(it.body) }.getOrNull()?.edges }
                } catch (_: ApiException) {
                    null
                }
            }
        }.awaitAll()
        if (pieces.any { it == null }) return@coroutineScope null
        roadBreakdownOf(pieces.mapIndexed { i, edges -> offsets[i] to edges!! }, route.costing)
    }

    /**
     * Speed limits in metres along the route. Navigation can use each prefix right away:
     * even if matched pieces overlap, speedLimitAt always takes the first matching span.
     */
    suspend fun speedLimits(route: Route, onLimits: ((List<SpeedLimitSpan>, List<TunnelEdge>) -> Unit)? = null): List<SpeedLimitSpan> {
        val out = ArrayList<SpeedLimitSpan>()
        val tunnels = ArrayList<TunnelEdge>()
        val mixed = route.mph.isNotEmpty() && route.mph.sumOf { it.last + 1 - it.first } < route.shape.lastIndex
        var offset = 0.0
        val chunks = chunkShape(route.shape)
        for ((i, points) in chunks.withIndex()) {
            val data = try {
                trace(
                    "trace_attributes",
                    buildJsonObject {
                        put("encoded_polyline", encodePolyline(points, 6))
                        put("shape_match", "walk_or_snap")
                        put("costing", route.costing)
                        filters(
                            "edge.speed_limit", "edge.length", "edge.tunnel", "edge.begin_shape_index", "edge.end_shape_index", "shape",
                            *(if (mixed) arrayOf("node.admin_index", "admin.country_code") else emptyArray()),
                        )
                    },
                )
            } catch (_: ApiException) {
                null
            }
            currentCoroutineContext().ensureActive()
            val spans = speedLimitSpans(data?.edges.orEmpty(), offset, data?.admins.orEmpty())
            out += spans
            val added = data?.tunnels(points, offset).orEmpty()
            tunnels += added
            // A snapshot: later answers mustn't change a list already in use.
            if (i == chunks.lastIndex) onLimits?.invoke(out, tunnels)
            else if (spans.isNotEmpty() || added.isNotEmpty()) onLimits?.invoke(out.toList(), tunnels.toList())
            // the next piece starts where it starts on the route, not where the matched edges
            // of this one add up to
            offset += lineLength(points)
        }
        return out
    }

    /**
     * The lanes before the route's maneuvers (motorised modes): trace_route in OSRM format over
     * the exact shape, per 150 km (web: routeDetails.ts `lanesOf`). A piece that fails has none.
     */
    suspend fun lanes(route: Route): Map<Int, List<Lane>> = coroutineScope {
        val traces = chunkShape(route.shape).map { points ->
            async {
                try {
                    val res = http.postJson(
                        "/api/route/trace_route",
                        buildJsonObject {
                            put("encoded_polyline", encodePolyline(points, 6))
                            put("shape_match", "walk_or_snap")
                            put("costing", route.costing)
                            put("format", "osrm")
                            putJsonObject("directions_options") { put("language", locale()) }
                        }.toString(),
                    )
                    if (!res.ok) null else (res as? ValidatedLaneResponse ?: validatedLanes(res))?.trace
                } catch (_: ApiException) {
                    null
                }
            }
        }.awaitAll()
        lanesAtManeuvers(traces, route)
    }

    /**
     * A slower choice may just be a longer drive. Only the fastest choice also counts
     * minutes lost because the usual way is jammed (web: RouteController).
     */
    suspend fun alternativeWithoutTrafficS(routes: List<Route>, index: Int, options: RouteOptions): Double? {
        val best = routes.first().baselineTimeS ?: return null
        val route = routes[index]
        if (index == 0 || route.onPhone || route.speedIncomplete || route.trafficIncomplete) return null
        // Trips with stops have no alternatives.
        val own = routeDetail { liveTimeS(route.shape, route.mode, options, live = false) }
            ?.takeIf { it.isFinite() && it > 0 } ?: return null
        return if (index == routes.fastestRouteIndex()) minOf(best, own) else own
    }

    /**
     * How long a car takes now for the given shape (the rest of the route being driven), with
     * the traffic of now: trace_route with live speeds, per 150 km. Null if a piece can't be
     * timed, or was timed by the phone's own router (which knows no traffic): that is no time
     * to compare a route with live traffic against.
     *
     * Valhalla weighs live speeds less the later a road is reached (fully now, not at all after
     * an hour), as it does for the route this time is compared with. So each piece departs when
     * the car gets there, not now: a jam 200 km ahead must not count in full here when the
     * other route gives it no weight. The pieces are timed one after the other for that.
     * (Web: routeTraffic.ts, fetchLiveTimeS.)
     */
    suspend fun liveTimeS(
        shape: List<LngLat>,
        mode: TravelMode,
        options: RouteOptions,
        stops: List<Int> = emptyList(),
        nowMs: Long = System.currentTimeMillis(),
        /** Seconds spent at each of `stops`: the pieces after it depart that much later. */
        waitsS: List<Int> = emptyList(),
        /** False for a preview's comparison on the same roads without live traffic. */
        live: Boolean = true,
    ): Double? {
        // A turnaround matched across a stop can leave only the first leg in trip.summary.
        val ends = (listOf(0) + stops.filter { it in 1 until shape.lastIndex } + shape.lastIndex.coerceAtLeast(0)).distinct().sorted()
        val pieces = ends.zipWithNext { start, end ->
            val waited = stops.indices.sumOf { if (stops[it] <= start) waitsS.getOrElse(it) { 0 } else 0 }
            chunkShape(shape.subList(start, end + 1)).map { it to waited }
        }.flatten()
        if (pieces.isEmpty()) return null
        var total = 0.0
        for ((points, waited) in pieces) {
            val body = buildJsonObject {
                put("encoded_polyline", encodePolyline(points, 6))
                put("shape_match", "walk_or_snap")
                put("costing", costingFor(mode, options))
                put("costing_options", costingOptions(mode, options, live))
                put("date_time", departure(nowMs, total + waited, points.first()))
                put("directions_type", "none")
            }
            val res = try {
                http.postJsonToServer("/api/route/trace_route", body.toString())
            } catch (_: ApiException) {
                return null
            }
            val time = (if (!res.ok || res.local) null else tripTime(res.body)) ?: return null
            val speed = options.routeSpeed(mode)?.takeIf { mode == TravelMode.CAR }
            total += if (speed == null) time else {
                val trip = lenientJson.decodeFromString<VResponse>(res.body).trip ?: return null
                adjustMotorwayTime(trip, speed, live, serverOnly = true).takeUnless { it.speedIncomplete }?.summary?.time ?: return null
            }
        }
        return total
    }
}
