package org.openwebmap.app.ui

import android.content.Context
import android.text.format.DateUtils
import androidx.annotation.StringRes
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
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
import org.openwebmap.app.core.api.PlacesApi
import org.openwebmap.app.core.geo.BBox
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.FiresAt
import org.openwebmap.app.core.model.FiresData
import org.openwebmap.app.core.model.FiresLook
import org.openwebmap.app.core.model.LayerState
import org.openwebmap.app.core.model.at
import org.openwebmap.app.core.model.burntKnown
import org.openwebmap.app.core.model.lookAt
import org.openwebmap.app.core.model.readFires
import org.openwebmap.app.map.FIRE_EDGE
import org.openwebmap.app.map.FIRE_NEW
import org.openwebmap.app.map.FIRE_OLDER
import org.openwebmap.app.map.FireShapes
import org.openwebmap.app.map.MapController
import org.openwebmap.app.map.burntColor
import java.text.NumberFormat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

/*
 * Wildfires as a map layer: heat that satellites saw in the last 24 hours, and land that burnt in
 * the last 30 days (web: fires/FiresLayer.tsx). Its card says in every state what the map can't
 * tell (docs/data-sources/fires.md#what-it-cant-tell).
 */

/** The server asks EFFIS every half hour. */
private const val REFRESH_MS = 15 * 60_000L

/** How often "now" moves on. */
private const val TICK_MS = 60_000L

/** The dots fade with time: drawn again this often. */
private const val REDRAW_MS = 10 * 60_000L

/** CC BY 4.0: the source, the licence, and (in the texts) that something was changed. */
internal const val FIRES_CREDIT = "EFFIS, © European Union (CC BY 4.0)"

/** Null `data`: not there yet, or `failed`. */
data class FiresUi(val data: FiresData? = null, val failed: Boolean = false, val nowMs: Long = 0)

data class TappedFires(val at: LngLat, val found: FiresAt)

/** The layer's data while it is on the screen. */
class FiresFeed(
    private val api: PlacesApi,
    private val scope: CoroutineScope,
    val compute: CoroutineDispatcher,
    private val clock: () -> Long,
) {
    private val _ui = MutableStateFlow(FiresUi())
    val ui: StateFlow<FiresUi> = _ui.asStateFlow()
    private val _tapped = MutableStateFlow<TappedFires?>(null)
    val tapped: StateFlow<TappedFires?> = _tapped.asStateFlow()

    private var server: String? = null
    private var askedMs = 0L
    private var watching: Job? = null

    fun start(server: String) {
        if (server != this.server) {
            this.server = server
            askedMs = 0
            _ui.value = FiresUi()
        }
        watching?.cancel()
        watching = scope.launch {
            while (true) {
                _ui.update { it.copy(nowMs = clock()) }
                if (clock() - askedMs >= REFRESH_MS) load()
                delay(TICK_MS)
            }
        }
    }

    fun stop() {
        watching?.cancel()
        watching = null
    }

    private suspend fun load() {
        val data = withContext(compute) { api.fires()?.let(::readFires) }
        val now = clock()
        askedMs = now
        // a refresh that fails keeps what there is, until it is too old
        _ui.update { if (data != null) FiresUi(data, nowMs = now) else it.copy(failed = true, nowMs = now) }
    }

    fun retry() {
        val server = server ?: return
        askedMs = 0
        _ui.update { it.copy(failed = false) }
        start(server)
    }

    /** A tap on an empty spot of the map; false: nothing burns or burnt there. */
    fun tap(at: LngLat, zoom: Double): Boolean {
        if (watching == null) return false
        val found = _ui.value.data?.at(at, zoom, clock()) ?: return false
        _tapped.value = TappedFires(at, found)
        return true
    }

    fun closeTap() {
        _tapped.value = null
    }
}

/** Keeps the layer up to date while it is `on`, draws it, and shows what a tap found. */
@Composable
internal fun FiresOnMap(controller: MapController?, feed: FiresFeed, on: Boolean, server: String) {
    LifecycleStartEffect(on, server) {
        if (on) feed.start(server) else feed.closeTap()
        onStopOrDispose { feed.stop() }
    }
    val ui by feed.ui.collectAsStateWithLifecycle()
    val tapped by feed.tapped.collectAsStateWithLifecycle()
    val data = ui.data.takeIf { on }
    val drawnAt = ui.nowMs / REDRAW_MS * REDRAW_MS
    LaunchedEffect(controller, data, drawnAt) {
        val c = controller ?: return@LaunchedEffect
        c.setFires(if (data == null) null else withContext(feed.compute) { FireShapes.of(data, drawnAt) })
    }
    tapped?.takeIf { on }?.let { FiresDialog(it, ui.nowMs, feed::closeTap) }
}

