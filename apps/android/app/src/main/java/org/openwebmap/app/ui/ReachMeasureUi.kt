package org.openwebmap.app.ui

import android.graphics.PointF
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.MapLibreMap
import org.openwebmap.app.R
import org.openwebmap.app.core.api.REACH_MINUTES
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.map.MapController
import java.text.NumberFormat
import java.util.Locale
import kotlin.math.roundToLong

/** "Reachable in 15 min" around a place, by car, bike or on foot (web: reach/ReachPanel.tsx). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ReachPanel(vm: AppViewModel, reach: ReachUi) {
    Column(Modifier.verticalScroll(rememberScrollState()).testTag("reachPanel")) {
        PanelHeader(stringResource(R.string.reachTitle, reach.minutes), onBack = { vm.back() })
        Text(
            if (reach.place.isPin) stringResource(R.string.droppedPin) else reach.place.name,
            Modifier.padding(horizontal = 16.dp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
            TravelMode.entries.forEachIndexed { i, mode ->
                SegmentedButton(
                    selected = reach.mode == mode,
                    onClick = { vm.setReachMode(mode) },
                    shape = SegmentedButtonDefaults.itemShape(i, TravelMode.entries.size),
                    icon = {},
                    modifier = Modifier.testTag("reach-${mode.name}"),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        OwmIcon(mode.icon, null, size = 18.dp)
                        Text(stringResource(mode.label), Modifier.padding(start = 6.dp), maxLines = 1)
                    }
                }
            }
        }
        FlowRow(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (minutes in REACH_MINUTES) {
                FilterChip(
                    selected = reach.minutes == minutes,
                    onClick = { vm.setReachMinutes(minutes) },
                    label = { Text(stringResource(R.string.minutesShort, minutes)) },
                    modifier = Modifier.testTag("reach-$minutes"),
                )
            }
        }
        when (reach.load) {
            Load.LOADING -> StatusRow(stringResource(R.string.reachLoading), loading = true)
            Load.ERROR -> Text(
                stringResource(R.string.reachError),
                Modifier.padding(16.dp).testTag("reachError"),
                color = MaterialTheme.colorScheme.error,
            )
            else -> Unit
        }
        Text(
            stringResource(if (reach.mode == TravelMode.CAR) R.string.reachHintCar else R.string.reachHint),
            Modifier.padding(16.dp),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Button(onClick = { vm.directionsTo(reach.place) }, Modifier.padding(horizontal = 16.dp)) {
            OwmIcon(R.drawable.ic_directions, null, size = 18.dp)
            Text(stringResource(R.string.directions), Modifier.padding(start = 8.dp))
        }
        Gap(16.dp)
    }
}

/** Project just the provisional leg each frame, leaving the committed sketch in MapLibre. */
@Composable
fun MeasureOverlay(controller: MapController, last: LngLat, target: MutableState<LngLat?>) {
    var aim by remember(target) { mutableStateOf(Offset.Zero) }
    var start by remember(target) { mutableStateOf(Offset.Zero) }
    DisposableEffect(target) {
        val map = controller.map
        val from = LatLng(last.lat, last.lon)
        fun update() {
            // Zoom and rotation pivot around the padded centre, including the map buttons.
            // Read the live projection here as the cached camera target can lag a drag.
            val (left, top, right, bottom) = map.cameraPosition.padding ?: DoubleArray(4)
            aim = Offset((map.width + left - right).toFloat() / 2, (map.height + top - bottom).toFloat() / 2)
            val p = map.projection.toScreenLocation(from)
            start = Offset(p.x, p.y)
            target.value = controller.toLngLat(PointF(aim.x, aim.y))
        }
        // Opening the sheet also moves the camera. Only a gesture starts a preview.
        val gesture = MapLibreMap.OnCameraMoveStartedListener { reason ->
            if (reason == MapLibreMap.OnCameraMoveStartedListener.REASON_API_GESTURE) update()
        }
        val moving = MapLibreMap.OnCameraMoveListener { if (target.value != null) update() }
        val idle = MapLibreMap.OnCameraIdleListener { if (target.value != null) update() }
        map.addOnCameraMoveStartedListener(gesture)
        map.addOnCameraMoveListener(moving)
        map.addOnCameraIdleListener(idle)
        onDispose {
            map.removeOnCameraMoveStartedListener(gesture)
            map.removeOnCameraMoveListener(moving)
            map.removeOnCameraIdleListener(idle)
        }
    }
    Canvas(Modifier.fillMaxSize()) {
        if (target.value == null) return@Canvas
        val ink = Color(0xff111827)
        val radius = 10.dp.toPx()
        val delta = start - aim
        val length = delta.getDistance()
        if (length > radius) {
            val end = aim + delta * (radius / length)
            drawLine(Color.White, start, end, 5.dp.toPx())
            drawLine(ink, start, end, 2.dp.toPx())
        }
        drawCircle(Color.White, radius, aim, style = Stroke(5.dp.toPx()))
        drawCircle(ink, radius, aim, style = Stroke(2.dp.toPx()))
        drawCircle(Color.White, 3.dp.toPx(), aim)
        drawCircle(ink, 1.5.dp.toPx(), aim)
    }
}

@Composable
fun MeasurePanel(vm: AppViewModel, points: List<LngLat>, target: State<LngLat?>) {
    val committed = remember(points) { lineLength(points) }
    val format = remember(vm.strings.locale) {
        NumberFormat.getNumberInstance(Locale.forLanguageTag(vm.strings.locale)).apply {
            minimumFractionDigits = 3
            maximumFractionDigits = 3
        }
    }
    val at = target.value
    // Keep metre precision while aiming and after adding, including across the kilometre mark.
    val metres = (committed + (at?.let { distanceM(points.last(), it) } ?: 0.0)).roundToLong()
    Column(Modifier.verticalScroll(rememberScrollState()).testTag("measurePanel")) {
        PanelHeader(stringResource(R.string.measureDistance), onBack = { vm.back() }) {
            TextButton(onClick = { vm.back() }, Modifier.testTag("measureDone")) { Text(stringResource(R.string.done)) }
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                if (metres < 1000) "$metres m" else "${format.format(metres / 1000.0)} km",
                Modifier.weight(1f).testTag("measureTotal").semantics { if (at == null) liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.SemiBold,
            )
            Button(onClick = { target.value?.let(vm::measureAdd) }, enabled = at != null, modifier = Modifier.testTag("measureAdd")) {
                Text(stringResource(R.string.measureAdd))
            }
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                stringResource(R.string.measureHint),
                Modifier.weight(1f),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
            TextButton(onClick = { vm.measureUndo() }, enabled = points.size > 1, modifier = Modifier.testTag("measureUndo")) {
                Text(stringResource(R.string.undo))
            }
        }
    }
}
