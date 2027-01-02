package org.openwebmap.app.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.brotli.BrotliInterceptor
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.BackgroundSearch
import org.openwebmap.app.core.api.FileDownloads
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import org.openwebmap.app.core.api.SLOW_SEARCH_TIMEOUT_MS
import org.openwebmap.app.core.api.SlowSearch
import org.openwebmap.app.core.offline.AreaRange
import org.openwebmap.app.core.offline.AreaRanges
import org.openwebmap.app.core.offline.RangeRefused
import org.openwebmap.app.map.ArchiveVersions
import java.io.IOException
import java.io.OutputStream
import java.util.concurrent.TimeUnit
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Answers larger than this aren't read (the largest we expect, flow shapes, is ~1 MB). */
private const val MAX_BODY_BYTES = 16L * 1024 * 1024

/** The part of a file a server says it sends (`Content-Range: bytes 5-9/10`). */
internal data class ContentRange(val start: Long, val end: Long, /** null: a star there, the server doesn't say. */ val total: Long?)

internal fun contentRange(header: String?): ContentRange? {
    val m = Regex("^bytes (\\d+)-(\\d+)/(\\d+|\\*)$").find(header.orEmpty().trim()) ?: return null
    val start = m.groupValues[1].toLongOrNull() ?: return null
    val end = m.groupValues[2].toLongOrNull() ?: return null
    if (end < start) return null
    return ContentRange(start, end, m.groupValues[3].toLongOrNull())
}

/** How long a public transport plan may take (the server's own budget, and some). */
private const val TRANSIT_PLAN_TIMEOUT_S = 45L

/** The tile archives a range of bytes may be asked of (the terrain, for contour lines). */
private val RANGE_PATH = Regex("^/tiles/[a-z0-9-]+\\.pmtiles$")

/** The path of the configured server's address ("" for https://example.org, "/maps" for …/maps). */
internal fun basePath(serverUrl: String): String = serverUrl.toHttpUrlOrNull()?.encodedPath?.trimEnd('/').orEmpty()

/** Whether a URL is on the configured server: same scheme, host and port. */
fun onServer(url: okhttp3.HttpUrl, serverUrl: String): Boolean {
    val server = serverUrl.toHttpUrlOrNull() ?: return false
    return url.scheme == server.scheme && url.host == server.host && url.port == server.port
}

/**
 * The HTTP client for the map's tiles (MapLibre brings its own otherwise).
 * Like the API client it follows no redirects, and it refuses any address that is not on the
 * configured server: a redirect or a tampered style must not send the area someone looks at
 * to a third party (ADR 0004). An archive's range from another build than its URL names
 * (`?v=`, see `ArchiveVersions`) is refused, so MapLibre never caches it among the old one's.
 */
fun mapHttpClient(serverUrl: () -> String, archives: ArchiveVersions? = null): OkHttpClient = OkHttpClient.Builder()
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

/** The query parameter that names an archive's build in the style (`basemap.pmtiles?v=…`). */
const val ARCHIVE_TOKEN = "v"

/**
 * UI work that was queued for one gateway. Child requests inherit this even when they
 * suspend or run on another dispatcher. Check the actual URL as well as the setting:
 * both can change between starting a worker and sending a follow-up request.
 */
internal class RequestServer(val url: String) : AbstractCoroutineContextElement(Key) {
    companion object Key : CoroutineContext.Key<RequestServer>
}

/** A Wi-Fi-only region file must use this network, even on a connection retry. */
internal data class DownloadNetwork(val network: android.net.Network) : AbstractCoroutineContextElement(Key) {
    companion object Key : CoroutineContext.Key<DownloadNetwork>
}

/**
 * Requests to the configured server. Every request has a deadline, so a hanging backend shows
 * an error with "Try again" instead of a spinner forever (the web app's 15 s).
 */
