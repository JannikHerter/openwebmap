package org.openwebmap.app.core.contours

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import org.openwebmap.app.core.geo.LngLat
import kotlin.math.PI
import kotlin.math.atan
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sinh
import kotlin.math.tan

/*
 * Contour lines from the terrain tiles, as the web app's apps/web/src/map/contours.ts sets up
 * maplibre-contour (its thresholds, DEM zoom and overzoom), and how maplibre-contour's
 * src/local-dem-manager.ts (`fetchDem`, `fetchContourTile`, BSD-3-Clause, © Michael Barry) makes
 * one tile of them: the DEM tile and its 8 neighbours, subsampled while smaller than 100 px,
 * averaged onto the grid, then marching squares ([generateIsolines]).
 */

/** Contour interval [minor, major] in metres per zoom (web: contours.ts `THRESHOLDS`). */
val CONTOUR_THRESHOLDS: Map<Int, List<Double>> = mapOf(
    11 to listOf(50.0, 250.0),
    12 to listOf(20.0, 100.0),
    13 to listOf(10.0, 50.0),
    14 to listOf(5.0, 25.0),
    15 to listOf(5.0, 25.0),
)

/** The lines start at zoom 11 (web: style.ts `contourLayers`) and are overzoomed past 15. */
const val CONTOUR_MIN_ZOOM = 11
const val CONTOUR_MAX_ZOOM = 15

/** The terrain archive's deepest zoom, and how many zooms deeper a contour tile is than its DEM. */
const val DEM_MAX_ZOOM = 12
private const val OVERZOOM = 1
private const val SUBSAMPLE_BELOW = 100
const val CONTOUR_EXTENT = 4096

/** The intervals for a zoom: those of the deepest threshold zoom at or above it (maplibre-contour: `getOptionsForZoom`). */
fun contourLevels(zoom: Int): List<Double> =
    CONTOUR_THRESHOLDS.filterKeys { it <= zoom }.maxByOrNull { it.key }?.value.orEmpty()

/** One line: its elevation, and 1 for an index line (every 5th) or 0, as the web app's layers want them. */
class ContourLine(val ele: Double, val level: Int, val points: List<LngLat>)

/** The decoded DEM tile at z/x/y, or null where there is none; throws when it can't be read (not kept). */
fun interface DemSource {
    suspend fun dem(z: Int, x: Int, y: Int): DemTile?
}

/**
 * Terrarium-encoded pixels (`0xAARRGGBB`, as Android's Bitmap gives them) as elevations:
 * `r * 256 + g + b / 256 - 32768` metres (maplibre-contour: decode-image.ts).
 */
fun decodeTerrarium(argb: IntArray, width: Int, height: Int): DemTile {
    val data = FloatArray(width * height)
    for (i in data.indices) {
        val p = argb[i]
        val r = (p shr 16) and 0xff
        val g = (p shr 8) and 0xff
        val b = p and 0xff
        data[i] = (r * 256 + g + b / 256.0 - 32768).toFloat()
    }
    return DemTile(width, height, data)
}

/** A point of tile z/x/y given in tile coordinates (0 to `extent`) on the map. */
fun tilePointToLngLat(z: Int, x: Int, y: Int, px: Double, py: Double, extent: Int = CONTOUR_EXTENT): LngLat {
    val n = (1L shl z).toDouble()
    val wx = (x + px / extent) / n
    val wy = (y + py / extent) / n
    return LngLat(wx * 360 - 180, atan(sinh(PI * (1 - 2 * wy))) * 180 / PI)
}

/** The tile of zoom z a point is on (web mercator, y down). */
fun lngLatToTile(z: Int, at: LngLat): Pair<Int, Int> {
    val n = 1 shl z
    val lat = at.lat.coerceIn(-85.0511, 85.0511) * PI / 180
    val x = floor((at.lon + 180) / 360 * n).toInt().coerceIn(0, n - 1)
    val y = floor((1 - ln(tan(lat) + 1 / kotlin.math.cos(lat)) / PI) / 2 * n).toInt().coerceIn(0, n - 1)
    return x to y
}

/**
 * Contour tiles from a [DemSource]. Keeps the last decoded DEM tiles (a 512 px tile is 1 MB as
 * floats: fewer than the web app's 100) and the last contour tiles.
 */
class ContourTiles(private val source: DemSource, private val demCacheSize: Int = 16, private val tileCacheSize: Int = 64) {
    private val dems = lru<String, DemTile?>(demCacheSize)
    private val tiles = lru<String, List<ContourLine>>(tileCacheSize)

    private suspend fun dem(z: Int, x: Int, y: Int): DemTile? {
        val key = "$z/$x/$y"
        synchronized(dems) { if (dems.containsKey(key)) return dems[key] }
        val tile = source.dem(z, x, y)
        synchronized(dems) { dems[key] = tile }
        return tile
    }

    /** The DEM of a contour tile: a quarter (or less) of a DEM tile below it (`fetchDem`). */
    private suspend fun heightTile(z: Int, x: Int, y: Int): HeightTile? {
        val zoom = max(0, min(z - OVERZOOM, DEM_MAX_ZOOM))
        val subZ = z - zoom
        val div = 1 shl subZ
        val dem = dem(zoom, x / div, y / div) ?: return null
        return HeightTile.fromRawDem(dem).split(subZ, x % div, y % div)
    }

    /** The lines of tile z/x/y; none below zoom 11 or where there is no terrain. */
    suspend fun lines(z: Int, x: Int, y: Int): List<ContourLine> {
        val levels = contourLevels(z)
        if (levels.isEmpty()) return emptyList()
        val key = "$z/$x/$y"
        synchronized(tiles) { tiles[key] }?.let { return it }
        val max = 1 shl z
        val neighbors = coroutineScope {
            (y - 1..y + 1).flatMap { iy ->
                (x - 1..x + 1).map { ix ->
                    async { if (iy < 0 || iy >= max) null else heightTile(z, (ix + max) % max, iy) }
                }
            }.awaitAll()
        }
        // (a neighbour missing at the archive's edge leaves a gap there instead of the whole tile)
        var virtual = HeightTile.combineNeighbors(neighbors) ?: return emptyList<ContourLine>().also { synchronized(tiles) { tiles[key] = it } }
        if (virtual.width >= SUBSAMPLE_BELOW) {
            virtual = virtual.materialize(2)
        } else {
            while (virtual.width < SUBSAMPLE_BELOW) virtual = virtual.subsamplePixelCenters(2).materialize(2)
        }
        virtual = virtual.averagePixelCentersToGrid().materialize(1)
        val isolines = generateIsolines(levels[0], virtual, CONTOUR_EXTENT, 1)
        val lines = isolines.flatMap { (ele, geoms) ->
            val level = levels.indices.maxOf { i -> if (ele % levels[i] == 0.0) i else 0 }
            geoms.map { g ->
                ContourLine(ele, level, List(g.size / 2) { i -> tilePointToLngLat(z, x, y, g[2 * i].toDouble(), g[2 * i + 1].toDouble()) })
            }
        }
        synchronized(tiles) { tiles[key] = lines }
        return lines
    }
}

private fun <K, V> lru(entries: Int) = object : LinkedHashMap<K, V>(16, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, V>?) = size > entries
}
