package org.openwebmap.app.ui

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.requireLayoutCoordinates
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.relocation.BringIntoViewModifierNode
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.toSize
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.openwebmap.app.R
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

/** Where the phone's sheet rests: its first rows, part of the screen, or all of its content. */
internal enum class SheetStop { PEEK, MID, FULL }

/**
 * Raises the phone's sheet to all of its content: for what the content just opened further down
 * (a card of the directions panel), which would otherwise appear below the sheet's edge. Does
 * nothing outside the sheet (the side panel shows its whole height).
 */
internal val LocalRaiseSheet = staticCompositionLocalOf<() -> Unit> { {} }

/**
 * Tells the phone's sheet how much of its content (px from the content's top) should show at its
 * middle stop: directions with stops reach further down than half the screen before their mode
 * tabs, options and first route. 0: half the screen, as any other panel.
 */
internal val LocalSheetEssential = staticCompositionLocalOf<(Int) -> Unit> { {} }

/** The middle stop grows for the essentials up to this part of the sheet's greatest height. */
private const val MID_GROWS_TO = 0.78f

/** The content shown of a folded sheet: its title and first row. */
private val PEEK_HEIGHT = 92.dp

/** With a footer, keep the title row (its back button) too when there is room. */
private val TITLE_HEIGHT = 48.dp

/** The grip at its top. */
private val HANDLE_HEIGHT = 28.dp

/** A flick faster than this (px/s) goes on to the next stop, whatever is nearest. */
private const val FLING_PX_S = 1200f

/**
 * The phone's panel: a sheet at the bottom that follows the finger. It is dragged anywhere on
 * it (also on its list: drawn up, the sheet grows before the list scrolls; drawn down at the
 * top of the list, it shrinks) and rests at its first rows, at half height or at all of its
 * content (up to 88% of the window, then the content scrolls). A flick goes on to the next stop;
 * tapping the grip unfolds it, opens it all the way when content is cut off at the middle stop,
 * and folds it otherwise. What asks to be seen below its edge (keyboard focus, a card opened)
 * raises it. Changes of its content's height are animated.
 *
 * A `footer` stays at the bottom edge of the sheet at every height, the content scrolling
 * above it: what the panel is for (directions: the chosen route and "Start") is always at hand,
 * so that panel can rest at half the screen with its route on the map above.
 */
@Composable
fun BottomSheet(
    collapsed: Boolean,
    onCollapsed: (Boolean) -> Unit,
    windowHeight: Dp,
    topInset: Dp,
    modifier: Modifier = Modifier,
    /** Which panel it shows: another one opens it anew, at `opensFull` or at `midHeight`. */
    panelKey: Any? = null,
    /** This panel opens with all of its content (public transport: the connections are it). */
    opensFull: Boolean = false,
    /** The height it rests at (not each frame while it moves): the room the map keeps clear. */
    onRestingHeight: (Int) -> Unit = {},
    /** Pinned below the content, at every stop (directions: the route summary and Start). */
    footer: (@Composable () -> Unit)? = null,
    content: @Composable () -> Unit,
) {
    // OwmScreen measures the sheet before the map buttons. It already knows the
    // space below the status bar, so we can compose the panel before measurement.
    val highest = windowHeight * 0.88f
    val half = windowHeight * 0.5f
    var footerPx by remember { mutableIntStateOf(0) }
    var essentialPx by remember { mutableIntStateOf(0) }
    val setEssential: (Int) -> Unit = remember { { essentialPx = it } }
    Box(modifier.fillMaxWidth()) {
        val density = LocalDensity.current
        val inset = with(density) { WindowInsets.safeDrawing.getBottom(this).toDp() }
        // (no footer: none of its last height kept, as when directions switch to public transport)
        val footerDp = if (footer != null) with(density) { footerPx.toDp() } else 0.dp
        // Leave at least a third for the map when folded, for the directions list when open.
        // On a short phone fold the title away too. The footer scrolls its details above Start.
        val available = (windowHeight - topInset - HANDLE_HEIGHT - inset).coerceAtLeast(0.dp)
        val reserve = available / 3
        val room = (available - footerDp).coerceAtLeast(0.dp)
        val firstRow = if (footer != null) TITLE_HEIGHT else PEEK_HEIGHT
        val peek = if (footer != null && room < reserve + firstRow) 0.dp else firstRow
        // the footer counts towards the sheet's heights: at "half" the whole sheet is half the screen,
        // or more for what the panel says must show (never more than 3/4 of its greatest height)
        val essential = minOf(with(density) { essentialPx.toDp() }, highest * MID_GROWS_TO - footerDp)
        val middle = maxOf(half - footerDp, essential, firstRow)
        // The keyboard can leave less than a row. Keep the drag stops ordered even
        // when the measured content rounds up to the next pixel.
        val full = minOf(highest - footerDp, room).coerceAtLeast(0.dp)
        SheetBody(
            collapsed, onCollapsed, full, minOf(middle, full), minOf(peek, full),
            panelKey, opensFull, onRestingHeight,
            footer = footer?.let { f ->
                { Box(Modifier.heightIn(max = available - reserve).onSizeChanged { footerPx = it.height }) { f() } }
            },
            footerPx = if (footer != null) footerPx else 0,
            content = { CompositionLocalProvider(LocalSheetEssential provides setEssential) { content() } },
        )
    }
}