class OkHttpApi(private val baseUrl: () -> String) : Http, FileDownloads, AreaRanges {
    private val client = OkHttpClient.Builder()
        .callTimeout(15, TimeUnit.SECONDS)
        // the gateway is one origin: a redirect elsewhere is not ours to follow
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    // Photos, place cards and background refreshes can occupy all five slots for our one host.
    // Interactive requests get their own five, sharing the connections, timeouts and redirect rules.
    private val foreground by lazy {
        client.newBuilder().dispatcher(okhttp3.Dispatcher().apply { maxRequestsPerHost = 5 }).build()
    }

    // For the zones file: the server has a Brotli copy, half the size of gzip. Not for every
    // request: the interceptor also asks for compression of a Range, which must stay byte-exact.
    private val brotli by lazy { client.newBuilder().addInterceptor(BrotliInterceptor).build() }

    // A held GET shouldn't take a slot from other calls. The relay can wait 12 s,
    // longer than OkHttp's default 10 s read timeout. Keep the 15 s call deadline.
    private val liveViewer by lazy {
        client.newBuilder().dispatcher(okhttp3.Dispatcher()).readTimeout(15, TimeUnit.SECONDS).build()
    }

    // Leave room for all route probes and up to two labels. Don't spend their timeouts waiting
    // behind the primary comparison or label when other requests already occupy the remaining slots.
    override fun canOverlapAlternatives(probes: Int): Boolean =
        foreground.dispatcher.run { runningCallsCount() + probes <= maxRequestsPerHost } &&
            client.dispatcher.run { runningCallsCount() + 2 <= maxRequestsPerHost }

    private suspend fun checkServer(base: String) {
        val context = currentCoroutineContext()
        val expected = context[RequestServer] ?: return
        context.ensureActive()
        if (expected.url != base || expected.url != baseUrl()) throw CancellationException("Request belongs to a previous server")
    }

    private suspend fun url(path: String, query: List<Pair<String, String>>, base: String = baseUrl()): okhttp3.HttpUrl {
        checkServer(base)
        if (base.isEmpty()) throw ApiException("no server set")
        val builder = "$base$path".toHttpUrlOrNull()?.newBuilder() ?: throw ApiException("bad server address")
        for ((k, v) in query) builder.addQueryParameter(k, v)
        return builder.build()
    }

    override val serverUrl: String get() = baseUrl()

    override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse =
        getFromServer(path, query, serverUrl)

    override suspend fun getFromServer(path: String, query: List<Pair<String, String>>, server: String, preferAsync: Boolean): HttpResponse {
        val via = when (path) {
            "/api/search/api", "/api/search/reverse", "/api/search/brand", "/api/search/along" -> foreground
            // Only the selected card. A list can request dozens of brief thumbnails.
            "/api/places/v1/media" -> if (query.any { it.first == "brief" }) client else foreground
            "/api/transit/v6/plan", "/api/transit/v1/reach" -> planClient
            else -> if (path.startsWith("/api/places/v1/live/")) liveViewer else client
        }
        val request = Request.Builder().url(url(path, query, server)).header("Accept", "application/json")
        if (preferAsync) request.header("Prefer", "respond-async")
        return execute(request.build(), via)
    }

    override suspend fun getLines(path: String, query: List<Pair<String, String>>, onFirst: suspend (String) -> Unit): HttpResponse = coroutineScope {
        val request = Request.Builder().url(url(path, query)).header("Accept", "application/jsonl, application/json").build()
        val first = CompletableDeferred<String?>()
        // (a failure later on must not stop what is done with the first line)
        val whole = async {
            try {
                Result.success(execute(request, planClient, first::complete))
            } catch (e: ApiException) {
                Result.failure(e)
            } finally {
                first.complete(null)
            }
        }
        first.await()?.let { onFirst(it) }
        whole.await().getOrThrow()
    }

    override suspend fun postJson(path: String, body: String): HttpResponse {
        val request = Request.Builder().url(url(path, emptyList())).post(body.toRequestBody("application/json".toMediaType()))
        // the gateway's queue for these (infra/caddy/Caddyfile); an older one ignores the header
        currentCoroutineContext()[BackgroundSearch]?.let { request.header("X-Owm-Lane", it.lane) }
        return execute(request.build(), clientFor(path))
    }

