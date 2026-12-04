package org.openwebmap.app.core.live

import kotlinx.serialization.Serializable
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.api.lenientJson
import java.net.URI
import java.net.URLDecoder

/*
 * Watching someone's shared live location: the link (`<server>/?live=<id>#k=<key>`) and the
 * relay's latest position, decrypted on the phone. A port of the web app's `LiveViewer`.
 */

/** How often the viewer asks the relay for the latest position. */
const val LIVE_POLL_MS = 10_000L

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
private data class Snapshot(val iv: String? = null, val data: String? = null)

/** The latest position of a share. */
suspend fun fetchLive(http: Http, link: LiveLink): LiveViewResult {
    val key = importLiveKey(link.key) ?: return LiveViewResult.Invalid
    val res = try {
        http.get("/api/places/v1/live/${link.id}")
    } catch (_: org.openwebmap.app.core.api.ApiException) {
        return LiveViewResult.Failed
    }
    if (res.status == 404) return LiveViewResult.Ended
    if (!res.ok) return LiveViewResult.Failed
    val snapshot = runCatching { lenientJson.decodeFromString<Snapshot>(res.body) }.getOrNull() ?: return LiveViewResult.Failed
    val iv = snapshot.iv ?: return LiveViewResult.Waiting
    val data = snapshot.data ?: return LiveViewResult.Waiting
    return decryptPosition(key, LiveBlob(iv, data))?.let { LiveViewResult.Position(it) } ?: LiveViewResult.Invalid
}
