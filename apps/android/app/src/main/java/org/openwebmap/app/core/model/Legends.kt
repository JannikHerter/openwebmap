package org.openwebmap.app.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/*
 * What the lines and symbols of the map layers mean (web: map/legend.ts, ui/LayerLegend.tsx). The
 * lists come from the web app: scripts/export-native-style.ts writes them to
 * assets/style/legend.json, in the colours of the exported styles.
 */

/** One of: lines side by side, a sign, a dot with a ring, a number in a box. */
@Serializable
data class Swatch(
    val line: List<String> = emptyList(),
    /** In dp, as drawn around zoom 14. */
    val width: Float = 0f,
    val casing: String? = null,
    /** In line widths, as in the style. */
    val dash: List<Float> = emptyList(),
    /** A pair of tracks. */
    val double: Boolean = false,
    /** Across the line, as for lifts. */
    val ticks: Boolean = false,
    /** Under the line: how difficult a piste is. */
    val dots: Int = 0,
    /** Of the line. */
    val opacity: Float = 1f,
    /** A sign that stands along the line, in this `color`. */
    val mark: String? = null,
    val color: String? = null,
    val dot: String? = null,
    val ring: String? = null,
    val box: String? = null,
)

/** `label`: the web app's text key, the same name as our string. */
@Serializable
data class KeyItem(
    val label: String,
    /** Metres, for a label that says a distance. */
    val n: Int? = null,
    /** The zooms it is drawn at, all without: `from` ≤ zoom < `to`. */
    val from: Double = 0.0,
    val to: Double? = null,
    val swatch: Swatch,
)

@Serializable
data class LegendLayer(
    val source: String,
    /** Style layers that show whether there is anything in view. */
    val layers: List<String>,
    val from: Double,
    /** By the look of the map: "light", "dark", "satellite". */
    val key: Map<String, List<KeyItem>>,
) {
    val drawn get() = DrawnLayer(source, layers, from)
}

/** legend.json: by the layer's name in [MapLayers]. */
fun parseLegends(json: String): Map<String, LegendLayer> = Json.decodeFromString(json)

/** The part of a key that the map draws at this zoom, and whether there is more further in. */
fun keyAt(items: List<KeyItem>, zoom: Double): Pair<List<KeyItem>, Boolean> {
    val shown = items.filter { zoom >= it.from && zoom < (it.to ?: Double.MAX_VALUE) }
    val labels = shown.map { it.label }.toSet()
    return shown to items.any { it.from > zoom && it.label !in labels }
}

/** The street photos' lines and dots, a layer of our own (MapController `syncStreetPhotos`). */
const val STREET_COLOR = "#0284c7"
fun streetPhotosKey(linesFrom: Double, dotsFrom: Double) = listOf(
    KeyItem("legendPhotoStreet", from = linesFrom, swatch = Swatch(line = listOf(STREET_COLOR), width = 3f)),
    KeyItem("legendPhoto", from = dotsFrom, swatch = Swatch(dot = STREET_COLOR, ring = "#ffffff")),
    KeyItem("legendPanorama", from = dotsFrom, swatch = Swatch(dot = "#ffffff", ring = STREET_COLOR)),
)
