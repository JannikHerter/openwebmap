package org.openwebmap.app.ui

import kotlinx.coroutines.delay
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import android.icu.util.Measure
import android.icu.util.MeasureUnit
import android.icu.text.MeasureFormat
import android.icu.text.NumberFormat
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.TextButton
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.semantics.clearAndSetSemantics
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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableLongStateOf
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
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.isOldReading
import org.openwebmap.app.core.model.newestReading
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.material3.AlertDialog
import androidx.compose.ui.draw.alpha
import org.openwebmap.app.core.api.WeatherWarning
import org.openwebmap.app.core.api.Tides
import org.openwebmap.app.core.place.TideMoment
import org.openwebmap.app.core.place.ahead
import org.openwebmap.app.core.text.DistanceUnits
import java.time.Instant
import java.time.ZoneId
import java.time.DayOfWeek
import java.util.Locale
import java.time.format.TextStyle

/** The kind of weather a warning is about (DWD's EC_GROUP; web: WeatherWarnings.tsx `GROUPS`). */
private fun groupWord(group: String): Int = when (group) {
    "WIND" -> R.string.wxWind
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

private fun epochMs(iso: String?): Long? = iso?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }

/**
 * Official weather warnings at a place or along a route, from Germany (Deutscher Wetterdienst),
 * the Netherlands (KNMI), Austria (GeoSphere) and Luxembourg (MeteoLux), elsewhere from
 * the national services through MeteoAlarm; each opens to the publisher's texts when they are in
 * the UI language, else only the translated type shows ([WeatherWarning.textIn]; web:
 * WeatherWarnings.tsx). At most three.
 */
@Composable
internal fun WeatherWarnings(warnings: List<WeatherWarning>, language: String, zone: ZoneId? = null) {
    if (warnings.isEmpty()) return
    val context = LocalContext.current
    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp).testTag("weatherWarnings")) {
        for (w in warnings.take(3)) {
            var open by remember(w.id) { mutableStateOf(false) }
            val color = if (w.severity == "moderate") MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.error
            Column(
                Modifier.fillMaxWidth().clickable(role = Role.Button) { open = !open }.animateContentSize()
                    .padding(horizontal = 16.dp, vertical = 6.dp).testTag("weatherWarning"),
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
                    // (and its link and disclaimer)
                    for (res in listOfNotNull(warningSourceRes(w.source), R.string.wxMeteoalarmDelay.takeIf { w.source == "meteoalarm" })) {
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

/** "NO2 21 µg/m³ · PM10 12 µg/m³" (whole numbers without ".0"). */
private fun componentsText(components: List<org.openwebmap.app.core.api.AirComponent>) =
    components.joinToString(" · ") { "${it.code} ${if (it.value == Math.floor(it.value)) it.value.toLong() else it.value} ${it.unit}" }

/** The publisher of a station's reading, as the place card names it. */
@Composable
private fun airSource(source: String, license: String) =
    stringResource(if (source == "IRCEL-CELINE") R.string.airAttributionBe else R.string.airAttribution) + " ($license)"

/** A level's swatch: light ones need an edge on a light surface, very poor one on a dark. */
@Composable
private fun AirSwatch(index: Int, modifier: Modifier, faded: Boolean = false) {
    val shape = RoundedCornerShape(4.dp)
    Box(
        modifier
            .alpha(if (faded) 0.4f else 1f)
            .background(AIR_COLORS.getOrElse(index) { AIR_COLORS[2] }, shape)
            .border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.25f), shape),
    )
}

/**
 * The air quality layer's legend (web: AirQualityLayer.tsx): the five levels, that the dots are
 * measurements at stations and nothing between them, the newest reading's time, and what a
 * faded dot means when there is one.
 */
@Composable
internal fun AirLegend(air: AirUi, onRetry: () -> Unit) {
    val context = LocalContext.current
    Surface(
        Modifier.widthIn(max = 340.dp).testTag("airLegend"),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surface.copy(alpha = 0.95f),
        contentColor = MaterialTheme.colorScheme.onSurface,
        shadowElevation = 2.dp,
    ) {
        val stations = air.stations
        if (stations == null && air.failed) {
            Row(Modifier.padding(horizontal = 12.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.airUnavailable), Modifier.weight(1f, fill = false), style = MaterialTheme.typography.bodySmall)
                TextButton(onClick = onRetry) { Text(stringResource(R.string.tryAgain)) }
            }
            return@Surface
        }
        Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val legend = stringResource(R.string.airLegend)
            Row(Modifier.semantics { contentDescription = legend }, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                AIR_LEVELS.forEachIndexed { i, level ->
                    Column(Modifier.weight(1f)) {
                        AirSwatch(i, Modifier.fillMaxWidth().height(8.dp))
                        Text(stringResource(level), Modifier.padding(top = 3.dp), style = MaterialTheme.typography.labelSmall)
                    }
                }
            }
            val muted = MaterialTheme.colorScheme.onSurfaceVariant
            val latest = stations?.let(::newestReading)?.let(::epochMs)?.let {
                " · " + stringResource(R.string.airLatest, DateUtils.formatDateTime(context, it, DateUtils.FORMAT_SHOW_TIME))
            }.orEmpty()
            Text(stringResource(R.string.airLayerNote) + latest, style = MaterialTheme.typography.labelSmall, color = muted)
            if (stations.orEmpty().any { isOldReading(it, air.atMs) }) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    AirSwatch(2, Modifier.size(8.dp), faded = true)
                    Text(stringResource(R.string.airOld), Modifier.padding(start = 6.dp), style = MaterialTheme.typography.labelSmall, color = muted)
                }
            }
        }
    }
}

