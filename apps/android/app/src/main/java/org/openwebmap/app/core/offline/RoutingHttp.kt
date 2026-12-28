package org.openwebmap.app.core.offline

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.BackgroundSearch
import org.openwebmap.app.core.api.ExcludedSpot
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.api.PhoneRouteResponse
import org.openwebmap.app.core.api.RoadLookup
import org.openwebmap.app.core.api.RoadsAlong
import org.openwebmap.app.core.api.validatedRoute
import org.openwebmap.app.core.geo.LngLat
import java.io.File

/** A router on the phone: answers Valhalla's requests from a region's routing tiles. */
fun interface RouteEngine {
    /** `path`: "/api/route/route", "…/trace_route" or "…/trace_attributes"; the answer as the server's. */
    fun answer(tiles: File, path: String, body: String): HttpResponse
}

/**
 * The router's connection: the server while it answers, the phone's own engine when it doesn't
 * (or when offline mode is on) and a downloaded region covers the trip. Everything that is no
 * routing request goes to the server as before.
 *
 * "Doesn't answer" is: no connection, no answer within `PATIENCE_MS` (a dead zone, where the
 * phone still counts as connected), a gateway whose router is down (5xx), or something that is
 * no answer of a router at all (a hotel Wi-Fi's login page). After that the phone is asked
 * first for a minute: a reroute in a dead zone must not wait for the server every time.
 * A long search that nobody is waiting for (`BackgroundSearch`) may only be waiting for its turn
 * at the gateway: it says nothing of the server, and has the connection's own deadline.
 */
