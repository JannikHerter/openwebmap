package org.openwebmap.app.ui

import android.text.format.DateUtils
import androidx.annotation.StringRes
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.TextButton
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import kotlin.math.roundToInt
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.api.AirQuality
import org.openwebmap.app.core.api.AirStation
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.isElsewhere
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.LayerState
import org.openwebmap.app.core.model.isOldReading
import org.openwebmap.app.core.model.latestAirTime
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.material3.AlertDialog
import androidx.compose.ui.draw.alpha
import org.openwebmap.app.core.api.WarningsResponse
import org.openwebmap.app.core.api.WeatherWarning
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

/** The kind of weather a warning is about (DWD's EC_GROUP; web: WeatherWarnings.tsx `GROUPS`). */
private fun groupWord(group: String): Int = when (group) {
    "WIND" -> R.string.wxWind
    "ROAD" -> R.string.wxRoad
    "PEDESTRIAN" -> R.string.wxPedestrian
    "DUST" -> R.string.wxDust
    "MELT" -> R.string.wxMelt
    "RAIN", "THAW" -> R.string.wxRain
    "SLIPPERINESS" -> R.string.wxIce
    "FROST" -> R.string.wxFrost
    "SNOWFALL", "SNOWDRIFT" -> R.string.wxSnow
    "THUNDERSTORM", "HAIL" -> R.string.wxThunderstorm
    "FOG" -> R.string.wxFog
    "HEAT", "UV" -> R.string.wxHeat
    // MeteoAlarm's own
    "SNOW_ICE" -> R.string.wxSnowIce
    "FLOOD" -> R.string.wxFlood
    "COASTAL" -> R.string.wxCoastal
    "MARINE" -> R.string.wxMarine
    "AVALANCHE" -> R.string.wxAvalanche
    "FIRE" -> R.string.wxFire
    "DROUGHT" -> R.string.wxDrought
    else -> R.string.wxOther
}

private fun severityWord(severity: String): Int = when (severity) {
    "severe" -> R.string.wxSevere
    "extreme" -> R.string.wxExtreme
    else -> R.string.wxModerate
}

/** "Wed 14:00" */
private const val WARNING_TIME = DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_WEEKDAY

/** "Dec 23, 14:00": some were issued days ago. */
private const val ISSUE_TIME = DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_ALL

internal fun epochMs(iso: String?): Long? = iso?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }

