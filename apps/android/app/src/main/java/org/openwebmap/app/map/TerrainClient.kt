package org.openwebmap.app.map

import android.content.res.AssetManager
import android.net.Uri
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.net.toUri
import kotlinx.coroutines.runBlocking
import okhttp3.Request
import org.openwebmap.app.AppContainer
import org.openwebmap.app.core.geo.PmTilesReader
import org.openwebmap.app.core.model.MapLayers
import org.openwebmap.app.data.ARCHIVE_TOKEN
import org.openwebmap.app.data.contentRange
import java.util.concurrent.ConcurrentHashMap

/**
 * A local origin for MapLibre GL JS. Only scripts from the APK can run, and the WebView
 * itself has network access disabled. The map client enforces the same server, redirects
 * and archive versions as on the native map. Interception runs off the UI thread.
 */
internal class TerrainClient(
    private val assets: AssetManager,
    private val app: AppContainer,
    private val server: String,
    private val kind: MapStyleKind,
    private val language: String,
    private val layers: MapLayers,
    private val initialCamera: String,
    private val onView: (String) -> Unit,
    private val onFailure: () -> Unit,
) : WebViewClient() {
    private val archives = ConcurrentHashMap<String, PmTilesReader>()
    private val tiles = Regex("/tiles/([a-z-]+\\.pmtiles)(?:/(\\d+)/(\\d+)/(\\d+))?")
    private val imagery = Regex("/api/places/v1/imagery/(?:history/\\d+/)?\\d+/\\d+/\\d+")

    private var port: WebMessagePort? = null

    override fun onPageFinished(view: WebView, url: String) {
        val (local, remote) = view.createWebMessageChannel()
        port = local
        local.setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: WebMessagePort, message: WebMessage) {
                if (local !== this@TerrainClient.port) return
                val data = message.data ?: return
                if (data == "failed") onFailure() else onView(data)
            }
        })
        view.postWebMessage(WebMessage(initialCamera, arrayOf(remote)), STYLE_ORIGIN.toUri())
    }

    fun zoomBy(delta: Double) = port?.postMessage(WebMessage(delta.toString()))

    fun close() {
        port?.close()
        port = null
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
        val uri = request.url
        if (uri.scheme != "https" || uri.authority != "owm.invalid" || request.method != "GET") return missing()
        return try {
            serve(uri)
        } catch (_: Exception) {
            missing()
        }
    }

    private fun serve(uri: Uri): WebResourceResponse {
        val path = uri.path ?: return missing()
        if (".." in path) return missing()
        return when {
            path == "/index.html" -> WebResourceResponse("text/html", "utf-8", assets.open("terrain/index.html"))
            path in setOf("/terrain.mjs", "/maplibre-gl.mjs", "/maplibre-gl-worker.mjs") ->
                WebResourceResponse("text/javascript", "utf-8", assets.open("terrain$path"))
            path == "/style.json" -> {
                // WebView can only fetch bundled fonts through the local HTTPS origin.
                val style = assets.baseStyle(kind, layers, app.archiveVersions.useLocalShields(server))
                json(style.replace("asset://offline/fonts/", "$STYLE_ORIGIN/map-assets/fonts/").replace(STYLE_LANG, "name:$language"))
            }
            path.startsWith("/map-sprites/") -> {
                val type = if (path.endsWith(".png")) "image/png" else "application/json"
                WebResourceResponse(type, null, assets.open("offline/sprites/${uri.lastPathSegment}"))
            }
            path.startsWith("/map-assets/fonts/") ->
                WebResourceResponse("application/octet-stream", null, assets.open("offline/" + path.removePrefix("/map-assets/")))
            imagery.matches(path) -> {
                val request = Request.Builder().url("$server${uri.encodedPath}?${uri.encodedQuery}").build()
                app.mapHttp.newCall(request).execute().use { response ->
                    val body = response.body
                    if (!response.isSuccessful || body == null || body.source().request(2L * 1024 * 1024)) return missing()
                    WebResourceResponse(response.header("Content-Type"), null, body.bytes().inputStream())
                }
            }
            else -> tile(tiles.matchEntire(path)?.groupValues ?: return missing())
        }
    }

    // Serve TileJSON, then the tiles themselves. A WebView can't register Native's pmtiles://
    // protocol. Reuse the reader the contour lines use, including decompression of vector tiles.
    private fun tile(parts: List<String>): WebResourceResponse = runBlocking {
        val (_, name, z, x, y) = parts
        val archive = archives.computeIfAbsent(name) {
            val url = "$server/tiles/$name"
            val token = app.archiveVersions.token(url)
            PmTilesReader { offset, length ->
                if (length !in 1..16 * 1024 * 1024) return@PmTilesReader null
                val request = Request.Builder().url("$url?$ARCHIVE_TOKEN=$token")
                    .header("Range", "bytes=$offset-${offset + length - 1}").build()
                app.mapHttp.newCall(request).execute().use {
                    if (it.code != 206 || contentRange(it.header("Content-Range"))?.start != offset) null
                    else it.body?.source()?.readByteArray(length.toLong())
                }
            }
        }
        if (z.isEmpty()) {
            val h = archive.header()
            json("""{"tiles":["$STYLE_ORIGIN/tiles/$name/{z}/{x}/{y}"],"minzoom":${h.minZoom},"maxzoom":${h.maxZoom}}""")
        } else {
            val bytes = archive.tile(z.toInt(), x.toInt(), y.toInt()) ?: return@runBlocking missing()
            val type = if (name == "terrain.pmtiles") "image/webp" else "application/x-protobuf"
            WebResourceResponse(type, null, bytes.inputStream())
        }
    }

    private fun json(body: String) = WebResourceResponse("application/json", "utf-8", body.byteInputStream())
    private fun missing() = WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), null)

    override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
        onFailure()
        return true
    }
}