@Composable
private fun SheetBody(
    collapsed: Boolean,
    onCollapsed: (Boolean) -> Unit,
    maxHeight: Dp,
    midHeight: Dp,
    peekHeight: Dp,
    panelKey: Any?,
    opensFull: Boolean,
    onRestingHeight: (Int) -> Unit,
    footer: (@Composable () -> Unit)?,
    footerPx: Int,
    content: @Composable () -> Unit,
) {
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()
    // read through states: the drag handling below is made once and must see the room of now
    // (with values of its first frame it held the sheet to an old, smaller height)
    val peekPx by rememberUpdatedState(with(density) { peekHeight.toPx() })
    val midPx by rememberUpdatedState(with(density) { midHeight.toPx() })
    val fullPx by rememberUpdatedState(with(density) { maxHeight.toPx() })
    val chromePx by rememberUpdatedState(with(density) { HANDLE_HEIGHT.toPx() } + WindowInsets.safeDrawing.getBottom(density) + footerPx)
    val resting by rememberUpdatedState(onRestingHeight)
    val folded by rememberUpdatedState(onCollapsed)

    /** The content's own height (up to `maxHeight`). */
    var contentPx by remember { mutableFloatStateOf(0f) }

    /** How much of the content shows now. */
    var heightPx by remember { mutableFloatStateOf(0f) }
    var stop by remember { mutableStateOf(if (collapsed) SheetStop.PEEK else if (opensFull) SheetStop.FULL else SheetStop.MID) }
    var dragging by remember { mutableStateOf(false) }
    var moving by remember { mutableStateOf<Job?>(null) }

    fun anchor(s: SheetStop): Float = when (s) {
        SheetStop.PEEK -> min(contentPx, peekPx)
        SheetStop.MID -> min(contentPx, midPx)
        SheetStop.FULL -> min(contentPx, fullPx)
    }

    fun moveTo(target: Float, velocity: Float = 0f) {
        // Choosing a stop (including with the grip) ends any unfinished scroll of the sheet.
        dragging = false
        moving?.cancel()
        moving = scope.launch {
            animate(heightPx, target, velocity, spring(dampingRatio = 0.86f, stiffness = Spring.StiffnessMediumLow)) { v, _ ->
                heightPx = v
            }
            resting((target + chromePx).roundToInt())
        }
    }

    /** Lets go: to the nearest stop, or after a flick to the next one in its direction. */
    fun settle(heightVelocity: Float) {
        val stops = SheetStop.entries.map { it to anchor(it) }
        val h = heightPx
        val (_, value) = when {
            heightVelocity > FLING_PX_S -> stops.filter { it.second > h + 1 }.minByOrNull { it.second } ?: stops.maxBy { it.second }
            heightVelocity < -FLING_PX_S -> stops.filter { it.second < h - 1 }.maxByOrNull { it.second } ?: stops.minBy { it.second }
            else -> stops.minBy { abs(it.second - h) }
        }
        // stops of one height (short content): the middle one, the sheet is open
        val same = stops.filter { abs(it.second - value) < 1 }.map { it.first }
        stop = if (SheetStop.MID in same) SheetStop.MID else same.first()
        moveTo(anchor(stop), heightVelocity)
        folded(stop == SheetStop.PEEK)
    }

    fun dragBy(heightDelta: Float): Float {
        if (!dragging) {
            dragging = true
            moving?.cancel()
        }
        val next = (heightPx + heightDelta).coerceIn(anchor(SheetStop.PEEK), anchor(SheetStop.FULL))
        val used = next - heightPx
        heightPx = next
        return used
    }

    // another panel: opened anew (all of a transit panel, half of the others)
    LaunchedEffect(panelKey) {
        if (!collapsed) {
            val want = if (opensFull) SheetStop.FULL else SheetStop.MID
            if (want != stop) {
                stop = want
                moveTo(anchor(stop))
            }
        }
    }
    // folded or opened from outside (a new panel opens it, the grip, the map)
    LaunchedEffect(collapsed) {
        val want = if (collapsed) SheetStop.PEEK else if (stop == SheetStop.PEEK) (if (opensFull) SheetStop.FULL else SheetStop.MID) else stop
        if (want != stop) {
            stop = want
            moveTo(anchor(stop))
        }
    }
    // the content grew or shrank (results arrived, another panel), or the footer: to the same stop of it
    LaunchedEffect(contentPx, peekPx, midPx, fullPx, chromePx) {
        if (!dragging) moveTo(anchor(stop))
    }

    // (one lambda for the sheet's life: a new one each time would recompose all of the content)
    val raise: () -> Unit = remember {
        {
            if (stop != SheetStop.FULL) {
                if (stop == SheetStop.PEEK) folded(false)
                stop = SheetStop.FULL
                moveTo(anchor(stop))
            }
        }
    }

    // the list inside moves the sheet first when drawn up, and when drawn down at its top
    val nested = remember {
        object : NestedScrollConnection {
            var pointerDown = false

            // The list can dispatch its last drag delta after pointer up, before onPreFling.
            private val fingerDrag get() = pointerDown || dragging

            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (source != NestedScrollSource.UserInput || available.y >= 0) return Offset.Zero
                // Accessibility scrolls also arrive as UserInput, but have no fling to settle
                // a drag. Open the sheet and let the list handle the scroll itself.
                if (!fingerDrag) {
                    raise()
                    return Offset.Zero
                }
                if (!dragging && stop == SheetStop.FULL) return Offset.Zero
                return Offset(0f, -dragBy(-available.y))
            }

            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                if (!fingerDrag || source != NestedScrollSource.UserInput || available.y <= 0) return Offset.Zero
                return Offset(0f, -dragBy(-available.y))
            }

            override suspend fun onPreFling(available: Velocity): Velocity {
                if (!dragging) return Velocity.Zero
                settle(-available.y)
                return available
            }
        }
    }

    val shownPx: () -> Float = remember { { heightPx } }
    // at the middle stop with more below its edge, the grip opens all of it (as Material's drag
    // handle goes through the stops): a visible way to the rest, not only the drag
    val cutOff = !collapsed && stop == SheetStop.MID && contentPx > midPx + 1
    val handleLabel = stringResource(if (collapsed || cutOff) R.string.expandPanel else R.string.collapsePanel)
    val collapseLabel = stringResource(R.string.collapsePanel)
    Surface(
        Modifier.fillMaxWidth().testTag("panel")
            .pointerInput(Unit) {
                awaitPointerEventScope {
                    while (true) {
                        nested.pointerDown = awaitPointerEvent(PointerEventPass.Initial).changes.any { it.pressed }
                    }
                }
            }
            .draggable(
                orientation = Orientation.Vertical,
                state = rememberDraggableState { delta -> dragBy(-delta) },
                onDragStopped = { velocity -> settle(-velocity) },
            ),
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
        shadowElevation = 12.dp,
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))) {
            Box(
                Modifier.fillMaxWidth()
                    .clickable(role = Role.Button, onClickLabel = handleLabel) {
                        when {
                            collapsed -> folded(false)
                            cutOff -> raise()
                            else -> folded(true)
                        }
                    }
                    .semantics {
                        contentDescription = handleLabel
                        // the tap opens all of it there: folding is one action away
                        if (cutOff) customActions = listOf(CustomAccessibilityAction(collapseLabel) { folded(true); true })
                    }
                    .height(HANDLE_HEIGHT),
                contentAlignment = Alignment.Center,
            ) {
                Surface(Modifier.width(36.dp).height(4.dp), shape = CircleShape, color = MaterialTheme.colorScheme.outline) {}
            }
            // Only the visible height changes while dragging or settling. Keep the
            // content's constraints stable so a frame can reuse its last measurement.
            Box(
                // Measure the pinned footer first, even as it grows or the window shrinks.
                Modifier.fillMaxWidth().weight(1f, fill = false)
                    // Scrolling a warning in the footer should leave the map in view.
                    .nestedScroll(nested)
                    .clipToBounds()
                    .layout { measurable, constraints ->
                        val h = heightPx.roundToInt().coerceIn(0, constraints.maxHeight)
                        val limit = maxHeight.roundToPx().coerceAtLeast(0)
                        val placeable = measurable.measure(constraints.copy(minHeight = 0, maxHeight = limit))
                        layout(placeable.width, h) { placeable.place(0, 0) }
                    }
                    .onSizeChanged { contentPx = it.height.toFloat() }
                    .then(RaiseToShowElement(shownPx, raise)),
            ) {
                CompositionLocalProvider(LocalRaiseSheet provides raise) { content() }
            }
            footer?.invoke()
        }
    }
}

