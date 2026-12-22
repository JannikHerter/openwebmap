package org.openwebmap.app.ui

import android.graphics.RectF
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.neverEqualPolicy
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.MapLibreMap
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.routeLabelPoints
import org.openwebmap.app.core.text.AppStrings
import org.openwebmap.app.core.text.formatDuration
import kotlin.math.roundToInt

/** Duration choices over the map, using the same text and selection as the route cards. */
@Composable
internal fun RouteTimeLabels(map: MapLibreMap, ui: UiState, area: RectF, strings: AppStrings, select: (Int) -> Unit) {
    // Choosing another route or receiving its road names doesn't change the anchor points.
    val shapes = ui.routes.map { IdentityKey(it.shape) }
    var anchors by remember(shapes) { mutableStateOf<List<List<LngLat>>>(emptyList()) }
    LaunchedEffect(shapes) {
        anchors = withContext(Dispatchers.Default) { routeLabelPoints(shapes.map { it.value }) }
    }
    // MapLibre updates the same projection in place. Invalidate placement only as it moves.
    var projection by remember(map) { mutableStateOf(map.projection, neverEqualPolicy()) }
    DisposableEffect(map) {
        val move = MapLibreMap.OnCameraMoveListener { projection = map.projection }
        val idle = MapLibreMap.OnCameraIdleListener { projection = map.projection }
        map.addOnCameraMoveListener(move)
        map.addOnCameraIdleListener(idle)
        onDispose {
            map.removeOnCameraMoveListener(move)
            map.removeOnCameraIdleListener(idle)
        }
    }
    val points = anchors
    if (points.isEmpty()) return
    val pins = listOfNotNull(ui.from?.lngLat ?: ui.routes.first().shape.firstOrNull(), ui.to?.lngLat) + ui.via.map { it.lngLat }
    Layout(
        modifier = Modifier.fillMaxSize(),
        content = {
            ui.routes.forEachIndexed { index, route ->
                val selected = index == ui.selectedRoute
                Text(
                    formatDuration(route.timeS, strings),
                    modifier = Modifier.testTag("routeTime-$index")
                        .shadow(3.dp, CircleShape)
                        .background(if (selected) Color(0xFF1E40AF) else Color.White)
                        .border(1.dp, if (selected) Color.White else Color(0xFF64748B), CircleShape)
                        .selectable(selected, enabled = ui.routeLoad == RouteLoad.READY, role = Role.RadioButton) {
                            if (!selected) select(index)
                        }
                        .padding(horizontal = 10.dp, vertical = 5.dp),
                    color = if (selected) Color.White else Color(0xFF334155),
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Bold,
                )
            }
        },
    ) { measurables, constraints ->
        val labels = measurables.map { it.measure(Constraints()) }
        val gap = 6.dp.toPx()
        val radius = 16.dp.toPx()
        layout(constraints.maxWidth, constraints.maxHeight) {
            fun screen(p: LngLat) = projection.toScreenLocation(LatLng(p.lat, p.lon))
            val occupied = pins.mapTo(mutableListOf()) {
                val p = screen(it)
                RectF(p.x - radius, p.y - radius, p.x + radius, p.y + radius)
            }
            // Keep each label on its own line. Try the next point if a pin, another label
            // or the sheet is in the way. Route order keeps labels still on selection.
            labels.forEachIndexed { i, label ->
                // In a narrow gap the line can pass through either end of the pill.
                val offsets = floatArrayOf(label.width / 2f, gap, label.width - gap)
                for (point in points[i]) {
                    val p = screen(point)
                    val box = RectF(0f, 0f, label.width.toFloat(), label.height.toFloat())
                    for (offset in offsets) {
                        box.offsetTo(p.x - offset, p.y - label.height / 2f)
                        if (!area.contains(box) || occupied.any { RectF.intersects(it, box) }) continue
                        label.place(box.left.roundToInt(), box.top.roundToInt())
                        box.inset(-gap, -gap)
                        occupied.add(box)
                        return@forEachIndexed
                    }
                }
            }
        }
    }
}
