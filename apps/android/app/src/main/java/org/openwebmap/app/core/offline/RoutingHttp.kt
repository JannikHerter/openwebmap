package org.openwebmap.app.core.offline

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import org.openwebmap.app.core.geo.decodePolyline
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
) : Http {
    /**
     * Until when the server counts as not answering, per endpoint: the road names of a route
     * (trace_attributes) failing say nothing of whether it routes.
     */
    private val serverDownUntil = java.util.concurrent.ConcurrentHashMap<String, Long>()

    override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse = online.get(path, query)

    override suspend fun getBytes(pathAndQuery: String, maxBytes: Int): ByteArray? = online.getBytes(pathAndQuery, maxBytes)

    /** The routing tiles the phone can answer this request from, the smallest region's first. */
    private fun tilesFor(path: String, body: String): List<File> {
        if (!path.startsWith("/api/route/")) return emptyList()
        return regionsFor(regions(), requestPoints(body)).mapNotNull(tilesOf)
    }

    /**
     * The phone's answer: the first region's that is a route (or whatever was asked for); if
     * none has one, what the first said (its "no path" is the answer then).
     */
    private suspend fun phone(tiles: List<File>, path: String, body: String): HttpResponse = withContext(engineThread) {
        var first: HttpResponse? = null
        for (file in tiles) {
            val answer = engine.answer(file, path, body)
            if (answer.ok) return@withContext HttpResponse(answer.status, answer.body, local = true)
            if (first == null) first = answer
        }
        val no = first ?: HttpResponse(400, """{"error":"offline routing failed","error_code":0}""")
        HttpResponse(no.status, no.body, local = true)
    }

    /**
     * Whether this is a router's word on what was asked: a route with its line, the time of
     * one, the edges of one, or its "no" with a code. Not a gateway's error, a Wi-Fi's login
     * page or some JSON a box in between made up (an answer the app could do nothing with
     * must not stand in the way of the phone's own).
     */
    private fun fromRouter(path: String, answer: HttpResponse): Boolean {
        if (answer.status >= 500 || !answer.body.trimStart().startsWith("{")) return false
        if (!answer.ok) return ROUTER_ERROR.containsMatchIn(answer.body)
        return when (path.substringAfterLast('/')) {
            "route" -> TRIP.containsMatchIn(answer.body) && hasLine(answer.body)
            "trace_route" -> TRIP.containsMatchIn(answer.body) && TIME.containsMatchIn(answer.body)
            "trace_attributes" -> EDGES.containsMatchIn(answer.body)
            else -> true
        }
    }

    /** The server's answer if it gives one in time and it is a router's; null otherwise. */
    private suspend fun server(path: String, body: String): HttpResponse? {
        val answer = try {
            withTimeoutOrNull(PATIENCE_MS) { online.postJson(path, body) }
        } catch (_: ApiException) {
            null
        }
        return answer?.takeIf { fromRouter(path, it) }
    }

    /** A route whose legs' shapes make a line of two points at least, as the app reads them. */
    private fun hasLine(body: String): Boolean = runCatching {
        val legs = (Json.parseToJsonElement(body).jsonObject["trip"]?.jsonObject?.get("legs") as? JsonArray).orEmpty()
        // put together as the router's reader does: each leg after the first without its
        // first point (the end of the one before)
        var points = 0
        for (leg in legs) {
            val shape = (leg.jsonObject["shape"] as? JsonPrimitive)?.contentOrNull.orEmpty()
            val n = if (shape.isEmpty()) 0 else decodePolyline(shape, 6).size
            points += if (points > 0) (n - 1).coerceAtLeast(0) else n
        }
        points >= 2
    }.getOrDefault(false)

    override suspend fun postJson(path: String, body: String): HttpResponse {
        // no region for it: the server's answer, or its failure, whatever it is
        val tiles = tilesFor(path, body).ifEmpty { return online.postJson(path, body) }
        if (offlineFirst()) return phone(tiles, path, body)
        if (nowMs() < (serverDownUntil[path] ?: 0L)) {
            // the server gave no answer a moment ago: the phone first. What the phone has no
            // way for is still asked of the server, which may be back
            val own = phone(tiles, path, body)
            if (own.ok) return own
            return server(path, body)?.also { serverDownUntil.remove(path) } ?: own
        }
        server(path, body)?.let { return it }
        serverDownUntil[path] = nowMs() + SERVER_DOWN_MS
        return phone(tiles, path, body)
    }

    companion object {
        // what Valhalla's answers have in them
        private val TRIP = Regex("\"trip\"\\s*:\\s*\\{")
        private val TIME = Regex("\"time\"\\s*:\\s*[0-9]")
        private val EDGES = Regex("\"edges\"\\s*:\\s*\\[")
        private val ROUTER_ERROR = Regex("\"error_code\"\\s*:\\s*[0-9]")

        /**
         * The phone's router computes for seconds and holds one graph: one request at a time,
         * on a thread of its own kind (not the few that everything else computes on).
         */
        private val engineThread = Dispatchers.IO.limitedParallelism(1)

        /** How long the server may take when the phone could answer itself. */
        const val PATIENCE_MS = 5_000L

        /** How long the phone is asked first after the server gave no answer. */
        const val SERVER_DOWN_MS = 60_000L
    }
}
