package org.openwebmap.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.api.BreakdownPart
import org.openwebmap.app.core.api.LezZone
import org.openwebmap.app.core.api.RideFacts
import org.openwebmap.app.core.api.RoadBreakdown
import org.openwebmap.app.core.api.isMotorised
import org.openwebmap.app.core.api.rideChanges
import org.openwebmap.app.core.api.rideFacts
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.cumulative
import org.openwebmap.app.core.geo.pointAlong
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.text.AppStrings
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.map.Sketch
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt

/*
 * What a route is made of (web: directions/RoadBreakdown.tsx) and the low-emission zones it
 * passes through (web: lez/RouteZones.tsx), under the routes of the directions panel.
 */

/** A route's labels and usual time arrive later. Its immutable geometry is shared across those
 * copies, while even an identical route from a manual refresh has new lists. */
internal class IdentityKey<T : Any>(val value: T) {
    override fun equals(other: Any?) = other is IdentityKey<*> && value === other.value
    override fun hashCode() = System.identityHashCode(value)
}

private val LABELS = mapOf(
    "paved" to R.string.surfacePaved,
    "compacted" to R.string.surfaceCompacted,
    "unpaved" to R.string.surfaceUnpaved,
    "unknown" to R.string.surfaceUnknown,
    "cycleway" to R.string.roadCycleway,
    "quiet" to R.string.roadQuiet,
    "main" to R.string.roadMain,
    "path" to R.string.roadPath,
    "motorway" to R.string.roadMotorway,
    "local" to R.string.roadLocal,
    "sac0" to R.string.sacPartNone,
    "sac1" to R.string.sacPartT1,
    "sac2" to R.string.sacPartT2,
    "sac3" to R.string.sacPartT3,
)

private val SAC_NAMES = listOf(R.string.sac1, R.string.sac2, R.string.sac3, R.string.sac4, R.string.sac5, R.string.sac6)

/** "T3 · Demanding mountain hiking" for SAC level 3 (web: RoadBreakdown.tsx `sacLabel`). */
@Composable
internal fun sacLabel(level: Int): String = "T$level · ${stringResource(SAC_NAMES[(level - 1).coerceIn(0, 5)])}"

/** The web app's series colours (styles.css `--series-*`), light and dark. */
internal val SERIES_LIGHT = listOf(Color(0xFF2A78D6), Color(0xFFEB6834), Color(0xFF1BAF7A), Color(0xFFEDA100))
internal val SERIES_DARK = listOf(Color(0xFF3987E5), Color(0xFFD95926), Color(0xFF199E70), Color(0xFFC98500))

@Composable
private fun seriesColor(key: String, i: Int): Color {
    val dark = MaterialTheme.colorScheme.surface.luminance() < 0.5f
    if (key == "unknown") return if (dark) Color(0xFF4B525C) else Color(0xFFC7C9CF)
    return (if (dark) SERIES_DARK else SERIES_LIGHT)[i % 4]
}

/**
 * One whole split into parts: a thin segmented bar and a legend with name, share and distance;
 * the legend carries the values, so colour is never the only cue.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SegmentedBar(title: String, parts: List<BreakdownPart>, locale: Locale, footway: Boolean, tag: String, minShare: Double = 0.005) {
    val total = parts.sumOf { it.meters }
    if (total <= 0) return
    // parts smaller than `minShare` are left out (a few metres of a kind say nothing)
    val shown = parts.withIndex().filter { it.value.meters > 0 && it.value.meters / total >= minShare }
    fun label(key: String) = if (footway && key == "cycleway") R.string.roadFootway else LABELS[key] ?: R.string.surfaceUnknown
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).testTag(tag)) {
        Text(title, style = MaterialTheme.typography.titleSmall)
        Row(Modifier.fillMaxWidth().padding(vertical = 4.dp).height(8.dp).clip(RoundedCornerShape(4.dp)).clearAndSetSemantics { }) {
            for ((i, p) in shown) Box(Modifier.weight(p.meters.toFloat()).height(8.dp).background(seriesColor(p.key, i)))
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            for ((i, p) in shown) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(10.dp).clip(CircleShape).background(seriesColor(p.key, i)))
                    Text(
                        "${stringResource(label(p.key))} ",
                        Modifier.padding(start = 4.dp),
                        style = MaterialTheme.typography.bodySmall,
                    )
                    Text(
                        "${(p.meters / total * 100).roundToInt()} % · ${displayDistance(p.meters, locale)}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

/**
 * Way types (and surfaces by bike and on foot) of the selected route, its traffic lights on the
 * map; on a hike (`hikeDifficulty`: its SAC limit) also the hardest path and the distance per grade.
 */
