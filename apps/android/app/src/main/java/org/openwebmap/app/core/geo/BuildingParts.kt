package org.openwebmap.app.core.geo

import org.openwebmap.app.core.api.inPolygon
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.tan

/*
 * OSM convention for 3D buildings: when a building has `building:part`s, only the parts are
 * drawn; the outline usually carries the height of the tallest part (Kölner Dom: a 157 m block
 * over the whole cathedral). The tiles don't say which outlines have parts, so they are found
 * geometrically. Require a ground floor and enough parts to cover half the outline. The web app
 * (map/buildings3d.ts) compares all parts and outlines of the loaded tiles. Here every feature
 * MapLibre hands over costs time on the main thread, so only the few outlines around the parts
 * are asked for, group by group (`map/BuildingParts3d.kt`). The result is the same.
 */

/** An outline of the tiles: its id and its polygons (rings: the outer one, then holes). */
class TileOutline<P>(val id: Long, val polygons: List<List<List<P>>>)

/** About 150–220 m here: most buildings touch one or two cells. */
private const val CELL_DEG = 0.002

/** The parts asked about together lie in one cell of this size: 110 m from south to north. */
private const val GROUP_DEG = 0.001

/** Outlines with more vertices (z14 merges a tile's buildings into a few) aren't read twice. */
private const val BIG_OUTLINE = 40

private fun cellOf(v: Double) = floor(v / CELL_DEG).toLong()

private fun cellKey(x: Long, y: Long) = x * 1_000_000 + y

/** Points by grid cell: an outline is only compared with the points close to it. */
class PointGrid(points: Collection<LngLat>) {
    private val cells = HashMap<Long, MutableList<LngLat>>()

    init {
        for (p in points) cells.getOrPut(cellKey(cellOf(p.lon), cellOf(p.lat))) { ArrayList() }.add(p)
    }

    /**
     * Calls `each` for the points inside the (multi)polygon. Reads the tile's vertices in
     * place, and one polygon at a time: a merged outline is hundreds of houses in one tile.
     */
    fun <P> forEachIn(polygons: List<List<List<P>>>, lon: (P) -> Double, lat: (P) -> Double, each: (LngLat) -> Unit) {
        for (rings in polygons) {
            val outer = rings.firstOrNull() ?: continue
            var w = Double.POSITIVE_INFINITY
            var s = Double.POSITIVE_INFINITY
            var e = Double.NEGATIVE_INFINITY
            var n = Double.NEGATIVE_INFINITY
            for (i in outer.indices) {
                val x = lon(outer[i])
                val y = lat(outer[i])
                w = minOf(w, x)
                s = minOf(s, y)
                e = maxOf(e, x)
                n = maxOf(n, y)
            }
            if (!w.isFinite()) continue
            for (x in cellOf(w)..cellOf(e)) for (y in cellOf(s)..cellOf(n)) {
                for (p in cells[cellKey(x, y)] ?: continue) {
                    if (p.lon in w..e && p.lat in s..n && inPolygon(p, rings, lon, lat)) each(p)
                }
            }
        }
    }
}

/** A building part of the tiles: where it is, and whether it may be from a tile of zoom 14 or less ([isFar]). */
data class TilePart(val at: LngLat, val far: Boolean, val area: Double, val ground: Boolean, val id: String? = null)

/** Degrees squared are enough when both sides of the comparison are in the same building.
 * The first ring of each polygon is its exterior. Subtract the courtyards. */
private fun <P> footprint(polygons: List<List<List<P>>>, lon: (P) -> Double, lat: (P) -> Double): Double {
    var area = 0.0
    for (rings in polygons) for ((index, ring) in rings.withIndex()) {
        var twice = 0.0
        for (i in 1 until ring.size) {
            val a = ring[i - 1]
            val b = ring[i]
            twice += (lon(a) - lon(b)) * (lat(a) + lat(b))
        }
        area += if (index == 0) abs(twice) else -abs(twice)
    }
    return maxOf(0.0, area * 0.5)
}

/** A tile's coordinates at zoom 14, for the whole world: 4096 steps a tile. */
private const val ZOOM_14_STEPS = 4096.0 * (1 shl 14)

/**
 * Where a building part is: the average of its first outer ring's vertices, the closing one
 * included (web: `representativePoint`). Inside it for the compact shapes parts usually are.
 */
fun <P> tilePart(
    polygons: List<List<List<P>>>,
    lon: (P) -> Double,
    lat: (P) -> Double,
    id: String? = null,
    elevated: Boolean = false,
): TilePart? {
    val ring = polygons.firstOrNull()?.firstOrNull()?.takeIf { it.isNotEmpty() } ?: return null
    var x = 0.0
    var y = 0.0
    for (p in ring) {
        x += lon(p)
        y += lat(p)
    }
    return TilePart(LngLat(x / ring.size, y / ring.size), isFar(polygons, lon, lat), footprint(polygons, lon, lat), !elevated, id)
}

/**
 * Whether a feature may be from a tile of zoom 14 or less (MapLibre doesn't say). The tiles of
 * zoom 15 have a grid twice as fine: a vertex between two steps of the coarser one is from there.
 */
private fun <P> isFar(polygons: List<List<List<P>>>, lon: (P) -> Double, lat: (P) -> Double): Boolean =
    polygons.first().first().all { p ->
        val r = Math.toRadians(lat(p))
        onStep((lon(p) + 180) / 360) && onStep((1 - ln(tan(r) + 1 / cos(r)) / PI) / 2)
    }

