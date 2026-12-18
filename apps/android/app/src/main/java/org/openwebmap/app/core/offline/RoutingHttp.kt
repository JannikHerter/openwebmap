package org.openwebmap.app.core.offline

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.api.validatedRoute
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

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
    /** The server set: one that gave no answer says nothing of the next one set. */
    private val serverOf: () -> String = { "" },
) : Http {
    /**
     * Until when the server counts as not answering, per server and endpoint: the road names of
     * a route (trace_attributes) failing say nothing of whether it routes.
     */
    private val serverDownUntil = java.util.concurrent.ConcurrentHashMap<String, Long>()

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

    /** The answer as a JSON object, or null for anything else. */
    private fun top(body: String): JsonObject? = runCatching { Json.parseToJsonElement(body) as? JsonObject }.getOrNull()

    /**
     * Whether this is a router's word on what was asked: a route with its line, the time of
     * one, the edges of one, or its "no" with a code. Not a gateway's error, a Wi-Fi's login
     * page or some JSON a box in between made up (an answer the app could do nothing with
     * must not stand in the way of the phone's own).
     */
    private fun fromRouter(path: String, body: String, answer: HttpResponse): HttpResponse? {
        if (answer.status >= 500 || !answer.body.trimStart().startsWith("{")) return null
        if (!answer.ok) return answer.takeIf { ROUTER_ERROR.containsMatchIn(answer.body) }
        val valid = when (path.substringAfterLast('/')) {
            // Only an explicit time estimate from Router can omit the turns. Decide from
            // our outgoing request, never from what happens to be missing in the reply.
            "route" -> return validatedRoute(answer, summaryOnly = SUMMARY_REQUEST.containsMatchIn(body))
            // (read as the route reader reads them: the trip's summary time, the top-level edges)
            "trace_route" -> top(answer.body)?.get("trip")?.let { it as? JsonObject }?.get("summary")?.let { it as? JsonObject }
                ?.get("time")?.let { it as? JsonPrimitive }?.takeIf { !it.isString }?.content?.toDoubleOrNull() != null
            "trace_attributes" -> top(answer.body)?.get("edges") is JsonArray
            else -> true
        }
        return answer.takeIf { valid }
    }

    /** The server's answer if it gives one in time and it is a router's; null otherwise. */
    private suspend fun server(path: String, body: String): HttpResponse? {
        val answer = try {
            withTimeoutOrNull(PATIENCE_MS) { online.postJson(path, body) }
        } catch (_: ApiException) {
            null
        }
        return answer?.let { fromRouter(path, body, it) }
    }

    override suspend fun postJsonToServer(path: String, body: String): HttpResponse {
        if (tilesFor(path, body).isEmpty()) return online.postJson(path, body)
        // The time without traffic can only be compared with the server's own route.
        // Don't send the request when the phone is routing, or queue it on the phone.
        if (offlineFirst() || nowMs() < (serverDownUntil["${serverOf()} $path"] ?: 0L)) {
            throw ApiException("routing on the phone")
        }
        // Keep the normal deadline and validation. Missing optional data leaves the next
        // request free to try the server again.
        return server(path, body) ?: throw ApiException("no usable answer from the router")
    }

    override suspend fun postJson(path: String, body: String): HttpResponse {
        // no region for it: the server's answer, or its failure, whatever it is
        val tiles = tilesFor(path, body).ifEmpty { return online.postJson(path, body) }
        if (offlineFirst()) return phone(tiles, path, body)
        val key = "${serverOf()} $path"
        if (nowMs() < (serverDownUntil[key] ?: 0L)) {
            // the server gave no answer a moment ago: the phone first. What the phone has no
            // way for is still asked of the server, which may be back
            val own = phone(tiles, path, body)
            if (own.ok) return own
            return server(path, body)?.also { serverDownUntil.remove(key) } ?: own
        }
        server(path, body)?.let { return it }
        serverDownUntil[key] = nowMs() + SERVER_DOWN_MS
        return phone(tiles, path, body)
    }

    companion object {
        private val SUMMARY_REQUEST = Regex("\"directions_type\"\\s*:\\s*\"none\"")

        // what Valhalla's answers have in them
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
