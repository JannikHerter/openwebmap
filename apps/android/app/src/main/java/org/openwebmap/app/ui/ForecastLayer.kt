package org.openwebmap.app.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.icu.text.MeasureFormat
import android.icu.text.NumberFormat
import android.icu.util.Measure
import android.icu.util.MeasureUnit
import android.text.format.DateUtils
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.openwebmap.app.R
import org.openwebmap.app.core.api.ForecastMapAnswer
import org.openwebmap.app.core.api.ForecastMapHour
import org.openwebmap.app.core.api.PlacesApi
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.ForecastField
import org.openwebmap.app.core.model.ForecastValue
import org.openwebmap.app.core.model.HourValues
import org.openwebmap.app.core.model.LayerState
import org.openwebmap.app.core.model.hourOf
import org.openwebmap.app.core.model.isOldRun
import org.openwebmap.app.core.model.readForecastValues
import org.openwebmap.app.core.model.valueAt
import org.openwebmap.app.core.text.DistanceUnits
import org.openwebmap.app.map.ForecastPicture
import org.openwebmap.app.map.MapController
import java.time.Instant
import java.util.Locale
import kotlin.math.roundToInt

/*
 * Wind or temperature for the next five days, from DWD's model ICON-EU: colours under the roads,
 * the numbers over them, and one time for both (web: weather/ForecastLayer.tsx,
 * docs/data-sources/weather.md#wind-and-temperature-on-the-map).
 */

/** A run comes every six hours. The list also moves on with the clock. */
private const val REFRESH_MS = 10 * 60_000L

/** Shortest time an hour stays on screen while playing. */
private const val PLAY_STEP_MS = 1_000L

/** An hour that is there: what it says, and its colours. */
class ShownForecast(val id: String, val hour: HourValues, val colors: Bitmap)

/** Null `answer`: not there yet, or `failed`. `failed`: also when the hour's pictures couldn't be loaded. */
data class ForecastUi(
    val field: ForecastField = ForecastField.TEMPERATURE,
    val answer: ForecastMapAnswer? = null,
    val failed: Boolean = false,
    /** The time chosen, null for the first. */
    val chosen: String? = null,
    val playing: Boolean = false,
    /** The last hour that was loaded, until the chosen one is there. */
    val loaded: ShownForecast? = null,
    val nowMs: Long = 0,
) {
    val hour: ForecastMapHour? get() = answer?.let { hourOf(it.hours, chosen) }

    /** (Never the wind's colours under the temperature's legend.) */
    val shown: ShownForecast? get() = loaded?.takeIf { it.hour.field == this.field }
    val current: Boolean get() = shown != null && shown?.id == hour?.id
}

/** The layer's data while it is on the screen. */
class ForecastFeed(
    private val api: PlacesApi,
    private val scope: CoroutineScope,
    private val compute: CoroutineDispatcher,
    private val clock: () -> Long,
) {
    private val _ui = MutableStateFlow(ForecastUi())
    val ui: StateFlow<ForecastUi> = _ui.asStateFlow()

    private var server = ""
    private var answeredMs = 0L
    private var watching: Job? = null
    private var showing: Job? = null

    fun start(server: String, field: ForecastField) {
        if (server != this.server) {
            this.server = server
            answeredMs = 0
            _ui.value = ForecastUi()
        }
        _ui.update { it.copy(field = field) }
        show()
        watching?.cancel()
        watching = scope.launch {
            while (true) {
                delay(answeredMs + REFRESH_MS - clock())
                val answer = api.forecastMap()
                answeredMs = clock()
                // a refresh that fails keeps the hours there are, and says nothing new of a picture that failed
                _ui.update { it.copy(answer = answer ?: it.answer, failed = answer == null && (it.failed || it.answer == null), nowMs = answeredMs) }
                if (answer != null) show()
            }
        }
    }

    fun stop() {
        watching?.cancel()
        showing?.cancel()
        _ui.update { it.copy(playing = false) }
    }

    /** The layer is off: its pictures take several megabytes. */
    fun clear() = _ui.update { it.copy(loaded = null, chosen = null) }

    fun retry() {
        answeredMs = 0
        _ui.update { it.copy(failed = false) }
        start(server, _ui.value.field)
    }

    fun pick(time: String) {
        _ui.update { it.copy(chosen = time, playing = false) }
        show()
    }

    fun togglePlay() {
        _ui.update { it.copy(playing = !it.playing) }
        show()
    }

    /** Loads the chosen hour; while it plays, the next one after it. */
    private fun show() {
        showing?.cancel()
        showing = scope.launch {
            while (true) {
                val now = _ui.value
                val hour = now.hour ?: return@launch
                if (!now.current) {
                    val loaded = load(hour.id, now.field, now.answer?.area ?: return@launch)
                    _ui.update { if (loaded == null) it.copy(failed = true, playing = false) else it.copy(failed = false, loaded = loaded) }
                }
                if (!_ui.value.playing) return@launch
                delay(PLAY_STEP_MS)
                _ui.update { ui ->
                    val hours = ui.answer?.hours.orEmpty()
                    ui.copy(chosen = hours[(hours.indexOf(ui.hour) + 1) % hours.size].time)
                }
            }
        }
    }

    private suspend fun load(id: String, field: ForecastField, area: BBox): ShownForecast? = coroutineScope {
        val direction = async { if (field == ForecastField.WIND) api.forecastPicture(id, "direction", server) else null }
        val picture = api.forecastPicture(id, field.path, server)
        val from = direction.await()
        withContext(compute) {
            val values = picture?.let(::readForecastValues)
            val directions = from?.let(::readForecastValues)
            val colors = picture?.let { BitmapFactory.decodeByteArray(it, 0, it.size) }
            // (a wind without its directions would hide that something is missing)
            if (values == null || colors == null || field == ForecastField.WIND && directions == null) null
            else ShownForecast(id, HourValues(field, area, values, directions), colors)
        }
    }
}