private fun onStep(world: Double) = abs(world * ZOOM_14_STEPS - Math.rint(world * ZOOM_14_STEPS)) < 0.02

/** Building parts close to each other: the outlines around them are asked for together. */
class PartGroup(val parts: List<LngLat>) {
    val box = BBox(parts.minOf { it.lon }, parts.minOf { it.lat }, parts.maxOf { it.lon }, parts.maxOf { it.lat })
}

/**
 * Which outlines have parts, among the tiles loaded. What was found around a part in a tile of
 * zoom 15 holds as long as such a tile is loaded: moving the map on costs only the new parts.
 * It says nothing about the tiles of zoom 14, where the part can be at the very same place, in
 * an outline with another id: those are looked up each time. Until a part's turn comes, the
 * outlines found around it before count.
 */
class PartOutlines {
    /** The outlines around each part, by its last lookup. */
    private val around = HashMap<LngLat, Set<Long>>()
    /** The outlines found so far around the parts whose own lookup is still to come. */
    private val early = HashMap<LngLat, MutableSet<Long>>()
    private val areas = HashMap<Long, Double>()
    private val pieces = HashMap<Any, TilePart>()
    /** The parts loaded that are in tiles of zoom 15 only. */
    private var near: Set<LngLat> = emptySet()
    /** Those of them whose lookup holds. */
    private val known = HashSet<LngLat>()
    /** The parts inside an outline of zoom 14 (at the edge between the tiles of two zooms). */
    private val inFar = HashSet<LngLat>()
    private var grid = PointGrid(emptyList())
    private val big = HashSet<Long>()

    private val queue = LinkedHashSet<PartGroup>()
    private val unsure = ArrayList<PartGroup>()

    /** The groups whose outlines are still to be looked up. */
    val waiting: Collection<PartGroup> get() = queue

    /** The outlines with parts, as far as they are looked up. */
    val outlines: Set<Long>
        get() {
            val ground = HashSet<Long>()
            val covered = HashMap<Long, Double>()
            for (part in pieces.values) {
                fun add(id: Long) {
                    if (part.ground) ground.add(id)
                    covered[id] = covered.getOrDefault(id, 0.0) + part.area
                }
                val knownIds = around[part.at].orEmpty()
                for (id in knownIds) add(id)
                for (id in early[part.at].orEmpty()) if (id !in knownIds) add(id)
            }
            return ground.filterTo(HashSet()) { covered.getValue(it) >= 0.5 * areas.getValue(it) }
        }

    /** The parts of the tiles loaded now. What belonged to the others is forgotten. */
    fun load(parts: List<TilePart>) {
        // A tile buffer can carry another copy of a neighbouring part. Count
        // the largest piece once, including while both zooms are on screen.
        pieces.clear()
        for (part in parts) {
            val key = part.id ?: part.at
            if (part.area > (pieces[key]?.area ?: 0.0)) pieces[key] = part
        }
        val loaded = pieces.values.mapTo(HashSet()) { it.at }
        around.keys.retainAll(loaded)
        areas.keys.retainAll(around.values.flatten().toSet())
        early.clear()
        inFar.clear()
        big.clear()
        near = loaded - parts.filter { it.far }.mapTo(HashSet()) { it.at }
        known.retainAll(near)
        val new = loaded - known
        grid = PointGrid(new)
        unsure.clear()
        queue.clear()
        new.groupBy { floor(it.lon / GROUP_DEG) to floor(it.lat / GROUP_DEG) }.values.mapTo(queue, ::PartGroup)
    }

    /**
     * The big outlines already read that hold every part of the group: they have nothing to add
     * to it. Another copy of one, cut at a tile's edge, is still asked for if a part of the
     * group isn't inside this one.
     */
    fun read(group: PartGroup): List<Long> = big.filter { id -> group.parts.all { early[it]?.contains(id) == true } }

    /**
     * The outlines that touch the group's box, without the ones [read] named: the lookup is done.
     * Unless `sure`, some may be missing (the map was moving): what was found is right, but a
     * part without an outline has to be asked about again ([retry]).
     */
    fun <P> found(group: PartGroup, outlines: List<TileOutline<P>>, sure: Boolean, lon: (P) -> Double, lat: (P) -> Double) {
        for (o in outlines) {
            areas[o.id] = maxOf(areas[o.id] ?: 0.0, footprint(o.polygons, lon, lat))
            if (o.polygons.sumOf { rings -> rings.sumOf { it.size } } > BIG_OUTLINE) big.add(o.id)
            val far by lazy(LazyThreadSafetyMode.NONE) { isFar(o.polygons, lon, lat) }
            grid.forEachIn(o.polygons, lon, lat) { part ->
                early.getOrPut(part) { HashSet() }.add(o.id)
                if (far) inFar.add(part)
            }
        }
        var open = false
        for (part in group.parts) {
            val found = early.remove(part).orEmpty()
            if (sure || found.isNotEmpty()) around[part] = found
            // (without an outline it is looked up again: its outline may be in a tile to come)
            if (sure && part in near && part !in inFar && found.isNotEmpty()) known.add(part)
            open = open || !sure && found.isEmpty()
        }
        queue.remove(group)
        if (open) unsure.add(group)
    }

    /** The map stands still: the groups [found] wasn't sure about wait for their lookup again. */
    fun retry() {
        queue.addAll(unsure)
        unsure.clear()
    }

    /** Other tiles than before (another style, another archive): start over. */
    fun clear() {
        around.clear()
        load(emptyList())
    }
}
