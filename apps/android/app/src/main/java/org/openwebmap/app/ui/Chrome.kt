package org.openwebmap.app.ui

import androidx.annotation.DrawableRes
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AssistChip
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.ui.graphics.Color
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.data.BaseLayer
import org.openwebmap.app.data.Places
import org.openwebmap.app.data.Prefs

/* What sits on the map: the phone's search bar and chips, the sheet, the map buttons. */

@Composable
fun OwmIcon(@DrawableRes id: Int, description: String?, modifier: Modifier = Modifier, size: Dp = 22.dp, tint: Color = LocalContentColor.current) {
    Icon(painterResource(id), description, modifier.size(size), tint = tint)
}

/** The phone's home screen: a search pill over the map and one row of shortcuts. */
@Composable
fun HomeTopBar(vm: AppViewModel, saved: Places, modifier: Modifier = Modifier) {
    Column(
        modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)),
    ) {
        Surface(
            Modifier.padding(start = 12.dp, end = 12.dp, top = 8.dp).fillMaxWidth().testTag("searchBar"),
            shape = RoundedCornerShape(28.dp),
            shadowElevation = 4.dp,
            color = MaterialTheme.colorScheme.surface,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Row(
                    Modifier.weight(1f).clickable(role = Role.Button, onClick = { vm.openSearch() }).heightIn(min = 52.dp)
                        .padding(start = 16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    OwmIcon(R.drawable.ic_search, null)
                    Text(
                        stringResource(R.string.searchPlaceholder),
                        Modifier.padding(start = 12.dp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                IconButton(onClick = vm::openSaved) { OwmIcon(R.drawable.ic_star, stringResource(R.string.savedPlaces)) }
                IconButton(onClick = vm::openSettings, Modifier.padding(end = 4.dp)) {
                    OwmIcon(R.drawable.ic_settings, stringResource(R.string.settings))
                }
            }
        }
        ShortcutChips(vm, saved, Modifier.padding(top = 8.dp))
    }
}

/** Home, work and the nearby categories, in one row that scrolls sideways. */
@Composable
fun ShortcutChips(vm: AppViewModel, saved: Places, modifier: Modifier = Modifier, scroll: Boolean = true) {
    val content: @Composable () -> Unit = {
        for (label in PlaceLabel.entries) {
            val place = saved.saved.firstOrNull { it.label == label }?.place ?: continue
            MapChip(
                if (label == PlaceLabel.HOME) R.drawable.ic_home else R.drawable.ic_work,
                stringResource(if (label == PlaceLabel.HOME) R.string.home else R.string.work),
            ) { vm.directionsTo(place) }
        }
        for (category in Category.entries) {
            MapChip(category.icon, stringResource(category.label)) { vm.openCategory(category) }
        }
    }
    if (scroll) {
        Row(
            modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) { content() }
    } else {
        @OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
        androidx.compose.foundation.layout.FlowRow(
            modifier.padding(horizontal = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) { content() }
    }
}

@Composable
private fun MapChip(@DrawableRes icon: Int, label: String, onClick: () -> Unit) {
    AssistChip(
        onClick = onClick,
        label = { Text(label) },
        leadingIcon = { OwmIcon(icon, null, size = 18.dp) },
        colors = androidx.compose.material3.AssistChipDefaults.assistChipColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = androidx.compose.material3.AssistChipDefaults.assistChipElevation(elevation = 2.dp),
        border = null,
    )
}

/**
 * The phone's panel: a sheet at the bottom as high as its content (up to `maxHeight`, then it
 * scrolls). Dragging or tapping the handle folds it down to its first rows, to see more map.
 */
@Composable
fun BottomSheet(
    collapsed: Boolean,
    onCollapsed: (Boolean) -> Unit,
    maxHeight: Dp,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    var dragged by remember { mutableFloatStateOf(0f) }
    val handleLabel = stringResource(if (collapsed) R.string.expandPanel else R.string.collapsePanel)
    Surface(
        modifier.fillMaxWidth().testTag("panel"),
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
        shadowElevation = 12.dp,
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))) {
            Box(
                Modifier.fillMaxWidth()
                    .draggable(
                        orientation = Orientation.Vertical,
                        state = rememberDraggableState { dragged += it },
                        onDragStarted = { dragged = 0f },
                        onDragStopped = {
                            if (dragged > 40f) onCollapsed(true) else if (dragged < -40f) onCollapsed(false)
                        },
                    )
                    .clickable(role = Role.Button, onClickLabel = handleLabel) { onCollapsed(!collapsed) }
                    .semantics { contentDescription = handleLabel }
                    .heightIn(min = 28.dp),
                contentAlignment = Alignment.Center,
            ) {
                Box(
                    Modifier.width(36.dp).height(4.dp).padding(0.dp),
                ) {
                    Surface(Modifier.matchParentSize(), shape = CircleShape, color = MaterialTheme.colorScheme.outline) {}
                }
            }
            Box(Modifier.heightIn(max = if (collapsed) 92.dp else maxHeight)) { content() }
        }
    }
}

