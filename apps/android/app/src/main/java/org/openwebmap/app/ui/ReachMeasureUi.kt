package org.openwebmap.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.api.REACH_MINUTES
import org.openwebmap.app.core.geo.lineLength
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.text.formatDistance
import java.util.Locale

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

/** Distance measuring: points from taps on the map, a dashed line and its length (web: measure/MeasureTool.tsx). */
@Composable
fun MeasurePanel(vm: AppViewModel, points: List<org.openwebmap.app.core.geo.LngLat>) {
    val locale = Locale.forLanguageTag(vm.strings.locale)
    Column(Modifier.testTag("measurePanel")) {
        PanelHeader(stringResource(R.string.measureDistance), onBack = { vm.back() })
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite }) {
                Text(
                    formatDistance(lineLength(points), locale),
                    Modifier.testTag("measureTotal"),
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    stringResource(if (points.size < 2) R.string.measureHint else R.string.measureMore),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            TextButton(onClick = { vm.measureUndo() }, enabled = points.size > 1, modifier = Modifier.testTag("measureUndo")) {
                Text(stringResource(R.string.undo))
            }
            Button(onClick = { vm.back() }, Modifier.testTag("measureDone")) { Text(stringResource(R.string.done)) }
        }
    }
}
