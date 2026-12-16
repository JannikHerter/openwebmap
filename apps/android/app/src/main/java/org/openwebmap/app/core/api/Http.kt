package org.openwebmap.app.core.api

/**
 * The few HTTP calls the app makes, all to the OpenWebMap gateway (one origin, like the web
 * app). Paths start with "/api/…". Implementations give every request a deadline and cancel
 * it when the coroutine is cancelled.
 */
interface Http {
    suspend fun get(path: String, query: List<Pair<String, String>> = emptyList()): HttpResponse
    suspend fun postJson(path: String, body: String): HttpResponse

    /**
     * Like `postJson`, but only ever the server: for requests whose answer is only of use from
     * the server (`RoutingHttp` would otherwise ask the phone's own router, and count the
     * server as down for a minute when it is slow).
     */
    suspend fun postJsonToServer(path: String, body: String): HttpResponse = postJson(path, body)

    /**
     * The bytes behind a path of the gateway with its query ("/api/places/v1/image/…?src=…"),
     * for images; null when there are none (not found, too large, no connection).
     */
    suspend fun getBytes(pathAndQuery: String, maxBytes: Int = 6 * 1024 * 1024): ByteArray? = null

    /**
     * Bytes `offset` to `offset + length` of a tile archive of the gateway
     * ("/tiles/terrain.pmtiles", a Range request); null when the server sends none or others.
     */
    suspend fun getRange(path: String, offset: Long, length: Int): ByteArray? = null

    /**
     * Another method than GET or a plain POST ("PUT", "DELETE", a POST with a token), with a JSON
     * body or none and a bearer token: the live location relay's writes. `server`: the server to
     * send it to instead of the one set now (a share's token belongs to the relay it was started
     * on, not to a server set since).
     */
    suspend fun send(method: String, path: String, body: String? = null, bearer: String? = null, server: String? = null): HttpResponse =
        throw ApiException("$method not supported")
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
) {
    val ok: Boolean get() = status in 200..299
}

/** A request that got no usable answer (no connection, timeout, an error status). */
class ApiException(message: String, cause: Throwable? = null) : Exception(message, cause)
