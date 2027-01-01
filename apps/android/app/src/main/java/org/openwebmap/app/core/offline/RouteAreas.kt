package org.openwebmap.app.core.offline

import kotlinx.serialization.Serializable
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.densify
import java.security.MessageDigest
import kotlin.math.cos
import kotlin.math.floor

/*
 * The area around a route: what the phone downloads when a trip starts that no region on it
 * covers, so that it can still find a way round a closure (or back to the route) without a
 * connection. The server makes its files from 0.25° cells (Valhalla's level-2 tiles, about
 * 28 × 18 km here: apps/places/src/offline-corridor.ts); the phone keeps the last few areas
 * for a while (the way back, the next day's drives on holiday).
 */

/** A cell's side, in degrees: Valhalla's level-2 tiles. */
const val CELL_DEG = 0.25
internal const val CELL_COLS = 1440
private const val CELL_ROWS = 720

/**
 * The server makes an area of at most this many cells: about 2,500 km of a straight route (one
 * cell every 12 km, with those within 5 km beside it). More than one trip in the region.
 */
const val MAX_AREA_CELLS = 256

/** How far either side of the route the area reaches: a detour round a closure, a wrong turn. */
const val AREA_AROUND_M = 5_000.0

/** How many areas the phone keeps: the least recently used goes when another arrives. */
const val AREAS_KEPT = 3

/** How long to wait during a trip before asking again for an area the server didn't give or the download didn't finish. */
const val AREA_RETRY_MS = 60_000L

/** An area not used for this long is deleted. */
const val AREA_KEEP_MS = 8L * 24 * 60 * 60 * 1000

/** The cell a point is in. */
fun cellAt(p: LngLat): Int {
    val col = floor((p.lon + 180) / CELL_DEG).toInt().coerceIn(0, CELL_COLS - 1)
    val row = floor((p.lat + 90) / CELL_DEG).toInt().coerceIn(0, CELL_ROWS - 1)
    return row * CELL_COLS + col
}

/** Visit the server's cell boxes without allocating a list of them on every position fix. */
internal inline fun OfflineRegion.forEachCoverageBox(visit: (Double, Double, Double, Double) -> Unit) {
    if (!isArea) {
        bounds?.let { visit(it.west, it.south, it.east, it.north) }
        return
    }
    for (id in cells) {
        val west = (id % CELL_COLS) * CELL_DEG - 180
        val south = (id / CELL_COLS) * CELL_DEG - 90
        visit(west, south, west + CELL_DEG, south + CELL_DEG)
    }
}

fun OfflineRegion.coverageBoxes(): List<BBox> = buildList {
    forEachCoverageBox { west, south, east, north -> add(BBox(west, south, east, north)) }
}

/** The cells' part of the server's file names: their ids in base 36, ascending, joined by "-". */
fun cellsName(cells: Collection<Int>): String = cells.toSortedSet().joinToString("-") { it.toString(36) }

/**
 * The cells within `aroundM` of the route, ascending; for a route too long for one area, those
 * of its beginning (`max` cells): the part driven first.
 */
fun cellsAlong(shape: List<LngLat>, aroundM: Double = AREA_AROUND_M, max: Int = MAX_AREA_CELLS): List<Int> {
    val found = LinkedHashSet<Int>()
    // every kilometre, a box of aroundM each way: a cell is wider than that box is high or wide
    // (up to 60° north), so its corners, sides and middle hit every cell it touches
    for (p in densify(shape, 1_000.0)) {
        val dLat = aroundM / 111_320.0
        val dLon = aroundM / (111_320.0 * cos(Math.toRadians(p.lat)).coerceAtLeast(0.2))
        val near = buildList {
            for (i in -1..1) for (j in -1..1) add(cellAt(LngLat(p.lon + i * dLon, p.lat + j * dLat)))
        }
        // a cell that doesn't fit any more: the area ends here
        if (found.size + near.count { it !in found } > max) break
        found += near
    }
    return found.sorted()
}

/** The id of the area of these cells on the phone (a name of its files). */
fun areaId(cells: Collection<Int>): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(cellsName(cells).toByteArray())
    return "area-" + digest.take(6).joinToString("") { "%02x".format(it) }
}

/** What the server says an area is made of (`/tiles/offline/corridor/<cells>.json`). */
@Serializable
data class AreaInfo(
    val built: String = "",
    /** west, south, east, north */
    val bbox: List<Double> = emptyList(),
    val mapBytes: Long = 0,
    val routingBytes: Long = 0,
    val routingGzBytes: Long = 0,
    val layout: AreaLayout? = null,
)

/** The area of `cells` as a region on the phone; null for an answer that is none. */
fun areaRegion(cells: List<Int>, info: AreaInfo): OfflineRegion? {
    if (cells.isEmpty() || !isBuildStamp(info.built) || info.bbox.size != 4 || info.mapBytes <= 0 ||
        info.routingBytes <= 0 || info.routingGzBytes <= 0 ||
        info.mapBytes > Long.MAX_VALUE / 2 || maxOf(info.routingBytes, info.routingGzBytes) > Long.MAX_VALUE / 2
    ) {
        return null
    }
    return OfflineRegion(
        id = areaId(cells),
        bbox = info.bbox,
        mapBytes = info.mapBytes,
        routingBytes = info.routingBytes,
        routingGzBytes = info.routingGzBytes,
        built = info.built,
        cells = cells.sorted(),
    )
}

/** An area on the phone, and when a trip last used it. */
@Serializable
data class RouteArea(val region: OfflineRegion, val usedAtMs: Long, val indexHash: String? = null)

/**
 * The region or area on the phone that holds the whole route (the router on the phone needs
 * one with all of it), the smallest first; null if none does.
 */
fun coveredBy(regions: List<OfflineRegion>, shape: List<LngLat>): OfflineRegion? = regionsFor(regions, shape).firstOrNull()

/**
 * Which areas stay: none unused for `AREA_KEEP_MS`, and of the rest the `kept` used most
 * recently. (Areas to delete are those not in the answer.)
 */
fun areasKept(areas: List<RouteArea>, nowMs: Long, kept: Int = AREAS_KEPT): List<RouteArea> =
    areas.filter { nowMs - it.usedAtMs < AREA_KEEP_MS }.sortedByDescending { it.usedAtMs }.take(kept)
