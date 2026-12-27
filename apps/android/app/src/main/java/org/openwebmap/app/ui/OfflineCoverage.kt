package org.openwebmap.app.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.core.view.doOnLayout
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.maps.MapLibreMapOptions
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.openwebmap.app.OwmApp
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.model.MapLayers
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.core.offline.coverageBoxes
import org.openwebmap.app.map.MapStyleKind
import org.openwebmap.app.core.shields.shieldCountries
import org.openwebmap.app.map.baseStyle
import org.openwebmap.app.map.previewStyle
import org.openwebmap.app.map.startMapLibre

/** A separate camera so inspecting a download leaves the trip, location follow and map settings alone. */
@Composable
internal fun OfflineCoverage(region: OfflineRegion, dark: Boolean, language: String, close: () -> Unit) {
    val defaultName = if (region.isArea) stringResource(R.string.routeArea) else region.displayName(language)
    val title = region.localName.ifEmpty { defaultName }
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        val view = LocalView.current
        SideEffect {
            // A dialog has a window of its own, with white bar icons unless told otherwise.
            val window = (view.parent as DialogWindowProvider).window
            WindowCompat.getInsetsController(window, view).apply {
                isAppearanceLightStatusBars = !dark
                isAppearanceLightNavigationBars = !dark
            }
        }
        Surface(Modifier.fillMaxSize().testTag("coverageDialog")) {
            Column(Modifier.safeDrawingPadding()) {
                PanelHeader(title, onBack = close) { MapCreditsButton(satellite = false) }
                Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    key(region.files, dark, language) {
                        val context = LocalContext.current
                        val app = (context.applicationContext as OwmApp).container
                        val style by produceState<String?>(null) {
                            value = withContext(Dispatchers.IO) {
                                val kind = if (dark) MapStyleKind.DARK else MapStyleKind.LIGHT
                                val base = context.assets.baseStyle(kind, MapLayers(localNames = app.settings.prefs.value.layers.localNames), region.bounds?.let(::shieldCountries).orEmpty())
                                previewStyle(base, app.mapFileOf(region).path, language)
                            }
                        }
                        val json = style
                        if (json == null) CircularProgressIndicator()
                        else CoverageMap(remember { region.coverageBoxes() }, json)
                    }
                }
                Text(stringResource(R.string.offlineCoverageHint), Modifier.padding(16.dp), style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

@Composable
private fun CoverageMap(boxes: List<BBox>, json: String) {
    val context = LocalContext.current
    val label = stringResource(R.string.map)
    var coverage by remember { mutableStateOf<Path?>(null) }
    val view = remember {
        startMapLibre(context, (context.applicationContext as OwmApp).container.mapHttp)
        // The default SurfaceView stays blank here if an accessibility service reads the dialog as it opens.
        MapView(context, MapLibreMapOptions.createFromAttributes(context).textureMode(true)).apply {
            onCreate(null)
            contentDescription = label
            getMapAsync { map ->
                map.uiSettings.apply {
                    isLogoEnabled = false
                    isAttributionEnabled = false // MapCreditsButton in the header
                    isRotateGesturesEnabled = false
                    isTiltGesturesEnabled = false
                }
                val bounds = LatLngBounds.Builder()
                val corners = boxes.map {
                    val nw = LatLng(it.north, it.west)
                    val se = LatLng(it.south, it.east)
                    bounds.include(nw).include(se)
                    nw to se
                }
                // North stays up, so each stored cell projects to a rectangle even while zooming.
                fun project() {
                    coverage = Path().apply {
                        for ((nw, se) in corners) {
                            val a = map.projection.toScreenLocation(nw)
                            val b = map.projection.toScreenLocation(se)
                            addRect(Rect(a.x, a.y, b.x, b.y))
                        }
                    }
                }
                map.setStyle(Style.Builder().fromJson(json))
                doOnLayout {
                    val padding = (24 * resources.displayMetrics.density).toInt()
                    map.moveCamera(CameraUpdateFactory.newLatLngBounds(bounds.build(), padding))
                    project()
                    map.addOnCameraMoveListener { project() }
                    // Rotation and folding can resize the map without moving its camera.
                    addOnLayoutChangeListener { _, l, t, r, b, oldL, oldT, oldR, oldB ->
                        if (r - l != oldR - oldL || b - t != oldB - oldT) project()
                    }
                }
            }
        }
    }
    MapViewLifecycle(view)
    AndroidView(factory = { view }, modifier = Modifier.fillMaxSize())
    val edge = MaterialTheme.colorScheme.primary
    if (coverage != null) Canvas(Modifier.fillMaxSize().testTag("offlineCoverage")) {
        val path = coverage ?: return@Canvas
        // Clip the stroke too, so adjacent cells share one outline with no grid lines inside.
        clipPath(path, ClipOp.Difference) {
            drawRect(Color.Black.copy(alpha = 0.48f))
            drawPath(path, edge, style = Stroke(width = 5.dp.toPx()))
        }
    }
}
