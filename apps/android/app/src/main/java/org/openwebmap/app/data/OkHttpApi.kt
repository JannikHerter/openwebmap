package org.openwebmap.app.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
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
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.FileDownloads
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.HttpResponse
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.coroutineContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Answers larger than this aren't read (the largest we expect, flow shapes, is ~1 MB). */
private const val MAX_BODY_BYTES = 16L * 1024 * 1024

/** Whether a URL is on the configured server: same scheme, host and port. */
fun onServer(url: okhttp3.HttpUrl, serverUrl: String): Boolean {
    val server = serverUrl.toHttpUrlOrNull() ?: return false
    return url.scheme == server.scheme && url.host == server.host && url.port == server.port
}

/**
 * The HTTP client for the map's tiles, fonts and sprites (MapLibre brings its own otherwise).
 * Like the API client it follows no redirects, and it refuses any address that is not on the
 * configured server: a redirect or a tampered style must not send the area someone looks at
 * to a third party (ADR 0004).
 */
fun mapHttpClient(serverUrl: () -> String): OkHttpClient = OkHttpClient.Builder()
    .followRedirects(false)
    .followSslRedirects(false)
    // a PMTiles archive is read in many small range requests to one host
    .dispatcher(okhttp3.Dispatcher().apply { maxRequestsPerHost = 20 })
    .addInterceptor { chain ->
        val request = chain.request()
        if (!onServer(request.url, serverUrl())) throw IOException("map request outside the configured server")
        chain.proceed(request)
    }
    .build()

/**
 * Requests to the configured server. Every request has a deadline, so a hanging backend shows
 * an error with "Try again" instead of a spinner forever (the web app's 15 s).
 */
class OkHttpApi(private val baseUrl: () -> String) : Http, FileDownloads {
    private val client = OkHttpClient.Builder()
        .callTimeout(15, TimeUnit.SECONDS)
        // the gateway is one origin: a redirect elsewhere is not ours to follow
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    private fun url(path: String, query: List<Pair<String, String>>): okhttp3.HttpUrl {
        val base = baseUrl()
        if (base.isEmpty()) throw ApiException("no server set")
        val builder = "$base$path".toHttpUrlOrNull()?.newBuilder() ?: throw ApiException("bad server address")
        for ((k, v) in query) builder.addQueryParameter(k, v)
        return builder.build()
    }

    override suspend fun get(path: String, query: List<Pair<String, String>>): HttpResponse =
        execute(Request.Builder().url(url(path, query)).header("Accept", "application/json").build())

    override suspend fun postJson(path: String, body: String): HttpResponse =
        execute(
            Request.Builder().url(url(path, emptyList()))
                .post(body.toRequestBody("application/json".toMediaType()))
                .build(),
        )

    override suspend fun getBytes(pathAndQuery: String, maxBytes: Int): ByteArray? {
        val base = baseUrl()
        // a path of ours on the configured server, nothing a server's answer could turn elsewhere
        if (base.isEmpty() || !pathAndQuery.startsWith("/api/")) return null
        val url = "$base$pathAndQuery".toHttpUrlOrNull()?.takeIf { onServer(it, base) } ?: return null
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

    /** No deadline for the whole call (a region is hundreds of MB), but none of its reads may hang. */
    private val downloads by lazy {
        client.newBuilder().callTimeout(0, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build()
    }

    override suspend fun download(path: String, to: java.io.File, onProgress: (Long) -> Unit): Boolean = withContext(Dispatchers.IO) {
        val base = baseUrl()
        if (base.isEmpty() || !path.startsWith("/tiles/offline/")) return@withContext false
        val url = "$base$path".toHttpUrlOrNull()?.takeIf { onServer(it, base) } ?: return@withContext false
        val have = if (to.exists()) to.length() else 0L
        val request = Request.Builder().url(url).apply { if (have > 0) header("Range", "bytes=$have-") }.build()
        val call = downloads.newCall(request)
        val job = coroutineContext[Job]
        // cancelling the coroutine ends the transfer (the blocking read fails)
        val handle = job?.invokeOnCompletion { call.cancel() }
        try {
            call.execute().use { response ->
                // nothing left to get: the file was complete already
                if (response.code == 416) return@withContext true
                if (!response.isSuccessful) return@withContext false
                val body = response.body ?: return@withContext false
                // a server that ignores the range sends the whole file: start over
                val append = response.code == 206 && have > 0
                java.io.FileOutputStream(to, append).use { out ->
                    var done = if (append) have else 0L
                    val buffer = ByteArray(256 * 1024)
                    val input = body.byteStream()
                    var lastReport = 0L
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        out.write(buffer, 0, n)
                        done += n
                        if (done - lastReport >= 1024 * 1024) {
                            lastReport = done
                            onProgress(done)
                        }
                    }
                    onProgress(done)
                }
                true
            }
        } catch (_: IOException) {
            false
        } finally {
            handle?.dispose()
        }
    }

    private suspend fun execute(request: Request): HttpResponse = suspendCancellableCoroutine { cont ->
        val call = client.newCall(request)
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
                                if (source.request(MAX_BODY_BYTES + 1)) throw IOException("answer too large")
                                source.readUtf8()
                            }
                            HttpResponse(it.code, text)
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
