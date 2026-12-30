package org.openwebmap.app.ui

import android.text.format.DateUtils
import androidx.annotation.StringRes
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.openwebmap.app.R
import org.openwebmap.app.core.api.MapWarning
import org.openwebmap.app.core.api.PlacesApi
import org.openwebmap.app.core.api.WarningGap
import org.openwebmap.app.core.api.WeatherWarning
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.countryName
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.LayerState
import org.openwebmap.app.core.model.Polygons
import org.openwebmap.app.core.model.WARNING_COLORS
import org.openwebmap.app.core.model.WarningSpan
import org.openwebmap.app.core.model.WarningsData
import org.openwebmap.app.core.model.WarningsLook
import org.openwebmap.app.core.model.at
import org.openwebmap.app.core.model.lookAt
import org.openwebmap.app.core.model.oldSince
import org.openwebmap.app.core.model.readWarnings
import org.openwebmap.app.core.model.warningSpansAt
import org.openwebmap.app.map.MapController
import org.openwebmap.app.map.WarningShapes
import java.time.Instant
import java.util.Locale

/*
 * The weather warnings as a map layer (web: weather/WarningsLayer.tsx,
 * docs/data-sources/weather.md#on-the-map).
 */

/**
 * MeteoAlarm's terms: at most ten minutes from its feeds to the user, five on average. The server
 * asks every four, and its answer may be a minute old.
 */
private const val REFRESH_MS = 4 * 60_000L

/** How often "now" moves on. */
private const val TICK_MS = 30_000L

/** Null `data`: not there yet, or `failed`. `atMs`: when it came. `picked`: the time looked at, one of [spans]. */
data class WarningsUi(
    val data: WarningsData? = null,
    val failed: Boolean = false,
    val atMs: Long = 0,
    val nowMs: Long = 0,
    val picked: Int = 0,
) {
    val spans: List<WarningSpan> get() = warningSpansAt(nowMs)
    val span: WarningSpan get() = spans[picked]
}

/** What a tap found: the warnings there, or why none can be shown. */
data class TappedWarnings(
    val at: LngLat,
    /** Without their texts until those are there. */
    val warnings: List<WeatherWarning>,
    val gap: WarningGap?,
    /** The texts couldn't be loaded. */
    val failed: Boolean = false,
    /** Their areas as published, which stay on the map when the dialog is closed. */
    val areas: List<Polygons> = emptyList(),
    /** A close-up tap belongs to a place card instead of the dialog. */
    val pinId: String? = null,
    val open: Boolean = pinId == null,
)

private fun MapWarning.withoutTexts() =
    WeatherWarning(id = id, group = group, severity = severity, onset = onset, expires = expires, source = source, issuer = issuer, issued = issued)

