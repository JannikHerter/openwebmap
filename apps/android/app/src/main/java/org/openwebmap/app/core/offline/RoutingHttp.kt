package org.openwebmap.app.core.offline

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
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
    /** Until when the server counts as not answering. */
    @Volatile
    private var serverDownUntil = 0L

    override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse = online.get(path, query)

    override suspend fun getBytes(pathAndQuery: String, maxBytes: Int): ByteArray? = online.getBytes(pathAndQuery, maxBytes)

    /** The routing tiles the phone can answer this request from; null if it can't. */
    private fun tilesFor(path: String, body: String): File? {
        if (!path.startsWith("/api/route/")) return null
        val region = regionFor(regions(), requestPoints(body)) ?: return null
        return tilesOf(region)
    }

    override suspend fun postJson(path: String, body: String): HttpResponse {
        // no region for it: the server's answer, or its failure, whatever it is
        val tiles = tilesFor(path, body) ?: return online.postJson(path, body)
        suspend fun phone() = withContext(Dispatchers.Default) { engine.answer(tiles, path, body) }.let { HttpResponse(it.status, it.body, local = true) }
        if (offlineFirst() || nowMs() < serverDownUntil) return phone()
        val answer = try {
            withTimeoutOrNull(PATIENCE_MS) { online.postJson(path, body) }
        } catch (_: ApiException) {
            null
        }
        // a router's answers are JSON, also its "no route" (a 400): those are the server's word
        if (answer != null && answer.status < 500 && answer.body.trimStart().startsWith("{")) return answer
        serverDownUntil = nowMs() + SERVER_DOWN_MS
        return phone()
    }

    companion object {
        /** How long the server may take when the phone could answer itself. */
        const val PATIENCE_MS = 5_000L

        /** How long the phone is asked first after the server gave no answer. */
        const val SERVER_DOWN_MS = 60_000L
    }
}
