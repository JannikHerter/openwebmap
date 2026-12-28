package org.openwebmap.app.map

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.util.DisplayMetrics
import androidx.core.graphics.createBitmap
import com.google.gson.JsonObject
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngQuad
import org.maplibre.android.maps.Style
import org.maplibre.android.style.expressions.Expression.coalesce
import org.maplibre.android.style.expressions.Expression.get
import org.maplibre.android.style.expressions.Expression.has
import org.maplibre.android.style.expressions.Expression.literal
import org.maplibre.android.style.expressions.Expression.switchCase
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyFactory.iconImage
import org.maplibre.android.style.layers.PropertyFactory.iconRotate
import org.maplibre.android.style.layers.PropertyFactory.iconRotationAlignment
import org.maplibre.android.style.layers.PropertyFactory.rasterFadeDuration
import org.maplibre.android.style.layers.PropertyFactory.rasterOpacity
import org.maplibre.android.style.layers.PropertyFactory.textColor
import org.maplibre.android.style.layers.PropertyFactory.textField
import org.maplibre.android.style.layers.PropertyFactory.textFont
import org.maplibre.android.style.layers.PropertyFactory.textHaloColor
import org.maplibre.android.style.layers.PropertyFactory.textHaloWidth
import org.maplibre.android.style.layers.PropertyFactory.textOffset
import org.maplibre.android.style.layers.PropertyFactory.textSize
import org.maplibre.android.style.layers.RasterLayer
import org.maplibre.android.style.layers.SymbolLayer
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.android.style.sources.ImageSource
import org.maplibre.geojson.Feature
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.Point
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.model.ForecastValue
import org.openwebmap.app.core.model.HourValues
import org.openwebmap.app.core.model.valuesIn

private const val PICTURE = "owm-forecast"
private const val NUMBERS = "owm-forecast-numbers"
private const val ARROW = "owm-forecast-arrow"

/** `colors`: the picture `hour` was read from. `text`: a value as the map writes it. */
class ForecastPicture(val hour: HourValues, val colors: Bitmap, val text: (ForecastValue) -> String)

/** Wind or temperature on the map (web: weather/ForecastLayer.tsx): colours under the roads, numbers under the names. */
internal object ForecastOverlay {
    fun remove(style: Style) {
        for (id in listOf(NUMBERS, PICTURE)) {
            style.removeLayer(id)
            style.removeSource(id)
        }
    }

    fun draw(style: Style, picture: ForecastPicture, dark: Boolean) {
        val existing = style.getSourceAs<ImageSource>(PICTURE)
        if (existing != null) return existing.setImage(picture.colors)
        val b = picture.hour.bounds
        val quad = LatLngQuad(LatLng(b.north, b.west), LatLng(b.north, b.east), LatLng(b.south, b.east), LatLng(b.south, b.west))
        style.addSource(ImageSource(PICTURE, quad, picture.colors))
        // (light colours on a dark map: with less of them its names stay the brightest)
        val raster = RasterLayer(PICTURE, PICTURE).withProperties(rasterOpacity(if (dark) 0.5f else 0.7f), rasterFadeDuration(0f))
        val roads = style.layers.firstOrNull { ABOVE.containsMatchIn(it.id) }
        val labels = LABELS_START_LAYER.takeIf { style.getLayer(it) != null }
        (roads?.id ?: labels)?.let { style.addLayerBelow(raster, it) } ?: style.addLayer(raster)

        style.addImage(ARROW, arrowBitmap())
        style.addSource(GeoJsonSource(NUMBERS))
        val numbers = SymbolLayer(NUMBERS, NUMBERS).withProperties(
            textField(get("text")),
            textFont(arrayOf("Noto Sans Medium")),
            textSize(13f),
            iconImage(switchCase(has("to"), literal(ARROW), literal(""))),
            iconRotate(coalesce(get("to"), literal(0))),
            iconRotationAlignment(Property.ICON_ROTATION_ALIGNMENT_MAP),
            textOffset(switchCase(has("to"), literal(arrayOf(0f, 1.4f)), literal(arrayOf(0f, 0f)))),
            textColor("#111827"),
            textHaloColor("rgba(255, 255, 255, 0.85)"),
            textHaloWidth(1.5f),
        )
        if (labels != null) style.addLayerBelow(numbers, labels) else style.addLayer(numbers)
    }

    /** The numbers of a view, and a little around it for a map that is being moved. */
    fun write(style: Style, picture: ForecastPicture, view: BBox, zoom: Double) {
        val dx = (view.east - view.west) / 4
        val dy = (view.north - view.south) / 4
        val around = BBox(view.west - dx, maxOf(-85.0, view.south - dy), view.east + dx, minOf(85.0, view.north + dy))
        style.getSourceAs<GeoJsonSource>(NUMBERS)?.setGeoJson(
            FeatureCollection.fromFeatures(
                picture.hour.valuesIn(around, zoom).map { (at, value) ->
                    Feature.fromGeometry(
                        Point.fromLngLat(at.lon, at.lat),
                        JsonObject().apply {
                            addProperty("text", picture.text(value))
                            value.from?.let { addProperty("to", (it + 180) % 360) }
                        },
                    )
                },
            ),
        )
    }
}

/** The style's layers from the roads on: the colours go under them. */
private val ABOVE = Regex("^(roads|tunnels|buildings|boundaries)")

/** An arrow to the north, dark with a white edge to be seen on any colour (web: forecastMap.ts `arrow`). */
internal fun arrowBitmap(size: Int = 40): Bitmap {
    val bitmap = createBitmap(size, size)
    val canvas = Canvas(bitmap)
    val middle = size / 2f
    val top = size * 0.14f
    val wing = size * 0.24f
    for ((color, width) in listOf(Color.WHITE to size * 0.22f, Color.rgb(31, 31, 31) to size * 0.1f)) {
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            this.color = color
            strokeWidth = width
            strokeCap = Paint.Cap.ROUND
        }
        canvas.drawLine(middle, size * 0.86f, middle, top, paint)
        canvas.drawLine(middle - wing, top + wing, middle, top, paint)
        canvas.drawLine(middle + wing, top + wing, middle, top, paint)
    }
    // MapLibre takes the image's pixel ratio from its density: 2
    return bitmap.apply { density = 2 * DisplayMetrics.DENSITY_DEFAULT }
}
