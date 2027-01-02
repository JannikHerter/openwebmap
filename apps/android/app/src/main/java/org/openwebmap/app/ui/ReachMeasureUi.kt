package org.openwebmap.app.ui

import android.graphics.PointF
import android.text.format.DateUtils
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.MapLibreMap
import org.openwebmap.app.R
import org.openwebmap.app.core.api.NoTransitArea
import org.openwebmap.app.core.api.outsideTransitCoverage
import org.openwebmap.app.core.api.reachChoice
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.countryName
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.text.formatMeasuredDistance
import org.openwebmap.app.map.MapController
import java.time.ZoneOffset
import java.util.Formatter
import java.util.Locale

/** "Reachable in 15 min" around a place, by car, bike or on foot (web: reach/ReachPanel.tsx). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ReachPanel(vm: AppViewModel, reach: ReachUi, failure: String) {
    val (offered, chosenMinutes) = reachChoice(reach.transit, reach.minutes)
    Column(Modifier.verticalScroll(rememberScrollState()).testTag("reachPanel")) {
        PanelHeader(stringResource(R.string.reachTitle, chosenMinutes), onBack = { vm.back() })
        Text(
            if (reach.place.isPin) stringResource(R.string.droppedPin) else reach.place.name,
            Modifier.padding(horizontal = 16.dp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        val count = TravelMode.entries.size + 1
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
            TravelMode.entries.forEachIndexed { i, mode ->
                val chosen = !reach.transit && reach.mode == mode
                val name = stringResource(mode.label)
                SegmentedButton(
                    selected = chosen,
                    onClick = { vm.setReachMode(mode) },
                    shape = SegmentedButtonDefaults.itemShape(i, count),
                    icon = {},
                    modifier = Modifier.weight(if (chosen) 1.8f else 1f).testTag("reach-${mode.name}").semantics { contentDescription = name },
                ) { ModeLabel(mode.icon, name, chosen, null) }
            }
            val name = stringResource(R.string.transit)
            SegmentedButton(
                selected = reach.transit,
                onClick = { vm.setReachTransit() },
                shape = SegmentedButtonDefaults.itemShape(count - 1, count),
                icon = {},
                modifier = Modifier.weight(if (reach.transit) 1.8f else 1f).testTag("reach-TRANSIT").semantics { contentDescription = name },
            ) { ModeLabel(R.drawable.ic_train, stringResource(R.string.transitShort), reach.transit, null) }
        }
        FlowRow(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (minutes in offered) {
                FilterChip(
                    selected = chosenMinutes == minutes,
                    onClick = { vm.setReachMinutes(minutes) },
                    label = { Text(stringResource(R.string.minutesShort, minutes)) },
                    modifier = Modifier.testTag("reach-$minutes"),
                )
            }
        }
        when (reach.load) {
            Load.LOADING -> StatusRow(stringResource(R.string.reachLoading), loading = true)
            Load.ERROR -> Text(
                reach.refusal?.let { stringResource(it) } ?: failure,
                Modifier.padding(16.dp).testTag("reachError"),
                color = MaterialTheme.colorScheme.error,
            )
            else -> Unit
        }
        if (reach.transit) TransitReach(vm, reach)
        else ReachNote(stringResource(if (reach.mode == TravelMode.CAR) R.string.reachHintCar else R.string.reachHint))
        Button(onClick = { vm.directionsTo(reach.place) }, Modifier.padding(horizontal = 16.dp)) {
            OwmIcon(R.drawable.ic_directions, null, size = 18.dp)
            Text(stringResource(R.string.directions), Modifier.padding(start = 8.dp))
        }
        Gap(16.dp)
    }
}

@Composable
private fun ReachNote(text: String) = Text(
    text,
    Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
    style = MaterialTheme.typography.bodySmall,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
)

/** When one leaves, and what the area by public transport does and doesn't say (web: reach/TransitReach.tsx). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TransitReach(vm: AppViewModel, reach: ReachUi) {
    val context = LocalContext.current
    val prefs by vm.prefs.collectAsStateWithLifecycle()
    val locale = LocalLocale.current.platformLocale
    val at = reach.place.lngLat
    val zone = zoneAt(at)
    FlowRow(
        Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.Center,
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(R.string.departLabel))
        DisclosureChip(mediumDate(context, reach.leaving, zone), open = false, onClick = { pickDate(context, reach.leaving, zone, vm::setReachTime) }, Modifier.testTag("reach-date"), icon = R.drawable.ic_calendar)
        DisclosureChip(clockTime(context, reach.leaving, zone), open = false, onClick = { pickTime(context, reach.leaving, zone, vm::setReachTime) }, Modifier.testTag("reach-time"), icon = R.drawable.ic_clock)
    }
    val area = reach.transitArea.takeIf { reach.load == Load.DONE }
    val outside = outsideTransitCoverage(listOf(at))
    val why = when (area?.none) {
        null -> null
        NoTransitArea.NO_MODES -> stringResource(R.string.reachNoModes)
        NoTransitArea.NO_STOPS -> if (outside != null) stringResource(R.string.transitNotIn, countryName(outside, locale)) else stringResource(R.string.reachNoStops)
        NoTransitArea.NO_DEPARTURES -> stringResource(R.string.reachNoDepartures)
        NoTransitArea.OUTSIDE_TIMETABLE -> area.timetable?.let { days ->
            // (whole days, given in UTC)
            stringResource(R.string.reachNoTimetable, mediumDate(context, days.first, ZoneOffset.UTC), mediumDate(context, days.last - 3_600_000, ZoneOffset.UTC))
        } ?: stringResource(R.string.reachNoDepartures)
    }
    if (why != null) Text(why, Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag("reachNone"))
    if (area != null && outside == null) TransitIncomplete(listOf(at), locale)
    if (why == null) {
        val hour = DateUtils.formatDateRange(
            context, Formatter(StringBuilder(), locale), reach.leaving, reach.leaving + 3_600_000,
            DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_ALL, zone.id,
        ).toString()
        ReachNote(stringResource(R.string.reachHintTransit, hour))
        if (prefs.regionalOnly) ReachNote(stringResource(R.string.regionalOnlyNote))
        if (prefs.wheelchair) ReachNote(stringResource(R.string.reachSteps))
        if (area != null) TransitAttribution()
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
    val at = target.value
    val metres = committed + (at?.let { distanceM(points.last(), it) } ?: 0.0)
    Column(Modifier.verticalScroll(rememberScrollState()).testTag("measurePanel")) {
        PanelHeader(stringResource(R.string.measureDistance), onBack = { vm.back() }) {
            TextButton(onClick = { vm.back() }, Modifier.testTag("measureDone")) { Text(stringResource(R.string.done)) }
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                formatMeasuredDistance(metres, Locale.forLanguageTag(vm.strings.locale), LocalDistanceUnits.current),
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
