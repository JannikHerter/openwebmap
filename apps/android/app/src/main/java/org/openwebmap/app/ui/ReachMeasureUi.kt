package org.openwebmap.app.ui

import android.graphics.PointF
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import java.util.Locale
import kotlin.math.hypot
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.MapLibreMap
import org.openwebmap.app.R
import org.openwebmap.app.core.api.REACH_MINUTES
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.Shape
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.middle
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.text.formatArea
import org.openwebmap.app.core.text.formatMeasuredDistance
import org.openwebmap.app.map.Grip
import org.openwebmap.app.map.MapController

/** "Reachable in 15 min" around a place, by car, bike or on foot (web: reach/ReachPanel.tsx). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ReachPanel(vm: AppViewModel, reach: ReachUi, failure: String) {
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
                failure,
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

/** What a gesture changes many times a second while measuring: read only where it is shown. */
class MeasureLive {
    /** Where the target points, while the map is dragged to aim. */
    var target by mutableStateOf<LngLat?>(null)
    /** The shape with the point a finger is moving. */
    var draft by mutableStateOf<Shape?>(null)
}

/** How near a point or a length a finger takes hold of it. */
private val GRIP = 24.dp
/** A finger carries the point this far above itself, or it would hide it. */
private val LIFT = 48.dp
/** A shorter piece has no room for its length: nothing to take hold of. */
private val LENGTH_ROOM = 80.dp

/** The point `i` under a finger; `added`: the length of a piece, which becomes a point there. */
private class MeasureGrip(
    private val vm: AppViewModel,
    private val controller: MapController,
    private val live: MeasureLive,
    private val shape: Shape,
    private val i: Int,
    private val added: Boolean,
    private val lift: Float,
) : Grip {
    // The last point lies where the next drag of the map starts: under the target, or where the
    // finger opened the pin. Tapped, it can be dragged as the others.
    override val movable = added || shape.closed || i < shape.points.lastIndex || vm.ui.value.measure?.chosen == i

    override fun tap() {
        live.target = null
        when {
            added -> vm.measureMove(i, shape.drawn.let { middle(it[i - 1], it[i]) }, added = true)
            i == 0 && !shape.closed && shape.points.size > 2 -> vm.measureClose(true)
            else -> vm.measureChoose(i)
        }
    }

    private fun at(to: PointF) = controller.toLngLat(PointF(to.x, to.y - lift))

    override fun move(to: PointF) {
        live.target = null
        val draft = shape.with(i, at(to), added)
        live.draft = draft
        // straight to the map: the committed sketch stays in the view model until the finger lets go
        controller.setSketch((vm.sketch.value - "measure").values.flatten() + vm.measureSketch(draft, i))
    }

    override fun drop(to: PointF?) {
        live.draft = null
        if (to != null) return vm.measureMove(i, at(to), added)
        controller.setSketch(vm.sketch.value.values.flatten())
    }
}

/** Project just the provisional leg each frame, leaving the committed sketch in MapLibre. */
@Composable
fun MeasureOverlay(vm: AppViewModel, controller: MapController, shape: Shape, live: MeasureLive) {
    val density = LocalDensity.current
    DisposableEffect(vm, controller, live, density) {
        val reach = with(density) { GRIP.toPx() }
        val room = with(density) { LENGTH_ROOM.toPx() }
        val lift = with(density) { LIFT.toPx() }
        fun screen(p: LngLat) = controller.map.projection.toScreenLocation(LatLng(p.lat, p.lon))
        fun PointF.to(other: PointF) = hypot(x - other.x, y - other.y)
        controller.gripAt = { finger ->
            fun grip(i: Int, added: Boolean) = MeasureGrip(vm, controller, live, shape, i, added, lift)
            val line = shape.drawn
            val point = shape.points.indices.minBy { screen(line[it]).to(finger) }
            val piece = (1..line.lastIndex)
                .filter { screen(line[it - 1]).to(screen(line[it])) >= room }
                .minByOrNull { screen(middle(line[it - 1], line[it])).to(finger) }
            when {
                screen(line[point]).to(finger) <= reach -> grip(point, added = false)
                piece != null && screen(middle(line[piece - 1], line[piece])).to(finger) <= reach -> grip(piece, added = true)
                else -> null
            }
        }
        onDispose { controller.gripAt = null }
    }
    // a closed shape is complete: moving the map only looks around
    if (!shape.closed) MeasureTarget(vm, controller, shape.points.last(), live)
}

