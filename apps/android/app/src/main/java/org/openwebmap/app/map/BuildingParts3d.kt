package org.openwebmap.app.map

import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.Style
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.expressions.Expression.all
import org.maplibre.android.style.expressions.Expression.eq
import org.maplibre.android.style.expressions.Expression.get
import org.maplibre.android.style.expressions.Expression.literal
import org.maplibre.android.style.expressions.Expression.not
import org.maplibre.android.style.sources.VectorSource
import org.maplibre.geojson.Geometry
import org.maplibre.geojson.MultiPolygon
import org.maplibre.geojson.Point
import org.maplibre.geojson.Polygon
import org.openwebmap.app.core.geo.PartGroup
import org.openwebmap.app.core.geo.PartOutlines
import org.openwebmap.app.core.geo.TileOutline
import org.openwebmap.app.core.geo.tilePart
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.tan

/** The basemap's tiles end here: closer up the same ones are drawn larger. */
private const val TILES_MAX_ZOOM = 15

/** Extruded only from here on (the layer's own minzoom in the exported styles). */
private const val BUILDINGS_MIN_ZOOM = 14.0

/** The lookups hold the main thread at most about this long, then a tap or a swipe gets its turn. */
private const val SLICE_NS = 4_000_000L

/**
 * So long after its last move the map is at rest: the renderer knows the camera's place too, and
 * no scan starts between two quick swipes.
 */
private const val REST_MS = 500L

private const val AROUND_PX = 4

/** What the exported styles' extrusion height asks for (web: buildings3d.ts, `hasParts`). */
private const val HAS_PARTS = "hasParts"

/**
 * The 3D view's outlines with building parts drawn flat (web: map/buildings3d.ts). MapLibre
 * answers questions about its tiles only on the main thread, and every feature in an answer is
 * copied into Java objects there: all buildings of a city's tiles kept it busy for 100–150 ms
 * after every pan (Köln, Galaxy A52s). So this asks for the parts alone, which are few, and
 * then for the outlines around them, in short slices, what is on the screen first.
 *
 * The outlines are marked with feature-state. A new value for the extrusion's height would lay
 * out every loaded tile again, with all its layers.
 */
internal class BuildingParts3d(private val map: MapLibreMap) {
    private val handler = Handler(Looper.getMainLooper())
    private val parts = PartOutlines()
    /** The outlines marked in the renderer. */
    private var flat: Set<Long> = emptySet()
    /** The renderer may not have the marks any more: the next scan sends all of them again. */
    private var resend = false
    /** The view's tiles whose parts are known: the same tiles hold the same buildings. */
    private var tiles: String? = null
    private var churchTiles: String? = null
    private val churches = LinkedHashSet<Pair<Double, Double>>()
    /** The zoom of the tiles drawn last. */
    private var tilesZoom = 0
    /** Tiles of another zoom may still be fading out, and be scanned too: scan again after that. */
    private var mixed = false
    /** Where the camera is, and since when. */
    private var place: CameraPosition? = null
    private var movedAt = 0L
    /** Everything there is to look for from there is queued. */
    private var seen = false
    /** All tiles of the view were there for the last frame. */
    private var full = false

    /** The scan that is running: the groups to look up as seen by this camera. */
    private var running = false
    private var camera: CameraPosition? = null
    private var groups = ArrayDeque<Reachable>()

    /** The map has drawn a frame, `fully` with all tiles there: labels may still fade in. */
    fun onFrame(style: Style, fully: Boolean) {
        full = fully
        val zoom = floor(map.cameraPosition.zoom).toInt().coerceAtMost(TILES_MAX_ZOOM)
        if (zoom != tilesZoom) mixed = true
        tilesZoom = zoom
        if (atRest() && fully) look(style, faded = false)
    }

    /** (By the camera's place: MapLibre's move listener doesn't tell of its own `scrollBy`.) */
    private fun atRest(): Boolean {
        val now = map.cameraPosition
        if (now != place) {
            place = now
            movedAt = SystemClock.uptimeMillis()
            seen = false
        }
        return SystemClock.uptimeMillis() - movedAt >= REST_MS
    }

    /** The map has drawn everything it has asked for (during navigation it moves on right away). */
    fun onIdle(style: Style) {
        look(style, faded = true)
        if (!atRest()) handler.postDelayed({ if (atRest() && full) look(style, faded = false) }, REST_MS)
    }

