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
class TileBuilding(val id: Long?, val part: Boolean, val polygons: List<List<List<LngLat>>>)

/** About 150–220 m here: most buildings touch one or two cells. */
private const val CELL_DEG = 0.002

private fun cellOf(v: Double) = floor(v / CELL_DEG).toLong()

private fun cellKey(x: Long, y: Long) = x * 1_000_000 + y

/** Points by grid cell: tens of thousands of outlines meet thousands of parts, so compare only what is close. */
class PointGrid internal constructor(internal val cells: Map<Long, List<LngLat>>)

fun indexPoints(points: List<LngLat>): PointGrid {
    val cells = HashMap<Long, MutableList<LngLat>>()
    for (p in points) cells.getOrPut(cellKey(cellOf(p.lon), cellOf(p.lat))) { ArrayList() }.add(p)
    return PointGrid(cells)
}

/** Whether any indexed point lies inside the (multi)polygon. */
fun containsAny(polygons: List<List<List<LngLat>>>, grid: PointGrid): Boolean {
    var w = Double.POSITIVE_INFINITY
    var s = Double.POSITIVE_INFINITY
    var e = Double.NEGATIVE_INFINITY
    var n = Double.NEGATIVE_INFINITY
    for (rings in polygons) for (p in rings.firstOrNull().orEmpty()) {
        w = minOf(w, p.lon)
        s = minOf(s, p.lat)
        e = maxOf(e, p.lon)
        n = maxOf(n, p.lat)
    }
    if (!w.isFinite()) return false
    for (x in cellOf(w)..cellOf(e)) {
        for (y in cellOf(s)..cellOf(n)) {
            for (p in grid.cells[cellKey(x, y)].orEmpty()) {
                if (p.lon in w..e && p.lat in s..n && polygons.any { inPolygon(p, it) }) return true
            }
        }
    }
    return false
}

/** Average of the outer ring's vertices (inside for the compact shapes parts usually are). */
private fun representativePoint(b: TileBuilding): LngLat? {
    val ring = b.polygons.firstOrNull()?.firstOrNull()?.takeIf { it.isNotEmpty() } ?: return null
    return LngLat(ring.sumOf { it.lon } / ring.size, ring.sumOf { it.lat } / ring.size)
}

/** The ids of the outlines that have parts inside them (web: `hideOutlinesWithParts`). */
fun outlinesWithParts(buildings: List<TileBuilding>): Set<Long> {
    val parts = buildings.filter { it.part }.mapNotNull(::representativePoint)
    if (parts.isEmpty()) return emptySet()
    val grid = indexPoints(parts)
    return buildings.asSequence()
        .filter { !it.part && it.id != null && containsAny(it.polygons, grid) }
        .mapNotNull { it.id }
        .toSet()
}
