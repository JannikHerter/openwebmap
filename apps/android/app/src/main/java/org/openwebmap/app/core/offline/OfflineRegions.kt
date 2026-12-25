package org.openwebmap.app.core.offline

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import org.openwebmap.app.core.api.countryName
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.decodePolyline
import org.openwebmap.app.core.offline.search.SEARCH_INDEX_FORMAT
import org.openwebmap.app.core.offline.search.SEARCH_INDEX_FORMATS

/*
 * Regions to use without a connection: a map file, Valhalla's routing tiles and a search index
 * per region, built on the server (scripts/data/build-offline.sh) and listed in
 * /tiles/offline/regions.json.
 */

/**
 * Whole countries of scripts/data/offline-regions.tsv, for a list from before `OfflineRegion.country`
 * and a partial download, which may have only its id.
 */
fun offlineRegionName(id: String, language: String, fallback: String = id): String = when (id) {
    "nederland" -> countryName("NL", language)
    "belgie" -> countryName("BE", language)
    "luxembourg" -> countryName("LU", language)
    "oesterreich" -> countryName("AT", language)
    "schweiz-liechtenstein" -> "${countryName("CH", language)} & ${countryName("LI", language)}"
    "danmark" -> countryName("DK", language)
    "cesko" -> countryName("CZ", language)
    "slovenija" -> countryName("SI", language)
    else -> fallback
}

@Serializable
data class OfflineRegion(
    val id: String = "",
    val name: String = "",
    /** west, south, east, north */
    val bbox: List<Double> = emptyList(),
    val mapBytes: Long = 0,
    val routingBytes: Long = 0,
    /**
     * The server's build of it, its time and a random part (`20261128T130623Z3f9a1c0b`): another
     * one is another version, with files of its own.
     */
    val built: String = "",
    /** The region search index (ADR 0014); 0: none (a build from before it). */
    val searchBytes: Long = 0,
    /** Its layout's version: the app reads those of `SEARCH_INDEX_FORMATS`. */
    val searchFormat: Int = 0,
    /**
     * The routing tiles packed (`<files>.routing.tar.gz`, about 40 % of `routingBytes`): what
     * the phone downloads and unpacks into the same `.routing.tar`. 0: the server has only the
     * tar (a build from before, or a server that doesn't pack them).
     */
    val routingGzBytes: Long = 0,
    /**
     * Its extra POIs (`<files>.pois.pmtiles`: the offices and healthcare places the basemap
     * leaves out and the Overture places OSM lacks, the map's `pois_extra`); 0: none (a build
     * from before them).
     */
    val poisBytes: Long = 0,
    /**
     * Its map layers with tiles of their own (`<files>.<theme>.pmtiles`, scripts/data/themes.sh) and
     * their sizes, of [THEMES] only; 0: there is nothing of it in the region, not listed: a build
     * from before that layer.
     */
    val themes: Map<String, Long> = emptyMap(),
    /**
     * The area around a route (`RouteAreas.kt`) rather than a region: the 0.25° cells it covers,
     * ascending (`bbox` is the box around them). Empty for a region of the server's list.
     */
    val cells: List<Int> = emptyList(),
    /** User label in the phone's manifest only. Empty keeps the region or route area's default. */
    val localName: String = "",
    /** The countries it is all of ("ch,li"): their names in the app's language are its name. */
    val country: String = "",
) {
    /** The download as stored on the phone, including the latest name even if edited mid-update. */
    fun asInstalled(previous: OfflineRegion?) = copy(
        localName = previous?.localName.orEmpty(),
        searchBytes = if (searchReadable) searchBytes else 0,
    )

    /** The area around a route, not a region of the server's list. */
    val isArea: Boolean get() = cells.isNotEmpty()

    fun displayName(language: String): String =
        if (country.isEmpty()) offlineRegionName(id, language, name)
        else country.split(',').joinToString(" & ") { countryName(it.uppercase(), language) }

    /**
     * What its files are called, on the server and on the phone: `<files>.pmtiles`,
     * `<files>.pois.pmtiles`, `<files>.<theme>.pmtiles`, `<files>.routing.tar`, `<files>.search.sqlite`.
     */
    val files: String get() = "$id.$built"

    val bounds: BBox? get() = bbox.takeIf { it.size == 4 }?.let { BBox(it[0], it[1], it[2], it[3]) }
    /** Whether its search index is one this app reads (and so one it downloads). */
    val searchReadable: Boolean get() = searchBytes > 0 && searchFormat in SEARCH_INDEX_FORMATS

    /**
     * A search index only a newer app reads: the region's map and routes work, its search doesn't
     * (on the phone such a region is stored without the index: `searchBytes` 0).
     */
    val searchTooNew: Boolean get() = searchFormat > SEARCH_INDEX_FORMAT

    /**
     * Its search needs a newer app: its index is of a format only a newer app reads, or the
     * server added one of such a format to this build since it was downloaded (`offered`).
     */
    fun searchNeedsApp(offered: List<OfflineRegion>?): Boolean = searchTooNew ||
        (!searchReadable && offered?.any { it.id == id && it.built == built && it.searchTooNew } == true)

    /**
     * The server's build `offered` of this region on the phone is worth downloading: newer, or
     * with a search index, extra POIs or themes this one lacks (an app before them stored the build
     * without them).
     */
    fun updatedBy(offered: OfflineRegion): Boolean =
        offered.id == id && (offered.built != built || updateBytes(offered) > 0)

    /**
     * What updating to `offered` downloads: all of a new build, of the same build only the search
     * index, extra POIs and themes it lacks (the map and routing files of a build are the same ones, and
     * the download keeps those on the phone).
     */
    fun updateBytes(offered: OfflineRegion): Long = if (offered.built != built) offered.bytes else
        (if (offered.searchReadable && !searchReadable) offered.searchBytes else 0) +
            (if (poisBytes == 0L) offered.poisBytes else 0) +
            offered.themes.filterKeys { it !in themes }.values.sum()

    /** What the phone downloads of it. */
    val bytes: Long get() = mapBytes + poisBytes + themes.values.sum() + routingBytes + (if (searchReadable) searchBytes else 0)
    fun contains(p: LngLat): Boolean = if (isArea) cells.binarySearch(cellAt(p)) >= 0 else bounds?.contains(p) == true
}

