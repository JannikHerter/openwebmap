package org.openwebmap.app.core.api

import kotlin.coroutines.CoroutineContext

/**
 * The few HTTP calls the app makes, all to the OpenWebMap gateway (one origin, like the web
 * app). Paths start with "/api/…". Implementations give every request a deadline and cancel
 * it when the coroutine is cancelled.
 */
interface Http {
    /** Full gateway URL, including any path prefix. A fixed client needs no cache key. */
    val serverUrl: String get() = ""

    /** Is there room for alternative route requests alongside the primary route's details? */
    fun canOverlapAlternatives(probes: Int): Boolean = true

    suspend fun get(path: String, query: List<Pair<String, String>> = emptyList()): HttpResponse
    suspend fun postJson(path: String, body: String): HttpResponse

    /**
     * Like [get], for an answer that can come in two lines (JSON Lines): the first goes to [onFirst]
     * as soon as it is there, the second is the answer.
     */
    suspend fun getLines(path: String, query: List<Pair<String, String>>, onFirst: suspend (String) -> Unit): HttpResponse = get(path, query)

    /**
     * Pin a cached request to the gateway used for the lookup. A client with a fixed
     * gateway can use its ordinary requests. With [preferAsync], a place card can
     * accept a 202 while the server is still looking for more photos.
     */
    suspend fun getFromServer(path: String, query: List<Pair<String, String>>, server: String, preferAsync: Boolean = false): HttpResponse = get(path, query)
    suspend fun postJsonToServer(path: String, body: String, server: String): HttpResponse = postJsonToServer(path, body)

    /**
     * Like `postJson`, but only ever the server: for requests whose answer is only of use from
     * the server (`RoutingHttp` would otherwise ask the phone's own router, and count the
     * server as down for a minute when it is slow).
     */
    suspend fun postJsonToServer(path: String, body: String): HttpResponse = postJson(path, body)

    /**
     * The bytes behind a path of the gateway with its query ("/api/places/v1/image/…?src=…"),
     * for images. A signed path belongs only to the server that supplied it.
     * Returns null on a server change, missing image, oversized response or lost connection.
     */
    suspend fun getBytes(pathAndQuery: String, maxBytes: Int = 6 * 1024 * 1024, server: String? = null): ByteArray? = null

    /**
     * Bytes `offset` to `offset + length` of a tile archive of the gateway
     * ("/tiles/terrain.pmtiles", a Range request); null when the server sends none or others.
     */
    suspend fun getRange(path: String, offset: Long, length: Int): ByteArray? = null

    /** A tile that has an address of its own (`NamedTiles`): empty where there is none, null without an answer. */
    suspend fun getTile(path: String): ByteArray? = null

    /**
     * A request with a specific method, bearer token or server. `server` pins the request to
     * that base URL even if the setting changes. A share's token belongs to its original relay,
     * and a cached zones file belongs to the gateway it came from.
     */
    suspend fun send(method: String, path: String, body: String? = null, bearer: String? = null, server: String? = null): HttpResponse =
        throw ApiException("$method not supported")
}

/**
 * In the context of a route request that nobody is waiting for and that can take the router
 * seconds (Router.kt `backgroundSearch`). The gateway runs a few of those at once and queues the
 * rest (infra/caddy/Caddyfile), so such an answer may be late without the server being down.
 */
enum class BackgroundSearch(/** What the request tells the gateway. */ val lane: String) : CoroutineContext.Element {
    LONG("background"),

    /** Over 100 km, where a search takes the longest: fewer of these run at once. */
    FAR("background-far"),
    ;

    override val key get() = Key

    companion object Key : CoroutineContext.Key<BackgroundSearch>
}

/** Large files of the gateway (the regions for offline use), written to disk as they arrive. */
interface FileDownloads {
    /**
     * Appends what is missing of the file behind `path` to `to` (a download that was cut off
     * goes on where it stopped). `bytes`: how large the whole file is, by the list it is
     * from; a server that sends another file than that (larger, or the part of one of another
     * size) is not written to the end of the storage. `server`: the server the download is of
     * (set another since: nothing is asked). `onProgress`: the file's length so far.
     * False if it failed.
     */
    suspend fun download(path: String, to: java.io.File, bytes: Long, server: String? = null, onProgress: (Long) -> Unit): Boolean

    /**
     * The same for a file the server has packed (`path`: gzip members, `packedBytes` of them,
     * `data/Unpack.kt`): `to` gets the unpacked file, `bytes` of it, as the packed one arrives.
     * A download that was cut off goes on from the last whole member (its note beside `to`).
     * `onProgress`: the length of `to` so far.
     */
    suspend fun downloadPacked(path: String, to: java.io.File, bytes: Long, packedBytes: Long, server: String? = null, onProgress: (Long) -> Unit): Boolean
}

/** A fallback that validated the body can carry its decoded result on this same response. */
open class HttpResponse(
    val status: Int,
    val body: String,
    /** Answered by this phone's own router (`RoutingHttp`), not by the server: no live traffic in it. */
    val local: Boolean = false,
    /** The phone only found a way after dropping its known closure exclusions. */
    val retriedWithoutClosures: Boolean = false,
    /** Countries with feeds still missing in the router, or "*" if the writer is unavailable. */
    val missingTraffic: String? = null,
) {
    val ok: Boolean get() = status in 200..299
}

/** A request that got no usable answer (no connection, timeout, an error status). */
open class ApiException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** The server has had more than its share of requests from this connection (429, ADR 0030). */
class TooManyRequestsException : ApiException("too many requests")

/** Whether a failed request is that, however it is wrapped (`RoutingException`, `TransitException`). */
val Throwable.tooManyRequests: Boolean get() = generateSequence(this) { it.cause }.any { it is TooManyRequestsException }

/** For every answer of routing and search, before it is read (web: http.ts `checkShare`). */
fun HttpResponse.checkShare() {
    if (status == 429) throw TooManyRequestsException()
}

/**
 * In the context of a route request for a far ride or walk somebody waits for (Router.kt
 * `isSlowSearch`; the others have [BackgroundSearch]): the
 * router may need longer for it than the usual deadline, so the request gets
 * [SLOW_SEARCH_TIMEOUT_MS].
 */
object SlowSearch : CoroutineContext.Element, CoroutineContext.Key<SlowSearch> {
    override val key get() = this
}

/**
 * How long the search for a far ride or walk may take: the router needs up to 16 s for one
 * alone, and longer while others search (web: valhalla.ts `SLOW_SEARCH_TIMEOUT_MS`).
 */
internal const val SLOW_SEARCH_TIMEOUT_MS = 45_000L
