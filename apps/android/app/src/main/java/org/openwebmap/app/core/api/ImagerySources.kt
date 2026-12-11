package org.openwebmap.app.core.api

import kotlinx.serialization.Serializable
import org.openwebmap.app.core.geo.BBox
import java.util.Locale
import kotlin.math.floor

/*
 * Whose aerial photos the satellite map shows in view, as their licences ask (a port of the
 * web app's ui/LayersPanel.tsx `ImageryCredit` and packages/shared `ImagerySourcesResponse`).
 */

@Serializable
private data class ImagerySourceInfo(val id: String = "", val attribution: String = "")

@Serializable
private data class ImagerySourcesResponse(val sources: List<ImagerySourceInfo> = emptyList(), val minZoom: Double = 0.0)

sealed interface ImageryNote {
    /** Below the zoom the photos start at (the vector map shows instead). */
    data object ZoomIn : ImageryNote

    /** Not every state publishes its aerial photos openly (docs/data-sources/imagery.md). */
    data object NoneHere : ImageryNote

    /** The attribution lines of the photos in view. */
    data class Credit(val attributions: List<String>) : ImageryNote
}

/** The note for this view; null when the server has no answer. `tilted`: pitched, the map mixes tile zooms. */
suspend fun imageryNote(http: Http, box: BBox, zoom: Double, tilted: Boolean = false): ImageryNote? {
    val bbox = listOf(box.west, box.south, box.east, box.north).joinToString(",") { String.format(Locale.ROOT, "%.2f", it) }
    val query = listOf("bbox" to bbox, "zoom" to floor(zoom).toInt().toString()) + if (tilted) listOf("tilted" to "1") else emptyList()
    val res = try {
        http.get("/api/places/v1/imagery/sources", query)
    } catch (_: ApiException) {
        return null
    }
    if (!res.ok) return null
    val body = runCatching { lenientJson.decodeFromString<ImagerySourcesResponse>(res.body) }.getOrNull() ?: return null
    return when {
        zoom < body.minZoom -> ImageryNote.ZoomIn
        body.sources.isEmpty() -> ImageryNote.NoneHere
        else -> ImageryNote.Credit(body.sources.map { it.attribution })
    }
}
