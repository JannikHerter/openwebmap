package org.openwebmap.app.map

import android.graphics.Bitmap
import com.google.gson.JsonObject
import org.maplibre.geojson.Feature
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.MultiPolygon
import org.maplibre.geojson.Point
import org.openwebmap.app.core.model.DrawnGap
import org.openwebmap.app.core.model.DrawnWarning
import org.openwebmap.app.core.model.Polygons

/** The weather warnings and the countries without them, as the map takes them. */
class WarningShapes(val warnings: FeatureCollection, val gaps: FeatureCollection) {
    companion object {
        /** In the order they are drawn. Not on the main thread: a storm has tens of thousands of points. */
        fun of(warnings: List<DrawnWarning>, gaps: List<DrawnGap>) = WarningShapes(
            FeatureCollection.fromFeatures(
                warnings.map { w -> Feature.fromGeometry(multiPolygon(w.area.polygons), JsonObject().apply { addProperty("level", w.level) }) },
            ),
            FeatureCollection.fromFeatures(gaps.map { Feature.fromGeometry(multiPolygon(it.area.polygons)) }),
        )
    }
}

internal fun multiPolygon(polygons: Polygons): MultiPolygon =
    MultiPolygon.fromLngLats(polygons.map { rings -> rings.map { ring -> ring.map { Point.fromLngLat(it.lon, it.lat) } } })

/** The hatching of the countries that aren't available: grey diagonals, or of a `color` (web: warningsMap.ts `hatch`). */
internal fun hatchBitmap(size: Int = 16, color: Int = 0x6b7280): Bitmap {
    val pixels = IntArray(size * size) { i ->
        val alpha = if ((i % size + i / size) % size < size / 5) 190 else 30
        (alpha shl 24) or (color and 0xffffff)
    }
    // MapLibre takes the image's pixel ratio from its density: 2
    return Bitmap.createBitmap(pixels, size, size, Bitmap.Config.ARGB_8888).apply { density = 2 * android.util.DisplayMetrics.DENSITY_DEFAULT }
}