class RoutingHttp(
    private val online: Http,
    /** The regions on the phone, and where a region's routing tiles are (null: not there). */
    private val regions: () -> List<OfflineRegion>,
    private val tilesOf: (OfflineRegion) -> File?,
    private val engine: RouteEngine,
    /** Offline mode is on, or Android reports no connection: don't wait for a timeout. */
    private val offlineFirst: () -> Boolean,
    private val nowMs: () -> Long = System::currentTimeMillis,
    /** The server set: one that gave no answer says nothing of the next one set. */
    private val serverOf: () -> String = { "" },
    /**
     * Where a route by a motor vehicle that the phone finds must not go, from where it starts:
     * the closures last heard of (`KnownTraffic`), which the server's router knows by itself.
     */
    private val avoid: (from: LngLat) -> List<ExcludedSpot> = { emptyList() },
) : Http {
    /**
     * Until when the server counts as not answering, per server and endpoint: the road names of
     * a route (trace_attributes) failing say nothing of whether it routes.
     */
    private val serverDownUntil = java.util.concurrent.ConcurrentHashMap<String, Long>()

    override fun canOverlapAlternatives(probes: Int) = online.canOverlapAlternatives(probes)

    /** A mode switch must let the phone try first during a route or road-name outage. */
    internal fun prefersPhone(): Boolean {
        val server = serverOf()
        val now = nowMs()
        return offlineFirst() || now < (serverDownUntil["$server /api/route/route"] ?: 0L) ||
            now < (serverDownUntil["$server /api/route/trace_attributes"] ?: 0L)
    }

    /** Keep the small estimate and the phone's chance to answer in a dead zone for covered trips. */
    internal fun onlineWithoutFallback(points: List<LngLat>): Boolean =
        !prefersPhone() && coveredBy(regions(), points) == null

    override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse = online.get(path, query)

    override suspend fun getBytes(pathAndQuery: String, maxBytes: Int, server: String?): ByteArray? =
        online.getBytes(pathAndQuery, maxBytes, server)

    override suspend fun send(method: String, path: String, body: String?, bearer: String?, server: String?): HttpResponse = online.send(method, path, body, bearer, server)

    /** The routing tiles the phone can answer this request from, the smallest region's first. */
    private fun tilesFor(path: String, body: String): List<File> {
        if (!path.startsWith("/api/route/")) return emptyList()
        // A trace embeds the whole route. No need to parse it and decode thousands of
        // points just to discover there is no region on this phone.
        val installed = regions()
        if (installed.isEmpty()) return emptyList()
        return regionsFor(installed, requestPoints(body)).mapNotNull(tilesOf)
    }

    /**
     * The phone's answer: the first region's that is a route (or whatever was asked for); if
     * none has one, what the first said (its "no path" is the answer then).
     */
    private suspend fun phone(tiles: List<File>, path: String, body: String, host: String): HttpResponse {
        // round the closures known of; if that leaves no way (the destination lies behind
        // one), the way through: the server's router, too, only avoids a closure where it can
        val avoiding = avoiding(path, body) ?: return engine(tiles, path, body, host)
        val round = engine(tiles, path, avoiding, host)
        if (round.ok) return round
        val through = engine(tiles, path, body, host)
        // the way through keeps the graph it was found on, for its road names
        return if (through is PhoneRouteResponse) PhoneRouteResponse(through, retriedWithoutClosures = true, through.trace, through.roads)
        else HttpResponse(through.status, through.body, local = true, retriedWithoutClosures = true)
    }

    private suspend fun engine(tiles: List<File>, path: String, body: String, host: String): HttpResponse = withContext(engineThread) {
        var first: HttpResponse? = null
        val asked = if (path == "/api/route/route") withoutSpeedPenalty(body) else body
        for (file in tiles) {
            val answer = engine.answer(file, path, asked)
            if (answer.ok && path == "/api/route/route") {
                return@withContext PhoneRouteResponse(answer, trace = { traceOn(file, host, it) }) { lookup -> roads(file, host, lookup) }
            }
            if (answer.ok) return@withContext HttpResponse(answer.status, answer.body, local = true)
            if (first == null) first = answer
        }
        val no = first ?: HttpResponse(400, """{"error":"offline routing failed","error_code":0}""")
        HttpResponse(no.status, no.body, local = true)
    }

    private suspend fun checkTrip(host: String) {
        currentCoroutineContext().ensureActive()
        if (serverOf() != host) throw CancellationException("Request belongs to a previous server")
    }

    /**
     * This graph's own answer to a trace, null when it has none or is gone by now. Also null for
     * a trip of a previous server: whether that ends the trip is for the caller to say.
     */
    private suspend fun traceOn(tiles: File, host: String, body: String): HttpResponse? = try {
        withContext(engineThread) {
            ensureActive()
            if (serverOf() != host || regions().none { tilesOf(it) == tiles }) null else engine.answer(tiles, ATTRIBUTES, body)
        }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    /**
     * The region that actually routed may be the larger one around a city. Trace the line on
     * that very build first. A local hit says nothing about the health of the server.
     * Region and route-area filenames include the build, which can disappear during the preview.
     */
    private suspend fun roads(file: File, host: String, lookup: RoadLookup): RoadsAlong? {
        suspend fun from(tiles: File) = lookup.match(onPhone = true) { body -> traceOn(tiles, host, body).also { checkTrip(host) } }

        val key = "$host $ATTRIBUTES"
        suspend fun onlineMatch(body: String, retry: Boolean): HttpResponse? {
            checkTrip(host)
            val paused = isDown(key)
            if (offlineFirst() || (paused && !retry)) return null
            return server(ATTRIBUTES, body).also { answer ->
                checkTrip(host)
                if (!paused && answer == null) serverDownUntil[key] = nowMs() + SERVER_DOWN_MS
                if (paused && answer != null) serverDownUntil.remove(key)
            }
        }

        // The first car trace also tells navigation whether speed limits can reach the
        // server. Keep that fallback running while the driver looks at the preview, so a
        // real timeout still lets Start go straight to the phone. Keep the worker and
        // server binding, but let closing the preview cancel it.
        checkTrip(host)
        var fallback = lookup.previewScope?.takeUnless { offlineFirst() || isDown(key) }
            ?.async(currentCoroutineContext().minusKey(Job)) {
                try {
                    onlineMatch(lookup.body.toString(), retry = false)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
            }
        val own = from(file)
        if (own != null && own.via.isNotEmpty()) return own
        // An unnamed match respects the usual pause. A missing match still gets a retry.
        val recovered = lookup.match { body ->
            val first = fallback
            fallback = null
            if (first != null) first.await() else onlineMatch(body, retry = own == null)
        }
        if (recovered != null && recovered.via.isNotEmpty()) return recovered
        // As for other traces, another installed region may cover the whole line.
        for (other in tilesFor(ATTRIBUTES, lookup.body.toString())) {
            if (other != file) from(other)?.takeIf { it.via.isNotEmpty() }?.let { return it }
        }
        return null
    }

    /**
     * A route request by a motor vehicle with the closures to avoid added to its own
     * `exclude_locations`; null when there are none, or for any other request (a trace follows
     * a line that was driven, a bike or a walker may pass a closure for cars).
     */
    private fun avoiding(path: String, body: String): String? {
        if (path.substringAfterLast('/') != "route") return null
        val request = top(body) ?: return null
        if ((request["costing"] as? JsonPrimitive)?.contentOrNull !in MOTOR_COSTINGS) return null
        val from = requestPoints(body).firstOrNull() ?: return null
        val spots = avoid(from).ifEmpty { return null }
        val own = (request["exclude_locations"] as? JsonArray).orEmpty()
        val added = spots.take(MAX_PHONE_EXCLUDED - own.size).map { spot ->
            buildJsonObject {
                put("lon", spot.lon)
                put("lat", spot.lat)
                spot.heading?.let { put("heading", it) }
                spot.headingTolerance?.let { put("heading_tolerance", it) }
            }
        }.ifEmpty { return null }
        return JsonObject(request + ("exclude_locations" to JsonArray(own + added))).toString()
    }

    /**
     * Valhalla makes every road faster than `top_speed` dearer: an eco car (100 km/h) would leave
     * the motorway for hours of country roads. The server's router has that off by default
     * (infra/valhalla/speed-penalty.patch), the phone's is Valhalla's own build and has to be told.
     * On both, mopeds keep the penalty: at 45 km/h they are better off on slower roads.
     */
    private fun withoutSpeedPenalty(body: String): String {
        val request = top(body) ?: return body
        val costing = (request["costing"] as? JsonPrimitive)?.contentOrNull ?: return body
        if (costing == "motor_scooter" || costing !in MOTOR_COSTINGS) return body
        val all = (request["costing_options"] as? JsonObject).orEmpty()
        val own = (all[costing] as? JsonObject).orEmpty() + ("speed_penalty_factor" to JsonPrimitive(0))
        return JsonObject(request + ("costing_options" to JsonObject(all + (costing to JsonObject(own))))).toString()
    }

    /** The answer as a JSON object, or null for anything else. */
    private fun top(body: String): JsonObject? = runCatching { Json.parseToJsonElement(body) as? JsonObject }.getOrNull()

    // Only Router.lanes asks for OSRM. Live times and imported tracks need a trip.
    private fun laneRequest(body: String): Boolean {
        val request = if ("\"format\"" in body) top(body) else null
        return request?.get("format") == JsonPrimitive("osrm") && request["shape_match"] == JsonPrimitive("walk_or_snap")
    }

    /** The server answered, but the phone's graph may match a road the server's couldn't. */
    private class UnmatchedLanes(answer: HttpResponse) : HttpResponse(answer.status, answer.body)

    /**
     * Whether this is a router's word on what was asked: a route with its line, its time,
     * lanes or edges, or the router's "no" with a code. Not a gateway's error, a Wi-Fi's login
     * page or some JSON a box in between made up (an answer the app could do nothing with
     * must not stand in the way of the phone's own).
     */
    private fun fromRouter(path: String, body: String, answer: HttpResponse): HttpResponse? {
        if (answer.status >= 500 || !answer.body.trimStart().startsWith("{")) return null
        if (answer.status == 400 && path == "/api/route/trace_route" && laneRequest(body) &&
            top(answer.body)?.get("code") == JsonPrimitive("NoSegment")
        ) return UnmatchedLanes(answer)
        if (!answer.ok) return answer.takeIf { ROUTER_ERROR.containsMatchIn(answer.body) }
        val valid = when (path.substringAfterLast('/')) {
            // Only an explicit time estimate from Router can omit the turns. Decide from
            // our outgoing request, never from what happens to be missing in the reply.
            "route" -> return validatedRoute(answer, summaryOnly = SUMMARY_REQUEST.containsMatchIn(body))
            "trace_route" -> {
                if (laneRequest(body)) return org.openwebmap.app.core.api.validatedLanes(answer)
                val trip = top(answer.body)?.get("trip") as? JsonObject
                val summary = trip?.get("summary") as? JsonObject
                val time = summary?.get("time") as? JsonPrimitive
                time != null && !time.isString && time.content.toDoubleOrNull() != null
            }
            "trace_attributes" -> top(answer.body)?.get("edges") is JsonArray
            else -> true
        }
        return answer.takeIf { valid }
    }

    private suspend fun inBackground(): Boolean = currentCoroutineContext()[BackgroundSearch] != null

    private fun isDown(key: String): Boolean = nowMs() < (serverDownUntil[key] ?: 0L)

    /**
     * The answer to a search in the background: the server's, however long its turn takes. When
     * another request finds the server gone meanwhile (a dead zone), the phone's if it has a way.
     */
    private suspend fun queued(tiles: List<File>, path: String, body: String, host: String, key: String): HttpResponse = coroutineScope {
        val answer = async { server(path, body) }
        var own: HttpResponse? = null
        while (own == null && withTimeoutOrNull(LOOK_AGAIN_MS) { answer.join() } == null) {
            if (isDown(key)) own = phone(tiles, path, body, host)
        }
        if (own?.ok == true) own.also { answer.cancel() }
        else answer.await()?.takeUnless { it is UnmatchedLanes } ?: own ?: phone(tiles, path, body, host)
    }

    /** The server's answer if it gives one in time and it is a router's; null otherwise. */
    private suspend fun server(path: String, body: String): HttpResponse? {
        val answer = try {
            if (inBackground()) online.postJson(path, body)
            else withTimeoutOrNull(PATIENCE_MS) { online.postJson(path, body) }
        } catch (_: ApiException) {
            null
        }
        return answer?.let { fromRouter(path, body, it) }
    }

    override suspend fun postJsonToServer(path: String, body: String): HttpResponse {
        if (tilesFor(path, body).isEmpty()) return online.postJson(path, body)
        // The time without traffic can only be compared with the server's own route.
        // Don't send the request when the phone is routing, or queue it on the phone.
        if (offlineFirst() || isDown("${serverOf()} $path")) {
            throw ApiException("routing on the phone")
        }
        // Keep the normal deadline and validation. Missing optional data leaves the next
        // request free to try the server again.
        return server(path, body) ?: throw ApiException("no usable answer from the router")
    }

    override suspend fun postJson(path: String, body: String): HttpResponse {
        // no region for it: the server's answer, or its failure, whatever it is
        val tiles = tilesFor(path, body).ifEmpty { return online.postJson(path, body) }
        val host = serverOf()
        if (offlineFirst()) return phone(tiles, path, body, host)
        val key = "$host $path"
        if (isDown(key)) {
            // the server gave no answer a moment ago: the phone first. What the phone has no
            // way for is still asked of the server, which may be back
            val own = phone(tiles, path, body, host)
            if (own.ok) return own
            return server(path, body)?.also { serverDownUntil.remove(key) } ?: own
        }
        if (inBackground()) return queued(tiles, path, body, host, key)
        val answer = server(path, body)
        if (answer == null) serverDownUntil[key] = nowMs() + SERVER_DOWN_MS
        else if (answer !is UnmatchedLanes) return answer
        return phone(tiles, path, body, host)
    }

    companion object {
        private const val ATTRIBUTES = "/api/route/trace_attributes"
        private val SUMMARY_REQUEST = Regex("\"directions_type\"\\s*:\\s*\"none\"")

        /** Valhalla's costings that closures for traffic apply to. */
        private val MOTOR_COSTINGS = setOf("auto", "motorcycle", "motor_scooter", "truck", "bus", "taxi")

        /** `max_exclude_locations` of valhalla-offline.json. */
        private const val MAX_PHONE_EXCLUDED = 150

        // what Valhalla's answers have in them
        private val ROUTER_ERROR = Regex("\"error_code\"\\s*:\\s*[0-9]")

        /**
         * The phone's router computes for seconds and holds one graph: one request at a time,
         * on a thread of its own kind (not the few that everything else computes on).
         */
        private val engineThread = Dispatchers.IO.limitedParallelism(1)

        /** How long the server may take when the phone could answer itself. */
        const val PATIENCE_MS = 5_000L

        /** How often a search in the background looks whether the server was found gone. */
        private const val LOOK_AGAIN_MS = 1_000L

        /** How long the phone is asked first after the server gave no answer. */
        const val SERVER_DOWN_MS = 60_000L
    }
}
