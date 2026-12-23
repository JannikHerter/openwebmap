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
    /** Where the detailed map is. It has more than the countries. */
    val bounds: BBox,
    /** The longest car trip the router accepts: the sum of the straight lines between the stops. */
    val roadLimitM: Double,
) {
    /** Larger than the seven countries it began with: the whole of it needs a smaller scale. */
    val wide: Boolean get() = bounds.east - bounds.west > 30
}

val BUILT_IN_REGION = ServedRegion(REGION_CODES, REGION_BOUNDS, ROAD_ROUTE_LIMIT_M)

private val _servedRegion = MutableStateFlow(BUILT_IN_REGION)

/** The region of the server the app talks to (kept up to date by `RegionStore`). */
val servedRegion: StateFlow<ServedRegion> = _servedRegion.asStateFlow()

internal fun setServedRegion(region: ServedRegion) {
    _servedRegion.value = region
}

@Serializable
private class RegionFile(val countries: List<String>, val bounds: List<Double>, val roadLimitM: Double)

private val regionJson = Json { ignoreUnknownKeys = true }
private val CODE = Regex("[a-z]{2}")

/** The file's content, if it makes sense. Fields it has beyond these are for later versions. */
fun parseRegion(text: String): ServedRegion? {
    val file = runCatching { regionJson.decodeFromString<RegionFile>(text) }.getOrNull() ?: return null
    if (file.countries.isEmpty() || !file.countries.all(CODE::matches) || file.bounds.size != 4) return null
    val (w, s, e, n) = file.bounds
    if (!(-180 <= w && w < e && e <= 180 && -90 <= s && s < n && n <= 90)) return null
    if (!(file.roadLimitM > 0 && file.roadLimitM.isFinite())) return null
    return ServedRegion(file.countries.toSet(), BBox(w, s, e, n), file.roadLimitM)
}

/** Placeholders of the exported styles (apps/web/scripts/export-native-style.ts), with their quotes. */
private const val STYLE_REGION = "\"owm:region\""
private const val STYLE_CAMERA = "\"owm:camera\""

/** A style for this region: where the world overview ends, and how far aerial photos go. */
fun styleForRegion(style: String, region: ServedRegion): String {
    val (w, s, e, n) = region.bounds
    return style
        .replace(STYLE_REGION, """{"type":"Polygon","coordinates":[[[$w,$s],[$e,$s],[$e,$n],[$w,$n],[$w,$s]]]}""")
        .replace(STYLE_CAMERA, "[${w - 1},${s - 1},${e + 1},${n + 1}]")
}
