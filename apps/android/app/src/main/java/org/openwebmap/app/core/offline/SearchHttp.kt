package org.openwebmap.app.core.offline

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.CheckedSearchResponse
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.api.PhotonResponse
import org.openwebmap.app.core.api.lenientJson
import org.openwebmap.app.core.offline.search.AreaSearch
import org.openwebmap.app.core.offline.search.GeocoderAnswer

/** Search on the phone: answers the geocoder's requests ("/api/search/api", "…/reverse") from the regions' indexes. */
fun interface SearchEngine {
    fun answer(path: String, query: List<Pair<String, String>>): GeocoderAnswer
}

/**
 * The geocoder's connection (ADR 0014): the server while it answers, the phone's own search when
 * it doesn't (or when offline mode is on) and a downloaded region has a search index or a
 * route map can answer a name query.
 *
 * "Doesn't answer" is what it is for routing (`RoutingHttp`): no connection, no answer within
 * `PATIENCE_MS`, a gateway error (5xx), or something that is no geocoder's answer (a hotel
 * Wi-Fi's login page). After that the phone answers first for a minute: one keystroke after
 * another must not wait for the server each time.
 */
class SearchHttp(
    private val online: Http,
    private val engine: SearchEngine,
    /** Some downloaded region has a search index this app reads. */
    private val hasIndex: () -> Boolean,
    /** Offline mode is on, or Android reports no connection: don't wait for a timeout. */
    private val offlineFirst: () -> Boolean,
    /** A clock that only goes forward (not the wall clock, which the user can set back). */
    private val nowMs: () -> Long = { System.nanoTime() / 1_000_000 },
    /** The server set: one that gave no answer says nothing of the next one set. */
    private val serverOf: () -> String = { "" },
    /**
     * Where the phone's searches run. Tests pass `Dispatchers.Unconfined`: on a real thread pool
     * the test's virtual clock would skip ahead while it waits for one.
     */
    private val phoneContext: kotlin.coroutines.CoroutineContext = searchThread,
    private val areaSearch: AreaSearch? = null,
    /** A route map alone can miss an address. Keep the existing server lookup when connected. */
    private val connected: () -> Boolean = { true },
) : Http {
    /**
     * What a server's last answers said, by the order the searches began in (`ticket`): an answer
     * to a search begun before another's says nothing against the later one.
     */
    private class Health {
        /** The latest-begun search it answered, and the latest-begun one it didn't. */
        var answered = 0L
        var failed = 0L

        /** The phone answers first until then (read without the lock: on every keystroke). */
        @Volatile
        var downUntil = 0L
    }

    /** Per server. */
    private val health = java.util.concurrent.ConcurrentHashMap<String, Health>()
    private val tickets = java.util.concurrent.atomic.AtomicLong()

    private fun isDown(key: String) = nowMs() < (health[key]?.downUntil ?: 0L)

    /** The server itself, for queries that only add to its answer (no phone, no cooldown). */
    val serverOnly: Http get() = online

    override suspend fun postJson(path: String, body: String): HttpResponse = online.postJson(path, body)

    override suspend fun send(method: String, path: String, body: String?, bearer: String?, server: String?): HttpResponse = online.send(method, path, body, bearer, server)

    override suspend fun getBytes(pathAndQuery: String, maxBytes: Int, server: String?): ByteArray? =
        online.getBytes(pathAndQuery, maxBytes, server)

    /** Whether the next search will be answered by the phone (without asking the server first). */
    fun answersOnPhone(): Boolean = (hasIndex() || areaSearch?.available() == true) && (offlineFirst() || isDown(serverOf()))

    override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse {
        if (!isSearch(path)) return online.get(path, query)
        // Map labels answer only ordinary name queries, never reverse or filtered searches.
        val labels = areaSearch?.takeIf {
            path == "/api/search/api" && it.available() &&
                query.none { (key, _) -> key == "osm_tag" || key == "layer" || key == "bbox" }
        }
        if (labels == null && !hasIndex()) {
            // Geocoder's optional airport and station lookups mustn't delay a local match.
            val optional = ("osm_tag" to "aeroway:aerodrome") in query ||
                (("osm_tag" to "railway:station") in query && ("osm_tag" to "place:city") in query)
            if (path == "/api/search/api" && optional && answersOnPhone()) {
                return HttpResponse(503, "", local = true)
            }
            return online.get(path, query)
        }
        val key = serverOf()
        if (offlineFirst() || isDown(key)) {
            val local = phone(path, query, labels)
            if (local.ok || labels == null || hasIndex() || !connected()) return local
            return server(path, query) ?: local
        }
        val ticket = tickets.incrementAndGet()
        val response = server(path, query)
        // Photon can refuse the optional wider radii with a plain 400. Let Nearby retry
        // the original request before deciding whether the phone needs to take over.
        if (response?.status == 400 && query.any { it.first == "radius_steps" }) return response
        val answer = response?.let(::fromGeocoder)
        val h = health.computeIfAbsent(key) { Health() }
        synchronized(h) {
            if (answer != null) {
                h.answered = maxOf(h.answered, ticket)
                // a failure of a search begun later still stands
                if (ticket > h.failed) h.downUntil = 0L
            } else if (ticket > h.answered && ticket > h.failed) {
                // (one begun before a search it answered says nothing of now, nor does one begun
                // before the latest failure: that one set the minute)
                h.failed = ticket
                h.downUntil = nowMs() + SERVER_DOWN_MS
            }
        }
        return answer ?: phone(path, query, labels)
    }

    private fun isSearch(path: String) = path == "/api/search/api" || path == "/api/search/reverse"

    private suspend fun phone(path: String, query: List<Pair<String, String>>, labels: AreaSearch?): HttpResponse = withContext(phoneContext) {
        // a damaged file or no memory for it: no answer, as from a server that has none
        val answer = try {
            engine.answer(path.removePrefix("/api/search"), query)
        } catch (e: InterruptedException) {
            // (nothing interrupts it today) no answer, and not this pool thread's next task's
            // interruption; not the coroutine's cancellation either (its search would never end)
            Thread.interrupted()
            GeocoderAnswer(503, """{"message":"search on the phone failed"}""")
        } catch (e: Exception) {
            GeocoderAnswer(503, """{"message":"search on the phone failed"}""")
        } catch (e: OutOfMemoryError) {
            GeocoderAnswer(503, """{"message":"search on the phone failed"}""")
        }
        val regional = HttpResponse(answer.status, answer.body, local = true)
        try {
            labels?.supplement(query, regional) ?: regional
        } catch (e: CancellationException) {
            throw e
        } catch (_: OutOfMemoryError) {
            regional
        }
    }

    /** The server's response if it gives one in time. */
    private suspend fun server(path: String, query: List<Pair<String, String>>): HttpResponse? =
        try {
            withTimeoutOrNull(PATIENCE_MS) { online.get(path, query) }
        } catch (_: ApiException) {
            null
        }

    /**
     * The geocoder's word: its FeatureCollection, or its 400 with a message (a
     * request it refuses, which the phone would refuse too). Not a gateway's error page, a
     * proxy's "blocked" or some JSON a box in between made up.
     */
    private fun fromGeocoder(answer: HttpResponse): HttpResponse? {
        if (!answer.ok && answer.status != 400) return null
        if (!answer.body.trimStart().startsWith("{")) return null
        val top = runCatching { Json.parseToJsonElement(answer.body) as? JsonObject }.getOrNull() ?: return null
        if (!answer.ok) return answer.takeIf { (top["message"] as? JsonPrimitive)?.isString == true }
        val features = top["features"] as? JsonArray ?: return null
        if ((top["type"] as? JsonPrimitive)?.content != "FeatureCollection" || !features.all(::isFeature)) return null
        // Check the property types with the same decoder Geocoder uses, then hand it that result.
        val data = runCatching { lenientJson.decodeFromString<PhotonResponse>(answer.body) }.getOrNull() ?: return null
        return CheckedSearchResponse(answer, data)
    }

    /** A feature the app can read (Geocoder.kt `PhotonFeature`): properties, and a point with two numbers. */
    private fun isFeature(f: kotlinx.serialization.json.JsonElement): Boolean {
        val o = f as? JsonObject ?: return false
        if (o["properties"] !is JsonObject) return false
        val coordinates = (o["geometry"] as? JsonObject)?.get("coordinates") as? JsonArray ?: return false
        return coordinates.size >= 2 &&
            coordinates.take(2).all { (it as? JsonPrimitive)?.let { p -> !p.isString && p.content.toDoubleOrNull()?.isFinite() == true } == true }
    }

    companion object {
        /** Searches on the phone read files and compute: a few at a time, not on every thread there is. */
        private val searchThread = Dispatchers.IO.limitedParallelism(2)

        /**
         * For searches nobody has to wait for. One that is no longer wanted still reads to its
         * end: on `searchThread` two of them would hold up the search that takes over from the server.
         */
        val spareThread: kotlin.coroutines.CoroutineContext = Dispatchers.IO.limitedParallelism(1)

        /** How long the server may take when the phone could answer itself. */
        const val PATIENCE_MS = RoutingHttp.PATIENCE_MS

        /** How long the phone answers first after the server gave no answer. */
        const val SERVER_DOWN_MS = RoutingHttp.SERVER_DOWN_MS
    }
}