/** What was measured at a station of the layer (web: AirQualityLayer.tsx `stationPopup`). */
@Composable
internal fun AirStationDialog(station: AirStation, onDismiss: () -> Unit) {
    val context = LocalContext.current
    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(14.dp).background(AIR_COLORS.getOrElse(station.index) { AIR_COLORS[2] }, CircleShape))
                Text(
                    "${stringResource(R.string.airQuality)}: ${stringResource(AIR_LEVELS.getOrElse(station.index) { R.string.airModerate })}",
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
                    Text(stringResource(R.string.airMeasuredAt, localDateTime(context, it, DateUtils.FORMAT_SHOW_TIME, zoneAt(LngLat(station.lon, station.lat)))), color = muted)
                }
                if (station.components.isNotEmpty()) Text(componentsText(station.components), color = muted)
                Text(licensed(airSource(station.source, station.license)), style = MaterialTheme.typography.bodySmall, color = muted)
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
            val time = epochMs(air.measuredAt)?.let { " · " + localDateTime(context, it, DateUtils.FORMAT_SHOW_TIME, zone) }.orEmpty()
            Text(
                "${stringResource(R.string.airQuality)}: ${stringResource(AIR_LEVELS.getOrElse(air.index) { R.string.airModerate })}$time",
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

/**
 * High and low water, with the station, its distance and "not for navigation" always in sight; opens
 * to the next days, what the heights are measured from and the source (web: Tides.tsx).
 */
@Composable
internal fun TidesRow(tides: Tides, locale: Locale, zone: ZoneId, clock: () -> Long) {
    val context = LocalContext.current
    var open by remember { mutableStateOf(false) }
    var now by remember(tides) { mutableLongStateOf(clock()) }
    // a card left open, or behind another app, must not go on naming a high water that is over
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(tides, owner) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                now = clock()
                delay(TIDES_CLOCK_MS)
            }
        }
    }
    val ahead = tides.ahead(now)
    if (ahead.isEmpty()) return
    val miles = LocalDistanceUnits.current == DistanceUnits.MILES
    val heights = remember(locale) {
        val oneDecimal = NumberFormat.getInstance(locale).apply { minimumFractionDigits = 1; maximumFractionDigits = 1 }
        MeasureFormat.getInstance(locale, MeasureFormat.FormatWidth.SHORT, oneDecimal)
    }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val high = stringResource(R.string.tideHigh)
    val low = stringResource(R.string.tideLow)
    fun name(tide: TideMoment) = if (tide.event.high) high else low
    Column(
        Modifier.fillMaxWidth().clickable(role = Role.Button) { open = !open }.animateContentSize()
            .padding(horizontal = 16.dp, vertical = 8.dp).testTag("tides"),
    ) {
        Text(
            ahead.take(2).joinToString(" · ") { "${name(it)} ${localClock(context, it.atMs, zone)}" },
            style = MaterialTheme.typography.bodyMedium,
        )
        val station = tides.distanceM?.let { stringResource(R.string.airStation, tides.station, displayDistance(it, locale)) } ?: tides.station
        val adjusted = if (tides.adjusted) stringResource(R.string.tidesAdjusted) else null
        Text(
            listOfNotNull(station, adjusted, stringResource(R.string.tidesNotForNavigation)).joinToString(" · "),
            style = MaterialTheme.typography.bodySmall,
            color = muted,
        )
        if (open) {
            var day: DayOfWeek? = null
            for (tide in ahead) {
                val weekday = Instant.ofEpochMilli(tide.atMs).atZone(zone).dayOfWeek
                Row(Modifier.padding(top = 4.dp)) {
                    Text(
                        if (weekday == day) "" else weekday.getDisplayName(TextStyle.SHORT, locale),
                        Modifier.widthIn(min = 48.dp),
                        style = MaterialTheme.typography.bodySmall,
                        color = muted,
                    )
                    Text("${name(tide)} ${clockTime(context, tide.atMs, zone)}", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                    tide.event.heightM?.let {
                        // (rounded here: the formatter would write "-0.0")
                        val value = ((if (miles) it / 0.3048 else it) * 10).roundToInt() / 10.0
                        Text(
                            heights.format(Measure(value, if (miles) MeasureUnit.FOOT else MeasureUnit.METER)),
                            style = MaterialTheme.typography.bodySmall,
                            color = muted,
                        )
                    }
                }
                day = weekday
            }
            val datum = when (tides.datum) {
                "CD" -> stringResource(R.string.tidesChartDatum)
                "LAT" -> stringResource(R.string.tidesLowest)
                else -> tides.datum
            }
            Text(
                listOfNotNull(
                    stringResource(R.string.tidesHeights, datum),
                    if (tides.adjusted) null else stringResource(R.string.tidesOff),
                    stringResource(R.string.tidesWarning),
                ).joinToString(" "),
                Modifier.padding(top = 4.dp),
                style = MaterialTheme.typography.bodySmall,
                color = muted,
            )
            Text(licensed(tides.source), style = MaterialTheme.typography.bodySmall, color = muted)
        }
    }
}

