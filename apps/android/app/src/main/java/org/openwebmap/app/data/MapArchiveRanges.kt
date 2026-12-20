package org.openwebmap.app.data

import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.EventListener
import okhttp3.Headers
import okhttp3.HttpUrl
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.ByteString
import okio.ByteString.Companion.encodeUtf8
import org.openwebmap.app.core.geo.PM_HEADER_BYTES
import org.openwebmap.app.map.ArchiveVersions
import java.io.IOException
import java.io.InterruptedIOException
import java.net.ProtocolException
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock
import kotlin.coroutines.resume

internal object InitialHeader

/** Overlap the first network trip with starting the renderer. These archives are common to
 * the online phone and car styles. No coordinates or optional layers, and no warm requests. */
internal suspend fun startMapHeaders(server: String, versions: ArchiveVersions, client: Call.Factory) = coroutineScope {
    for (name in listOf("basemap", "shields", "world-low", "overlays")) {
        val url = "$server/tiles/$name.pmtiles"
        val token = versions.firstToken(url) ?: continue
        val request = Request.Builder().url("$url?$ARCHIVE_TOKEN=$token").tag(InitialHeader)
            .header("Range", "bytes=0-${PM_HEADER_BYTES - 1}").build()
        launch {
            suspendCancellableCoroutine<Unit> { continuation ->
                val call = client.newCall(request)
                continuation.invokeOnCancellation { call.cancel() }
                call.enqueue(object : Callback {
                    override fun onFailure(call: Call, e: IOException) = continuation.resume(Unit)
                    override fun onResponse(call: Call, response: Response) {
                        response.close()
                        continuation.resume(Unit)
                    }
                })
            }
        }
    }
}

/**
 * Native reads the header, metadata, root directory and then a leaf before it can ask for a
 * tile. The first three usually fit in one small range. Keep it just for that burst, and
 * share an outstanding directory read between tiles. MapLibre still caches the exact ranges.
 */