/** The layer's data while it is on the screen, asked for again every few minutes. */
class WarningsFeed(
    private val api: PlacesApi,
    private val scope: CoroutineScope,
    val compute: CoroutineDispatcher,
    private val clock: () -> Long,
) {
    private val _ui = MutableStateFlow(WarningsUi())
    val ui: StateFlow<WarningsUi> = _ui.asStateFlow()
    private val _tapped = MutableStateFlow<TappedWarnings?>(null)
    val tapped: StateFlow<TappedWarnings?> = _tapped.asStateFlow()

    private var server: String? = null
    private var answeredMs = 0L
    private var watching: Job? = null
    private var texts: Job? = null

    fun start(server: String) {
        if (server != this.server) {
            this.server = server
            answeredMs = 0
            clearTap()
            _ui.update { WarningsUi(picked = it.picked) }
        }
        watching?.cancel()
        watching = scope.launch {
            while (true) {
                _ui.update { it.copy(nowMs = clock()) }
                if (clock() - answeredMs >= REFRESH_MS) load()
                delay(TICK_MS)
            }
        }
    }

    fun stop() {
        watching?.cancel()
        watching = null
    }

    private suspend fun load() {
        val data = withContext(compute) { api.warningsMap()?.let(::readWarnings) }
        val now = clock()
        answeredMs = now
        // a refresh that fails keeps the warnings there are, until they are too old
        _ui.update { if (data != null) it.copy(data = data, failed = false, atMs = now, nowMs = now) else it.copy(failed = true) }
    }

    fun retry() {
        val server = server ?: return
        answeredMs = 0
        _ui.update { it.copy(failed = false) }
        start(server)
    }

    fun pick(span: Int) {
        if (span == _ui.value.picked) return
        clearTap()
        _ui.update { it.copy(picked = span) }
    }

    /**
     * A tap on an empty spot of the map: the warnings there, or why there are none to show.
     * `pinId`: set where the place's card tells it all, then only their exact areas are drawn.
     */
    fun tap(at: LngLat, pinId: String? = null) {
        val data = _ui.value.data
        if (watching == null || data == null) return
        clearTap()
        val found = data.at(at, _ui.value.span)
        if (found.warnings.isEmpty() && found.gap == null) return
        _tapped.value = TappedWarnings(at, found.warnings.map { it.withoutTexts() }, found.gap, pinId = pinId)
        if (found.warnings.isEmpty()) return
        texts = scope.launch {
            val full = withContext(compute) {
                api.warningAreas(found.warnings.map { it.id })?.let { answer ->
                    answer.warnings to answer.areas.map { polygons -> polygons.map { rings -> rings.map { ring -> ring.map { (lon, lat) -> LngLat(lon, lat) } } } }
                }
            }
            _tapped.update { now ->
                when {
                    full == null -> now?.copy(failed = true)
                    // (none: they ended a moment ago)
                    else -> now?.copy(warnings = full.first.ifEmpty { now.warnings }, areas = full.second)
                }
            }
        }
    }

    fun closeTap() = _tapped.update { it?.copy(open = false) }

    fun clearTap() {
        texts?.cancel()
        _tapped.value = null
    }
}

/** Keeps the layer up to date while it is `on`, draws it, and shows what a tap found. */
@Composable
internal fun WarningsOnMap(controller: MapController?, feed: WarningsFeed, on: Boolean, server: String, language: String, placeId: String?) {
    LifecycleStartEffect(on, server) {
        if (on) feed.start(server) else feed.clearTap()
        onStopOrDispose { feed.stop() }
    }
    val ui by feed.ui.collectAsStateWithLifecycle()
    val tapped by feed.tapped.collectAsStateWithLifecycle()
    val data = ui.data.takeIf { on }
    val held = data?.let { d -> ui.span.let { span -> d.warnings.filter { it.holdsIn(span) } } }
    LaunchedEffect(controller, data, held) {
        val c = controller ?: return@LaunchedEffect
        c.setWarnings(if (data == null || held == null) null else withContext(feed.compute) { WarningShapes.of(held, data.gaps) })
    }
    val pinId = tapped?.pinId
    LaunchedEffect(pinId, placeId) {
        if (pinId != null && pinId != placeId) feed.clearTap()
    }
    val areas = tapped?.areas.takeIf { on }.orEmpty()
    LaunchedEffect(controller, areas) { controller?.setWarningAreas(areas) }
    tapped?.takeIf { on && it.open }?.let { WarningsDialog(it, language, feed::closeTap) }
}

/** The layer's card, with its state for the view: it has the times to choose from, so it always shows. */
internal fun warningsCard(ui: WarningsUi, view: BBox?, center: LngLat, language: String, onPick: (Int) -> Unit, onRetry: () -> Unit): LegendCard {
    val look = if (ui.data != null && view != null) ui.data.lookAt(view, center, ui.span) else WarningsLook(null, emptyList())
    val since = ui.data?.let { oldSince(it.checked, ui.atMs, ui.nowMs) }
    val state = when {
        ui.data == null -> if (ui.failed) LayerState.Failed else LayerState.Loading
        since != null -> LayerState.Old(Instant.ofEpochMilli(since).toString())
        else -> look.state
    }
    return LegendCard("warnings", R.drawable.ic_warning, R.string.wxWarnings, state, onRetry, always = ui.data != null) {
        WarningsLegend(ui, look, language, onPick)
    }
}

/** "Now", "Today", "Tomorrow", "Sun": all four in one row of the card. */
@Composable
private fun spanName(index: Int, span: WarningSpan): String = when (index) {
    0 -> stringResource(R.string.radarNow)
    1 -> stringResource(R.string.wxMapToday)
    2 -> stringResource(R.string.wxMapTomorrow)
    else -> DateUtils.formatDateTime(LocalContext.current, span.from, DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_WEEKDAY)
}