    private fun look(style: Style, faded: Boolean) {
        val rest = atRest()
        if (!style.isFullyLoaded || map.cameraPosition.zoom < BUILDINGS_MIN_ZOOM) return
        val source = style.getSourceAs<VectorSource>(SRC_BASEMAP) ?: return
        val inView = tilesInView()
        if (rest && tilesZoom >= TILES_MAX_ZOOM && inView != churchTiles && style.getLayer("owm-canopy") != null) {
            churchTiles = inView
            extraChurches(style)
        }
        val new = inView != tiles || mixed && faded
        // (the view can grow without a move: a phone turned round)
        if (seen && !new) return
        if (new) {
            val found = source.querySourceFeatures(arrayOf(BUILDINGS), eq(get("kind"), "building_part"))
            parts.load(found.mapNotNull { part ->
                val elevated = (part.getNumberProperty("min_height")?.toDouble() ?: 0.0) > 0.0
                tilePart(polygonsOf(part.geometry()), Point::longitude, Point::latitude, part.id(), elevated)
            })
            tiles = inView
            if (faded) mixed = false
        }
        parts.retry()
        seen = rest
        camera = null // there may be other groups to look up now
        if (running) return
        running = true
        handler.post { slice(source, false) }
    }

    /** A church may be identified only in the separate overlay archive.
     * Like extraChurches on the web, only publish newly encountered sites.
     * Use world coordinates so neighbouring tiles also recognise them. */
    private fun extraChurches(style: Style) {
        val source = style.getSourceAs<VectorSource>(SRC_OVERLAYS) ?: return
        val filter = all(eq(get("kind"), "place_of_worship"), eq(get("kind_detail"), "christian"))
        var changed = false
        for (f in source.querySourceFeatures(arrayOf("pois"), filter)) {
            val point = f.geometry() as? Point ?: continue
            val r = Math.toRadians(point.latitude().coerceIn(-85.0511, 85.0511))
            val here = (point.longitude() + 180) / 360 to (1 - ln(tan(r) + 1 / cos(r)) / PI) / 2
            if (churches.add(here)) changed = true
            if (churches.size > 128) churches.remove(churches.first())
        }
        if (changed) style.setGlobalStateProperty("owmChurches", JsonArray().apply {
            for ((x, y) in churches) { add(x); add(y) }
        })
    }

    /** Looks up some groups, lets the input and the next frame in, and goes on. */
    private fun slice(source: VectorSource, news: Boolean) {
        var onScreen = news
        val until = System.nanoTime() + SLICE_NS
        do {
            val now = map.cameraPosition
            if (now != camera) groups = ArrayDeque(inReach())
            camera = now
            val next = groups.removeFirstOrNull()
            // what is on the screen doesn't wait for the rest
            if (next == null || onScreen && !next.onScreen) publish(source)
            if (next == null) {
                running = false
                return
            }
            lookUp(next)
            onScreen = next.onScreen
        } while (System.nanoTime() < until)
        handler.post { slice(source, onScreen) }
    }

    /** The outlines around a group of parts, from the index of the tiles drawn. */
    private fun lookUp(at: Reachable) {
        val outline = eq(get("kind"), "building")
        val read = parts.read(at.group)
        val filter = if (read.isEmpty()) outline
        else all(outline, not(Expression.`in`(Expression.id(), literal(read.map { it.toDouble() }.toTypedArray<Any>()))))
        val outlines = map.queryRenderedFeatures(at.box, filter, BUILDINGS_3D_LAYER).mapNotNull { f ->
            f.id()?.toLongOrNull()?.let { TileOutline(it, polygonsOf(f.geometry())) }
        }
        // nothing found proves something only where the map is drawn
        val sure = full && atRest() && map.cameraPosition.zoom >= BUILDINGS_MIN_ZOOM
        parts.found(at.group, outlines, sure, Point::longitude, Point::latitude)
    }

    /** Marks what the scan found, all at once: each change sends the tiles' heights to the GPU again. */
    private fun publish(source: VectorSource) {
        val now = parts.outlines
        for (id in if (resend) now else now - flat) source.mark(id, true)
        for (id in flat - now) source.mark(id, false)
        flat = now
        resend = false
    }

    private fun VectorSource.mark(id: Long, hasParts: Boolean) {
        setFeatureState(BUILDINGS, id.toString(), if (hasParts) MARKED else UNMARKED)
    }

