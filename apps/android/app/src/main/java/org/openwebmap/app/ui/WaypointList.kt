package org.openwebmap.app.ui

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import kotlin.math.roundToInt
import org.openwebmap.app.R
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.place.isApproximate
import org.openwebmap.app.core.text.AppStrings
import org.openwebmap.app.core.text.formatDuration

/** A row's field and the gap under it: the step a dragged row moves by. */
private val FIELD_HEIGHT = 52.dp
private val ROW_GAP = 8.dp

/** The marker colours of the map (map/MapController.kt): start, stop, destination, my position. */
private val StartRing = Color(0xFF1E40AF)
private val StopFill = Color(0xFF1E40AF)
private val DestinationFill = Color(0xFFDC2626)
private val MeFill = Color(0xFF2563EB)

private enum class PointKind { START, STOP, DESTINATION }

private data class Point(val kind: PointKind, val place: Place?, val stopIndex: Int = -1)

internal data class LegLabel(val destination: String, val durationFrom: String?)

/** Match by position, even on a round trip or when the same place is visited twice. */
@Composable
internal fun legLabels(ui: UiState, strings: AppStrings): List<LegLabel> {
    val times = ui.route?.legTimesS ?: return emptyList()
    val to = ui.to ?: return emptyList()
    if (ui.routeLoad != RouteLoad.READY || ui.via.isEmpty() || times.size != ui.via.size + 1) return emptyList()
    val here = stringResource(R.string.myLocation)
    fun name(place: Place?) = if (place == null || place.isMyLocation) here else place.name
    return (ui.via + to).mapIndexed { i, destination ->
        val from = if (i == 0) ui.from else ui.via[i - 1]
        LegLabel(name(destination), times[i]?.let { stringResource(R.string.legDurationFrom, formatDuration(it, strings), name(from)) })
    }
}

/**
 * Start, the stops on the way and the destination, each with the dot of its marker on the map,
 * joined by a dotted line. With three points or more each has a handle: dragged, it moves the
 * point (the others make room); tapped, it offers "Move up / Move down" (also a screen
 * reader's actions). With two, a button swaps them.
 */
