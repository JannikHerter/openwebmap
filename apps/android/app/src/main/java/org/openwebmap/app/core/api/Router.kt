package org.openwebmap.app.core.api

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.chunkShape
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.encodePolyline
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.model.CongestionLevel
import org.openwebmap.app.core.model.CongestionSpan
import org.openwebmap.app.core.model.Maneuver
import org.openwebmap.app.core.model.ManeuverSign
import org.openwebmap.app.core.model.ElevationProfile
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.SpeedLimitSpan
import org.openwebmap.app.core.model.TravelMode
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.abs
import kotlin.math.roundToInt

/*
 * Routing (/api/route: Valhalla). A port of the web app's directions/valhalla.ts,
 * routeTraffic.ts and the speed limits of routeDetails.ts: the same requests, so the same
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
    val length: Double = 0.0,
    val time: Double = 0.0,
    val begin_shape_index: Int = 0,
    val end_shape_index: Int = 0,
    val roundabout_exit_count: Int? = null,
    val sign: VSign? = null,
    val highway: Boolean = false,
)

@Serializable
internal data class VLeg(
    val shape: String = "",
    val maneuvers: List<VManeuver> = emptyList(),
    val summary: VSummary? = null,
    val elevation: List<Double>? = null,
    val elevation_interval: Double? = null,
)

@Serializable
internal data class VSummary(
    val length: Double = 0.0,
    val time: Double = 0.0,
    val has_toll: Boolean = false,
    val has_highway: Boolean = false,
    val has_ferry: Boolean = false,
)

@Serializable
internal data class VTrip(val legs: List<VLeg> = emptyList(), val summary: VSummary = VSummary())

@Serializable
internal data class VAlternate(val trip: VTrip? = null)

@Serializable
internal data class VResponse(
    /** Set by us: the car route only exists outside the time restrictions in force now. */
    @kotlinx.serialization.Transient val ignoredTime: Boolean = false,
    /** Set by us: the phone's own router answered (`HttpResponse.local`). */
    @kotlinx.serialization.Transient val local: Boolean = false,
    val trip: VTrip? = null,
    val alternates: List<VAlternate>? = null,
    val error: String? = null,
    val error_code: Int? = null,
)

/** Why no route came back. */
class RoutingException(
    message: String,
    /** The router found no way (no path, nothing routable near a point). */
    val noRoute: Boolean = false,
    /** Longer than the router allows for this mode (e.g. walking more than 100 km). */
    val tooFar: Boolean = false,
    cause: Throwable? = null,
) : Exception(message, cause)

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

/**
 * Whether an answer of the router is a route the app can read and draw: the same reading as
 * for the routes it shows (a box in between can send JSON with a line and nothing else).
 */