/** How values are written: degrees Celsius, and the wind in the units of the app's settings. */
internal class ForecastTexts(private val field: ForecastField, locale: Locale, private val units: DistanceUnits) {
    private val plain = NumberFormat.getIntegerInstance(locale)
    private val withUnit = MeasureFormat.getInstance(locale, MeasureFormat.FormatWidth.SHORT, plain)

    private fun speed(ms: Double) = (ms * 3.6 / units.kmPerUnit).roundToInt()

    /** As on the map and the scale: "7°", "25". */
    fun short(value: Double): String = if (field == ForecastField.TEMPERATURE) plain.format(value.roundToInt()) + "°" else plain.format(speed(value))

    /** "7 °C", "25 km/h" */
    fun long(value: Double): String =
        if (field == ForecastField.TEMPERATURE) "${plain.format(value.roundToInt())} °C"
        else withUnit.format(Measure(speed(value), if (units == DistanceUnits.MILES) MeasureUnit.MILE_PER_HOUR else MeasureUnit.KILOMETER_PER_HOUR))
}

@Composable
private fun forecastTexts(field: ForecastField): ForecastTexts {
    val locale = LocalConfiguration.current.locales[0]
    val units = LocalDistanceUnits.current
    return remember(field, locale, units) { ForecastTexts(field, locale, units) }
}

/** Keeps the layer up to date while a `field` is on, and draws it. */
@Composable
internal fun ForecastOnMap(controller: MapController?, feed: ForecastFeed, field: ForecastField?, server: String) {
    LifecycleStartEffect(field, server) {
        if (field != null) feed.start(server, field) else feed.clear()
        onStopOrDispose { feed.stop() }
    }
    val ui by feed.ui.collectAsStateWithLifecycle()
    val shown = ui.shown.takeIf { field != null }
    val texts = forecastTexts(field ?: ui.field)
    LaunchedEffect(controller, shown, texts) {
        controller?.setForecast(shown?.let { ForecastPicture(it.hour, it.colors) { v -> texts.short(v.value.toDouble()) } })
    }
}

/** The layer's card, with its state for the view: it has the time to choose, so it always shows. */
internal fun forecastCard(ui: ForecastUi, view: BBox?, center: LngLat, feed: ForecastFeed): LegendCard {
    val area = ui.answer?.area
    val state = when {
        ui.failed -> LayerState.Failed
        ui.answer == null || ui.shown == null -> LayerState.Loading
        area != null && view != null && (view.west > area.east || view.east < area.west || view.south > area.north || view.north < area.south) -> LayerState.NotHere
        isOldRun(ui.answer.run, ui.nowMs) -> LayerState.Old(ui.answer.run)
        else -> null
    }
    val temperature = ui.field == ForecastField.TEMPERATURE
    return LegendCard(
        "forecast",
        if (temperature) R.drawable.ic_thermometer else R.drawable.ic_wind_down,
        if (temperature) R.string.layerTemperature else R.string.layerWind,
        state, feed::retry, always = ui.answer != null,
    ) { ui.answer?.let { ForecastLegend(ui, it, center, feed) } }
}