/** The file of a region's extra POIs beside the file of its map. */
fun poisOf(mapFile: String): String = themeOf(mapFile, "pois")

/** The file of one of a region's `themes` beside the file of its map. */
fun themeOf(mapFile: String, theme: String): String = mapFile.removeSuffix(".pmtiles") + ".$theme.pmtiles"

/** Ski pistes and lifts. */
const val PISTES = "pistes"

/** Cycle tracks and lanes. */
const val CYCLEWAYS = "cycleways"

/** How hard paths are, huts, shelters and drinking water. */
const val TRAILS = "trails"

/** The themes this app draws: a newer server's others are not downloaded. */
val THEMES = setOf(PISTES, CYCLEWAYS, TRAILS)

@Serializable
internal data class RegionList(val regions: List<OfflineRegion> = emptyList())

/** A list refresh on Download may include layouts for the tapped build only. */
internal data class RegionOffer(val regions: List<OfflineRegion>, val layouts: JsonArray?)

private val REGION_ID = Regex("^[a-z0-9][a-z0-9-]{0,63}$")
private val BUILD_STAMP = Regex("^[0-9A-Za-z]{1,32}$")
private val lenient = Json { ignoreUnknownKeys = true }

/** Ids become file names here and paths on the server: only what such a name of ours may be. */
fun isRegionId(id: String): Boolean = REGION_ID.matches(id)

/** A build's name is part of file names and paths too. */
fun isBuildStamp(built: String): Boolean = BUILD_STAMP.matches(built)

/**
 * The regions of a list, without what is no usable region (an odd id, no box, no size). Null
 * for what is no list of regions at all (a Wi-Fi's login page, some other JSON): "the server
 * has none" is something else than "nobody could say".
 */
fun parseRegionList(json: String): List<OfflineRegion>? = regionOffer(json)?.regions

internal fun regionOffer(json: String): RegionOffer? {
    val root = runCatching { lenient.parseToJsonElement(json) }.getOrNull() as? JsonObject ?: return null
    if (root["regions"] !is JsonArray) return null
    // an entry that is no region at all (`null`, a number): not a list to draw conclusions from
    val list = runCatching { lenient.decodeFromJsonElement(RegionList.serializer(), root) }.getOrNull() ?: return null
    // … and so is one entry that is no usable region (`{}`): the whole list or nothing; an id
    // listed twice is the first entry of it
    // A selected box is local. No entry of the catalogue may replace it or choose its download paths.
    val regions = usable(list).takeIf { it.size == list.regions.size && it.none { r -> OfflineBox.fromId(r.id) != null } } ?: return null
    return RegionOffer(regions.distinctBy { it.id }.map { it.copy(localName = "") }, root["layouts"] as? JsonArray)
}