private val LEVELS = listOf(R.string.wxMapModerate, R.string.wxMapSevere, R.string.wxMapExtreme, R.string.wxMapNone)

/** "Spain, Finland, Poland, Latvia +2" */
private fun namesOf(countries: List<String>, language: String): String {
    val locale = Locale.forLanguageTag(language)
    val names = countries.map { countryName(it, locale) }.distinct()
    return names.take(4).joinToString(", ") + if (names.size > 4) " +${names.size - 4}" else ""
}

@Composable
private fun WarningsLegend(ui: WarningsUi, look: WarningsLook, language: String, onPick: (Int) -> Unit) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val small = MaterialTheme.typography.labelSmall
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        val times = stringResource(R.string.wxMapTime)
        FlowRow(Modifier.semantics { contentDescription = times }, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            ui.spans.forEachIndexed { i, span ->
                FilterChip(i == ui.picked, { onPick(i) }, { Text(spanName(i, span), style = MaterialTheme.typography.labelMedium) }, Modifier.testTag("warningsTime-$i"))
            }
        }
        LegendSteps(stringResource(R.string.wxMapLevels), WARNING_COLORS.map(::cssColor), LEVELS.map { stringResource(it) })
        if (look.gaps.isNotEmpty()) Text(stringResource(R.string.wxMapGaps, namesOf(look.gaps, language)), Modifier.testTag("warningsGaps"), style = small)
        if (look.coast.isNotEmpty()) Text(stringResource(R.string.wxMapCoast, namesOf(look.coast, language)), Modifier.testTag("warningsCoast"), style = small)
        Text(stringResource(R.string.wxMapNote), style = small, color = muted)
        var open by rememberSaveable { mutableStateOf(false) }
        Text(
            stringResource(R.string.wxMapSources),
            Modifier.fillMaxWidth().clickable(role = Role.Button) { open = !open }.padding(vertical = 8.dp).testTag("warningsSources"),
            style = MaterialTheme.typography.labelMedium,
        )
        if (open) {
            val checked = ui.data?.checked.orEmpty()
            // A stale feed can still have warnings on the map.
            for (source in checked.keys + ui.data?.warnings.orEmpty().map { it.warning.source }) {
                val name = stringResource(warningSourceRes(source) ?: continue)
                val age = checked[source]?.let { formatAgo(it, ui.nowMs) }?.let { " · " + stringResource(R.string.wxMapChecked, it) }.orEmpty()
                Text(licensed(name + age), style = small, color = muted)
            }
            Text(licensed(stringResource(R.string.wxMeteoalarmDelay)), style = small, color = muted)
        }
    }
}

@StringRes
private fun gapText(why: String) = when (why) {
    "none" -> R.string.wxGapNone
    "old" -> R.string.wxGapOld
    "coast" -> R.string.wxGapCoast
    else -> R.string.wxGapAreas
}

/** The warnings at a tap with the publishers' texts, and why there may be more. */
@Composable
private fun WarningsDialog(tapped: TappedWarnings, language: String, onClose: () -> Unit) = AlertDialog(
    onDismissRequest = onClose,
    title = { Text(stringResource(R.string.wxWarnings)) },
    text = {
        Column(Modifier.verticalScroll(rememberScrollState()).testTag("warningsAt"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            WeatherWarnings(tapped.warnings, language, remember(tapped.at) { zoneAt(tapped.at) }, max = tapped.warnings.size, inDialog = true)
            if (tapped.failed) Text(stringResource(R.string.wxMapTextsFailed))
            tapped.gap?.let { gap ->
                val country = countryName(gap.country, Locale.forLanguageTag(language))
                val where = if (gap.why == "none") "" else " www.meteoalarm.org"
                val note = if (gap.why == "coast") "" else " " + stringResource(R.string.wxGapNote)
                Text(licensed("${stringResource(gapText(gap.why), country)}$note$where"), Modifier.testTag("warningsGap"))
            }
        }
    },
    confirmButton = { TextButton(onClose) { Text(stringResource(R.string.close)) } },
)