    /**
     * MapLibre made a new renderer (Android took the old one's surface in the background). It
     * has no marks: send them before its tiles are there, and again with the next scan in case
     * that was too early.
     */
    fun onNewRenderer(style: Style?) {
        resend = true
        seen = false
        val source = style?.takeIf { it.isFullyLoaded }?.getSourceAs<VectorSource>(SRC_BASEMAP) ?: return
        for (id in flat) source.mark(id, true)
    }

    /** Another style: its tiles may come from another archive, and the marks may be gone. */
    fun onNewStyle() {
        stop()
        parts.clear()
        tiles = null
        churchTiles = null
        churches.clear()
        full = false
        resend = true
    }

    fun stop() {
        running = false
        seen = false
        mixed = true // the frames until the next scan aren't seen here
        handler.removeCallbacksAndMessages(null)
    }

    /** A group and its box on the screen, in pixels. */
    private class Reachable(val group: PartGroup, val box: RectF, val onScreen: Boolean)

    /**
     * The groups MapLibre can be asked about by their place on the screen, those on it first, from
     * its middle outwards. They may lie outside it, but not behind the camera (a tile near the
     * bottom edge of a tilted map can reach that far): those wait until the map has turned or moved.
     */
    private fun inReach(): List<Reachable> {
        val groups = parts.waiting.toList()
        if (groups.isEmpty()) return emptyList()
        val corners = DoubleArray(groups.size * 8)
        groups.forEachIndexed { i, g ->
            for (corner in 0..3) {
                corners[i * 8 + corner * 2] = if (corner < 2) g.box.south else g.box.north
                corners[i * 8 + corner * 2 + 1] = if (corner % 2 == 0) g.box.west else g.box.east
            }
        }
        val pixels = DoubleArray(corners.size)
        map.projection.toScreenLocations(corners, pixels)
        // the way back doesn't lead to a place behind the camera
        val back = DoubleArray(corners.size)
        map.projection.fromScreenLocations(pixels, back)
        val middleX = map.width / 2.0
        val middleY = map.height / 2.0
        return groups.mapIndexedNotNull { i, g ->
            val at = i * 8 until i * 8 + 8
            // (NaN isn't close to anything)
            if (!at.all { abs(corners[it] - back[it]) < 1e-6 }) return@mapIndexedNotNull null
            val x = at.step(2).map { pixels[it] }
            val y = at.step(2).map { pixels[it + 1] }
            // a little around it: a single part's box is a point, and a moving map is ahead of the renderer
            val box = RectF(x.min().toFloat() - AROUND_PX, y.min().toFloat() - AROUND_PX, x.max().toFloat() + AROUND_PX, y.max().toFloat() + AROUND_PX)
            Reachable(g, box, box.intersects(0f, 0f, map.width, map.height))
        }.sortedWith(compareBy({ !it.onScreen }, { hypot(it.box.centerX() - middleX, it.box.centerY() - middleY) }))
    }

    /** The tiles in view at the map's zoom, as "z/x0-x1/y0-y1" (scanned again only when they change). */
    private fun tilesInView(): String {
        val z = floor(map.cameraPosition.zoom).toInt().coerceIn(0, 22)
        val n = 1 shl z
        val b = map.projection.visibleRegion.latLngBounds
        fun x(lon: Double) = floor((lon + 180) / 360 * n).toInt().coerceIn(0, n - 1)
        fun y(lat: Double): Int {
            val r = Math.toRadians(lat.coerceIn(-85.0511, 85.0511))
            return floor((1 - ln(tan(r) + 1 / cos(r)) / PI) / 2 * n).toInt().coerceIn(0, n - 1)
        }
        return "$z/${x(b.longitudeWest)}-${x(b.longitudeEast)}/${y(b.latitudeNorth)}-${y(b.latitudeSouth)}"
    }

    private fun polygonsOf(g: Geometry?): List<List<List<Point>>> = when (g) {
        is Polygon -> listOf(g.coordinates())
        is MultiPolygon -> g.coordinates()
        else -> emptyList()
    }

    private companion object {
        /** The tiles' layer with the buildings, parts included. */
        const val BUILDINGS = "buildings"
        val MARKED = JsonObject().apply { addProperty(HAS_PARTS, true) }
        val UNMARKED = JsonObject().apply { addProperty(HAS_PARTS, false) }
    }
}
