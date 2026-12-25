package org.openwebmap.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.openwebmap.app.R
import org.openwebmap.app.core.api.STREET_DOTS_MIN_ZOOM
import org.openwebmap.app.core.api.STREET_TILES_MIN_ZOOM
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.LayerState
import org.openwebmap.app.core.model.airState
import org.openwebmap.app.core.model.streetPhotosKey
import org.openwebmap.app.core.offline.CYCLEWAYS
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
    Triple("pistes", R.drawable.ic_ski, R.string.layerPistes),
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
    /** Only what comes from the region then. */
    offline: Boolean,
    air: AirUi,
    view: BBox?,
    zoom: Double,
    tiles: Boolean,
    onRetryAir: () -> Unit,
    /** Of the weather warnings layer, while it is on. */
    warnings: ((view: BBox?, center: LngLat) -> LegendCard)?,
    onFold: (String, Boolean) -> Unit,
) {
    if (controller == null) return
    val states by controller.layerStates.collectAsStateWithLifecycle()
    val layers = prefs.layers
    val satellite = prefs.baseLayer == BaseLayer.SATELLITE && !offline
    val look = if (satellite) "satellite" else if (dark) "dark" else "light"
    val cards = buildList {
        if (layers.air && !offline) {
            val state = airState(air.stations, air.failed, view, controller.center, air.atMs)
            add(LegendCard("air", R.drawable.ic_wind, R.string.airQuality, state, onRetryAir, "airLegend") { AirScale(air) })
        }
        if (warnings != null && !offline) add(warnings(view, controller.center))
        if (!tiles) return@buildList
        fun keyOf(id: String) = if (id in states) controller.legends[id]?.key?.get(look).orEmpty() else emptyList()
        for ((id, icon, title) in STYLE_LAYERS) {
            // the hiking map has the lifts too, where there are any (offline only them); with the
            // pistes on, their legend says it
            val lifts = if (id == "hiking" && layers.hiking && !layers.pistes && states["lifts"] == null) keyOf("lifts") else emptyList()
            // … and the cycling map tracks and lanes (offline only them); the routes' tiles say how it
            // is, but a failure of the others must not look like "no track here"
            val ways = if (id == "cycling" && CYCLEWAYS in states) controller.legends[CYCLEWAYS] else null
            val tracks = ways != null && zoom >= ways.from
            val byWays = ways != null &&
                (id !in states || states[CYCLEWAYS] == LayerState.Failed || (tracks && states[id] == LayerState.Empty))
            val state = states[if (byWays) CYCLEWAYS else id]
            val key = keyOf(id) + lifts + if (ways != null) keyOf(CYCLEWAYS) else emptyList()
            // (the floors are plain: only when there are none to see)
            if (key.isEmpty() && state == null) continue
            add(LegendCard(id, icon, title, state, controller::retryLayers) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    LegendKey(key, zoom, onPhotos = satellite && !dark)
                    val note = if (id == "pistes") R.string.pisteNote else if (tracks) R.string.cycleNote else null
                    if (note != null) Text(stringResource(note), style = MaterialTheme.typography.bodySmall)
                }
            })
        }
        if (STREET_LEGEND in states && !offline) {
            add(LegendCard(STREET_LEGEND, R.drawable.ic_camera, R.string.layerStreetPhotos, states[STREET_LEGEND], controller::retryLayers) { LegendKey(STREET_KEY, zoom) })
        }
    }
    LayerLegends(cards, prefs.foldedLegends, onFold)
}
