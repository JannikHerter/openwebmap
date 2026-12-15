package org.openwebmap.app.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.outing.STAGE_LENGTHS
import org.openwebmap.app.core.outing.TRAVEL_TIMES
import org.openwebmap.app.core.outing.stageLine
import org.openwebmap.app.core.text.formatDistance
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.map.Sketch
import java.util.Locale
import kotlin.math.roundToInt

/*
 * Hikes by public transport: Stages of waymarked routes a trip from home reaches, or of one
 * route picked on the map (GLOSSARY.md: Stage; core/outing/Hikes.kt; web: outing/HikesPanel.tsx).
 */

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun HikesPanel(vm: AppViewModel, hikes: HikesUi) {
    val locale = Locale.forLanguageTag(vm.strings.locale)
    // the Stages on the map while the list is open
    DisposableEffect(hikes.stages) {
        vm.setSketch("hikes", hikes.stages.map { Sketch.Path(stageLine(it), "hike", "#ea580c", 4f) })
        onDispose { vm.setSketch("hikes", emptyList()) }
    }
    val route = hikes.route
    Column(Modifier.verticalScroll(rememberScrollState()).testTag("hikesPanel")) {
        PanelHeader(if (route != null) stringResource(R.string.hikesOfRoute, route.name) else stringResource(R.string.hikesTitle), onBack = { vm.back() })
        val lengthLabel = stringResource(R.string.hikesLength)
        FlowRow(
            Modifier.padding(horizontal = 16.dp).semantics { contentDescription = lengthLabel },
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            STAGE_LENGTHS.forEachIndexed { i, span ->
                FilterChip(
                    hikes.length == i,
                    { vm.setHikesLength(i) },
                    { Text(stringResource(R.string.hikesHours, span.minS / 3600, span.maxS / 3600)) },
                    Modifier.testTag("hikesLength$i"),
                )
            }
        }
        if (route == null) {
            val travelLabel = stringResource(R.string.hikesTravel)
            FlowRow(
                Modifier.padding(horizontal = 16.dp).semantics { contentDescription = travelLabel },
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                TRAVEL_TIMES.forEachIndexed { i, span ->
                    FilterChip(
                        hikes.travel == i,
                        { vm.setHikesTravel(i) },
                        {
                            Text(
                                if (span.minS > 0) stringResource(R.string.hikesHours, span.minS / 3600, span.maxS / 3600)
                                else stringResource(R.string.hikesTravelUpTo, formatDuration(span.maxS.toDouble(), vm.strings)),
                            )
                        },
                        Modifier.testTag("hikesTravel$i"),
                        leadingIcon = { OwmIcon(R.drawable.ic_train, null, size = 16.dp) },
                    )
                }
            }
        }
        val muted = MaterialTheme.colorScheme.onSurfaceVariant
        val error = MaterialTheme.colorScheme.error
        val status = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)
        when (hikes.status) {
            HikesStatus.BUSY -> Text(stringResource(R.string.hikesBusy), status, color = muted)
            HikesStatus.NO_START -> Text(stringResource(R.string.outingNoStart), status, color = error)
            HikesStatus.FAILED -> Text(stringResource(R.string.hikesFailed), status, color = error)
            HikesStatus.UNAVAILABLE -> Text(stringResource(R.string.hikesUnavailable), status, color = error)
            HikesStatus.UNKNOWN_ROUTE -> Text(stringResource(R.string.hikesRouteUnknown), status, color = muted)
            HikesStatus.DONE -> if (hikes.stages.isEmpty()) Text(stringResource(R.string.hikesNone), status, color = muted)
        }
        Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for ((i, s) in hikes.stages.withIndex()) {
                OutlinedCard(Modifier.fillMaxWidth().clickable { vm.chooseStage(s) }.testTag("hikesStage$i")) {
                    Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        // (OSM and timetable names: plain text)
                        val fromTo = stringResource(R.string.hikesFromTo, s.from.name, s.to.name)
                        Text(if (route != null) fromTo else s.route.name, fontWeight = FontWeight.SemiBold)
                        if (route == null) Text(fromTo)
                        val up = s.ascentM
                        val down = s.descentM
                        val facts = if (up != null && down != null) {
                            stringResource(
                                R.string.hikesStage,
                                formatDuration(s.hikeS, vm.strings),
                                formatDistance(s.lengthM, locale),
                                up.roundToInt(),
                                down.roundToInt(),
                            )
                        } else {
                            // no heights: not "↑ 0 m", and the time is the one on the flat
                            stringResource(R.string.hikesStageFlat, formatDuration(s.hikeS, vm.strings), formatDistance(s.lengthM, locale))
                        }
                        val there = s.from.travelS?.let { stringResource(R.string.hikesThere, formatDuration(it, vm.strings)) }
                        Text(listOfNotNull(facts, there).joinToString(" · "), style = MaterialTheme.typography.bodyMedium, color = muted)
                    }
                }
            }
        }
    }
}