/** As `parseRegionList`, with nothing for what can't be read (the phone's own list). */
fun parseRegions(json: String): List<OfflineRegion> =
    runCatching { lenient.decodeFromString<RegionList>(json) }.getOrNull()?.let(::usable).orEmpty()

/** Storage and progress count the full installed files even when most bytes are copied. */
private fun OfflineRegion.validSizes(): Boolean {
    if (mapBytes <= 0 || routingBytes <= 0 || routingGzBytes < 0) return false
    var left = Long.MAX_VALUE
    for (size in listOf(mapBytes, routingBytes, poisBytes, searchBytes) + themes.values) {
        if (size !in 0..left) return false
        left -= size
    }
    return true
}

private fun usable(list: RegionList): List<OfflineRegion> = list.regions.filter { r ->
    val b = r.bounds
    isRegionId(r.id) && isBuildStamp(r.built) && b != null && b.west < b.east && b.south < b.north &&
        r.validSizes() && r.searchFormat >= 0
    // (cells are the phone's own areas': a region of a list is never one)
}.map { it.copy(name = it.name.take(80).ifBlank { it.id }, cells = emptyList(), themes = it.themes.filterKeys(THEMES::contains)) }

fun encodeRegions(regions: List<OfflineRegion>): String = lenient.encodeToString(RegionList.serializer(), RegionList(regions))

private fun area(r: OfflineRegion): Double = if (r.isArea) r.cells.size * CELL_DEG * CELL_DEG
else r.bounds?.let { (it.east - it.west) * (it.north - it.south) } ?: Double.MAX_VALUE

/**
 * Catalogue regions with their extra POIs before picked rectangles, then the strips around
 * routes (a map that changes at every cell's edge would reload), each the smallest first.
 */
private val preferred = compareBy<OfflineRegion>({ it.isArea }, { OfflineBox.fromId(it.id) != null }, ::area)

/** The region to draw the map from at a point: the smallest downloaded one that contains it. */
fun regionAt(regions: List<OfflineRegion>, at: LngLat): OfflineRegion? = regions.filter { it.contains(at) }.minWithOrNull(preferred)

/**
 * The region to draw the map from when there is no connection: the one at the point, or the
 * nearest one. A view whose middle is just beyond a region's edge still shows the region
 * (the server's map would show nothing at all).
 */
fun regionNear(regions: List<OfflineRegion>, at: LngLat): OfflineRegion? = regionAt(regions, at) ?: regions.minByOrNull { r ->
    val b = r.bounds ?: return@minByOrNull Double.MAX_VALUE
    // how far outside the box, in degrees (a rough measure is enough to tell regions apart)
    val dx = maxOf(b.west - at.lon, 0.0, at.lon - b.east)
    val dy = maxOf(b.south - at.lat, 0.0, at.lat - b.north)
    dx * dx + dy * dy
}

/**
 * The regions that can route between points: those that contain them all, the smallest first
 * (its graph is the quickest to load). A way near the edge of a city's region may need roads
 * beyond it, which the state's region around it has.
 */
fun regionsFor(regions: List<OfflineRegion>, points: List<LngLat>): List<OfflineRegion> {
    if (points.isEmpty()) return emptyList()
    return regions.filter { r -> points.all(r::contains) }.sortedWith(preferred)
}

private fun point(e: JsonElement): LngLat? {
    val o = e as? JsonObject ?: return null
    val lon = (o["lon"] as? JsonPrimitive)?.doubleOrNull ?: return null
    val lat = (o["lat"] as? JsonPrimitive)?.doubleOrNull ?: return null
    return LngLat(lon, lat)
}

/**
 * Where a request to the router goes: its `locations` (a route), or the ends of its `shape` or
 * `encoded_polyline` (a trace along a route). Empty for what is no such request.
 */
fun requestPoints(body: String): List<LngLat> {
    val o = runCatching { lenient.parseToJsonElement(body) }.getOrNull() as? JsonObject ?: return emptyList()
    (o["locations"] as? JsonArray)?.mapNotNull(::point)?.takeIf { it.isNotEmpty() }?.let { return it }
    // a line: all of it (it may leave the region between its ends)
    (o["shape"] as? JsonArray)?.mapNotNull(::point)?.takeIf { it.isNotEmpty() }?.let { return it }
    val line = (o["encoded_polyline"] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotEmpty() } ?: return emptyList()
    return runCatching { decodePolyline(line, 6) }.getOrNull().orEmpty()
}
