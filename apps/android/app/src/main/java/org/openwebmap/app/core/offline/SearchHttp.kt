package org.openwebmap.app.core.offline

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.offline.search.GeocoderAnswer

/** Search on the phone: answers the geocoder's requests ("/api/search/api", "…/reverse") from the regions' indexes. */
fun interface SearchEngine {
    fun answer(path: String, query: List<Pair<String, String>>): GeocoderAnswer
}

/**
 * The geocoder's connection (ADR 0014): the server while it answers, the phone's own search when
 * it doesn't (or when offline mode is on) and a downloaded region has a search index. Everything
 * else goes to the server as before.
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
    private val nowMs: () -> Long = System::currentTimeMillis,
    /** The server set: one that gave no answer says nothing of the next one set. */
    private val serverOf: () -> String = { "" },
) : Http {
    /** Until when the server counts as not answering searches, per server. */
    private val serverDownUntil = java.util.concurrent.ConcurrentHashMap<String, Long>()

    override suspend fun postJson(path: String, body: String): HttpResponse = online.postJson(path, body)

    override suspend fun getBytes(pathAndQuery: String, maxBytes: Int): ByteArray? = online.getBytes(pathAndQuery, maxBytes)

    /** Whether the next search will be answered by the phone (without asking the server first). */
    fun answersOnPhone(): Boolean = hasIndex() && (offlineFirst() || nowMs() < (serverDownUntil[serverOf()] ?: 0L))

    override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse {
        if (!isSearch(path) || !hasIndex()) return online.get(path, query)
        if (offlineFirst()) return phone(path, query)
        val key = serverOf()
        if (nowMs() < (serverDownUntil[key] ?: 0L)) return phone(path, query)
        server(path, query)?.let {
            serverDownUntil.remove(key)
            return it
        }
        serverDownUntil[key] = nowMs() + SERVER_DOWN_MS
        return phone(path, query)
    }

    private fun isSearch(path: String) = path == "/api/search/api" || path == "/api/search/reverse"

    private suspend fun phone(path: String, query: List<Pair<String, String>>): HttpResponse = withContext(searchThread) {
        val answer = engine.answer(path.removePrefix("/api/search"), query)
        HttpResponse(answer.status, answer.body, local = true)
    }

    /** The server's answer if it gives one in time and it is a geocoder's; null otherwise. */
    private suspend fun server(path: String, query: List<Pair<String, String>>): HttpResponse? {
        val answer = try {
            withTimeoutOrNull(PATIENCE_MS) { online.get(path, query) }
        } catch (_: ApiException) {
            null
        }
        return answer?.takeIf(::fromGeocoder)
    }

    /**
     * Whether this is the geocoder's word: its FeatureCollection, or its 400 with a message (a
     * request it refuses, which the phone would refuse too). Not a gateway's error page, a
     * proxy's "blocked" or some JSON a box in between made up.
     */
    private fun fromGeocoder(answer: HttpResponse): Boolean {
        if (!answer.ok && answer.status != 400) return false
        if (!answer.body.trimStart().startsWith("{")) return false
        val top = runCatching { Json.parseToJsonElement(answer.body) as? JsonObject }.getOrNull() ?: return false
        return if (answer.ok) {
            (top["type"] as? JsonPrimitive)?.content == "FeatureCollection" && top["features"] is JsonArray
        } else {
            (top["message"] as? JsonPrimitive)?.isString == true
        }
    }

    companion object {
        /** Searches on the phone read files and compute: a few at a time, not on every thread there is. */
        private val searchThread = Dispatchers.IO.limitedParallelism(2)

        /** How long the server may take when the phone could answer itself. */
        const val PATIENCE_MS = RoutingHttp.PATIENCE_MS

        /** How long the phone answers first after the server gave no answer. */
        const val SERVER_DOWN_MS = RoutingHttp.SERVER_DOWN_MS
    }
}
