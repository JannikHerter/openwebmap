package org.openwebmap.app.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.openwebmap.app.R
import org.openwebmap.app.core.api.STREET_DOTS_MIN_ZOOM
import org.openwebmap.app.core.api.STREET_TILES_MIN_ZOOM
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.airState
import org.openwebmap.app.core.model.streetPhotosKey
import org.openwebmap.app.data.BaseLayer
import org.openwebmap.app.data.Prefs
import org.openwebmap.app.map.MapController
import org.openwebmap.app.map.STREET_LEGEND

private val STREET_KEY = streetPhotosKey(STREET_TILES_MIN_ZOOM.toDouble(), STREET_DOTS_MIN_ZOOM.toDouble())

/** Name and icon as in the layer list (web: map/MapLegends.tsx), by the names in legend.json. */
private val STYLE_LAYERS = listOf(
    Triple("transit", R.drawable.ic_train, R.string.layerTransit),
    Triple("hiking", R.drawable.ic_walk, R.string.layerHiking),
    Triple("cycling", R.drawable.ic_bike, R.string.layerCycling),
    Triple("contours", R.drawable.ic_contours, R.string.layerContours),
    Triple("indoor", R.drawable.ic_indoor, R.string.layerIndoor),
)

/**
 * The legends of the layers that are on (the rain radar's is its bar). `tiles`: also those drawn
 * from tiles, which leave the map clear while a place or a route is open.
 */
@Composable
internal fun MapLegends(
    controller: MapController?,
    prefs: Prefs,
    dark: Boolean,
    air: AirUi,
    view: BBox?,
    zoom: Double,
    tiles: Boolean,
    onRetryAir: () -> Unit,
    /** Of the weather warnings layer, while it is on. */
    warnings: ((view: BBox?, center: LngLat) -> LegendCard)?,
    /** Of the wildfire layer, likewise. */
    fires: ((view: BBox?, center: LngLat) -> LegendCard)?,
    onFold: (String, Boolean) -> Unit,
) {
    if (controller == null) return
    val states by controller.layerStates.collectAsStateWithLifecycle()
    val layers = prefs.layers
    val satellite = prefs.baseLayer == BaseLayer.SATELLITE
    val look = if (satellite) "satellite" else if (dark) "dark" else "light"
    val cards = buildList {
        if (layers.air) {
            val state = airState(air.stations, air.failed, view, controller.center, air.atMs)
            add(LegendCard("air", R.drawable.ic_wind, R.string.airQuality, state, onRetryAir, "airLegend") { AirScale(air) })
        }
        if (warnings != null) add(warnings(view, controller.center))
        if (fires != null) add(fires(view, controller.center))
        if (!tiles) return@buildList
        for ((id, icon, title) in STYLE_LAYERS) {
            val key = controller.legends[id]?.key?.get(look).orEmpty()
            // (the floors are plain: only when there are none to see)
            if (id !in states || key.isEmpty() && states[id] == null) continue
            add(LegendCard(id, icon, title, states[id], controller::retryLayers) { LegendKey(key, zoom, onPhotos = satellite && !dark) })
        }
        if (STREET_LEGEND in states) {
            add(LegendCard(STREET_LEGEND, R.drawable.ic_camera, R.string.layerStreetPhotos, states[STREET_LEGEND], controller::retryLayers) { LegendKey(STREET_KEY, zoom) })
        }
    }
    LayerLegends(cards, prefs.foldedLegends, onFold)
}