private const val TIDES_CLOCK_MS = 60_000L

/** Rain from light to heavy: the radar images' colours (the web app's `.radar-gradient`). */
private val RADAR_COLORS = listOf(0xFFB4F0FA, 0xFF5AC8FA, 0xFF2878D2, 0xFF32B432, 0xFFF0E628, 0xFFF08C14, 0xFFE61E1E, 0xFFB414C8).map { Color(it) }

/**
 * The rain radar's time bar (web: RadarLayer.tsx): play and pause, the frame on a slider (the
 * last hour and two hours of forecast), its time, and the scale from light to heavy rain. With
 * the rest of Europe's radars it says where the forecast is: only in DWD's area.
 */
@Composable
internal fun RadarBar(radar: RadarUi, onPick: (String) -> Unit, onPlay: () -> Unit, onRetry: () -> Unit) {
    val context = LocalContext.current
    Surface(
        Modifier.widthIn(max = 340.dp).testTag("radarBar"),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surface.copy(alpha = 0.95f),
        contentColor = MaterialTheme.colorScheme.onSurface,
        shadowElevation = 2.dp,
    ) {
        val frames = radar.frames
        when {
            frames == null && radar.failed -> Row(Modifier.padding(horizontal = 12.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.radarUnavailable), Modifier.weight(1f, fill = false), style = MaterialTheme.typography.bodySmall)
                TextButton(onClick = onRetry) { Text(stringResource(R.string.tryAgain)) }
            }
            frames == null -> Text(
                stringResource(R.string.radarFramesLoading),
                Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            else -> {
                val list = frames.frames
                val current = radar.frame
                val index = list.indexOfFirst { it.id == current?.id }.coerceAtLeast(0)
                val time = epochMs(current?.time)?.let { DateUtils.formatDateTime(context, it, DateUtils.FORMAT_SHOW_TIME) }.orEmpty()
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
                                // (two lines also without a forecast: playing doesn't change the bar's height)
                                minLines = if (frames.around != null) 2 else 1,
                                style = MaterialTheme.typography.labelMedium,
                                color = if (current?.forecast == true) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                            )
                        }
                        val legend = stringResource(R.string.radarLegend)
                        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.clearAndSetSemantics { contentDescription = legend }) {
                            Text(stringResource(R.string.radarLight), style = MaterialTheme.typography.labelSmall)
                            Box(
                                Modifier.padding(horizontal = 6.dp).weight(1f).height(6.dp)
                                    .background(Brush.horizontalGradient(RADAR_COLORS), RoundedCornerShape(3.dp)),
                            )
                            Text(stringResource(R.string.radarHeavy), style = MaterialTheme.typography.labelSmall)
                        }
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
    else -> null
}
