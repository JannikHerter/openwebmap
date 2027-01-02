package org.openwebmap.app.core.geo

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement

/**
 * What the server has data for (web: packages/shared/src/served-region.ts): `/tiles/region.json`,
 * written with the tiles (`region_json` in scripts/data/regions.sh), so a server can add
 * countries without an update of the app. Until it is there (the first start, an older server),
 * the values the app was built with count.
 */
data class ServedRegion(
    /** ISO codes in lower case: the countries with roads, places and addresses. */
    val countries: Set<String>,
    /** Where the detailed map is, without the islands. It has more than the countries. */
    val bounds: BBox,
    /** The longest car trip the router accepts: the sum of the straight lines between the stops. */
    val roadLimitM: Double,
    /**
     * The same for islands far from the rest (the Canaries, the Azores …): a box each, not one
     * around everything, which would be half ocean.
     */
    val islands: List<BBox> = emptyList(),
    /** Layers whose tiles the server hands out one by one, by name ("basemap"). The others are read out of their archives. */
    val tiles: Map<String, NamedTiles> = emptyMap(),
) {
    /** Every box with the detailed map, the large one first. */
    val boxes: List<BBox> get() = listOf(bounds) + islands

    fun contains(p: LngLat) = boxes.any { it.contains(p) }
    fun contains(area: BBox) = boxes.any { it.contains(area) }

    /** Larger than the seven countries it began with: the whole of it needs a smaller scale. */
    val wide: Boolean get() = bounds.east - bounds.west > 30
}

/**
 * Tiles with an address each, `<path>/<z>/<x>/<y>`. The path names the build, so a tile never
 * changes and may be kept for good. It is how an app gets tiles that the server stores packed
 * (engine/tools/tile-serve). The server needs the archive as well: the 3D view, offline regions and
 * older apps read it. The map asks for nothing beyond `bounds`; an archive says so in its header.
 */
data class NamedTiles(val path: String, val minZoom: Int, val maxZoom: Int, val bounds: BBox? = null)

val BUILT_IN_REGION = ServedRegion(REGION_CODES, REGION_BOUNDS, ROAD_ROUTE_LIMIT_M, REGION_ISLANDS)

private val _servedRegion = MutableStateFlow(BUILT_IN_REGION)

/** The region of the server the app talks to (kept up to date by `RegionStore`). */
val servedRegion: StateFlow<ServedRegion> = _servedRegion.asStateFlow()

internal fun setServedRegion(region: ServedRegion) {
    _servedRegion.value = region
}

@Serializable
private class RegionFile(
    val countries: List<String>, val bounds: List<Double>, val roadLimitM: Double,
    // (a server's data from before the islands has no such field)
    val islands: List<List<Double>> = emptyList(),
    // (each layer's on its own: one that makes no sense leaves that layer to its archive)
    val tiles: JsonElement? = null,
)

@Serializable
private class TilesFile(val path: String, val minzoom: Int, val maxzoom: Int, val bounds: List<Double>? = null)

private val regionJson = Json { ignoreUnknownKeys = true }
private val CODE = Regex("[a-z]{2}")

private val LAYER = Regex("[a-z-]+")

/** Only a path of the tiles' own: it goes into the style, and requests to the server follow from it. */
private val TILES_PATH = Regex("/tiles/[a-z0-9-]+/[0-9a-z]+")

private fun boxOf(sides: List<Double>): BBox? {
    if (sides.size != 4) return null
    val (w, s, e, n) = sides
    return BBox(w, s, e, n).takeIf { -180 <= w && w < e && e <= 180 && -90 <= s && s < n && n <= 90 }
}

private fun parseTiles(offer: JsonElement): NamedTiles? {
    val t = runCatching { regionJson.decodeFromJsonElement<TilesFile>(offer) }.getOrNull() ?: return null
    if (!TILES_PATH.matches(t.path) || t.minzoom !in 0..t.maxzoom || t.maxzoom > 24) return null
    return NamedTiles(t.path, t.minzoom, t.maxzoom, t.bounds?.let { boxOf(it) ?: return null })
}

/** The file's content, if it makes sense. Fields it has beyond these are for later versions. */
fun parseRegion(text: String): ServedRegion? {
    val file = runCatching { regionJson.decodeFromString<RegionFile>(text) }.getOrNull() ?: return null
    if (file.countries.isEmpty() || !file.countries.all(CODE::matches)) return null
    val bounds = boxOf(file.bounds) ?: return null
    val islands = file.islands.map { boxOf(it) ?: return null }
    if (!(file.roadLimitM > 0 && file.roadLimitM.isFinite())) return null
    val tiles = (file.tiles as? JsonObject).orEmpty().filterKeys(LAYER::matches)
        .mapNotNull { (layer, offer) -> parseTiles(offer)?.let { layer to it } }.toMap()
    return ServedRegion(file.countries.toSet(), bounds, file.roadLimitM, islands, tiles)
}

/**
 * A style that asks `origin` for the tiles by name where it can, and reads the other layers' archives.
 * `again`: what "Try again" adds to the addresses of all but the base map.
 */
fun styleWithNamedTiles(style: String, origin: String, tiles: Map<String, NamedTiles>, again: String = ""): String =
    tiles.entries.fold(style) { json, (layer, t) ->
        val bounds = t.bounds?.let { (w, s, e, n) -> ",\"bounds\":[$w,$s,$e,$n]" }.orEmpty()
        json.replace(
            """"url":"pmtiles://$origin/tiles/$layer.pmtiles"""",
            """"tiles":["$origin${t.path}/{z}/{x}/{y}${if (layer == "basemap" || again.isEmpty()) "" else "?$again"}"],"minzoom":${t.minZoom},"maxzoom":${t.maxZoom}$bounds""",
        )
    }

/** Placeholders of the exported styles (apps/web/scripts/export-native-style.ts), with their quotes. */
private const val STYLE_REGION = "\"owm:region\""
private const val STYLE_CAMERA = "\"owm:camera\""

/** A style for this region: where the world overview ends, and how far aerial photos go. */
fun styleForRegion(style: String, region: ServedRegion): String {
    val boxes = region.boxes
    val polygons = boxes.joinToString(",") { (w, s, e, n) -> "[[[$w,$s],[$e,$s],[$e,$n],[$w,$n],[$w,$s]]]" }
    val camera = listOf(boxes.minOf { it.west } - 1, boxes.minOf { it.south } - 1, boxes.maxOf { it.east } + 1, boxes.maxOf { it.north } + 1)
    return style
        .replace(STYLE_REGION, """{"type":"MultiPolygon","coordinates":[$polygons]}""")
        .replace(STYLE_CAMERA, camera.joinToString(",", "[", "]"))
}
