package org.openwebmap.app.core.live

import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.serialization.Serializable
import org.openwebmap.app.core.api.ApiException
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.lenientJson
import java.net.URI
import java.net.URLDecoder

/*
 * Watching someone's shared live location: the link (`<server>/?live=<id>#k=<key>`) and the
 * relay's latest position, decrypted on the phone. A port of the web app's `LiveViewer`.
 */

/** Fallback for an older or busy relay. */
private const val POLL_MS = 10_000L
private val VERSION = Regex("^[A-Za-z0-9_-]{12}$")

/** A live link: `key` empty when the link was copied without the part after "#". */
data class LiveLink(val id: String, val key: String)

private val SHARE_ID = Regex("^[A-Za-z0-9_-]{16}$")

/**
 * The share in a link of our server (`serverUrl`, with its path prefix if it has one); null for
 * anything else. Links of another server are not followed: the relay asked would be that
 * server's, and the app talks to its own only.
 */
fun parseLiveLink(link: String, serverUrl: String): LiveLink? {
    if (serverUrl.isEmpty()) return null
    val uri = runCatching { URI(link.trim()) }.getOrNull() ?: return null
    val server = runCatching { URI(serverUrl) }.getOrNull() ?: return null
    if (!uri.scheme.equals(server.scheme, ignoreCase = true) || !uri.host.equals(server.host, ignoreCase = true)) return null
    if (uri.port != server.port) return null
    val path = (uri.rawPath ?: "").ifEmpty { "/" }
    val base = (server.rawPath ?: "").trimEnd('/')
    if (path != "$base/" && path != base.ifEmpty { "/" }) return null
    val id = params(uri.rawQuery)["live"]?.takeIf(SHARE_ID::matches) ?: return null
    return LiveLink(id, params(uri.rawFragment)["k"].orEmpty())
}

private fun params(raw: String?): Map<String, String> =
    raw.orEmpty().split('&').filter { it.isNotEmpty() }.associate { pair ->
        val k = pair.substringBefore('=')
        val v = pair.substringAfter('=', "")
        dec(k) to dec(v)
    }

private fun dec(s: String) = runCatching { URLDecoder.decode(s, "UTF-8") }.getOrDefault(s)

sealed interface LiveViewResult {
    data class Position(val position: LivePosition) : LiveViewResult

    /** Shared, but no position yet. */
    data object Waiting : LiveViewResult

    /** Stopped, expired, or never there. */
    data object Ended : LiveViewResult

    /** The key doesn't open it (a broken link). */
    data object Invalid : LiveViewResult

    /** No answer this time: asked again with the next poll. */
    data object Failed : LiveViewResult
}

@Serializable
private data class Snapshot(val iv: String? = null, val data: String? = null, val version: String? = null)

/** Read once, then let the relay hold one GET until the next change (web: live/viewer.ts). */
fun liveUpdates(http: Http, link: LiveLink, nowMs: () -> Long = { System.nanoTime() / 1_000_000 }): Flow<LiveViewResult> = flow {
    val key = importLiveKey(link.key) ?: return@flow emit(LiveViewResult.Invalid)
    val path = "/api/places/v1/live/${link.id}"
    val server = http.serverUrl
    var after: String? = null
    while (true) {
        val start = nowMs()
        val query = after?.let { listOf("after" to it) }.orEmpty()
        val res = try {
            http.getFromServer(path, query, server)
        } catch (_: ApiException) {
            null
        }
        if (res?.status == 404) return@flow emit(LiveViewResult.Ended)
        val next = if (res?.status == 204) {
            after // quiet timeout: wait again from the same version
        } else {
            val blob = if (res?.ok == true) runCatching { lenientJson.decodeFromString<Snapshot>(res.body) }.getOrNull() else null
            when {
                blob == null -> emit(LiveViewResult.Failed)
                blob.iv == null || blob.data == null -> emit(LiveViewResult.Waiting)
                else -> {
                    val position = decryptPosition(key, LiveBlob(blob.iv, blob.data)) ?: return@flow emit(LiveViewResult.Invalid)
                    emit(LiveViewResult.Position(position))
                }
            }
            blob?.version?.takeIf(VERSION::matches)
        }
        // Even if a proxy ignores "after" or fails fast, don't spin. A full wait
        // needs no extra delay. A failed request starts over with an ordinary GET.
        val waited = if (after == null) 0L else nowMs() - start
        if (next == null || next == after) delay(POLL_MS - waited)
        after = next
    }
}
