package org.openwebmap.app.ui

import android.graphics.PointF
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import org.maplibre.android.maps.MapLibreMap
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.mapScale
import org.openwebmap.app.map.MapController

/** Keep camera updates local to the ruler. Panning updates a visible scale without opening it. */
@Composable
internal fun MapScaleBar(controller: MapController, always: Boolean, modifier: Modifier = Modifier) {
    val map = controller.map
    var recentZoom by remember(map) { mutableStateOf<Double?>(null) }
    var span by remember(map) { mutableStateOf<Pair<PointF, PointF>?>(null) }
    // What the whole span covers on the ground. The label and its length follow from it and the
    // units, so a change in Settings shows at once.
    var metres by remember(map) { mutableStateOf<Double?>(null) }

    fun measure() {
        val (start, end) = span ?: return
        metres = distanceM(controller.toLngLat(start), controller.toLngLat(end))
    }

    DisposableEffect(map, always) {
        var zoom = map.zoom
        fun update() {
            val next = map.zoom
            if (next != zoom) {
                zoom = next
                if (!always) recentZoom = next
            }
            if (always || recentZoom != null) measure()
        }
        val move = MapLibreMap.OnCameraMoveListener { update() }
        val idle = MapLibreMap.OnCameraIdleListener { update() }
        map.addOnCameraMoveListener(move)
        map.addOnCameraIdleListener(idle)
        onDispose {
            map.removeOnCameraMoveListener(move)
            map.removeOnCameraIdleListener(idle)
        }
    }
    LaunchedEffect(recentZoom) {
        if (recentZoom != null) {
            delay(2_500)
            recentZoom = null
        }
    }
    if (!always && recentZoom == null) return

    val scale = metres?.let { mapScale(it, LocalDistanceUnits.current) }
    val ink = MaterialTheme.colorScheme.onSurface
    val style = MaterialTheme.typography.labelSmall
    Column(
        modifier.graphicsLayer { alpha = if (scale == null) 0f else 1f }
            .background(MaterialTheme.colorScheme.surface.copy(alpha = 0.9f), LabelShape)
            .padding(horizontal = 8.dp, vertical = 2.dp).testTag("mapScale"),
    ) {
        Text(scale?.label.orEmpty(), color = ink, style = style)
        Canvas(
            Modifier.size(96.dp, 6.dp).onGloballyPositioned {
                // MapSurface fills the root. Measure here, not at the camera target: a tilted
                // map is closer near the bottom, and the place sheet moves the ruler up.
                val origin = it.positionInRoot()
                val y = origin.y + it.size.height / 2f
                span = PointF(origin.x, y) to PointF(origin.x + it.size.width, y)
                measure()
            },
        ) {
            if (scale == null) return@Canvas
            val end = size.width * scale.fraction
            val stroke = 1.5.dp.toPx()
            drawLine(ink, Offset.Zero, Offset(0f, size.height), stroke)
            drawLine(ink, Offset(0f, center.y), Offset(end, center.y), stroke)
            drawLine(ink, Offset(end, 0f), Offset(end, size.height), stroke)
        }
    }
}