@Composable
internal fun WaypointList(
    vm: AppViewModel,
    start: Place?,
    via: List<Place>,
    destination: Place?,
    transit: Boolean,
    canSwap: Boolean,
    legs: List<LegLabel>,
) {
    val points = buildList {
        add(Point(PointKind.START, start))
        // a connection by train has no stops on the way: they wait for the other tabs
        if (!transit) via.forEachIndexed { i, stop -> add(Point(PointKind.STOP, stop, i)) }
        add(Point(PointKind.DESTINATION, destination))
    }
    val reorderable = points.size >= 3 && destination != null
    // "my location" stays the start (a stop has to be a place): no handle, nothing goes above it
    val first = if (start == null) 1 else 0
    val density = LocalDensity.current
    // Keep every drag slot the same height, including the start, as text scales up.
    val fieldHeight = if (reorderable) FIELD_HEIGHT * density.fontScale.coerceAtLeast(1f) else FIELD_HEIGHT
    val slotPx = with(density) { (fieldHeight + ROW_GAP).toPx() }
    val haptics = LocalHapticFeedback.current

    var dragging by remember { mutableStateOf<Int?>(null) }
    var offset by remember { mutableFloatStateOf(0f) }
    var announcement by remember { mutableStateOf("") }
    // where the dragged row would land; a slot it can't take (my location as a stop) keeps its own
    fun slot(d: Int, off: Float): Int {
        val t = (d + (off / slotPx).roundToInt()).coerceIn(first, points.lastIndex)
        return if (t == d || reorderWaypoints(start, via, destination, d, t) != null) t else d
    }
    val target = dragging?.let { slot(it, offset) }

    val names = points.map { pointName(it) }
    val resources = LocalResources.current

    fun move(from: Int, to: Int) {
        if (from == to || to !in points.indices) return
        if (!vm.reorderWaypoint(from, to)) return
        // (a zero-width space every other time: the same words twice are said again)
        val said = resources.getString(R.string.pointMoved, names[from], (to + 1).toString(), points.size.toString())
        announcement = if (announcement == said) "$said\u200B" else said
    }

    val lineColor = MaterialTheme.colorScheme.outline
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(
            Modifier.weight(1f).drawBehind {
                // the dotted line from the first dot to the last, behind the dots (they move over it):
                // through their middle, 20 dp in (the middle of each row's 40 dp dot slot)
                val x = if (rtl) size.width - 20.dp.toPx() else 20.dp.toPx()
                val top = fieldHeight.toPx() / 2
                val bottom = top + (points.size - 1) * slotPx
                drawLine(
                    lineColor, Offset(x, top), Offset(x, bottom), strokeWidth = 2.dp.toPx(), cap = StrokeCap.Round,
                    pathEffect = PathEffect.dashPathEffect(floatArrayOf(0.1f, 5.dp.toPx())),
                )
            },
        ) {
            points.forEachIndexed { i, point ->
                // the others make room for the dragged one
                val shift = when {
                    dragging == null || target == null || i == dragging -> 0f
                    dragging!! < i && i <= target -> -slotPx
                    dragging!! > i && i >= target -> slotPx
                    else -> 0f
                }
                val animatedShift by animateFloatAsState(
                    shift,
                    if (dragging == null) snap() else spring(stiffness = Spring.StiffnessMediumLow),
                    label = "rowShift",
                )
                val lifted = dragging == i
                val elevation by animateDpAsState(if (lifted) 6.dp else 0.dp, label = "rowLift")
                Box(
                    Modifier.padding(bottom = if (i < points.lastIndex) ROW_GAP else 0.dp)
                        .zIndex(if (lifted) 1f else 0f)
                        .graphicsLayer {
                            // dropped, the new order is laid out at once: the animated values
                            // (a frame late) would show the rows of the drag a frame longer
                            translationY = when {
                                dragging == null -> 0f
                                lifted -> offset
                                else -> animatedShift
                            }
                            shadowElevation = if (dragging == null) 0f else elevation.toPx()
                            shape = androidx.compose.foundation.shape.RoundedCornerShape(16.dp)
                            clip = false
                        },
                ) {
                    WaypointRow(
                        point = point,
                        name = names[i],
                        detail = when {
                            point.place != null && isApproximate(point.place) -> stringResource(R.string.importRoughAddress)
                            dragging == null -> legs.getOrNull(i - 1)?.durationFrom
                            else -> null
                        },
                        height = fieldHeight,
                        lifted = lifted,
                        reorderable = reorderable,
                        movable = i >= first,
                        // (not where "my location" would become a stop)
                        canMoveUp = i > first && reorderWaypoints(start, via, destination, i, i - 1) != null,
                        canMoveDown = i < points.lastIndex && reorderWaypoints(start, via, destination, i, i + 1) != null,
                        onPick = {
                            when (point.kind) {
                                PointKind.START -> vm.openSearch(SearchTarget.FROM)
                                PointKind.STOP -> vm.pickStop(point.stopIndex)
                                PointKind.DESTINATION -> vm.openSearch(SearchTarget.TO)
                            }
                        },
                        onRemove = { vm.removeStop(point.stopIndex) },
                        onMove = { by -> move(i, i + by) },
                        onDragStart = {
                            dragging = i
                            offset = 0f
                            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                        },
                        onDrag = { dy ->
                            val before = target
                            offset = (offset + dy).coerceIn(-(i - first) * slotPx, (points.lastIndex - i) * slotPx)
                            val after = slot(i, offset)
                            if (after != before) haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        },
                        onDragEnd = {
                            // (from the offset of now: a last move in the same frame counts)
                            val to = slot(i, offset)
                            dragging = null
                            offset = 0f
                            move(i, to)
                        },
                        onDragCancel = {
                            dragging = null
                            offset = 0f
                        },
                    )
                }
            }
        }
        if (!reorderable) {
            IconButton(onClick = vm::swap, enabled = canSwap, modifier = Modifier.testTag("swap")) {
                OwmIcon(R.drawable.ic_swap, stringResource(R.string.swap))
            }
        }
    }
    // said by a screen reader after a move
    Box(Modifier.size(1.dp).semantics { liveRegion = LiveRegionMode.Polite; contentDescription = announcement })
}

@Composable
private fun pointName(point: Point): String = when {
    point.place == null && point.kind == PointKind.START -> stringResource(R.string.myLocation)
    point.place == null -> ""
    point.place.isMyLocation -> stringResource(R.string.myLocation)
    else -> point.place.name
}

