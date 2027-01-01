package org.openwebmap.app.core.api

import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.serialization.Serializable
import org.openwebmap.app.core.geo.BBox
import java.util.Locale
import kotlin.math.ceil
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
    /** Who has to be named for this view; empty when no photos show. */
    val credits: Set<String> get() = emptySet()

    /** Below the zoom the photos start at (the vector map shows instead). */
    data object ZoomIn : ImageryNote

    /** Not every state publishes its aerial photos openly (docs/data-sources/imagery.md). */
    data object NoneHere : ImageryNote

    /** The attribution lines of the photos in view. */
    data class Credit(val attributions: List<String>) : ImageryNote {
        override val credits = attributions.toSet()
    }

    /** The server has no answer: a general line links to the page with all publishers. */
    data object Unknown : ImageryNote {
        override val credits = setOf("unknown")
    }
}

/**
 * When the credit line stands on the map (afterwards it is behind the ⓘ button). It comes when a
 * publisher is in view that it hasn't named for its full 5 seconds since the satellite map came on,
 * and then stays that long whatever comes into view meanwhile. So panning back and forth across a
 * border, or zooming, neither brings it back again and again nor makes it flicker.
 */
data class CreditLine(val named: Set<String> = emptySet(), val shown: Boolean = false) {
    fun inView(note: ImageryNote?): CreditLine {
        val credits = note?.credits.orEmpty()
        // (a request worked: the general line may stand in again when a later one fails)
        val named = if (note is ImageryNote.Credit) named - ImageryNote.Unknown.credits else named
        return CreditLine(named, shown = credits.isNotEmpty() && (shown || !named.containsAll(credits)))
    }

    /** It stood on the map for its time, last with this note. */
    fun stood(note: ImageryNote?) = CreditLine(named + note?.credits.orEmpty())
}

/** Below this map zoom the style has no imagery, the normal map shows (web: map/style.ts `IMAGERY_FROM`). */
const val IMAGERY_FROM = 5.0

/** Local colour under the vector map. Its 2048 px source stretches a coarser tile over the view. */
const val GROUND_FROM = 16.5
private const val GROUND_MIN_ZOOM = 15

/** How often a failed request is made again while the map stays where it is (web: `CREDIT_RETRIES`). */
private const val CREDIT_RETRIES = 5

/** The notes for a view the map stopped at: after a failed request the next try's too (2, 4, … 32 s later). */
fun imageryNotes(http: Http, box: BBox, zoom: Double, tilted: Boolean = false, ground: Boolean = false): Flow<ImageryNote> = flow {
    for (retry in 0..CREDIT_RETRIES) {
        delay(if (retry == 0) 300L else 1_000L shl retry)
        val note = imageryNote(http, box, zoom, tilted, ground)
        emit(note)
        if (note != ImageryNote.Unknown) break
    }
}

/** The note for this view. `tilted`: pitched, the map mixes tile zooms. */
suspend fun imageryNote(http: Http, box: BBox, zoom: Double, tilted: Boolean = false, ground: Boolean = false): ImageryNote {
    // no aerial tiles this far out: nothing to credit, and no area to name to the service
    if (zoom < (if (ground) GROUND_FROM else IMAGERY_FROM)) return ImageryNote.ZoomIn
    // Round outwards: don't lose a publisher at the edge or round a street to a point.
    val bbox = listOf(box.west, box.south, box.east, box.north).mapIndexed { i, v ->
        String.format(Locale.ROOT, "%.2f", (if (i < 2) floor(v * 100) else ceil(v * 100)) / 100)
    }.joinToString(",")
    val z = if (ground) GROUND_MIN_ZOOM - 1 else floor(zoom).toInt()
    val query = buildList {
        add("bbox" to bbox)
        add("zoom" to z.toString())
        if (ground) add("ground" to "1") else if (tilted) add("tilted" to "1")
    }
    val res = try {
        http.get("/api/places/v1/imagery/sources", query)
    } catch (_: ApiException) {
        return ImageryNote.Unknown
    }
    if (!res.ok) return ImageryNote.Unknown
    val body = runCatching { lenientJson.decodeFromString<ImagerySourcesResponse>(res.body) }.getOrNull() ?: return ImageryNote.Unknown
    return when {
        zoom < body.minZoom -> ImageryNote.ZoomIn
        body.sources.isEmpty() -> ImageryNote.NoneHere
        else -> ImageryNote.Credit(body.sources.map { it.attribution })
    }
}