/**
 * Raises the sheet when something in its content asks to be seen (keyboard focus moved to it,
 * a `BringIntoViewRequester`) but lies below the sheet's visible edge: the content is laid out
 * at its own height and cut off, so a scrolling list inside sees it as already on screen.
 */
private class RaiseToShowElement(val shown: () -> Float, val raise: () -> Unit) : ModifierNodeElement<RaiseToShowNode>() {
    override fun create() = RaiseToShowNode(shown, raise)

    override fun update(node: RaiseToShowNode) {
        node.shown = shown
        node.raise = raise
    }

    override fun equals(other: Any?) = other is RaiseToShowElement && other.shown === shown && other.raise === raise

    override fun hashCode() = 31 * shown.hashCode() + raise.hashCode()
}

private class RaiseToShowNode(var shown: () -> Float, var raise: () -> Unit) : Modifier.Node(), BringIntoViewModifierNode {
    override suspend fun bringIntoView(childCoordinates: LayoutCoordinates, boundsProvider: () -> Rect?) {
        val rect = boundsProvider() ?: Rect(Offset.Zero, childCoordinates.size.toSize())
        val bottom = requireLayoutCoordinates().localPositionOf(childCoordinates, rect.bottomLeft).y
        if (bottom > shown() + 1) raise()
    }
}