    /** The client a POST to `path` goes through: its slots and its deadlines. */
    internal suspend fun clientFor(path: String): OkHttpClient = when {
        currentCoroutineContext()[BackgroundSearch] != null -> backgroundSearches
        path == "/api/route/route" && currentCoroutineContext()[SlowSearch] != null -> slowSearches
        path == "/api/route/route" || path == "/api/route/optimized_route" -> foreground
        else -> client
    }

    override suspend fun send(method: String, path: String, body: String?, bearer: String?, server: String?): HttpResponse {
        val builder = Request.Builder().url(url(path, emptyList(), server ?: baseUrl())).header("Accept", "application/json")
            .method(method, body?.toRequestBody("application/json".toMediaType()))
        // (never in a log or an error: it is what lets one write and end a share)
        if (bearer != null) builder.header("Authorization", "Bearer $bearer")
        return execute(builder.build(), if (path == "/tiles/lez.geojson") brotli else client)
    }

    override suspend fun postJsonToServer(path: String, body: String, server: String): HttpResponse =
        send("POST", path, body, server = server)

    override suspend fun getBytes(pathAndQuery: String, maxBytes: Int, server: String?): ByteArray? {
        val base = baseUrl()
        checkServer(base)
        if (server != null && server != base) return null
        // a path of ours on the configured server, nothing a server's answer could turn elsewhere
        if (base.isEmpty() || !pathAndQuery.startsWith("/api/")) return null
        // … also after the address is read as a URL (`%2e%2e` is `..` to a server)
        val url = "$base$pathAndQuery".toHttpUrlOrNull()?.takeIf {
            onServer(it, base) && it.pathSegments.none { s -> s == "." || s == ".." || s.contains('/') || s.contains('\\') } &&
                // the only bytes asked for are photos of the places service's image proxy and its
                // forecast pictures (under the server's own path, if it has one: https://example.org/maps)
                listOf("image", "weather-map").any { kind -> it.encodedPath.startsWith(basePath(base) + "/api/places/v1/$kind/") } && !it.encodedPath.contains("%2e", ignoreCase = true) && !it.encodedPath.contains("%2f", ignoreCase = true)
        } ?: return null
        return suspendCancellableCoroutine { cont ->
            val call = client.newCall(Request.Builder().url(url).build())
            cont.invokeOnCancellation { call.cancel() }
            call.enqueue(
                object : Callback {
                    override fun onFailure(call: Call, e: IOException) {
                        if (cont.isActive) cont.resume(null)
                    }

                    override fun onResponse(call: Call, response: Response) {
                        val bytes = try {
                            response.use {
                                val source = it.body?.source()
                                if (!it.isSuccessful || source == null || source.request(maxBytes.toLong() + 1)) null
                                else source.readByteArray()
                            }
                        } catch (_: IOException) {
                            null
                        }
                        if (cont.isActive) cont.resume(bytes)
                    }
                },
            )
        }
    }

    override suspend fun getRange(path: String, offset: Long, length: Int): ByteArray? {
        val base = baseUrl()
        checkServer(base)
        if (base.isEmpty() || length <= 0 || length > 16 * 1024 * 1024 || !RANGE_PATH.matches(path)) return null
        val url = "$base$path".toHttpUrlOrNull()?.takeIf { onServer(it, base) } ?: return null
        val last = offset + length - 1
        val request = Request.Builder().url(url).header("Range", "bytes=$offset-$last").build()
        return suspendCancellableCoroutine { cont ->
            val call = client.newCall(request)
            cont.invokeOnCancellation { call.cancel() }
            call.enqueue(
                object : Callback {
                    override fun onFailure(call: Call, e: IOException) {
                        if (cont.isActive) cont.resume(null)
                    }

                    override fun onResponse(call: Call, response: Response) {
                        val bytes = try {
                            response.use {
                                // only the part asked for: a server that ignores the range would send the whole archive
                                val range = contentRange(it.header("Content-Range"))
                                val source = it.body?.source()
                                if (it.code != 206 || range == null || range.start != offset || source == null) null
                                else source.readByteArray(minOf(length.toLong(), range.end - range.start + 1))
                            }
                        } catch (_: IOException) {
                            null
                        }
                        if (cont.isActive) cont.resume(bytes)
                    }
                },
            )
        }
    }

