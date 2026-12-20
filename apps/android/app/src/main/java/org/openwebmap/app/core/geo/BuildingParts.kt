package org.openwebmap.app.core.geo

import org.openwebmap.app.core.api.inPolygon
import kotlin.math.floor

/*
 * OSM convention for 3D buildings: when a building has `building:part`s, only the parts are
 * drawn; the outline usually carries the height of the tallest part (Kölner Dom: a 157 m block
 * over the whole cathedral). The tiles don't say which outlines have parts, so they are found
 * geometrically in the loaded tiles. A port of the web app's map/buildings3d.ts; the web app
 * marks them with feature-state, which MapLibre Native has no API for: the map draws the
 * outlines with these ids flat instead (`MapController`).
 */

/** A building of the tiles: its id, whether it is a part, and its polygons (rings: outline, then holes). */
class TileBuilding<P>(val id: Long?, val part: Boolean, val polygons: List<List<List<P>>>)

/** About 150–220 m here: most buildings touch one or two cells. */
private const val CELL_DEG = 0.002

internal fun cellOf(v: Double) = floor(v / CELL_DEG).toLong()

internal fun cellKey(x: Long, y: Long) = x * 1_000_000 + y

/** Points by grid cell: tens of thousands of outlines meet thousands of parts, so compare only what is close. */
class PointGrid internal constructor(internal val cells: Map<Long, List<LngLat>>)

fun indexPoints(points: List<LngLat>): PointGrid {
    val cells = HashMap<Long, MutableList<LngLat>>()
    for (p in points) cells.getOrPut(cellKey(cellOf(p.lon), cellOf(p.lat))) { ArrayList() }.add(p)
    return PointGrid(cells)
}

/** Whether any indexed point lies inside the (multi)polygon. */
internal inline fun <P> containsAny(
    polygons: List<List<List<P>>>,
    grid: PointGrid,
    lon: (P) -> Double,
    lat: (P) -> Double,
): Boolean {
    var w = Double.POSITIVE_INFINITY
    var s = Double.POSITIVE_INFINITY
    var e = Double.NEGATIVE_INFINITY
    var n = Double.NEGATIVE_INFINITY
    for (rings in polygons) {
        val outer = rings.firstOrNull() ?: continue
        for (i in outer.indices) {
            val p = outer[i]
            val x = lon(p)
            val y = lat(p)
            w = minOf(w, x)
            s = minOf(s, y)
            e = maxOf(e, x)
            n = maxOf(n, y)
        }
    }
    if (!w.isFinite()) return false
    for (x in cellOf(w)..cellOf(e)) {
        for (y in cellOf(s)..cellOf(n)) {
            val points = grid.cells[cellKey(x, y)] ?: continue
            for (p in points) {
                if (p.lon in w..e && p.lat in s..n && polygons.any { inPolygon(p, it, lon, lat) }) return true
            }
        }
    }
    return false
}

/**
 * The ids of the outlines that have parts inside them (web: `hideOutlinesWithParts`).
 * Read the tile's vertices in place. Only the representative point of each building
 * part needs new coordinates, even in a city with tens of thousands of vertices.
 */
internal inline fun <P> outlinesWithParts(
    buildings: List<TileBuilding<P>>,
    lon: (P) -> Double,
    lat: (P) -> Double,
): Set<Long> {
    val parts = ArrayList<LngLat>()
    for (b in buildings) {
        if (!b.part) continue
        // Average the first outer ring's vertices, including its closing point.
        val ring = b.polygons.firstOrNull()?.firstOrNull()?.takeIf { it.isNotEmpty() } ?: continue
        var x = 0.0
        var y = 0.0
        for (p in ring) {
            x += lon(p)
            y += lat(p)
        }
        parts.add(LngLat(x / ring.size, y / ring.size))
    }
    if (parts.isEmpty()) return emptySet()
    val grid = indexPoints(parts)
    val ids = LinkedHashSet<Long>()
    for (b in buildings) {
        if (!b.part && b.id != null && containsAny(b.polygons, grid, lon, lat)) ids.add(b.id)
    }
    return ids
}