internal class MapArchiveRanges(
    private val serverUrl: () -> String,
    private val archives: ArchiveVersions,
) : EventListener(), Interceptor {
    private val lock = ReentrantLock()
    private val changed = lock.newCondition()
    private class Read(var unclaimed: Boolean) { var result: Part? = null }
    private val reading = HashMap<Pair<HttpUrl, LongRange>, Read>()
    private val prefixes = object : LinkedHashMap<HttpUrl, Read>() {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<HttpUrl, Read>?) = size > 8
    }

    // Cancelling a waiting call must release its dispatcher slot even if the reader is stuck.
    override fun canceled(call: Call) = lock.withLock { changed.signalAll() }

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val token = request.url.queryParameter(ARCHIVE_TOKEN)
        if (token.isNullOrEmpty()) return chain.proceed(request)
        val server = serverUrl()
        val range = request.smallRange(server) ?: return chain.proceed(request)
        val key = request.url to range
        val initial = request.tag() === InitialHeader
        val mine = Read(initial)
        fun checkActive() {
            if (chain.call().isCanceled() || server != serverUrl()) throw IOException("map request no longer active")
        }
        val other = lock.withLock {
            val prefix = prefixes[request.url]
            if (initial && (prefix != null || key in reading)) throw IOException("header already requested")
            // Only the first Native request can claim an early header. Further probes always
            // go to the server, even under the same token.
            if (range == HEADER && prefix?.unclaimed != true) prefixes.remove(request.url)
            else prefix?.result?.reuse(request, range)?.let {
                if (range == HEADER) prefix.unclaimed = false
                return it
            }
            val active = reading.putIfAbsent(key, mine)
            if (active != null) {
                active.unclaimed = false
                // The reader already has its own OkHttp slot. No network I/O under this lock.
                try {
                    while (reading[key] === active) {
                        checkActive()
                        changed.await()
                    }
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                    throw InterruptedIOException()
                }
            }
            active
        }

        fun fetch(last: Long): Response {
            checkActive()
            val wider = last > range.last
            val wire = if (wider) request.newBuilder().header("Range", "bytes=0-$last").build() else request
            val response = chain.proceed(wire)
            // The outer shield check distinguishes a server ignoring Range from a busy one.
            if (!wider && response.code != 206 && request.url.encodedPath.endsWith(ArchiveVersions.SHIELDS_PATH)) return response
            if (!response.isSuccessful && !(wider && response.code in RANGE_ERRORS)) {
                return if (wider) response.newBuilder().request(request).build() else response
            }
            val part = try {
                response.use { it.part(range, last) }
            } catch (e: IOException) {
                // A custom server may only support the smaller range. Never expose an answer
                // to the larger request (including its error ETag) as one to the smaller.
                if (!wider || initial) throw e
                return fetch(range.last)
            }
            checkActive()
            if (part.range.end < range.last) {
                // A valid 206 clipped at EOF can identify a smaller replacement just like a
                // 416. Let the maps pick up its new token, but never hand out the short body.
                archives.accepts(request.url, token, part.headers["ETag"])
                throw IOException("archive ended before the requested range")
            }
            if (part.expires > 0) mine.result = part
            return part.answer(request, range)
        }
        if (other != null) {
            // A cancelled reader or an unshareable reply leaves us our own original request.
            checkActive()
            return other.result?.reuse(request, range) ?: fetch(range.last)
        }
        try {
            return fetch(if (range == HEADER) prefixBytes(request.url) - 1 else range.last)
        } finally {
            lock.withLock {
                reading.remove(key)
                if (range == HEADER && mine.result != null) prefixes[request.url] = mine
                changed.signalAll()
            }
        }
    }

    // Cover the current header, metadata and root with some room for the next build. The
    // overlays' metadata alone is about 15 KiB. Anything outside is still requested in full.
    private fun prefixBytes(url: HttpUrl) = when (url.pathSegments.last()) {
        "overlays.pmtiles" -> MAX_BYTES
        "transit.pmtiles" -> 8 * 1024L
        "shields.pmtiles", "world-low.pmtiles", "terrain.pmtiles" -> 2 * 1024L
        else -> 4 * 1024L
    }

    // Just Native's unconditional GETs. In particular validators, cache directives, credentials
    // and requests without the style's build token go to the server unchanged.
    private fun Request.smallRange(server: String): LongRange? {
        if (method != "GET" || url.querySize != 1 ||
            !RANGE_PATH.matches(url.encodedPath.removePrefix(basePath(server))) ||
            headers.any { !it.first.equals("Range", true) && !it.first.equals("User-Agent", true) }
        ) return null
        val match = RANGE.matchEntire(headers("Range").singleOrNull() ?: return null) ?: return null
        val start = match.groupValues[1].toLongOrNull() ?: return null
        val end = match.groupValues[2].toLongOrNull() ?: return null
        return (start..end).takeIf { end >= start && end - start < MAX_BYTES }
    }

    private fun Response.part(asked: LongRange, last: Long): Part {
        val actual = contentRange(headers("Content-Range").singleOrNull())
        val total = actual?.total
        val body = body
        if (code != 206 || actual == null || actual.start != asked.first ||
            (last > asked.last && actual.end < asked.last) ||
            actual.end != (if (total == null) last else minOf(last, total - 1)) ||
            body == null || headers("Content-Encoding").any { !it.equals("identity", true) }
        ) throw IOException("wrong archive range")
        val length = actual.end - actual.start + 1
        val source = body.source()
        // Native treats a protocol error as a connection failure and can retry a short read.
        if (headers("Content-Length").any { it.toLongOrNull() != length } ||
            (body.contentLength() >= 0 && body.contentLength() != length) ||
            !source.request(length) || source.request(length + 1)
        ) {
            throw ProtocolException("wrong archive range length")
        }
        val bytes = source.readByteString(length)
        if (asked == HEADER && !bytes.startsWith(SIGNATURE)) throw IOException("not a PMTiles v3 archive")
        return Part(actual, bytes, headers, protocol, if (total != null) expiry() else 0)
    }

    // Reuse only the gateway's public, explicitly fresh, strongly identified representation.
    // Native uses max-age without Age, so subtract the time already spent when answering a hit.
    private fun Response.expiry(): Long {
        val policy = headers("Cache-Control").singleOrNull() ?: return 0
        if (!PUBLIC.matches(policy) || !STRONG.matches(headers("ETag").singleOrNull().orEmpty()) ||
            headers("Vary").any { !it.equals("Accept-Encoding", true) } || header("Set-Cookie") != null ||
            header("Pragma") != null || header("Age") != null
        ) return 0
        val date = headers.getDate("Date")?.time ?: receivedResponseAtMillis
        val expires = minOf(date, receivedResponseAtMillis) + cacheControl.maxAgeSeconds * 1000L
        return if (expires > System.currentTimeMillis()) expires else 0
    }

    private class Part(
        val range: ContentRange, val bytes: ByteString, val headers: Headers, val protocol: Protocol, val expires: Long,
    ) {
        private val received = System.nanoTime()

        fun reuse(request: Request, asked: LongRange): Response? {
            if (asked.first < range.start || asked.last > range.end || System.nanoTime() - received > MAX_AGE) return null
            val seconds = (expires - System.currentTimeMillis()) / 1000
            if (seconds <= 0) return null
            return answer(request, asked).newBuilder().header("Cache-Control", "public, max-age=$seconds").build()
        }

        fun answer(request: Request, asked: LongRange): Response {
            val from = (asked.first - range.start).toInt()
            val data = bytes.substring(from, from + (asked.last - asked.first).toInt() + 1)
            return Response.Builder().request(request).protocol(protocol).code(206).message("Partial Content")
                .headers(headers).removeHeader("Transfer-Encoding")
                .header("Content-Range", "bytes ${asked.first}-${asked.last}/${range.total ?: "*"}")
                .header("Content-Length", data.size.toString())
                .body(data.toResponseBody(headers["Content-Type"]?.toMediaTypeOrNull())).build()
        }
    }

    private companion object {
        const val MAX_BYTES = 18 * 1024L
        val MAX_AGE = TimeUnit.SECONDS.toNanos(10)
        val HEADER = 0L until PM_HEADER_BYTES.toLong()
        val RANGE_ERRORS = setOf(304, 400, 413, 416)
        val SIGNATURE = "PMTiles\u0003".encodeUtf8()
        val RANGE = Regex("bytes=(\\d+)-(\\d+)")
        val PUBLIC = Regex("public,\\s*max-age=\\d+", RegexOption.IGNORE_CASE)
        val STRONG = Regex("\"[^\" ]+\"")
    }
}
