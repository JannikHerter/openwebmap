package org.openwebmap.app.map

import org.maplibre.android.style.layers.Layer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyFactory.visibility
import org.maplibre.android.style.sources.GeoJsonOptions
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.geojson.FeatureCollection

/**
 * One style's source and all the layers drawing it. MapLibre Native builds and updates a
 * tile pyramid even for empty GeoJSON if any of its layers is visible. Keep empty overlays
 * in their usual order but hidden, so panning and zooming skip those tiles entirely.
 *
 * [synchronous]: new data is in the next frame, not a few frames later. Only for a few features.
 */
internal class MapOverlay(
    val id: String,
    data: FeatureCollection,
    private var enabled: Boolean,
    synchronous: Boolean = false,
    options: GeoJsonOptions = GeoJsonOptions(),
) {
    val source = GeoJsonSource(id, data, options.withSynchronousUpdate(synchronous))
    private val layers = ArrayList<Layer>()
    private var populated = !data.features().isNullOrEmpty()
    private var visible = enabled && populated

    fun attach(layer: Layer) {
        layers.add(layer)
        if (!visible) layer.setProperties(visibility(Property.NONE))
    }

    fun setGeoJson(data: FeatureCollection) {
        val hasFeatures = !data.features().isNullOrEmpty()
        if (!hasFeatures && !populated) return
        source.setGeoJson(data)
        populated = hasFeatures
        syncVisibility()
    }

    fun enable(value: Boolean) {
        enabled = value
        syncVisibility()
    }

    private fun syncVisibility() {
        val show = enabled && populated
        if (show == visible) return
        visible = show
        val value = if (show) Property.VISIBLE else Property.NONE
        for (layer in layers) layer.setProperties(visibility(value))
    }
}
