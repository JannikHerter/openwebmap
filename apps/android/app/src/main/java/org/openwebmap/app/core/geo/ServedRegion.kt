package org.openwebmap.app.core.geo

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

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
) {
    /** Every box with the detailed map, the large one first. */
    val boxes: List<BBox> get() = listOf(bounds) + islands

    fun contains(p: LngLat) = boxes.any { it.contains(p) }
    fun contains(area: BBox) = boxes.any { it.contains(area) }

    /** Larger than the seven countries it began with: the whole of it needs a smaller scale. */
    val wide: Boolean get() = bounds.east - bounds.west > 30
}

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
)

private val regionJson = Json { ignoreUnknownKeys = true }
private val CODE = Regex("[a-z]{2}")

private fun boxOf(sides: List<Double>): BBox? {
    if (sides.size != 4) return null
    val (w, s, e, n) = sides
    return BBox(w, s, e, n).takeIf { -180 <= w && w < e && e <= 180 && -90 <= s && s < n && n <= 90 }
}

/** The file's content, if it makes sense. Fields it has beyond these are for later versions. */
fun parseRegion(text: String): ServedRegion? {
    val file = runCatching { regionJson.decodeFromString<RegionFile>(text) }.getOrNull() ?: return null
    if (file.countries.isEmpty() || !file.countries.all(CODE::matches)) return null
    val bounds = boxOf(file.bounds) ?: return null
    val islands = file.islands.map { boxOf(it) ?: return null }
    if (!(file.roadLimitM > 0 && file.roadLimitM.isFinite())) return null
    return ServedRegion(file.countries.toSet(), bounds, file.roadLimitM, islands)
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