@Composable
private fun WaypointRow(
    point: Point,
    name: String,
    detail: String?,
    height: Dp,
    lifted: Boolean,
    reorderable: Boolean,
    /** Has a handle ("my location" at the start has none). */
    movable: Boolean,
    canMoveUp: Boolean,
    canMoveDown: Boolean,
    onPick: () -> Unit,
    onRemove: () -> Unit,
    onMove: (Int) -> Unit,
    onDragStart: () -> Unit,
    onDrag: (Float) -> Unit,
    onDragEnd: () -> Unit,
    onDragCancel: () -> Unit,
) {
    val label = when (point.kind) {
        PointKind.START -> stringResource(R.string.fromPoint)
        PointKind.STOP -> stringResource(R.string.stopNumber, (point.stopIndex + 1).toString())
        PointKind.DESTINATION -> stringResource(R.string.to)
    }
    val tag = when (point.kind) {
        PointKind.START -> "fromField"
        PointKind.STOP -> "stopField-${point.stopIndex}"
        PointKind.DESTINATION -> "toField"
    }
    val me = point.place == null || point.place.isMyLocation
    Row(Modifier.fillMaxWidth().height(height), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(40.dp).fillMaxHeight(), contentAlignment = Alignment.Center) { PointDot(point.kind, me) }
        Surface(
            Modifier.weight(1f).fillMaxHeight().testTag(tag)
                .semantics(mergeDescendants = true) {
                    contentDescription = listOfNotNull("$label: ${name.ifEmpty { "–" }}", detail).joinToString(", ")
                }
                .clickable(role = Role.Button, onClickLabel = label, onClick = onPick),
            shape = MaterialTheme.shapes.medium,
            color = if (lifted) MaterialTheme.colorScheme.surfaceContainerHighest else MaterialTheme.colorScheme.surfaceContainerHigh,
        ) {
            Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.Center) {
                Text(
                    name.ifEmpty { label },
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    color = if (name.isEmpty()) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                    style = MaterialTheme.typography.bodyLarge,
                )
                if (detail != null) Text(
                    detail,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    color = MaterialTheme.colorScheme.primary,
                    style = MaterialTheme.typography.labelMedium,
                )
            }
        }
        if (reorderable && movable) {
            DragHandle(name.ifEmpty { label }, canMoveUp, canMoveDown, onMove, onDragStart, onDragEnd = onDragEnd, onDrag = onDrag, onDragCancel = onDragCancel)
        } else if (reorderable) {
            Box(Modifier.width(40.dp))
        }
        if (point.kind == PointKind.STOP) {
            IconButton(onClick = onRemove, Modifier.size(40.dp, 48.dp).testTag("removeStop-${point.stopIndex}")) {
                OwmIcon(R.drawable.ic_close, stringResource(R.string.removeStop), size = 20.dp)
            }
        } else if (reorderable) {
            // the handles stay in one column with or without a remove button beside them
            Box(Modifier.width(40.dp))
        }
    }
}

@Composable
private fun DragHandle(
    name: String,
    canMoveUp: Boolean,
    canMoveDown: Boolean,
    onMove: (Int) -> Unit,
    onDragStart: () -> Unit,
    onDrag: (Float) -> Unit,
    onDragEnd: () -> Unit,
    onDragCancel: () -> Unit,
) {
    var menu by remember { mutableStateOf(false) }
    val up = stringResource(R.string.moveUp)
    val down = stringResource(R.string.moveDown)
    val label = stringResource(R.string.movePoint, name)
    // the gesture is set up once: it calls the callbacks of now (those of its first frame knew
    // no drop target, and the dragged row went back to its place)
    val start by rememberUpdatedState(onDragStart)
    val drag by rememberUpdatedState(onDrag)
    val end by rememberUpdatedState(onDragEnd)
    val cancel by rememberUpdatedState(onDragCancel)
    Box {
        Box(
            Modifier.size(40.dp, 48.dp)
                .pointerInput(Unit) {
                    detectVerticalDragGestures(
                        onDragStart = { start() },
                        onDragEnd = { end() },
                        onDragCancel = { cancel() },
                        onVerticalDrag = { change, dy ->
                            change.consume()
                            drag(dy)
                        },
                    )
                }
                .clickable(role = Role.Button, onClickLabel = label) { menu = true }
                .semantics {
                    contentDescription = label
                    customActions = buildList {
                        if (canMoveUp) add(CustomAccessibilityAction(up) { onMove(-1); true })
                        if (canMoveDown) add(CustomAccessibilityAction(down) { onMove(1); true })
                    }
                },
            contentAlignment = Alignment.Center,
        ) {
            OwmIcon(R.drawable.ic_drag_handle, null, size = 20.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            DropdownMenuItem(
                text = { Text(up) },
                onClick = { menu = false; onMove(-1) },
                enabled = canMoveUp,
                leadingIcon = { OwmIcon(R.drawable.ic_arrow_up, null, size = 18.dp) },
            )
            DropdownMenuItem(
                text = { Text(down) },
                onClick = { menu = false; onMove(1) },
                enabled = canMoveDown,
                leadingIcon = { OwmIcon(R.drawable.ic_arrow_down, null, size = 18.dp) },
            )
        }
    }
}

/** The dot of the point's marker on the map; my position as the map's blue dot. */
@Composable
private fun PointDot(kind: PointKind, me: Boolean) {
    val halo = MaterialTheme.colorScheme.surface
    Box(
        Modifier.size(16.dp).drawBehind {
            val r = size.minDimension / 2
            // a ring of the panel's colour, so the dotted line stops short of the dot
            drawCircle(halo, r + 3.dp.toPx())
            when {
                kind == PointKind.START && me -> {
                    drawCircle(Color.White, r)
                    drawCircle(MeFill, r - 3.dp.toPx())
                    drawCircle(Color(0x33000000), r, style = Stroke(1.dp.toPx()))
                }
                kind == PointKind.START -> {
                    drawCircle(Color.White, r)
                    drawCircle(StartRing, r - 1.5.dp.toPx(), style = Stroke(3.dp.toPx()))
                }
                kind == PointKind.STOP -> {
                    drawCircle(Color.White, r)
                    drawCircle(StopFill, r - 2.5.dp.toPx())
                }
                else -> {
                    drawCircle(Color.White, r)
                    drawCircle(DestinationFill, r - 2.5.dp.toPx())
                }
            }
        },
    )
}