@Composable
fun MapButtons(
    modifier: Modifier,
    prefs: Prefs,
    bearing: Double,
    following: Boolean,
    showZoom: Boolean,
    onLocate: () -> Unit,
    onNorth: () -> Unit,
    onZoom: (Double) -> Unit,
    onTraffic: (Boolean) -> Unit,
    onBaseLayer: (BaseLayer) -> Unit,
    /** Said on the map while it is drawn from the phone (or can't be: no region here). */
    offlineNote: String? = null,
) {
    var layersOpen by remember { mutableStateOf(false) }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp), horizontalAlignment = Alignment.End) {
        offlineNote?.let { note ->
            Surface(
                Modifier.widthIn(max = 220.dp).testTag("offlineBadge"),
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.inverseSurface,
                contentColor = MaterialTheme.colorScheme.inverseOnSurface,
                shadowElevation = 2.dp,
            ) { Text(note, Modifier.padding(horizontal = 10.dp, vertical = 6.dp), style = MaterialTheme.typography.labelMedium) }
        }
        MapCreditsButton(satellite = prefs.baseLayer == BaseLayer.SATELLITE)
        if (kotlin.math.abs(bearing) > 1 && kotlin.math.abs(bearing - 360) > 1) {
            MapButton(R.drawable.ic_north, stringResource(R.string.resetNorth), onNorth, rotation = -bearing.toFloat())
        }
        if (showZoom) {
            MapButton(R.drawable.ic_plus, stringResource(R.string.zoomIn), { onZoom(1.0) })
            MapButton(R.drawable.ic_minus, stringResource(R.string.zoomOut), { onZoom(-1.0) })
        }
        Box {
            MapButton(R.drawable.ic_layers, stringResource(R.string.layers), { layersOpen = true })
            DropdownMenu(expanded = layersOpen, onDismissRequest = { layersOpen = false }) {
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.layerTraffic)) },
                    onClick = { onTraffic(!prefs.showTraffic) },
                    leadingIcon = { OwmIcon(R.drawable.ic_traffic, null) },
                    trailingIcon = { Switch(checked = prefs.showTraffic, onCheckedChange = null) },
                )
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.layerSatellite)) },
                    onClick = { onBaseLayer(if (prefs.baseLayer == BaseLayer.SATELLITE) BaseLayer.MAP else BaseLayer.SATELLITE) },
                    leadingIcon = { OwmIcon(R.drawable.ic_satellite, null) },
                    trailingIcon = { Switch(checked = prefs.baseLayer == BaseLayer.SATELLITE, onCheckedChange = null) },
                )
            }
        }
        val locateLabel = stringResource(R.string.locate)
        val followingLabel = stringResource(R.string.followingLocation)
        SmallFloatingActionButton(
            onClick = onLocate,
            modifier = Modifier.size(48.dp).testTag("locate").semantics { if (following) stateDescription = followingLabel },
            containerColor = MaterialTheme.colorScheme.surface,
            contentColor = if (following) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
        ) { OwmIcon(R.drawable.ic_locate, locateLabel) }
    }
}

/**
 * Who made what the map shows (MapLibre's own credits button is off: it knows nothing of the
 * imagery and can't be placed clear of the panels). Small to look at, 48 dp to touch.
 */
@Composable
fun MapCreditsButton(satellite: Boolean, modifier: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    if (open) MapCreditsDialog(satellite) { open = false }
    val label = stringResource(R.string.mapCredits)
    Box(
        modifier.size(48.dp).testTag("mapCredits").clickable(role = Role.Button, onClickLabel = label) { open = true },
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            Modifier.size(30.dp),
            shape = CircleShape,
            color = MaterialTheme.colorScheme.surface.copy(alpha = 0.85f),
            contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
        ) {
            Box(contentAlignment = Alignment.Center) { OwmIcon(R.drawable.ic_info, label, size = 18.dp) }
        }
    }
}

/** The sources of what the map shows now; with aerial photos, their publishers too. */
@Composable
private fun MapCreditsDialog(satellite: Boolean, onClose: () -> Unit) {
    androidx.compose.material3.AlertDialog(
        onDismissRequest = onClose,
        confirmButton = { androidx.compose.material3.TextButton(onClick = onClose) { Text(stringResource(R.string.close)) } },
        title = { Text(stringResource(R.string.mapCredits)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.aboutData))
                if (satellite) {
                    Text(stringResource(R.string.attrImagery))
                    Text(stringResource(R.string.attrImagerySources))
                }
                Text(stringResource(R.string.aboutTraffic))
            }
        },
    )
}

@Composable
private fun MapButton(@DrawableRes icon: Int, label: String, onClick: () -> Unit, rotation: Float = 0f) {
    SmallFloatingActionButton(
        onClick = onClick,
        modifier = Modifier.size(48.dp),
        containerColor = MaterialTheme.colorScheme.surface,
        contentColor = MaterialTheme.colorScheme.onSurface,
    ) { OwmIcon(icon, label, Modifier.rotate(rotation)) }
}

@Composable
fun Gap(height: Dp) = Spacer(Modifier.height(height))