/** Web: WeatherWarnings.tsx warningNote. A gap at one sample matters for the whole route. */
@Composable
internal fun PointWarnings(answer: WarningsResponse, language: String, zone: ZoneId? = null) {
    WeatherWarnings(answer.warnings, language, zone)
    val coverage = answer.coverage
    val note = when {
        "old" in coverage -> R.string.wxOutdated
        coverage.all { it == "none" } -> if (answer.warnings.isEmpty()) R.string.wxUnavailable else R.string.wxIncomplete
        coverage.any { it != "covered" } -> R.string.wxIncomplete
        answer.warnings.isNotEmpty() -> return
        coverage.size == 1 -> R.string.wxNoneHere
        else -> R.string.wxNoneSampled
    }
    Text(
        stringResource(note),
        Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

/**
 * Official weather warnings at a place or along a route, from Germany (Deutscher Wetterdienst),
 * the Netherlands (KNMI), Austria (GeoSphere) and Luxembourg (MeteoLux), elsewhere from
 * the national services through MeteoAlarm; each opens to the publisher's texts when they are in
 * the UI language, else only the translated type shows ([WeatherWarning.textIn]; web:
 * WeatherWarnings.tsx). At most `max`. `inDialog`: a dialog sizes itself to its content, which must
 * not grow step by step.
 */
@Composable
internal fun WeatherWarnings(warnings: List<WeatherWarning>, language: String, zone: ZoneId? = null, max: Int = 3, inDialog: Boolean = false) {
    if (warnings.isEmpty()) return
    val context = LocalContext.current
    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp).testTag("weatherWarnings")) {
        for (w in warnings.take(max)) {
            var open by remember(w.id) { mutableStateOf(false) }
            val color = if (w.severity == "moderate") MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.error
            Column(
                Modifier.fillMaxWidth().clickable(role = Role.Button) { open = !open }.then(if (inDialog) Modifier else Modifier.animateContentSize())
                    .padding(horizontal = if (inDialog) 0.dp else 16.dp, vertical = 6.dp).testTag("weatherWarning"),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    OwmIcon(R.drawable.ic_warning, null, size = 18.dp, tint = color)
                    // (web: warningTime) "from Wed 14:00 until Wed 20:00" for one ahead
                    val from = epochMs(w.onset)?.takeIf { it > System.currentTimeMillis() }?.let {
                        stringResource(R.string.wxFrom, localDateTime(context, it, WARNING_TIME, zone))
                    }
                    val to = epochMs(w.expires)?.let { stringResource(R.string.wxUntil, localDateTime(context, it, WARNING_TIME, zone)) }
                    val until = listOfNotNull(from, to).joinToString(" ").let { if (it.isEmpty()) "" else " · $it" }
                    Text(
                        "${stringResource(severityWord(w.severity))}: ${stringResource(groupWord(w.group))}$until",
                        Modifier.padding(start = 8.dp),
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = color,
                    )
                }
                // MeteoAlarm's terms: the service and the time of issue wherever its warning shows
                if (w.issuer != null) {
                    epochMs(w.issued)?.let {
                        Text(
                            "${w.issuer}, ${stringResource(R.string.wxIssued, localDateTime(context, it, ISSUE_TIME, zone))}",
                            Modifier.padding(start = 26.dp),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                if (open) {
                    // texts from a feed: plain text, never markup
                    w.textIn(language)?.let { text ->
                        Text(text.headline, Modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodyMedium)
                        text.description?.let { Text(it, Modifier.padding(top = 2.dp), style = MaterialTheme.typography.bodyMedium) }
                        text.instruction?.let { Text(it, Modifier.padding(top = 2.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    }
                    // (web: WarningDetails' notes)
                    val notes = listOfNotNull(
                        w.osmArea?.takeIf { it.isNotEmpty() }?.let { stringResource(R.string.wxOsmArea, it) },
                        if (w.osmArea != null) stringResource(R.string.wxOsmOutline) else null,
                        if (w.areasMissing) stringResource(R.string.wxAreasMissing) else null,
                    )
                    if (notes.isNotEmpty()) {
                        Text(notes.joinToString(" "), Modifier.padding(top = 2.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    // (and its link and disclaimer)
                    for (res in listOfNotNull(warningSourceRes(w.source), R.string.wxMeteoalarmDelay.takeIf { w.source == "meteoalarm" || w.source == "dhmz" })) {
                        Text(
                            licensed(stringResource(res)),
                            Modifier.padding(top = 2.dp),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

private val AIR_LEVELS = listOf(R.string.airVeryGood, R.string.airGood, R.string.airModerate, R.string.airPoor, R.string.airVeryPoor)

/** The UBA index's colours, very good to very poor (as the web app's `.air-0` … `.air-4`, and the map's dots). */
private val AIR_COLORS = org.openwebmap.app.core.model.AIR_COLORS.map { Color(("FF" + it.removePrefix("#")).toLong(16)) }

private val SENSOR_COLOR = Color(("FF" + org.openwebmap.app.core.model.AIR_SENSOR_COLOR.removePrefix("#")).toLong(16))

/** "NO2 21 µg/m³ · PM10 12 µg/m³" (whole numbers without ".0"). */
private fun componentsText(components: List<org.openwebmap.app.core.api.AirComponent>) =
    components.joinToString(" · ") { "${it.code} ${if (it.value == Math.floor(it.value)) it.value.toLong() else it.value} ${it.unit}" }

/** The publisher of a station's reading, as the place card names it. */
@Composable
private fun airSource(source: String, license: String): String {
    val credit = when (source) {
        "Umweltbundesamt" -> stringResource(R.string.airAttribution)
        "IRCEL-CELINE" -> stringResource(R.string.airAttributionBe)
        "EEA" -> stringResource(R.string.airAttributionEea)
        else -> "$source · ${stringResource(R.string.airProcessed)}"
    }
    return "$credit ($license)"
}

/**
 * What the air quality layer's legend says (web: AirQualityLayer.tsx): the five levels, that the
 * dots are measurements at stations and nothing between them, the newest reading's time, and what
 * a faded dot means when there is one.
 */
@Composable
internal fun AirScale(air: AirUi, view: BBox?) {
    val visible = air.stations.orEmpty().filter { view == null || view.contains(LngLat(it.lon, it.lat)) }
    val sensors = visible.any { it.monitorId != null }
    val indexed = !sensors || visible.any { it.index != null }
    val context = LocalContext.current
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (indexed) {
            LegendSteps(stringResource(R.string.airLegend), AIR_COLORS, AIR_LEVELS.map { stringResource(it) })
        }
        if (sensors) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                ScaleSwatch(SENSOR_COLOR, Modifier.size(8.dp))
                Text(stringResource(R.string.airSensor), Modifier.padding(start = 6.dp), style = MaterialTheme.typography.labelSmall)
            }
        }
        val muted = MaterialTheme.colorScheme.onSurfaceVariant
        val latest = latestAirTime(visible)?.let { (at, zone) ->
            val time = localDateTime(context, at, DateUtils.FORMAT_SHOW_TIME, zone)
            val clock = if (zone == null) stringResource(R.string.deviceTime, time) else time
            " · " + stringResource(R.string.airLatest, clock)
        }.orEmpty()
        Text(stringResource(R.string.airHourlyNote) + latest, style = MaterialTheme.typography.labelSmall, color = muted)
        if (visible.any { isOldReading(it, air.atMs) }) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                ScaleSwatch(AIR_COLORS[2], Modifier.size(8.dp).alpha(0.4f))
                Text(stringResource(R.string.airOld), Modifier.padding(start = 6.dp), style = MaterialTheme.typography.labelSmall, color = muted)
            }
        }
    }
}

/** What was measured at a station of the layer (web: AirQualityLayer.tsx `stationPopup`). */
@Composable
internal fun AirStationDialog(station: AirStation, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val index = station.index
    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(14.dp).background(index?.let { AIR_COLORS.getOrElse(it) { AIR_COLORS[2] } } ?: SENSOR_COLOR, CircleShape))
                Text(
                    if (index == null) stringResource(R.string.airSensor)
                    else "${stringResource(R.string.airQuality)}: ${stringResource(AIR_LEVELS.getOrElse(index) { R.string.airModerate })}",
                    Modifier.padding(start = 8.dp),
                )
            }
        },
        text = {
            // (the publishers' names: plain text)
            Column(Modifier.testTag("airStation"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(station.name, fontWeight = FontWeight.SemiBold)
                val muted = MaterialTheme.colorScheme.onSurfaceVariant
                epochMs(station.measuredAt)?.let {
                    Text(stringResource(if (index == null) R.string.airHourEnding else R.string.airMeasuredAt, localDateTime(context, it, DateUtils.FORMAT_SHOW_TIME, zoneAt(LngLat(station.lon, station.lat)))), color = muted)
                }
                if (station.components.isNotEmpty()) Text(componentsText(station.components), color = muted)
                if (station.provisional) Text(stringResource(R.string.airProvisional), color = muted)
                val credit = if (station.monitorId != null) {
                    station.contributor?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = muted) }
                    licensed(
                        "${station.source} · ${stringResource(R.string.airSensorFiltered)} (${station.license})",
                        "https://www.airgradient.com/map/locations/${station.monitorId}",
                    )
                } else licensed(airSource(station.source, station.license))
                Text(credit, style = MaterialTheme.typography.bodySmall, color = muted)
            }
        },
        confirmButton = { TextButton(onDismiss) { Text(stringResource(R.string.close)) } },
    )
}

/** "Air quality: Good" from the nearest measuring station; opens to the values and the source (web: AirQualityInfo.tsx). */
@Composable
internal fun AirQualityRow(air: AirQuality, locale: Locale, zone: ZoneId) {
    val context = LocalContext.current
    var open by remember { mutableStateOf(false) }
    Column(
        Modifier.fillMaxWidth().clickable(role = Role.Button) { open = !open }.animateContentSize()
            .padding(horizontal = 16.dp, vertical = 8.dp).testTag("airQuality"),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(12.dp).background(AIR_COLORS.getOrElse(air.index) { AIR_COLORS[2] }, CircleShape))
            val provisional = if (air.provisional) " · ${stringResource(R.string.airProvisional)}" else ""
            val time = epochMs(air.measuredAt)?.let { " · " + localDateTime(context, it, ISSUE_TIME, zone) }.orEmpty()
            Text(
                "${stringResource(R.string.airQuality)}: ${stringResource(AIR_LEVELS.getOrElse(air.index) { R.string.airModerate })}$time$provisional",
                Modifier.padding(start = 8.dp),
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        if (open) {
            val muted = MaterialTheme.colorScheme.onSurfaceVariant
            Text(
                componentsText(air.components),
                Modifier.padding(top = 4.dp),
                style = MaterialTheme.typography.bodySmall,
                color = muted,
            )
            Text(
                licensed(
                    stringResource(R.string.airStation, air.station, displayDistance(air.distanceM, locale)) + " · " + airSource(air.source, air.license),
                ),
                style = MaterialTheme.typography.bodySmall,
                color = muted,
            )
        }
    }
}

/** Rain from light to heavy: the radar images' colours (the web app's `.radar-gradient`). */
private val RADAR_COLORS = listOf(0xFFB4F0FA, 0xFF5AC8FA, 0xFF2878D2, 0xFF32B432, 0xFFF0E628, 0xFFF08C14, 0xFFE61E1E, 0xFFB414C8).map { Color(it) }

/**
 * The rain radar's time bar (web: RadarLayer.tsx): play and pause, the frame on a slider (the
 * last hour and two hours of forecast), its time, and the scale from light to heavy rain. With
 * the rest of Europe's radars it says where the forecast is: only in DWD's area. `state`: why the
 * map shows no rain radar, or an old one (`radarState`).
 */
@Composable
internal fun RadarBar(radar: RadarUi, state: LayerState?, center: LngLat?, onPick: (String) -> Unit, onPlay: () -> Unit, onRetry: () -> Unit) {
    val context = LocalContext.current
    LegendSurface(Modifier.testTag("radarBar")) {
        val frames = radar.frames
        when {
            // the bar only where there is rain to show, else why not
            frames == null || state != null && state !is LayerState.Old ->
                LegendContent(LegendCard("radar", R.drawable.ic_rain, R.string.layerRadar, state, onRetry), onFold = null)
            else -> {
                val list = frames.frames
                val current = radar.frame
                val index = list.indexOfFirst { it.id == current?.id }.coerceAtLeast(0)
                val zone = remember(center) { center?.let(::zoneAt) ?: ZoneId.systemDefault() }
                val at = epochMs(current?.time)
                val time = at?.let { localClock(context, it, zone) }.orEmpty()
                // Reserve the forecast area and the extra line for "local time" throughout playback.
                val lines = if (frames.around != null) 2 else 1
                val label = when {
                    current?.id == frames.now -> "${stringResource(R.string.radarNow)} · $time"
                    current?.forecast == true && frames.around != null ->
                        "$time · ${stringResource(R.string.radarForecast)}\n${stringResource(R.string.radarForecastArea)}"
                    current?.forecast == true -> "$time · ${stringResource(R.string.radarForecast)}"
                    else -> time
                }
                Row(Modifier.padding(start = 4.dp, end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = onPlay, Modifier.testTag("radarPlay")) {
                        OwmIcon(
                            if (radar.playing) R.drawable.ic_pause else R.drawable.ic_play,
                            stringResource(if (radar.playing) R.string.radarPause else R.string.radarPlay),
                            size = 18.dp,
                        )
                    }
                    Column(Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            val timeLabel = stringResource(R.string.radarTime)
                            Slider(
                                value = index.toFloat(),
                                onValueChange = { v -> list.getOrNull(v.roundToInt())?.let { onPick(it.id) } },
                                valueRange = 0f..(list.size - 1).coerceAtLeast(1).toFloat(),
                                steps = (list.size - 2).coerceAtLeast(0),
                                modifier = Modifier.weight(1f).height(28.dp).testTag("radarSlider").semantics {
                                    contentDescription = timeLabel
                                    stateDescription = label.replace("\n", ", ")
                                },
                            )
                            // Wrap long forecast labels to leave at least 74 dp for the slider in a 298 dp bar.
                            Text(
                                label,
                                Modifier.widthIn(max = 160.dp).padding(start = 8.dp).testTag("radarTime"),
                                minLines = if (at != null && isElsewhere(at, zone)) lines + 1 else lines,
                                style = MaterialTheme.typography.labelMedium,
                                color = if (current?.forecast == true) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                            )
                        }
                        LegendBand(stringResource(R.string.radarLegend), RADAR_COLORS, stringResource(R.string.radarLight) to stringResource(R.string.radarHeavy))
                        if (state != null) Text(stateText(state), Modifier.padding(bottom = 6.dp), style = MaterialTheme.typography.labelSmall)
                    }
                }
            }
        }
    }
}

/**
 * The publisher and its licence of a warning (web: `warningSource`); null for one this app
 * doesn't know (the service sends only those of [WARNING_SOURCES]).
 */
@StringRes
fun warningSourceRes(source: String): Int? = when (source) {
    "dwd" -> R.string.wxSource
    "knmi" -> R.string.wxSourceKnmi
    "geosphere" -> R.string.wxSourceGeosphere
    "meteolux" -> R.string.wxSourceMeteolux
    "meteoalarm" -> R.string.wxSourceMeteoalarm
    "aemet" -> R.string.wxSourceAemet
    "fmi" -> R.string.wxSourceFmi
    "dhmz" -> R.string.wxSourceDhmz
    "anm" -> R.string.wxSourceAnm
    else -> null
}