internal fun readsAsRoute(body: String): Boolean = runCatching {
    val trip = lenientJson.decodeFromString<VResponse>(body).trip ?: return false
    val route = toRoute(trip, "check", TravelMode.CAR) { "" }
    // with its length and its turns: a line alone is nothing to navigate (a length of 0 is
    // one: a route to where one stands)
    // (numbers the router gives: a summary or turns filled in by defaults are none)
    fun number(e: kotlinx.serialization.json.JsonElement?) = (e as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { !it.isString }?.content?.toDoubleOrNull() != null
    val raw = (lenientJson.parseToJsonElement(body) as? kotlinx.serialization.json.JsonObject)
        ?.get("trip") as? kotlinx.serialization.json.JsonObject ?: return false
    val summary = raw["summary"] as? kotlinx.serialization.json.JsonObject ?: return false
    val turns = (raw["legs"] as? kotlinx.serialization.json.JsonArray).orEmpty().flatMap { leg ->
        ((leg as? kotlinx.serialization.json.JsonObject)?.get("maneuvers") as? kotlinx.serialization.json.JsonArray).orEmpty()
    }
    number(summary["length"]) && number(summary["time"]) && route.maneuvers.isNotEmpty() && turns.isNotEmpty() &&
        turns.all { m -> (m as? kotlinx.serialization.json.JsonObject)?.let { number(it["type"]) && number(it["begin_shape_index"]) } == true }
}.getOrDefault(false)

internal fun toRoute(trip: VTrip, id: String, mode: TravelMode, arriveAtStop: (Int) -> String): Route {
    val shape = ArrayList<LngLat>()
    val maneuvers = ArrayList<Maneuver>()
    trip.legs.forEachIndexed { legIndex, leg ->
        val lastLeg = legIndex == trip.legs.size - 1
        val offset = if (shape.isNotEmpty()) shape.size - 1 else 0
        val legShape = decodePolyline(leg.shape, 6)
        shape.addAll(if (shape.isNotEmpty()) legShape.drop(1) else legShape)
        for (m in leg.maneuvers) {
            val arrival = m.type == 4 || m.type == 5 || m.type == 6
            // the end of a leg before the last is a stop, not "you have arrived at your
            // destination" (navigation announces stops itself)
            val stop = !lastLeg && arrival
            maneuvers += Maneuver(
                type = m.type,
                instruction = if (stop) arriveAtStop(legIndex + 1) else m.instruction,
                stop = if (stop) legIndex + 1 else null,
                verbalPre = m.verbal_pre_transition_instruction.takeUnless { stop },
                verbalAlert = m.verbal_transition_alert_instruction.takeUnless { stop },
                streetNames = m.street_names.orEmpty(),
                lengthM = m.length * 1000,
                timeS = m.time,
                beginShapeIndex = m.begin_shape_index + offset,
                endShapeIndex = m.end_shape_index + offset,
                roundaboutExit = m.roundabout_exit_count?.takeIf { it > 0 },
                sign = toSign(m.sign),
                highway = m.highway,
            )
        }
    }
    // an answer without a line (no legs, an empty shape) is no route: nothing to draw or drive
    if (shape.size < 2) throw RoutingException("route without a shape", noRoute = true)
    // "via" = names of the longest stretches
    val byName = LinkedHashMap<String, Double>()
    for (m in maneuvers) m.streetNames.firstOrNull()?.let { byName[it] = (byName[it] ?: 0.0) + m.lengthM }
    val via = byName.entries.sortedByDescending { it.value }.take(2).map { it.key }
    return Route(
        id = id,
        mode = mode,
        shape = shape,
        maneuvers = maneuvers,
        lengthM = trip.summary.length * 1000,
        timeS = trip.summary.time,
        hasToll = trip.summary.has_toll,
        hasHighway = trip.summary.has_highway,
        hasFerry = trip.summary.has_ferry,
        via = via,
        elevation = toElevation(trip),
    )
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
    val distances = ArrayList<Double>()
    val heights = ArrayList<Double>()
    var offset = 0.0
    for (leg in trip.legs) {
        val interval = leg.elevation_interval ?: ELEVATION_INTERVAL_M
        val samples = leg.elevation
        // -500 (or less) = no elevation data for that point
        if (samples.isNullOrEmpty() || samples.any { !(it > -400) }) return null
        samples.forEachIndexed { i, h ->
            distances += offset + i * interval
            heights += h
        }
        offset += (leg.summary?.length ?: 0.0) * 1000
    }
    if (heights.size < 2) return null
    // spikes (a bridge over a valley reads as the valley floor) and noise on flat land would
    // add up to "125 m climbing" between Amsterdam and Utrecht
    val (ascent, descent) = climb(smoothHeights(heights), 5.0)
    return ElevationProfile(distances, heights, ascent, descent)
}

private val LIVE_SPEEDS = listOf("freeflow", "constrained", "predicted", "current")

/** Valhalla `costing_options` for a request. */
internal fun costingOptions(mode: TravelMode, options: RouteOptions, live: Boolean): JsonObject {
    val ferry = if (options.avoidFerries) 0.0 else 0.5
    return buildJsonObject {
        putJsonObject(mode.costing) {
            put("use_ferry", ferry)
            when (mode) {
                TravelMode.CAR -> {
                    put("use_tolls", if (options.avoidTolls) 0.0 else 0.5)
                    // Valhalla's neutral default; 1 made it leave and rejoin motorways at exits
                    put("use_highways", if (options.avoidHighways) 0.0 else 0.5)
                    // "current" = live traffic written by the traffic service into Valhalla
                    putJsonArray("speed_types") { (if (live) LIVE_SPEEDS else LIVE_SPEEDS.dropLast(1)).forEach { add(it) } }
                }
                TravelMode.BIKE -> put("bicycle_type", "Hybrid")
                TravelMode.WALK -> Unit
            }
        }
    }
}

private val REF = Regex("^(A|B|E|N|L|K|S|St|R|M) ?\\d+[a-z]?$")

/** Picks the most important roads for a "via …" label from per-road lengths. */
internal fun pickVia(lengthByName: Map<String, Double>, total: Double): List<String> {
    val entries = lengthByName.entries.sortedByDescending { it.value }
    // European route numbers (E 35) duplicate the national ref (A 3): use them only if alone
    val national = entries.filterNot { Regex("^E ?\\d").containsMatchIn(it.key) }
    val pool = national.ifEmpty { entries }
    return pool
        .filterIndexed { i, e -> i == 0 || e.value >= total * 0.1 }
        .take(2)
        .map { if (REF.matches(it.key)) it.key.replace(" ", "") else it.key }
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
internal data class VEdge(
    val names: List<String>? = null,
    val length: Double? = null,
    val begin_shape_index: Int? = null,
    val end_shape_index: Int? = null,
    val speeds_non_faded: VSpeeds? = null,
    /** km/h, or "unlimited" */
    val speed_limit: JsonElement? = null,
)

@Serializable
internal data class VTrace(val shape: String? = null, val edges: List<VEdge>? = null)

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

/** Converts trace_attributes edges into speed-limit spans (metres along the route). */
internal fun speedLimitSpans(edges: List<VEdge>, offsetM: Double): List<SpeedLimitSpan> {
    val spans = ArrayList<SpeedLimitSpan>()
    var along = offsetM
    for (e in edges) {
        val len = (e.length ?: 0.0) * 1000
        val raw = e.speed_limit as? JsonPrimitive
        val unlimited = raw?.isString == true && raw.content == "unlimited"
        val kph = raw?.takeUnless { it.isString }?.doubleOrNull?.takeIf { it > 0 && it < 200 }?.roundToInt()
        if (unlimited || kph != null) {
            val last = spans.lastOrNull()
            // merge consecutive edges with the same limit
            if (last != null && last.kph == kph && abs(last.toM - along) < 1) {
                spans[spans.size - 1] = last.copy(toM = along + len)
            } else {
                spans += SpeedLimitSpan(along, along + len, kph)
            }
        }
        along += len
    }
    return spans
}

/** Speed limit at a position; `known` false where the map has no limit for the road. */
data class SpeedLimit(val known: Boolean, val kph: Int?)

fun speedLimitAt(spans: List<SpeedLimitSpan>, alongM: Double): SpeedLimit {
    val span = spans.firstOrNull { alongM >= it.fromM && alongM < it.toM }
    return SpeedLimit(span != null, span?.kph)
}

/**
 * Valhalla's `date_time` for a piece of a route reached `afterS` from now: whole minutes of
 * German local time (Valhalla reads it as local time; all our countries share one zone).
 * Within the first half minute "now" is exact. (Web: routeTraffic.ts, departure.)
 */
internal fun departure(nowMs: Long, afterS: Double): JsonObject = buildJsonObject {
    if (afterS < 30) {
        put("type", 0)
    } else {
        val atMs = Math.round((nowMs + afterS * 1000) / 60_000.0) * 60_000
        put("type", 1)
        put("value", VALHALLA_TIME.format(Instant.ofEpochMilli(atMs).atZone(GERMANY)))
    }
}

private val GERMANY = ZoneId.of("Europe/Berlin")
private val VALHALLA_TIME = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm")

/** `trip.summary.time` of an answer, if it has one (an answer without a time is not "0 s"). */
private fun tripTime(body: String): Double? = runCatching {
    val trip = (lenientJson.parseToJsonElement(body) as? JsonObject)?.get("trip") as? JsonObject
    ((trip?.get("summary") as? JsonObject)?.get("time") as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull
}.getOrNull()

/** Valhalla's "exact route match failed" (edge walk) error. */
private const val EDGE_WALK_FAILED = 443

/** Valhalla's `max_distance` per costing (scripts/data/valhalla-limits.sh), straight line. */
private val MODE_LIMIT_M = mapOf(TravelMode.BIKE to 300_000.0, TravelMode.WALK to 100_000.0)

class Router(
    private val http: Http,
    /** BCP-47 tag for Valhalla's instructions ("de-DE"). */
    private val locale: () -> String,
    /** "Arrive at stop 2" in the UI language. */
    private val arriveAtStop: (Int) -> String,
) {
    private suspend fun request(
        waypoints: List<LngLat>,
        mode: TravelMode,
        options: RouteOptions,
        live: Boolean,
        alternates: Int,
        timed: Boolean = true,
        headingDeg: Double? = null,
        exclude: List<ExcludedSpot> = emptyList(),
        /** An extra question (our alternatives): the server only, no second try without the time. */
        probe: Boolean = false,
    ): VResponse {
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
                            put("type", "break")
                        },
                    )
                }
            }
            put("costing", mode.costing)
            put("costing_options", costingOptions(mode, options, live))
            putJsonObject("directions_options") {
                put("units", "kilometers")
                put("language", locale())
            }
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
            if (mode != TravelMode.CAR && alternates > 0) put("elevation_interval", ELEVATION_INTERVAL_M.toInt())
            // type 0 = leave now (live and time-dependent speeds)
            if (mode == TravelMode.CAR && timed) putJsonObject("date_time") { put("type", 0) }
        }
        val res = try {
            if (probe) http.postJsonToServer("/api/route/route", body.toString()) else http.postJson("/api/route/route", body.toString())
        } catch (e: ApiException) {
            throw RoutingException(e.message ?: "routing failed", cause = e)
        }
        val data = runCatching { lenientJson.decodeFromString<VResponse>(res.body) }.getOrNull()
            ?: throw RoutingException("routing failed: HTTP ${res.status}")
        // a start or destination in a pedestrian zone only open to cars at certain hours: no
        // path now. The route outside those hours beats "no route found".
        if (data.error_code == 442 && mode == TravelMode.CAR && timed && !probe) {
            val untimed = try {
                request(waypoints, mode, options, live, alternates, timed = false, headingDeg = headingDeg, exclude = exclude)
            } catch (_: RoutingException) {
                null
            }
            if (untimed?.trip != null) return untimed.copy(ignoredTime = true)
        }
        if (!res.ok || data.trip == null) {
            // 442 = no path, 171 = no suitable edges near location, 154 = too long for the mode
            throw RoutingException(
                data.error ?: "routing failed: HTTP ${res.status}",
                noRoute = data.error_code == 442 || data.error_code == 171 || data.error_code == 443,
                tooFar = data.error_code == 154,
            )
        }
        return if (res.local) data.copy(local = true) else data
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
    ): List<Route> = coroutineScope {
        val straight = waypoints.zipWithNext { a, b -> distanceM(a, b) }.sum()
        // beyond the router's limit for this mode it answers 400 anyway: don't ask
        if (straight > (MODE_LIMIT_M[mode] ?: Double.POSITIVE_INFINITY)) {
            throw RoutingException("too far for ${mode.costing}", tooFar = true)
        }
        // the comparison without live traffic is extra: it must not fail the route itself
        val baseline = async {
            if (mode != TravelMode.CAR) null
            else try {
                request(waypoints, mode, options, live = false, alternates = 0)
            } catch (_: RoutingException) {
                null
            }
        }
        val live = request(waypoints, mode, options, live = true, alternates = 2)
        val trips = listOfNotNull(live.trip) + live.alternates.orEmpty().mapNotNull { it.trip }
        val vias = trips.map { trip ->
            async {
                val leg = trip.legs.singleOrNull()
                // trace_attributes is limited to 200 km: longer routes keep the maneuver labels
                if (leg == null || trip.summary.length > 195) null
                else try {
                    roadsAlong(leg.shape, mode)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
            }
        }.awaitAll()
        // "slower than usual" compares two answers of one router: not the server's time with
        // the phone's (another graph, no traffic), whichever of the two fell back to it
        val baselineTime = baseline.await()?.takeIf { !it.local && !live.local }?.trip?.summary?.time
        trips.mapIndexed { i, trip ->
            val route = toRoute(trip, "r$i", mode, arriveAtStop)
            route.copy(
                via = vias[i]?.takeIf { it.isNotEmpty() } ?: route.via,
                // the baseline may take another road; only the best route's total is compared
                baselineTimeS = if (i == 0) baselineTime else null,
                timeRestricted = live.ignoredTime,
                onPhone = live.local,
            )
        }
    }

    /**
     * Car routes without stops: the alternatives Valhalla didn't give (it gave one route in
     * `listed`, the answer of `routes`), found by asking again with one spot of the best route
     * excluded, a few requests in parallel (Alternatives.kt). With their "via" labels; ids go on
     * from the listed ones. Best effort: nothing when a request fails, and nothing for routes
     * the phone's own router computed (no traffic, and its battery).
     */
    suspend fun moreAlternatives(listed: List<Route>, waypoints: List<LngLat>, options: RouteOptions): List<Route> = try {
        findAlternatives(listed, waypoints, options)
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        // an answer that can't be read (no usable shape …) is no alternative, and must not
        // take the routes already shown with it
        emptyList()
    }

    private suspend fun findAlternatives(listed: List<Route>, waypoints: List<LngLat>, options: RouteOptions): List<Route> = coroutineScope {
        val best = listed.firstOrNull()
        // only when the router gave one route (over 500 km it gives a choice itself)
        if (best == null || best.mode != TravelMode.CAR || waypoints.size != 2 || listed.size != 1 ||
            best.timeRestricted || best.onPhone
        ) {
            return@coroutineScope emptyList()
        }
        val answers = exclusionSpots(best).map { spot ->
            async {
                try {
                    request(waypoints, TravelMode.CAR, options, live = true, alternates = 0, exclude = listOf(spot), probe = true)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
            }
        }.awaitAll()
        val candidates = answers.mapNotNull { data ->
            // only possible outside the time restrictions in force, or the phone answered: no
            // alternative to offer next to the server's routes
            val trip = data?.trip?.takeIf { !data.ignoredTime && !data.local } ?: return@mapNotNull null
            // one answer that can't be read leaves the others; a line, a length and a time to
            // compare (missing ones read as 0)
            val route = try {
                toRoute(trip, "candidate", TravelMode.CAR, arriveAtStop)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }?.takeIf { it.shape.size >= 2 && it.lengthM > 0 && it.timeS > 0 } ?: return@mapNotNull null
            trip to route
        }
        // by identity: two spots can give the same route, which is offered once
        val picked = pickAlternatives(listed, candidates.map { it.second }).map { r -> candidates.first { it.second === r } }
        picked.mapIndexed { i, (trip, route) ->
            async {
                val leg = trip.legs.singleOrNull()
                val via = if (leg == null || trip.summary.length > 195) null
                else try {
                    roadsAlong(leg.shape, TravelMode.CAR)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
                route.copy(id = "r${listed.size + i}", via = via?.takeIf { it.isNotEmpty() } ?: route.via)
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
    ): Route {
        val data = request(waypoints, mode, options, live = true, alternates = 0, headingDeg = headingDeg)
        return toRoute(data.trip ?: throw RoutingException("no route", noRoute = true), id, mode, arriveAtStop)
            .copy(timeRestricted = data.ignoredTime, onPhone = data.local)
    }

    private suspend fun trace(path: String, body: JsonObject): VTrace? {
        var res = http.postJson("/api/route/$path", body.toString())
        // `walk_or_snap` falls back to map matching inside Valhalla; if even that fails, try
        // plain map matching once more (the shape is a route, so it always lies on roads)
        if (res.status == 400 && (body["shape_match"] as? JsonPrimitive)?.content == "walk_or_snap") {
            val code = runCatching { lenientJson.decodeFromString<VResponse>(res.body).error_code }.getOrNull()
            if (code == EDGE_WALK_FAILED) {
                res = http.postJson("/api/route/$path", JsonObject(body + ("shape_match" to JsonPrimitive("map_snap"))).toString())
            }
        }
        if (!res.ok) return null
        return runCatching { lenientJson.decodeFromString<VTrace>(res.body) }.getOrNull()
    }

    private fun JsonObjectBuilder.filters(vararg attributes: String) {
        putJsonObject("filters") {
            put("attributes", buildJsonArray { attributes.forEach { add(it) } })
            put("action", "include")
        }
    }

    /**
     * The main roads along a route shape. Maneuver street names are not enough: Valhalla folds
     * long "stay on" stretches into one maneuver named after the street where it begins.
     */
    private suspend fun roadsAlong(encodedShape: String, mode: TravelMode): List<String> {
        val data = trace(
            "trace_attributes",
            buildJsonObject {
                put("encoded_polyline", encodedShape)
                put("shape_match", "walk_or_snap")
                put("costing", mode.costing)
                filters("edge.names", "edge.length")
            },
        ) ?: return emptyList()
        val byName = LinkedHashMap<String, Double>()
        var total = 0.0
        for (e in data.edges.orEmpty()) {
            val len = e.length ?: 0.0
            total += len
            // prefer the road number (A 57) over a street name when an edge has both
            val names = e.names.orEmpty()
            val name = names.firstOrNull { REF.matches(it) } ?: names.firstOrNull() ?: continue
            byName[name] = (byName[name] ?: 0.0) + len
        }
        return pickVia(byName, total)
    }

    private fun liveTrace(points: List<LngLat>, mode: TravelMode, vararg attributes: String) = buildJsonObject {
        put("encoded_polyline", encodePolyline(points, 6))
        put("shape_match", "walk_or_snap")
        put("costing", mode.costing)
        putJsonObject("costing_options") {
            putJsonObject(mode.costing) { putJsonArray("speed_types") { LIVE_SPEEDS.forEach { add(it) } } }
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
                        liveTrace(points, route.mode, "shape", "edge.speeds_non_faded", "edge.begin_shape_index", "edge.end_shape_index"),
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

    /** Speed limits along a route (motorised modes), in metres along it. */
    suspend fun speedLimits(route: Route): List<SpeedLimitSpan> {
        val out = ArrayList<SpeedLimitSpan>()
        var offset = 0.0
        for (points in chunkShape(route.shape)) {
            val data = try {
                trace(
                    "trace_attributes",
                    buildJsonObject {
                        put("encoded_polyline", encodePolyline(points, 6))
                        put("shape_match", "walk_or_snap")
                        put("costing", route.mode.costing)
                        filters("edge.speed_limit", "edge.length")
                    },
                )
            } catch (_: ApiException) {
                null
            }
            out += speedLimitSpans(data?.edges.orEmpty(), offset)
            // the next piece starts where it starts on the route, not where the matched edges
            // of this one add up to
            offset += lineLength(points)
        }
        return out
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
        nowMs: Long = System.currentTimeMillis(),
    ): Double? {
        val chunks = chunkShape(shape)
        if (chunks.isEmpty()) return null
        var total = 0.0
        for (points in chunks) {
            val body = buildJsonObject {
                put("encoded_polyline", encodePolyline(points, 6))
                put("shape_match", "walk_or_snap")
                put("costing", mode.costing)
                put("costing_options", costingOptions(mode, options, live = true))
                put("date_time", departure(nowMs, total))
                put("directions_type", "none")
            }
            val res = try {
                http.postJson("/api/route/trace_route", body.toString())
            } catch (_: ApiException) {
                return null
            }
            total += (if (!res.ok || res.local) null else tripTime(res.body)) ?: return null
        }
        return total
    }
}
