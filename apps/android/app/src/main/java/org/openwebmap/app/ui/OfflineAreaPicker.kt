package org.openwebmap.app.ui

import android.text.format.Formatter
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.MapLibreMap
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.offline.MAX_AREA_CELLS
import org.openwebmap.app.core.offline.OfflineBox
import org.openwebmap.app.core.offline.OfflineRegion
import org.openwebmap.app.data.scheduled
import org.openwebmap.app.map.MapController
import java.util.Locale
import kotlin.math.roundToInt

@Composable
internal fun boxName(box: OfflineBox) = stringResource(R.string.offlineBoxName, box.center.lat, box.center.lon)

/** Pan the existing map under the selection. Ask for the file sizes when the map settles. */
@Composable
internal fun BoxScope.OfflineAreaPicker(vm: AppViewModel, ui: UiState, server: String, controller: MapController?, layout: PaneLayout) {
    val box = ui.offlineBox ?: return
    val density = LocalDensity.current
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val top = with(density) { WindowInsets.safeDrawing.asPaddingValues().calculateTopPadding().roundToPx() }
    val margin = with(density) { 24.dp.roundToPx() }
    var height by remember { mutableIntStateOf(0) }
    var moving by remember { mutableStateOf(false) }
    if (controller != null && height > 0) {
        val map = controller.map
        var frame by remember { mutableStateOf(Rect.Zero) }
        DisposableEffect(controller, box, layout, height, top, rtl) {
            val settings = map.uiSettings
            val rotate = settings.isRotateGesturesEnabled
            val tilt = settings.isTiltGesturesEnabled
            settings.isRotateGesturesEnabled = false
            settings.isTiltGesturesEnabled = false
            val start = if (layout is PaneLayout.Side) with(density) { layout.mapStartDp.dp.roundToPx() } else 0
            val bottom = when (layout) {
                PaneLayout.Sheet -> height
                is PaneLayout.Side -> 0
                is PaneLayout.Tabletop -> map.height.roundToInt() - with(density) { layout.mapBottomDp.dp.roundToPx() }
            }
            controller.onUserMoved()
            controller.setPadding(if (rtl) 0 else start, top, if (rtl) start else 0, bottom)
            controller.fit(box.bounds, margin, animate = false)
            moving = false
            // The Mercator middle fitted by the map can be a whole row north of the
            // middle in degrees. Apply just the movement since the fit to the grid.
            val fitted = controller.center
            fun selection(): OfflineBox {
                val at = controller.center
                val center = LngLat(box.center.lon + (at.lon - fitted.lon), box.center.lat + (at.lat - fitted.lat))
                return OfflineBox.around(center, box.columns, box.rows)
            }
            fun draw() {
                val b = selection().bounds
                val nw = map.projection.toScreenLocation(LatLng(b.north, b.west))
                val se = map.projection.toScreenLocation(LatLng(b.south, b.east))
                frame = Rect(nw.x, nw.y, se.x, se.y)
            }
            draw()
            val move = MapLibreMap.OnCameraMoveListener {
                moving = true
                draw()
            }
            val idle = MapLibreMap.OnCameraIdleListener {
                moving = false
                draw()
                vm.selectOfflineBox(selection())
            }
            map.addOnCameraMoveListener(move)
            map.addOnCameraIdleListener(idle)
            onDispose {
                map.removeOnCameraMoveListener(move)
                map.removeOnCameraIdleListener(idle)
                settings.isRotateGesturesEnabled = rotate
                settings.isTiltGesturesEnabled = tilt
                controller.onUserMoved()
            }
        }
        val accent = MaterialTheme.colorScheme.primary
        Canvas(Modifier.fillMaxSize()) {
            val r = frame
            clipRect(r.left, r.top, r.right, r.bottom, ClipOp.Difference) { drawRect(Color.Black.copy(alpha = 0.48f)) }
            drawRect(Color.White, r.topLeft, r.size, style = Stroke(5.dp.toPx()))
            drawRect(accent, r.topLeft, r.size, style = Stroke(3.dp.toPx()))
        }
    }

    val panel = when (layout) {
        PaneLayout.Sheet -> Modifier.align(Alignment.BottomCenter).fillMaxWidth().fillMaxHeight(0.48f)
        is PaneLayout.Side -> Modifier.align(Alignment.CenterStart).width(layout.widthDp.dp).fillMaxHeight()
        is PaneLayout.Tabletop -> Modifier.fillMaxSize().padding(top = layout.panelTopDp.dp)
    }
    Surface(panel.onSizeChanged { height = it.height }.testTag("offlineAreaPicker")) {
        Column(Modifier.windowInsetsPadding(WindowInsets.safeDrawing).verticalScroll(rememberScrollState())) {
            PanelHeader(stringResource(R.string.offlinePickArea), onBack = { vm.back() })
            Text(stringResource(R.string.offlineBoxHint), Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall)
            val b = box.bounds
            val locale = Locale.forLanguageTag(vm.strings.locale)
            val widthM = distanceM(LngLat(b.west, box.center.lat), LngLat(b.east, box.center.lat))
            val heightM = distanceM(LngLat(box.center.lon, b.south), LngLat(box.center.lon, b.north))
            Dimension(stringResource(R.string.offlineBoxWidth, displayDistance(widthM, locale)), box.columns, box.rows) {
                vm.selectOfflineBox(box.resize(columns = it))
            }
            Dimension(stringResource(R.string.offlineBoxHeight, displayDistance(heightM, locale)), box.rows, box.columns) {
                vm.selectOfflineBox(box.resize(rows = it))
            }
            Text(
                stringResource(R.string.offlineBoxIncludes), Modifier.padding(horizontal = 16.dp),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            val installed by vm.offlineRegions.collectAsStateWithLifecycle()
            val download by vm.offlineDownload.collectAsStateWithLifecycle()
            when {
                ui.offline || !box.supported -> StatusRow(stringResource(R.string.offlineBoxUnavailable))
                installed.any { it.id == box.id } -> StatusRow(stringResource(R.string.offlineBoxSaved))
                download.scheduled(box.id) -> StatusRow(stringResource(R.string.offlineQueued))
                controller != null -> key(box, server) { Estimate(vm, box, server, moving) }
            }
        }
    }
}

@Composable
private fun Dimension(label: String, count: Int, other: Int, change: (Int) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f))
        IconButton(onClick = { change(count - 1) }, enabled = count > 1) { OwmIcon(R.drawable.ic_minus, "− $label") }
        IconButton(onClick = { change(count + 1) }, enabled = (count + 1) * other <= MAX_AREA_CELLS) { OwmIcon(R.drawable.ic_plus, "+ $label") }
    }
}

@Composable
private fun Estimate(vm: AppViewModel, box: OfflineBox, server: String, moving: Boolean) {
    val context = LocalContext.current
    val name = boxName(box)
    var estimate by remember { mutableStateOf<OfflineRegion?>(null) }
    var loading by remember { mutableStateOf(true) }
    LaunchedEffect(loading) {
        if (loading) {
            estimate = vm.estimateOfflineBox(box, name, server)
            loading = false
        }
    }
    val region = estimate
    when {
        moving || loading -> StatusRow(stringResource(R.string.loading), loading = true)
        region == null -> StatusRow(stringResource(R.string.offlineBoxUnavailable), onRetry = { loading = true })
        else -> {
            fun size(bytes: Long) = Formatter.formatFileSize(context, bytes)
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    stringResource(R.string.offlineBoxCost, size(region.mapBytes + region.routingGzBytes), size(region.bytes)),
                    Modifier.weight(1f).padding(end = 8.dp).testTag("offlineAreaCost"), style = MaterialTheme.typography.bodyMedium,
                )
                Button(onClick = { vm.downloadBox(region, server) }, Modifier.testTag("downloadBox")) {
                    Text(stringResource(R.string.offlineDownload))
                }
            }
        }
    }
}
