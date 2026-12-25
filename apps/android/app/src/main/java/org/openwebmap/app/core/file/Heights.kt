package org.openwebmap.app.core.file

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import org.openwebmap.app.core.contours.DEM_MAX_ZOOM
import org.openwebmap.app.core.contours.DemSource
import org.openwebmap.app.core.contours.DemTile
import org.openwebmap.app.core.geo.LngLat
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.tan

/* The height of our terrain along a track, a port of the web app's file/heights.ts. */

/** The coarsest tiles that still say something. */
private const val MIN_ZOOM = 6

/** So many tiles are read at most (~100 kB each): a long track takes coarser ones. */
const val MAX_TILES = 40
private const val AT_ONCE = 4

private data class TileKey(val z: Int, val x: Int, val y: Int)

/** Where a position is in the tile pyramid, in tiles: 3.5 is the middle of the fourth. */
private fun tilePosition(at: LngLat, zoom: Int): Pair<Double, Double> {
    val n = 1 shl zoom
    val rad = at.lat * PI / 180
    return (at.lon + 180) / 360 * n to (1 - ln(tan(rad) + 1 / cos(rad)) / PI) / 2 * n
}

/** The points of a line by the tile they are in. */
private fun byTile(points: List<LngLat>, which: Iterable<Int>, zoom: Int): Map<TileKey, List<Int>> {
    val tiles = LinkedHashMap<TileKey, ArrayList<Int>>()
    val n = 1 shl zoom
    for (i in which) {
        val (x, y) = tilePosition(points[i], zoom)
        // (the tiles end at 85°, and begin again at 180°)
        if (!(y >= 0 && y < n)) continue
        tiles.getOrPut(TileKey(zoom, Math.floorMod(floor(x).toInt(), n), y.toInt())) { ArrayList() } += i
    }
    return tiles
}

/**
 * The height of our terrain at each point in metres, NaN where it has none. Reads the tiles that the
 * contour lines are made of, and nothing else: the server is told no track. Throws when they can't
 * be read.
 */
suspend fun terrainHeights(points: List<LngLat>, terrain: DemSource): DoubleArray {
    val heights = DoubleArray(points.size) { Double.NaN }
    var zoom = DEM_MAX_ZOOM
    var tiles = byTile(points, points.indices, zoom)
    while (tiles.size > MAX_TILES && zoom > MIN_ZOOM) tiles = byTile(points, points.indices, --zoom)

    suspend fun read(key: TileKey, which: List<Int>) {
        val tile = terrain.dem(key.z, key.x, key.y)
        if (tile != null) {
            for (i in which) {
                val (x, y) = tilePosition(points[i], key.z)
                heights[i] = tile.at(x - floor(x), y - floor(y))
            }
        } else if (key.z > MIN_ZOOM) {
            // a fine tile is left out where the coarser one says the same
            for ((parent, some) in byTile(points, which, key.z - 1)) read(parent, some)
        }
    }
    val inFlight = Semaphore(AT_ONCE)
    coroutineScope {
        tiles.map { (key, which) -> async { inFlight.withPermit { read(key, which) } } }.awaitAll()
    }
    return heights
}

/**
 * The height at a place in the tile (0 to 1, from the top left), between the four pixel centres
 * around it. At the tile's edge the last pixel is used: half a pixel, ~6 m.
 */
private fun DemTile.at(x: Double, y: Double): Double {
    // pixel centres sit at (i + 0.5) / size
    val u = (x * width - 0.5).coerceIn(0.0, width - 1.0)
    val v = (y * height - 0.5).coerceIn(0.0, height - 1.0)
    val i = u.toInt().coerceAtMost(width - 2)
    val j = v.toInt().coerceAtMost(height - 2)
    val du = u - i
    val dv = v - j
    fun h(col: Int, row: Int) = data[row * width + col].toDouble()
    return h(i, j) * (1 - du) * (1 - dv) + h(i + 1, j) * du * (1 - dv) + h(i, j + 1) * (1 - du) * dv + h(i + 1, j + 1) * du * dv
}