/** The layer's card, with its state for the view. */
internal fun firesCard(ui: FiresUi, view: BBox?, center: LngLat, dark: Boolean, onRetry: () -> Unit): LegendCard {
    val look = if (ui.data != null && view != null) ui.data.lookAt(view, center, ui.nowMs) else null
    val state = when {
        ui.data == null -> if (ui.failed) LayerState.Failed else LayerState.Loading
        look == FiresLook.NOT_HERE -> LayerState.NotHere
        look == FiresLook.OLD -> LayerState.Old(Instant.ofEpochMilli(ui.data.checked).toString())
        else -> null
    }
    val say = when (look) {
        FiresLook.NONE -> R.string.firesNone
        FiresLook.UNKNOWN -> R.string.firesUnknown
        else -> null
    }
    val key = state != LayerState.Failed && state != LayerState.NotHere
    // (the notes in every state: without a dot most of all)
    return LegendCard("fires", R.drawable.ic_fire, R.string.fires, state, onRetry, always = true, say = say, pinned = look == FiresLook.UNKNOWN || look == FiresLook.OLD) { FiresLegend(ui, key, dark) }
}

@Composable
private fun FiresLegend(ui: FiresUi, key: Boolean, dark: Boolean) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val small = MaterialTheme.typography.labelSmall
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (key) {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                KeyRow(R.string.firesNew) { spot(Color(FIRE_NEW), Color(FIRE_EDGE)) }
                KeyRow(R.string.firesOlder) { spot(Color(FIRE_OLDER), Color(FIRE_EDGE)) }
                KeyRow(R.string.firesUsual) { spot(null, muted) }
                KeyRow(R.string.firesBurnt) { hatched(Color(burntColor(dark))) }
            }
        }
        Text(stringResource(R.string.firesNote), style = small)
        Text(stringResource(R.string.firesHelp), style = small, fontWeight = FontWeight.Bold)
        val newest = ui.data?.newest?.let { formatAgo(Instant.ofEpochMilli(it).toString(), ui.nowMs) }
        val about = listOfNotNull(
            newest?.let { stringResource(R.string.firesLatest, it) },
            if (ui.data?.burntKnown(ui.nowMs) == false) stringResource(R.string.firesBurntUnknown) else null,
            FIRES_CREDIT,
        )
        Text(licensed(about.joinToString(" ")), style = small, color = muted)
    }
}

@Composable
private fun KeyRow(@StringRes label: Int, draw: DrawScope.() -> Unit) = Row(verticalAlignment = Alignment.CenterVertically) {
    Canvas(Modifier.size(14.dp), draw)
    Text(stringResource(label), Modifier.padding(start = 8.dp), style = MaterialTheme.typography.labelMedium)
}

private fun DrawScope.spot(fill: Color?, edge: Color) {
    val radius = size.minDimension / 2 - 1.dp.toPx()
    if (fill != null) drawCircle(fill, radius)
    drawCircle(edge, radius, style = Stroke(1.5.dp.toPx()))
}

private fun DrawScope.hatched(color: Color) = clipRect {
    drawRect(color, style = Stroke(3.dp.toPx()))
    val step = 4.dp.toPx()
    var x = step
    while (x < size.width + size.height) {
        drawLine(color, Offset(x, 0f), Offset(x - size.height, size.height), 1.dp.toPx())
        x += step
    }
}

/** "Aug 19": a day EFFIS names in UTC. */
private fun dayOf(context: Context, day: String): String {
    val at = runCatching { LocalDate.parse(day).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli() }.getOrNull() ?: return day
    val flags = DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_NO_YEAR or DateUtils.FORMAT_ABBREV_MONTH
    return DateUtils.formatDateRange(context, java.util.Formatter(), at, at, flags, "UTC").toString()
}

private const val SEEN_TIME = DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_ALL

@Composable
private fun FiresDialog(tapped: TappedFires, nowMs: Long, onClose: () -> Unit) {
    val context = LocalContext.current
    val zone = remember(tapped.at) { zoneAt(tapped.at) }
    val bold = MaterialTheme.typography.titleSmall
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(stringResource(R.string.fires)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()).testTag("firesAt"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                tapped.found.spot?.let { spot ->
                    Text(stringResource(R.string.firesSeen), style = bold)
                    val ago = formatAgo(Instant.ofEpochMilli(spot.at).toString(), nowMs)
                    Text(listOfNotNull(localDateTime(context, spot.at, SEEN_TIME, zone), ago, spot.satellite.ifEmpty { null }).joinToString(" · "))
                    Text(stringResource(if (spot.usual) R.string.firesUsualHere else R.string.firesSeenNote))
                }
                tapped.found.burnt?.let { burnt ->
                    val locale = LocalConfiguration.current.locales[0]
                    Text(stringResource(R.string.firesBurntArea, NumberFormat.getIntegerInstance(locale).format(burnt.hectares)), style = bold)
                    val days = listOf(burnt.from, burnt.to).distinct().joinToString(" – ") { dayOf(context, it) }
                    Text(stringResource(R.string.firesBurntDays, days, dayOf(context, burnt.mapped)))
                }
                Text(stringResource(R.string.firesHelp), fontWeight = FontWeight.Bold)
                Text(licensed(FIRES_CREDIT), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        },
        confirmButton = { TextButton(onClose) { Text(stringResource(R.string.close)) } },
    )
}
