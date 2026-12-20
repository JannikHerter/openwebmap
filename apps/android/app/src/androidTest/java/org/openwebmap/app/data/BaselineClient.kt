package org.openwebmap.app.data

import okhttp3.OkHttpClient
import okhttp3.Response
import org.openwebmap.app.map.ArchiveVersions
import java.io.IOException

// Original client from a8fbd7a31 for the temporary Android UI A/B.
fun baselineMapHttpClient(serverUrl: () -> String, archives: ArchiveVersions? = null): OkHttpClient = OkHttpClient.Builder()
    .followRedirects(false)
    .followSslRedirects(false)
    // a PMTiles archive is read in many small range requests to one host
    .dispatcher(okhttp3.Dispatcher().apply { maxRequestsPerHost = 20 })
    .addInterceptor { chain ->
        val request = chain.request()
        if (!onServer(request.url, serverUrl())) throw IOException("map request outside the configured server")
        val token = request.url.queryParameter(ARCHIVE_TOKEN)
        val range = request.header("Range")
        val shields = archives?.takeIf { token != null && range != null && request.url.encodedPath.endsWith(ArchiveVersions.SHIELDS_PATH) }
        val shieldHeader = shields != null && range?.startsWith("bytes=0-") == true
        val response = try {
            chain.proceed(request)
        } catch (e: IOException) {
            // A cancelled prefetch while panning says nothing about the server. A failure
            // reading the archive's header leaves no shields anywhere, so use the basemap's.
            if (shieldHeader && !chain.call().isCanceled()) shields.shieldsUnavailable(request.url)
            throw e
        }
        val validRange = shields == null || response.isShieldRange(shieldHeader)
        // An error page can have an ETag of its own. A 416 can also be the
        // first sign that a new archive ends before the old directory expects.
        val checkVersion = (validRange && (response.isSuccessful || response.code == 304)) ||
            (response.code == 416 && pastEnd(range, response.header("Content-Range")))
        if (archives != null && token != null && checkVersion && request.url.encodedPath.endsWith(".pmtiles") &&
            !archives.accepts(request.url, token, response.header("ETag"))
        ) {
            response.close()
            throw IOException("the tile archive ${request.url.encodedPath} changed on the server")
        }
        if (shields != null && !validRange) {
            // One busy tile server should not restyle both maps. Let MapLibre retry
            // this range, and keep the error page's ETag out of the archive versions.
            if (!shieldHeader && (response.code == 408 || response.code == 429 || response.code in 500..599)) {
                return@addInterceptor response
            }
            response.close()
            if (!chain.call().isCanceled()) shields.shieldsUnavailable(request.url)
            throw IOException("the server did not supply a range of its road shield archive")
        }
        response
    }
    .build()

// A 416 for a single range beyond the archive's last byte has Content-Range: bytes */N.
private fun pastEnd(range: String?, contentRange: String?): Boolean {
    val actual = Regex("""bytes \*/(\d+)""").matchEntire(contentRange.orEmpty().trim()) ?: return false
    val size = actual.groupValues[1].toLongOrNull() ?: return false
    val requested = Regex("""bytes=(\d+)-(\d*)""").matchEntire(range.orEmpty().trim()) ?: return false
    val start = requested.groupValues[1].toLongOrNull() ?: return false
    val end = requested.groupValues[2]
    return size > 0 && start >= size && (end.isEmpty() || (end.toLongOrNull() ?: return false) >= start)
}

// A custom server can send an entire file or even a 206 range of its HTML app shell for
// a missing archive. Check the PMTiles v3 signature once, without consuming the header.
private fun Response.isShieldRange(header: Boolean): Boolean = when (code) {
    304 -> true
    206 -> !header || try {
        peekBody(8).string() == "PMTiles\u0003"
    } catch (_: IOException) {
        false
    }
    else -> false
}
