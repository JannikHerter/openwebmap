package org.openwebmap.app.ui

import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.openwebmap.app.R
import org.openwebmap.app.core.model.KeyItem
import org.openwebmap.app.core.model.LayerState
import org.openwebmap.app.core.model.Swatch
import org.openwebmap.app.core.model.keyAt

/*
 * The parts every map layer explains itself with: what its colours mean, and why the map shows
 * nothing of it (web: ui/LayerLegend.tsx, docs/data-sources/map-layers.md#legends-and-states).
 * A layer adds one [LegendCard] to the list in MapLegends.kt.
 */

/** One wording for every layer: it follows the layer's name. */
@Composable
internal fun stateText(state: LayerState, nowMs: Long = System.currentTimeMillis()): String = when (state) {
    LayerState.Loading -> stringResource(R.string.stateLoading)
    LayerState.Failed -> stringResource(R.string.stateFailed)
    LayerState.Zoom -> stringResource(R.string.stateZoom)
    LayerState.Empty -> stringResource(R.string.stateEmpty)
    LayerState.NotHere -> stringResource(R.string.stateNotHere)
    is LayerState.Old -> stringResource(R.string.stateOld, formatAgo(state.iso, nowMs).orEmpty())
}

/** A layer's name, its state (null: all is well) and its legend, shown while there is something to explain. */
internal class LegendCard(
    /** Remembered under this name when it is folded. */
    val id: String,
    @param:DrawableRes val icon: Int,
    @param:StringRes val title: Int,
    val state: LayerState?,
    /** "Try again", offered when the layer failed. */
    val onRetry: (() -> Unit)? = null,
    val tag: String = "legend-$id",
    /** The legend stays in every state: it has controls, like the time to look at. */
    val always: Boolean = false,
    val body: (@Composable () -> Unit)? = null,
)

/** The cards above each other, the folded ones as buttons in a row on top. */
@Composable
internal fun LayerLegends(cards: List<LegendCard>, folded: Set<String>, onFold: (id: String, folded: Boolean) -> Unit) {
    val (buttons, open) = cards.partition { it.id in folded }
    if (cards.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(8.dp), horizontalAlignment = Alignment.End) {
        if (buttons.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                for (card in buttons) {
                    val state = card.state?.let { stateText(it) }
                    MapButton(
                        card.icon,
                        stringResource(R.string.legendShow, stringResource(card.title)),
                        { onFold(card.id, false) },
                        Modifier.testTag(card.tag).semantics { if (state != null) stateDescription = state },
                        tint = if (card.state == LayerState.Failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                    )
                }
            }
        }
        for (card in open) LegendSurface(Modifier.testTag(card.tag)) { LegendContent(card) { onFold(card.id, true) } }
    }
}

@Composable
internal fun LegendSurface(modifier: Modifier = Modifier, content: @Composable () -> Unit) = Surface(
    modifier.widthIn(max = 340.dp),
    shape = MaterialTheme.shapes.medium,
    color = MaterialTheme.colorScheme.surface,
    contentColor = MaterialTheme.colorScheme.onSurface,
    shadowElevation = 2.dp,
    content = content,
)

