package org.openwebmap.app.map

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Timeout
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.contours.ContourTiles
import org.openwebmap.app.core.contours.DemSource
import org.openwebmap.app.core.contours.contourVectorTile
import org.openwebmap.app.core.contours.decodeTerrarium
import org.openwebmap.app.core.geo.COARSER_TILE
import org.openwebmap.app.core.geo.NamedTiles
import org.openwebmap.app.core.geo.PmTilesException
import org.openwebmap.app.core.geo.PmTilesReader
import org.openwebmap.app.core.geo.servedRegion
import java.io.IOException
import java.net.URLEncoder

/*
 * The contour lines for MapLibre Native. The web app registers maplibre-contour's protocol
 * (map/contours.ts). Native has no custom protocols, so a plain vector source asks for the
 * tiles at an address that does not exist, and the map's HTTP client answers it itself.
 *
 * Not a CustomGeometrySource: its workers hand tiles over JNI while removing the source frees
 * the reference they use, which aborts the app. Not a CustomVectorSource either (13.8.0): it
 * loses a tile that is still loading when the map zooms past the source's last zoom.
 */

private const val CONTOUR_HOST = "contours.invalid"

/** The contour tiles of a server, for a map whose requests go through [ContourCalls]. */
fun contourTilesUrl(serverUrl: String) = "https://$CONTOUR_HOST/{z}/{x}/{y}?server=${URLEncoder.encode(serverUrl, "UTF-8")}"

/** The terrain tiles (terrarium WebP or PNG) of the server, by name or out of its archive, decoded. */
fun terrainDem(http: Http, named: NamedTiles?): DemSource {
    val archive = PmTilesReader { offset, length -> http.getRange("/tiles/terrain.pmtiles", offset, length) }
    val options = BitmapFactory.Options().apply {
        inPreferredConfig = Bitmap.Config.ARGB_8888
        // the colours are numbers: nothing may scale or blend them
        inPremultiplied = false
        inScaled = false
    }
    return DemSource { z, x, y ->
        val bytes = when {
            named == null -> archive.tile(z, x, y)
            z !in named.minZoom..named.maxZoom -> null
            else -> (http.getTile("${named.path}/$z/$x/$y") ?: throw PmTilesException("no answer for terrain tile $z/$x/$y"))
                .takeUnless { it.isEmpty() || it.contentEquals(COARSER_TILE) }
        } ?: return@DemSource null
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: throw PmTilesException("terrain tile $z/$x/$y not an image")
        try {
            val pixels = IntArray(bitmap.width * bitmap.height)
            bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
            decodeTerrarium(pixels, bitmap.width, bitmap.height)
        } finally {
            bitmap.recycle()
        }
    }
}

/** The map's HTTP client: computes the tiles of [contourTilesUrl], the rest goes to [client]. */
class ContourCalls(private val client: Call.Factory, private val terrain: (NamedTiles?) -> DemSource) : Call.Factory {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    // each tile holds up to nine terrain tiles of 1 MB
    private val inFlight = Semaphore(4)
    private var kept: Pair<Pair<String, NamedTiles?>, ContourTiles>? = null

    override fun newCall(request: Request): Call =
        if (request.url.host == CONTOUR_HOST) TileCall(request) else client.newCall(request)

    /** Kept while it is the server and its build of the tiles by name: the tiles' caches, and the archive's header. */
    @Synchronized
    private fun tilesOf(server: String): ContourTiles {
        val from = server to servedRegion.value.tiles["terrain"]
        return kept?.takeIf { it.first == from }?.second ?: ContourTiles(terrain(from.second)).also { kept = from to it }
    }

    private suspend fun answer(request: Request): Response {
        // (terrain that can't be read fails the call: a failed tile, not an empty one)
        val tile = inFlight.withPermit {
            val (z, x, y) = request.url.pathSegments.map(String::toInt)
            contourVectorTile(tilesOf(request.url.queryParameter("server").orEmpty()).lines(z, x, y))
        }
        return Response.Builder().request(request).protocol(Protocol.HTTP_1_1).message("")
            .code(if (tile.isEmpty()) 204 else 200)
            .body(tile.toResponseBody("application/vnd.mapbox-vector-tile".toMediaType()))
            .build()
    }

    private inner class TileCall(private val request: Request) : Call {
        private val response = scope.async(start = CoroutineStart.LAZY) { answer(request) }

        @OptIn(ExperimentalCoroutinesApi::class)
        override fun enqueue(responseCallback: Callback) {
            response.invokeOnCompletion { e ->
                if (e == null) {
                    responseCallback.onResponse(this, response.getCompleted())
                } else {
                    responseCallback.onFailure(this, IOException("contour tile not computed", e))
                }
            }
            response.start()
        }

        override fun execute(): Response = runBlocking { response.await() }
        override fun cancel() = response.cancel()
        override fun isCanceled() = response.isCancelled
        override fun isExecuted() = response.isActive || response.isCompleted
        override fun request() = request
        override fun timeout(): Timeout = Timeout.NONE
        override fun clone(): Call = TileCall(request)
    }
}