private val COMPASS = listOf(R.string.dirN, R.string.dirNE, R.string.dirE, R.string.dirSE, R.string.dirS, R.string.dirSW, R.string.dirW, R.string.dirNW)

@StringRes
internal fun compassPoint(degrees: Int): Int = COMPASS[(degrees / 45.0).roundToInt() % 8]

/** "Sun 15:00" */
private const val HOUR_TIME = DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_WEEKDAY

@Composable
private fun ForecastLegend(ui: ForecastUi, answer: ForecastMapAnswer, center: LngLat, feed: ForecastFeed) {
    val hour = ui.hour ?: return
    val context = LocalContext.current
    val small = MaterialTheme.typography.labelSmall
    val texts = forecastTexts(ui.field)
    val zone = remember(center) { zoneAt(center) }
    val label = localDateTime(context, Instant.parse(hour.time).toEpochMilli(), HOUR_TIME, zone)
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(feed::togglePlay, Modifier.testTag("forecastPlay")) {
                OwmIcon(if (ui.playing) R.drawable.ic_pause else R.drawable.ic_play, stringResource(if (ui.playing) R.string.wxModelPause else R.string.wxModelPlay), size = 18.dp)
            }
            val timeLabel = stringResource(R.string.wxModelTime)
            Slider(
                value = answer.hours.indexOf(hour).toFloat(),
                onValueChange = { v -> answer.hours.getOrNull(v.roundToInt())?.let { if (it != hour) feed.pick(it.time) } },
                valueRange = 0f..(answer.hours.size - 1).coerceAtLeast(1).toFloat(),
                steps = (answer.hours.size - 2).coerceAtLeast(0),
                // (40 marks would run together)
                colors = SliderDefaults.colors(activeTickColor = Color.Transparent, inactiveTickColor = Color.Transparent),
                modifier = Modifier.weight(1f).height(28.dp).testTag("forecastSlider").semantics {
                    contentDescription = timeLabel
                    stateDescription = label
                },
            )
            Text(
                label, Modifier.widthIn(max = 160.dp).padding(start = 8.dp).testTag("forecastTime"),
                style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold,
            )
        }
        ForecastScale(answer.scale(ui.field.path), stringResource(if (ui.field == ForecastField.TEMPERATURE) R.string.layerTemperature else R.string.layerWind), texts)
        val middle = ui.shown?.takeIf { ui.current }?.hour?.let { values -> remember(values, center) { values.valueAt(center) } }
        if (middle != null) Text(stringResource(R.string.wxModelHere, valueText(middle, texts)), Modifier.testTag("forecastHere"), style = small)
        val muted = MaterialTheme.colorScheme.onSurfaceVariant
        Text(stringResource(R.string.wxModelNote, formatAgo(answer.run, ui.nowMs).orEmpty()), style = small, color = muted)
        Text(licensed("${stringResource(R.string.wxModelSource)} Deutscher Wetterdienst (CC BY 4.0)"), style = small, color = muted)
    }
}

@Composable
private fun valueText(value: ForecastValue, texts: ForecastTexts): String {
    val text = texts.long(value.value.toDouble())
    return if (value.from == null) text else stringResource(R.string.wxWindFrom, text, stringResource(compassPoint(value.from)))
}

/** The pictures' colours with the values they stand for, the unit at the last one of the wind. */
@Composable
private fun ForecastScale(scale: List<Pair<Float, String>>, label: String, texts: ForecastTexts) {
    if (scale.size < 2) return
    Column(Modifier.clearAndSetSemantics { contentDescription = label }) {
        Box(Modifier.fillMaxWidth().height(8.dp).background(Brush.horizontalGradient(scale.map { cssColor(it.second) }), RoundedCornerShape(4.dp)))
        Row(Modifier.fillMaxWidth().padding(top = 3.dp), horizontalArrangement = Arrangement.SpaceBetween) {
            scale.forEachIndexed { i, (value) ->
                val text = if (i == scale.lastIndex) texts.long(value.toDouble()) else texts.short(value.toDouble())
                Text(text, style = MaterialTheme.typography.labelSmall)
            }
        }
    }
}
