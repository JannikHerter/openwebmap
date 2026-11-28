package org.openwebmap.app.core.offline

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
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
 * The router's connection: the server while it can be reached, the phone's own engine when it
 * can't (or when offline mode is on) and a downloaded region covers the trip. Everything that
 * is no routing request goes to the server as before.
 */
class RoutingHttp(
    private val online: Http,
    /** The regions on the phone, and where a region's routing tiles are (null: not there). */
    private val regions: () -> List<OfflineRegion>,
    private val tilesOf: (OfflineRegion) -> File?,
    private val engine: RouteEngine,
    /** Offline mode is on, or Android reports no connection: don't wait for a timeout. */
    private val offlineFirst: () -> Boolean,
) : Http {
    override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse = online.get(path, query)

    override suspend fun getBytes(pathAndQuery: String, maxBytes: Int): ByteArray? = online.getBytes(pathAndQuery, maxBytes)

    private suspend fun offline(path: String, body: String): HttpResponse? {
        if (!path.startsWith("/api/route/")) return null
        val region = regionFor(regions(), requestPoints(body)) ?: return null
        val tiles = tilesOf(region) ?: return null
        return withContext(Dispatchers.Default) { engine.answer(tiles, path, body) }
    }

    override suspend fun postJson(path: String, body: String): HttpResponse {
        if (offlineFirst()) offline(path, body)?.let { return it }
        return try {
            online.postJson(path, body)
        } catch (e: ApiException) {
            // no answer from the server: the phone's own, if it has the region
            offline(path, body) ?: throw e
        }
    }
}