@Composable
private fun MeasureTarget(vm: AppViewModel, controller: MapController, last: LngLat, live: MeasureLive) {
    var aim by remember(live) { mutableStateOf(Offset.Zero) }
    var start by remember(live) { mutableStateOf(Offset.Zero) }
    DisposableEffect(live) {
        val map = controller.map
        val from = LatLng(last.lat, last.lon)
        fun update() {
            // Zoom and rotation pivot around the padded centre, including the map buttons.
            // Read the live projection here as the cached camera target can lag a drag.
            val (left, top, right, bottom) = map.cameraPosition.padding ?: DoubleArray(4)
            aim = Offset((map.width + left - right).toFloat() / 2, (map.height + top - bottom).toFloat() / 2)
            val p = map.projection.toScreenLocation(from)
            start = Offset(p.x, p.y)
            live.target = controller.toLngLat(PointF(aim.x, aim.y))
        }
        // Opening the sheet also moves the camera. Only a gesture starts a preview.
        val gesture = MapLibreMap.OnCameraMoveStartedListener { reason ->
            if (reason == MapLibreMap.OnCameraMoveStartedListener.REASON_API_GESTURE) {
                if (vm.ui.value.measure?.chosen != null) vm.measureChoose(null)
                update()
            }
        }
        val moving = MapLibreMap.OnCameraMoveListener { if (live.target != null) update() }
        val idle = MapLibreMap.OnCameraIdleListener { if (live.target != null) update() }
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
        if (live.target == null) return@Canvas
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
fun MeasurePanel(vm: AppViewModel, measure: MeasureUi, live: MeasureLive) {
    val shape = live.draft ?: measure.shape
    val at = live.target
    val locale = Locale.forLanguageTag(vm.strings.locale)
    val units = LocalDistanceUnits.current
    val length = formatMeasuredDistance(shape.lengthM + (at?.let { distanceM(shape.points.last(), it) } ?: 0.0), locale, units)
    val perimeter = stringResource(R.string.measurePerimeter, length)
    val area = shape.areaM2
    val crossed = shape.closed && area == null
    val chosen = measure.chosen != null
    Column(Modifier.verticalScroll(rememberScrollState()).testTag("measurePanel")) {
        PanelHeader(stringResource(R.string.measureDistance), onBack = { vm.back() }) {
            TextButton(onClick = { vm.back() }, Modifier.testTag("measureDone")) { Text(stringResource(R.string.done)) }
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                if (crossed) perimeter else area?.let { formatArea(it, locale, units) } ?: length,
                Modifier.weight(1f).testTag("measureTotal").semantics { if (at == null && live.draft == null) liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.SemiBold,
            )
            if (chosen) {
                OutlinedButton(onClick = { vm.measureRemove() }, enabled = shape.points.size > 1, modifier = Modifier.testTag("measureRemove")) {
                    Text(stringResource(R.string.measureRemove))
                }
            } else if (!shape.closed) {
                Button(onClick = { live.target?.let(vm::measureAdd) }, enabled = at != null, modifier = Modifier.testTag("measureAdd")) {
                    Text(stringResource(R.string.measureAdd))
                }
            }
        }
        if (shape.closed) {
            Text(
                if (crossed) stringResource(R.string.measureCross) else perimeter,
                Modifier.padding(horizontal = 16.dp).testTag("measureDetail").semantics { if (live.draft == null) liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.bodyLarge,
            )
        }
        if (!crossed) {
            Text(
                stringResource(
                    when {
                        chosen -> R.string.measureMove
                        shape.closed -> R.string.measureEdit
                        shape.points.size > 2 -> R.string.measureClose
                        else -> R.string.measureHint
                    },
                ),
                Modifier.padding(horizontal = 16.dp).testTag("measureHint"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            FilterChip(
                selected = shape.closed,
                onClick = { vm.measureClose(!shape.closed) },
                enabled = shape.points.size > 2,
                label = { Text(stringResource(R.string.measureArea)) },
                leadingIcon = if (shape.closed) ({ OwmIcon(R.drawable.ic_check, null, size = 18.dp) }) else null,
                modifier = Modifier.testTag("measureArea"),
            )
            Spacer(Modifier.weight(1f))
            IconButton(onClick = { vm.measureUndo() }, enabled = measure.history.past.isNotEmpty(), modifier = Modifier.testTag("measureUndo")) {
                OwmIcon(R.drawable.ic_undo, stringResource(R.string.undo))
            }
            IconButton(onClick = { vm.measureRedo() }, enabled = measure.history.undone.isNotEmpty(), modifier = Modifier.testTag("measureRedo")) {
                OwmIcon(R.drawable.ic_redo, stringResource(R.string.redo))
            }
        }
    }
}
