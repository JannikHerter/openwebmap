package org.openwebmap.app.core.api

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.openwebmap.app.core.geo.BBox
import java.util.Locale

/**
 * Charging, parking and fuel allow 0.25 square degrees per request. Check the coordinates
 * as sent. Two halves cover even Nearby's padded 25 km at the north of our region.
 * The service includes both edges, so callers join the replies by station id.
 */
internal fun BBox.feedBoxes(): List<String> {
    fun coord(v: Double) = String.format(Locale.ROOT, "%.5f", v)
    val (w, s, e, n) = listOf(west, south, east, north).map(::coord)
    val height = n.toDouble() - s.toDouble()
    fun fits(from: String, to: String) = (to.toDouble() - from.toDouble()) * height <= 0.25
    if (fits(w, e)) return listOf("$w,$s,$e,$n")
    val mid = coord((west + east) / 2)
    if (!fits(w, mid) || !fits(mid, e)) return emptyList()
    return listOf("$w,$s,$mid,$n", "$mid,$s,$e,$n")
}

/** One request in flight per feed. Keep a successful half, but only cache complete areas. */
internal suspend inline fun <reified T : Any> Http.feedReplies(
    path: String, boxes: List<String>, server: String,
    parameter: String = "bbox", extra: List<Pair<String, String>> = emptyList(),
): List<T> = boxes.mapNotNull { bbox ->
    currentCoroutineContext().ensureActive()
    if (serverUrl != server) return emptyList()
    val res = try {
        getFromServer(path, listOf(parameter to bbox) + extra, server)
    } catch (_: ApiException) {
        return@mapNotNull null
    }
    if (res.ok) runCatching { lenientJson.decodeFromString<T>(res.body) }.getOrNull() else null
}