@Composable
fun RoadBreakdownChart(
    vm: AppViewModel, route: Route, locale: Locale, server: String, strings: AppStrings, hikeDifficulty: Int? = null,
    /** Set on a ride that avoids something: its stops and options, to compare it with the usual way. */
    avoiding: Pair<List<LngLat>, RouteOptions>? = null,
) {
    val line = IdentityKey(route.shape)
    // Reset the chart and its signal markers together when the requested trace changes.
    val data by key(line, IdentityKey(route.maneuvers), route.costing, hikeDifficulty, server) {
        produceState<RoadBreakdown?>(null) { value = vm.roadBreakdown(route, server, hikeDifficulty) }
    }
    val walking = route.costing == "pedestrian"
    // the lights as small traffic-light icons on the map (from zoom 13), while the route is shown
    DisposableEffect(data, line, walking) {
        val signals = data?.signals.orEmpty()
        if (signals.isNotEmpty() && !walking) {
            val cum = cumulative(route.shape)
            vm.setSketch("signals", signals.map { Sketch.Dot(pointAlong(route.shape, cum, it).point, "signal") })
        }
        onDispose { vm.setSketch("signals", emptyList()) }
    }
    val d = data ?: return
    if (d.signals.isNotEmpty() && !walking) {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("routeSignals"), verticalAlignment = Alignment.CenterVertically) {
            OwmIcon(R.drawable.ic_traffic_light, null, size = 16.dp)
            Text(
                if (d.signals.size == 1) stringResource(R.string.trafficLightOne) else stringResource(R.string.trafficLights, d.signals.size.toString()),
                Modifier.padding(start = 8.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
    if (avoiding != null) UsualRide(vm, route, d, avoiding, locale, server, strings)
    // on foot the "cycleway" class is mostly footways
    SegmentedBar(stringResource(R.string.roadTypes), d.roads, locale, footway = walking, tag = "roadTypes")
    if (!isMotorised(route.costing)) SegmentedBar(stringResource(R.string.surface), d.surface, locale, footway = false, tag = "roadSurface")
    if (hikeDifficulty != null) {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("routeDifficulty"), verticalAlignment = Alignment.CenterVertically) {
            OwmIcon(R.drawable.ic_mountain, null, size = 16.dp)
            Text(
                if (d.hardestSac > 0) stringResource(R.string.hardestPath, sacLabel(d.hardestSac)) else stringResource(R.string.noGradedPaths),
                Modifier.padding(start = 8.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        // every grade, however short: 40 m of T3 on a 10 km hike matter
        if (d.hardestSac > 0) SegmentedBar(stringResource(R.string.hikeDifficultyParts), d.difficulty, locale, footway = false, tag = "routeDifficultyParts", minShare = 0.0)
    }
}

/**
 * What avoiding busy roads or unpaved ways changes on this trip (web: RoadBreakdown.tsx
 * `UsualRide`): the options are wishes, and often the usual way is the quiet one already.
 */
@Composable
private fun UsualRide(
    vm: AppViewModel, route: Route, roads: RoadBreakdown, trip: Pair<List<LngLat>, RouteOptions>, locale: Locale, server: String, strings: AppStrings,
) {
    val found by key(trip, server) { produceState<RideFacts?>(null) { value = vm.usualRide(trip.first, trip.second, server) } }
    val usual = found ?: return
    val by = rideChanges(rideFacts(route, roads), usual)
    fun signed(by: Double, text: String) = (if (by < 0) "−" else "+") + text
    val changes = buildList {
        by.timeS?.let { add(signed(it, formatDuration(abs(it), strings))) }
        by.mainM?.let { add("${stringResource(R.string.roadMain)} ${signed(it, displayDistance(abs(it), locale))}") }
        by.unpavedM?.let { add("${stringResource(R.string.surfaceNotPaved)} ${signed(it, displayDistance(abs(it), locale))}") }
        by.climbM?.let { add("${stringResource(R.string.climb)} ${signed(it.toDouble(), "${abs(it)} m")}") }
    }.joinToString(" · ")
    Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("usualRide"), verticalAlignment = Alignment.CenterVertically) {
        OwmIcon(R.drawable.ic_bike, null, size = 16.dp)
        Text(
            if (changes.isEmpty()) stringResource(R.string.likeUsual) else stringResource(R.string.comparedToUsual, changes),
            Modifier.padding(start = 8.dp),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

internal fun lezRuleOf(z: LezZone): Int = when {
    z.sticker == "green" -> R.string.lezGreenSticker
    z.kind == "zero_emission" -> R.string.lezZeroEmission
    else -> R.string.lezCheckVehicle
}

/** "Passes through Umweltzone Köln · green sticker required" (cars). */
@Composable
internal fun RouteZones(zones: List<LezZone>, route: Route, locale: Locale) {
    if (zones.isEmpty()) return
    val context = LocalContext.current
    val title = stringResource(R.string.lowEmissionZones)
    // (a list with a name, as the web app's aria-label)
    Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp).semantics { paneTitle = title }.testTag("routeZones")) {
        for (z in zones.take(4)) {
            Row(Modifier.padding(vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                OwmIcon(R.drawable.ic_leaf, null, size = 16.dp)
                Column(Modifier.padding(start = 8.dp).weight(1f)) {
                    Text(stringResource(R.string.lezOnRoute, z.name), style = MaterialTheme.typography.bodyMedium)
                    val rule = z.car?.takeIf { route.costing == Vehicle.CAR.costing }?.let {
                        val edited = it.edited.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale))
                        // (whole names: lint takes a bare number for a count that needs plurals)
                        stringResource(R.string.lezCarRules, "Euro ${it.diesel}", "Euro ${it.petrol}", edited)
                    } ?: stringResource(lezRuleOf(z))
                    Text(rule, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                z.url?.let { url ->
                    Text(
                        stringResource(R.string.lezInfo),
                        Modifier.clickable(role = Role.Button) { openPage(context, url) }.padding(8.dp),
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
            }
        }
    }
}