    /** No deadline for the whole call (a region is hundreds of MB), but none of its reads may hang. */
    private val downloads by lazy {
        client.newBuilder().callTimeout(0, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build()
    }

    /** The address of an offline file of the server `server` (the one set now), or null for anything else. */
    private fun offlineUrl(path: String, server: String?): okhttp3.HttpUrl? {
        val base = baseUrl()
        // the server the file's part is of: another one's bytes are not put behind it
        if (server != null && server != base) return null
        if (base.isEmpty() || !path.startsWith("/tiles/offline/") || path.contains("..")) return null
        // the address as it will be asked (`..` resolved): still one of the offline files
        return "$base$path".toHttpUrlOrNull()?.takeIf { onServer(it, base) && it.encodedPath.contains("/tiles/offline/") && !it.encodedPath.contains("..") }
    }

    /** Runs a transfer of `request` on the IO threads; stopping the download ends the transfer at once. */
    private suspend fun transferring(request: Request, transfer: (Call) -> Boolean): Boolean = coroutineScope {
        // A pooled connection may still be on mobile data after the default changed to Wi-Fi.
        val network = coroutineContext[DownloadNetwork]?.network
        val client = if (network == null) downloads else downloads.newBuilder()
            .connectionPool(okhttp3.ConnectionPool(0, 1, TimeUnit.SECONDS))
            .socketFactory(network.socketFactory)
            .dns(object : okhttp3.Dns {
                override fun lookup(hostname: String) = network.getAllByName(hostname).toList()
            })
            .build()
        val call = client.newCall(request)
        // stopping the download ends the transfer at once (its blocking read fails); this
        // function still only returns when the file below is closed
        val watcher = launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                awaitCancellation()
            } finally {
                call.cancel()
            }
        }
        try {
            withContext(Dispatchers.IO) { transfer(call) }
        } finally {
            watcher.cancel()
        }
    }

    override suspend fun download(path: String, to: java.io.File, bytes: Long, server: String?, onProgress: (Long) -> Unit): Boolean {
        val url = offlineUrl(path, server) ?: return false
        val have = if (to.exists()) to.length() else 0L
        val request = Request.Builder().url(url).apply { if (have > 0) header("Range", "bytes=$have-") }.build()
        return transferring(request) { transfer(it, to, have, bytes, onProgress) }
    }

    override suspend fun downloadPacked(path: String, to: java.io.File, bytes: Long, packedBytes: Long, server: String?, onProgress: (Long) -> Unit): Boolean {
        val url = offlineUrl(path, server) ?: return false
        val note = resumeNote(to)
        val whole = Unpacked(bytes, packedBytes)
        // checked to its last member's CRC before: nothing to do (a part of full length without
        // that note may have been cut in the last member's trailer: it comes again)
        if (readResume(note) == whole && to.length() == bytes) return true
        // on from the end of the last whole member, if the part has all of it; else from the start
        val at = readResume(note)?.takeIf { it.bytes in 1..bytes && it.packed in 1..packedBytes && to.length() >= it.bytes } ?: Unpacked(0, 0)
        // (what is behind it is of a member that didn't arrive whole: it comes again)
        try {
            cutTo(to, at.bytes)
        } catch (_: IOException) {
            return false
        }
        if (at.bytes == 0L) note.delete()
        val request = Request.Builder().url(url)
            // the bytes as they are on the server: nobody on the way packs or unpacks them
            .header("Accept-Encoding", "identity")
            .apply { if (at.packed > 0) header("Range", "bytes=${at.packed}-") }
            .build()
        return transferring(request) { unpack(it, to, note, at, whole, onProgress) }
    }

    /** A gap in an offline file. Never accept a whole-file fallback for a partial range:
     * those bytes may be well beyond what was offered on mobile data. */
    override suspend fun downloadRange(
        path: String,
        server: String,
        range: AreaRange,
        out: OutputStream,
        onMember: (Long, Long) -> Unit,
    ): Boolean {
        val url = offlineUrl(path, server) ?: return false
        val partial = range.start > 0 || range.end != range.total
        val request = Request.Builder().url(url.newBuilder().addQueryParameter("layout", "1").build())
            .header("Accept-Encoding", "identity")
            .apply { if (partial) header("Range", "bytes=${range.start}-${range.end - 1}") }
            .build()
        return transferring(request) { call ->
            try {
                call.execute().use { response ->
                    if (response.code >= 500 || response.code == 429 || server != baseUrl()) return@use false
                    if (response.header("X-Corridor-Layout") != range.tag) throw RangeRefused()
                    if (partial) {
                        val expected = ContentRange(range.start, range.end - 1, range.total)
                        if (response.code != 206 || contentRange(response.header("Content-Range")) != expected) throw RangeRefused()
                    } else if (response.code != 200) throw RangeRefused()
                    val body = response.body ?: throw RangeRefused()
                    if (body.contentLength() != range.end - range.start ||
                        !response.header("Content-Encoding", "identity").equals("identity", true)
                    ) throw RangeRefused()
                    val input = body.byteStream()
                    if (!range.packed) return@use input.copyTo(out, 256 * 1024) == range.end - range.start
                    val from = Unpacked(range.startBytes, range.start)
                    val end = Unpacked(range.endBytes, range.end)
                    unpackMembers(input, out, from, end, onMember = { onMember(it.bytes, it.packed) }) == end
                }
            } catch (_: BadPack) {
                throw RangeRefused()
            } catch (e: RangeRefused) {
                throw e
            } catch (_: IOException) {
                false
            }
        }
    }

    /** Not the file the list named (another size): nothing of it is kept, the next try starts anew. */
    private fun refuse(to: java.io.File): Boolean {
        to.delete()
        return false
    }

    private fun transfer(call: Call, to: java.io.File, have: Long, bytes: Long, onProgress: (Long) -> Unit): Boolean = try {
        call.execute().use { response ->
            // "nothing from there on": right if the file is complete, else it is another file
            if (response.code == 416) return if (have == bytes) true else refuse(to)
            if (!response.isSuccessful) return false
            val body = response.body ?: return false
            // a server that ignores the range sends the whole file: start over
            val append = response.code == 206 && have > 0
            if (response.code == 206) {
                // a part: the one that was asked for (from the beginning, if none was), of a
                // file of the size the list says
                // … to the file's end: all that is left of it, and nothing else
                val range = contentRange(response.header("Content-Range")) ?: return refuse(to)
                if (range.start != have || range.end != bytes - 1 || (range.total != null && range.total != bytes)) return refuse(to)
            }
            val announced = body.contentLength()
            if (announced >= 0 && announced != bytes - (if (append) have else 0L)) return refuse(to)
            val whole = java.io.FileOutputStream(to, append).use { out ->
                var done = if (append) have else 0L
                val buffer = ByteArray(256 * 1024)
                val input = body.byteStream()
                var lastReport = 0L
                while (true) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    // more than the file has: not written, however much room there is
                    if (done + n > bytes) return@use false
                    out.write(buffer, 0, n)
                    done += n
                    if (done - lastReport >= 1024 * 1024) {
                        lastReport = done
                        onProgress(done)
                    }
                }
                onProgress(done)
                true
            }
            if (whole) true else refuse(to)
        }
    } catch (_: IOException) {
        false
    }

    /** Not the packed file the list named, or a damaged one: nothing of it is kept, the next try starts anew. */
    private fun refusePacked(to: java.io.File, note: java.io.File): Boolean {
        note.delete()
        return refuse(to)
    }

    private fun unpack(call: Call, to: java.io.File, note: java.io.File, at: Unpacked, whole: Unpacked, onProgress: (Long) -> Unit): Boolean = try {
        call.execute().use { response ->
            // "nothing from there on": only asked while some of the file is missing
            if (response.code == 416) return refusePacked(to, note)
            if (!response.isSuccessful) return false
            val body = response.body ?: return false
            var from = at
            if (response.code == 206) {
                // the rest of the packed file from where it was asked, and nothing else
                val range = contentRange(response.header("Content-Range")) ?: return refusePacked(to, note)
                if (range.start != at.packed || range.end != whole.packed - 1 || (range.total != null && range.total != whole.packed)) return refusePacked(to, note)
            } else if (at.packed > 0) {
                // a server that ignores the range sends the whole packed file: the file starts over
                cutTo(to, 0)
                note.delete()
                from = Unpacked(0, 0)
            }
            val announced = body.contentLength()
            if (announced >= 0 && announced != whole.packed - from.packed) return refusePacked(to, note)
            var lastReport = from.bytes
            val end = java.io.FileOutputStream(to, true).use { out ->
                unpackMembers(
                    body.byteStream(), out, from, whole,
                    // (written to the file before the note says it is there)
                    onMember = { writeResume(note, it) },
                    onOutput = { done ->
                        if (done - lastReport >= 1024 * 1024) {
                            lastReport = done
                            onProgress(done)
                        }
                    },
                )
            }
            if (end != whole) return refusePacked(to, note)
            // (the note now says "complete, checked": it goes when the part becomes the file)
            onProgress(end.bytes)
            true
        }
    } catch (_: BadPack) {
        refusePacked(to, note)
    } catch (_: IOException) {
        false
    }

    /**
     * For a far ride or walk ([SlowSearch]): the router sends nothing until it has the whole
     * answer. The others' 15 s for the call, and OkHttp's 10 s for a read (the wait for the
     * answer's first byte), would give up on routes the server finds. With slots of their own:
     * a far ride must not keep a search or a place card waiting that long.
     */
    private val slowSearches by lazy {
        client.newBuilder().dispatcher(okhttp3.Dispatcher().apply { maxRequestsPerHost = 5 })
            .callTimeout(SLOW_SEARCH_TIMEOUT_MS, TimeUnit.MILLISECONDS).readTimeout(SLOW_SEARCH_TIMEOUT_MS, TimeUnit.MILLISECONDS).build()
    }

    /**
     * For public transport plans: the transit service finds the walks first, then MOTIS has 20 s
     * of its own, then the walks are checked for steps. The others' 15 s for the call (and
     * OkHttp's 10 s for a read, the wait for the answer's first byte among them) would give up
     * on plans the server finds.
     */
    private val planClient by lazy {
        foreground.newBuilder().callTimeout(TRANSIT_PLAN_TIMEOUT_S, TimeUnit.SECONDS).readTimeout(TRANSIT_PLAN_TIMEOUT_S, TimeUnit.SECONDS).build()
    }

    /** With slots of their own: waiting for the gateway, they must not keep an opened route, near or far, from being asked. */
    private val backgroundSearches by lazy {
        slowSearches.newBuilder().dispatcher(okhttp3.Dispatcher().apply { maxRequestsPerHost = 5 }).build()
    }

    /** [onFirst] gets the first of two lines (see [getLines]), which is not in the response then. */
    private suspend fun execute(request: Request, via: OkHttpClient = client, onFirst: ((String) -> Unit)? = null): HttpResponse = suspendCancellableCoroutine { cont ->
        val call = via.newCall(request)

        cont.invokeOnCancellation { call.cancel() }
        call.enqueue(
            object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (cont.isActive) cont.resumeWithException(ApiException(e.message ?: "request failed", e))
                }

                override fun onResponse(call: Call, response: Response) {
                    val result = try {
                        response.use {
                            val source = it.body?.source()
                            val text = if (source == null) "" else {
                                if (onFirst != null && it.header("Content-Type")?.startsWith("application/jsonl") == true) onFirst(source.readUtf8LineStrict(MAX_BODY_BYTES))
                                if (source.request(MAX_BODY_BYTES + 1)) throw IOException("answer too large")
                                source.readUtf8()
                            }
                            HttpResponse(it.code, text, missingTraffic = it.header("X-Owm-Traffic-Missing"))
                        }
                    } catch (e: IOException) {
                        if (cont.isActive) cont.resumeWithException(ApiException(e.message ?: "request failed", e))
                        return
                    }
                    if (cont.isActive) cont.resume(result)
                }
            },
        )
    }
}