@Composable
internal fun LegendContent(card: LegendCard, onFold: (() -> Unit)?) {
    val title = stringResource(card.title)
    val state = card.state?.let { stateText(it) }
    Column(Modifier.padding(start = 12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OwmIcon(card.icon, null, size = 18.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(
                buildAnnotatedString {
                    withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(title) }
                    if (state != null) append(" $state")
                },
                Modifier.weight(1f).padding(start = 8.dp, top = 10.dp, bottom = 10.dp, end = 12.dp).semantics { liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.bodySmall,
            )
            if (onFold != null) IconButton(onFold, Modifier.testTag("fold-${card.id}")) {
                OwmIcon(R.drawable.ic_close, stringResource(R.string.legendHide, title), size = 18.dp)
            }
        }
        // (below: beside it, large text would get a word per line)
        if (card.state == LayerState.Failed && card.onRetry != null) {
            TextButton(card.onRetry, Modifier.padding(start = 14.dp)) { Text(stringResource(R.string.tryAgain)) }
        }
        val explains = card.always || card.state == null || card.state == LayerState.Loading || card.state is LayerState.Old
        if (explains && card.body != null) Box(Modifier.padding(end = 12.dp, bottom = 10.dp)) { card.body.invoke() }
    }
}

/** The strings of the exported keys (web: the text of the same name). */
@StringRes
internal fun legendLabel(name: String): Int? = when (name) {
    "legendLongRoute" -> R.string.legendLongRoute
    "networkRegional" -> R.string.networkRegional
    "networkLocal" -> R.string.networkLocal
    "legendJunction" -> R.string.legendJunction
    "legendLongDistance" -> R.string.legendLongDistance
    "legendRegionalTrain" -> R.string.legendRegionalTrain
    "legendUrban" -> R.string.legendUrban
    "ptFerry" -> R.string.ptFerry
    "legendStop" -> R.string.legendStop
    "ptBus" -> R.string.ptBus
    "legendEvery" -> R.string.legendEvery
    "legendPhotoStreet" -> R.string.legendPhotoStreet
    "legendPhoto" -> R.string.legendPhoto
    "legendPanorama" -> R.string.legendPanorama
    "pisteNovice" -> R.string.pisteNovice
    "pisteEasy" -> R.string.pisteEasy
    "pisteIntermediate" -> R.string.pisteIntermediate
    "pisteAdvanced" -> R.string.pisteAdvanced
    "pisteUnknown" -> R.string.pisteUnknown
    "pisteNordic" -> R.string.pisteNordic
    "pisteSled" -> R.string.pisteSled
    "pisteHike" -> R.string.pisteHike
    "legendTour" -> R.string.legendTour
    "legendLift" -> R.string.legendLift
    "legendDragLift" -> R.string.legendDragLift
    "sacPartT1" -> R.string.sacPartT1
    "trailMountain" -> R.string.trailMountain
    "trailAlpine" -> R.string.trailAlpine
    "trailFerrata" -> R.string.trailFerrata
    "cycleTrack" -> R.string.cycleTrack
    "cycleLane" -> R.string.cycleLane
    "cycleShared" -> R.string.cycleShared
    "cycleStreet" -> R.string.cycleStreet
    "cycleNone" -> R.string.cycleNone
    else -> null
}

/**
 * What each line, dot or box on the map stands for: those drawn at the map's `zoom`.
 * `onPhotos`: light lines for aerial photos, which need a dark ground on a light card.
 */
@Composable
internal fun LegendKey(items: List<KeyItem>, zoom: Double, onPhotos: Boolean = false) {
    val (shown, more) = keyAt(items, zoom)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        for (item in shown) {
            val label = legendLabel(item.label) ?: continue
            Row(verticalAlignment = Alignment.CenterVertically) {
                KeySwatch(item.swatch, onPhotos)
                Text(
                    if (item.n == null) stringResource(label) else stringResource(label, item.n.toString()),
                    Modifier.padding(start = 6.dp),
                    style = MaterialTheme.typography.labelMedium,
                )
            }
        }
        if (more) Text(stringResource(R.string.legendMore), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** "#rrggbb" or "rgba(r,g,b,a)", as the styles write them. */
internal fun cssColor(css: String): Color =
    if (css.startsWith("#")) Color(("FF" + css.removePrefix("#")).toLong(16))
    else css.substringAfter('(').substringBefore(')').split(',').map { it.trim().toFloat() }.let { (r, g, b, a) -> Color(r / 255, g / 255, b / 255, a) }

@Composable
private fun KeySwatch(swatch: Swatch, onPhotos: Boolean) {
    val ground = if (onPhotos) Color(0xFF4B5563) else Color.Transparent
    val box = swatch.box
    if (box != null) {
        Box(Modifier.size(24.dp, 16.dp).background(cssColor(box), RoundedCornerShape(4.dp)), contentAlignment = Alignment.Center) {
            Text("12", Modifier.clearAndSetSemantics {}, color = Color.White, fontSize = 10.sp, lineHeight = 12.sp, fontWeight = FontWeight.SemiBold)
        }
        return
    }
    val mark = swatch.mark
    if (mark != null) {
        Box(Modifier.size(26.dp, 16.dp).background(ground, RoundedCornerShape(4.dp)), contentAlignment = Alignment.Center) {
            Text(mark, Modifier.clearAndSetSemantics {}, color = swatch.color?.let(::cssColor) ?: Color.Unspecified, fontSize = 15.sp, lineHeight = 16.sp)
        }
        return
    }
    val dotColor = if (onPhotos) Color.White else MaterialTheme.colorScheme.onSurface
    Canvas(Modifier.size(26.dp, 16.dp).background(ground, RoundedCornerShape(4.dp))) {
        val dot = swatch.dot
        if (dot != null) {
            drawCircle(cssColor(swatch.ring ?: dot), 5.5.dp.toPx())
            drawCircle(cssColor(dot), 3.5.dp.toPx())
            return@Canvas
        }
        val width = swatch.width.dp.toPx()
        // (dots under it lift the line)
        val middle = if (swatch.dots > 0) 4.5.dp.toPx() else size.height / 2
        val all = width * swatch.line.size * if (swatch.double) 3 else 1
        fun line(y: Float, color: Color, thick: Float, dash: PathEffect? = null, round: Boolean = false) =
            drawLine(color, Offset(1.dp.toPx(), y), Offset(size.width - 1.dp.toPx(), y), thick, if (round) StrokeCap.Round else StrokeCap.Butt, dash)
        swatch.casing?.let { line(middle, cssColor(it), all + 2.dp.toPx()) }
        // (the dots of a dotted line are round)
        val round = swatch.dash.firstOrNull()?.let { it < 0.25 } == true
        val dash = swatch.dash.takeIf { it.isNotEmpty() }?.let { d -> PathEffect.dashPathEffect(FloatArray(d.size) { d[it] * width }) }
        val lines = if (swatch.double) listOf(swatch.line[0], null, swatch.line[0]) else swatch.line
        lines.forEachIndexed { i, color -> if (color != null) line(middle - all / 2 + (i + 0.5f) * width, cssColor(color).copy(alpha = swatch.opacity), width, dash, round) }
        if (swatch.ticks) for (x in listOf(7.dp, 19.dp)) {
            drawLine(cssColor(swatch.line[0]), Offset(x.toPx(), 4.dp.toPx()), Offset(x.toPx(), 12.dp.toPx()), 1.5.dp.toPx())
        }
        for (i in 0 until swatch.dots) {
            drawCircle(dotColor, 1.6.dp.toPx(), Offset(size.width / 2 + (i - (swatch.dots - 1) / 2f) * 5.dp.toPx(), 12.5.dp.toPx()))
        }
    }
}

/** An ordered scale with a name per colour (one more: hatched). `label`: what it measures, for screen readers. */
@Composable
internal fun LegendSteps(label: String, colors: List<Color>, steps: List<String>) {
    Row(Modifier.semantics { contentDescription = label }, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        steps.forEachIndexed { i, step ->
            Column(Modifier.weight(1f)) {
                val size = Modifier.fillMaxWidth().height(8.dp)
                colors.getOrNull(i)?.let { ScaleSwatch(it, size) } ?: HatchSwatch(size)
                Text(step, Modifier.padding(top = 3.dp), style = MaterialTheme.typography.labelSmall)
            }
        }
    }
}

/** A step's colour: light ones need an edge on a light surface, dark ones on a dark. */
@Composable
internal fun ScaleSwatch(color: Color, modifier: Modifier) {
    val shape = RoundedCornerShape(4.dp)
    Box(modifier.background(color, shape).border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.25f), shape))
}

/** The grey diagonals of an area without data, as the map hatches it. */
@Composable
private fun HatchSwatch(modifier: Modifier) {
    val grey = Color(0xFF6B7280)
    Canvas(modifier.clip(RoundedCornerShape(4.dp)).border(1.dp, grey, RoundedCornerShape(4.dp))) {
        val step = 6.dp.toPx()
        var x = 0f
        while (x < size.width + size.height) {
            drawLine(grey, Offset(x, 0f), Offset(x - size.height, size.height), 1.5.dp.toPx())
            x += step
        }
    }
}

/** An ordered scale without names: one band of colours between the names of its two ends. */
@Composable
internal fun LegendBand(label: String, colors: List<Color>, ends: Pair<String, String>) {
    Row(Modifier.clearAndSetSemantics { contentDescription = label }, verticalAlignment = Alignment.CenterVertically) {
        Text(ends.first, style = MaterialTheme.typography.labelSmall)
        Box(
            Modifier.padding(horizontal = 6.dp).weight(1f).height(6.dp)
                .background(Brush.horizontalGradient(colors), RoundedCornerShape(3.dp)),
        )
        Text(ends.second, style = MaterialTheme.typography.labelSmall)
    }
}
