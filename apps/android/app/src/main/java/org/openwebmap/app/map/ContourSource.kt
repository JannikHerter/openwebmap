package org.openwebmap.app.map

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.style.sources.GeometryTileProvider
import org.maplibre.geojson.Feature
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.LineString
import org.maplibre.geojson.Point
import org.openwebmap.app.core.api.Http
import org.openwebmap.app.core.contours.ContourTiles
import org.openwebmap.app.core.contours.DemSource
import org.openwebmap.app.core.contours.decodeTerrarium
import org.openwebmap.app.core.contours.lngLatToTile
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.PmTilesException
import org.openwebmap.app.core.geo.PmTilesReader

/*
 * The contour lines for MapLibre Native. The web app registers maplibre-contour's protocol
 * (map/contours.ts); Native has no protocols, so a CustomGeometrySource asks for each tile's
 * features, which core/contours computes from the terrain archive's tiles.
 */

/** The terrain tiles (terrarium WebP) of the server's archive, decoded. */
fun terrainDem(http: Http): DemSource {
    val archive = PmTilesReader { offset, length -> http.getRange("/tiles/terrain.pmtiles", offset, length) }
    val options = BitmapFactory.Options().apply {
        inPreferredConfig = Bitmap.Config.ARGB_8888
        // the colours are numbers: nothing may scale or blend them
        inPremultiplied = false
        inScaled = false
    }
    return DemSource { z, x, y ->
        val bytes = archive.tile(z, x, y) ?: return@DemSource null
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: throw PmTilesException("terrain tile $z/$x/$y not an image")
        try {
            val pixels = IntArray(bitmap.width * bitmap.height)
            bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
            decodeTerrarium(pixels, bitmap.width, bitmap.height)
        } finally {
            bitmap.recycle()
        }
    }
}

/** Runs on MapLibre's worker threads: it may block. A tile that fails stays empty. */
internal class ContourProvider(private val tiles: ContourTiles) : GeometryTileProvider {
    override fun getFeaturesForBounds(bounds: LatLngBounds, zoomLevel: Int): FeatureCollection {
        val center = bounds.center
        val (x, y) = lngLatToTile(zoomLevel, LngLat(center.longitude, center.latitude))
        val lines = try {
            runBlocking { tiles.lines(zoomLevel, x, y) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            emptyList()
        }
        return FeatureCollection.fromFeatures(
            lines.map { line ->
                Feature.fromGeometry(LineString.fromLngLats(line.points.map { Point.fromLngLat(it.lon, it.lat) })).apply {
                    addNumberProperty("ele", line.ele)
                    addNumberProperty("level", line.level)
                }
            },
        )
    }
}
