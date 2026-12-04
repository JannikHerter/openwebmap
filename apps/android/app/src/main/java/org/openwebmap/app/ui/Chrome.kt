package org.openwebmap.app.ui

import org.openwebmap.app.core.offline.OfflineRegion
import androidx.compose.ui.platform.LocalContext
import androidx.compose.material3.TextButton
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.fadeOut
import androidx.compose.animation.fadeIn
import androidx.compose.animation.expandVertically
import androidx.compose.animation.AnimatedVisibility
import android.text.format.Formatter
import androidx.annotation.DrawableRes
import androidx.compose.foundation.clickable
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.data.BaseLayer
import org.openwebmap.app.data.Places
import org.openwebmap.app.data.Prefs

/* What sits on the map: the phone's search bar and chips, the sheet, the map buttons. */

@Composable
fun OwmIcon(@DrawableRes id: Int, description: String?, modifier: Modifier = Modifier, size: Dp = 22.dp, tint: Color = LocalContentColor.current) {
    Icon(painterResource(id), description, modifier.size(size), tint = tint)
}

/**
 * The phone's home screen: a search pill over the map and one row of shortcuts. With a place
 * card open (`near`), both look around that place: "search near Nordsee", supermarkets there.
 */
@Composable
fun HomeTopBar(vm: AppViewModel, saved: Places, offer: OfflineRegion?, near: Place?, modifier: Modifier = Modifier) {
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
                    Modifier.weight(1f).clickable(role = Role.Button, onClick = { vm.openSearch(near = near) }).heightIn(min = 52.dp)
                        .padding(start = 16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    OwmIcon(R.drawable.ic_search, null)
                    Text(
                        when {
                            near == null -> stringResource(R.string.searchPlaceholder)
                            near.isPin -> stringResource(R.string.searchNearPin)
                            else -> stringResource(R.string.searchNear, near.name)
                        },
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
        ShortcutChips(vm, saved, Modifier.padding(top = 8.dp), near = near)
        OfflineOffer(offer.takeIf { near == null }, onDownload = vm::downloadOffer, onClose = vm::closeOffer)
        LiveBanners(vm, vm.ui.collectAsStateWithLifecycle().value)
    }
}

/**
 * A region of the server for where the map is, not on the phone yet: offered for download
 * right there (as other map apps do), not only in the settings. It comes and goes animated.
 */
@Composable
private fun OfflineOffer(offer: OfflineRegion?, onDownload: () -> Unit, onClose: () -> Unit) {
    // the last one offered, to show while it goes away
    var shown by remember { mutableStateOf(offer) }
    if (offer != null) shown = offer
    val context = LocalContext.current
    AnimatedVisibility(visible = offer != null, enter = fadeIn() + expandVertically(), exit = fadeOut() + shrinkVertically()) {
        val region = shown ?: return@AnimatedVisibility
        Surface(
            Modifier.padding(start = 12.dp, end = 12.dp, top = 8.dp).fillMaxWidth().testTag("offlineOffer"),
            shape = RoundedCornerShape(16.dp),
            shadowElevation = 4.dp,
            color = MaterialTheme.colorScheme.surface,
        ) {
            Row(Modifier.padding(start = 16.dp, top = 2.dp, bottom = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                OwmIcon(R.drawable.ic_arrow_down, null)
                Column(Modifier.weight(1f).padding(start = 12.dp, top = 6.dp, bottom = 6.dp)) {
                    Text(region.name, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(
                        stringResource(R.string.offlineOffer, Formatter.formatShortFileSize(context, region.bytes)),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                TextButton(onClick = onDownload, Modifier.testTag("offlineOfferDownload")) { Text(stringResource(R.string.offlineDownload)) }
                IconButton(onClick = onClose) { OwmIcon(R.drawable.ic_close, stringResource(R.string.close)) }
            }
        }
    }
}

/** "Near Nordsee" (a pin: "near the dropped pin"), as the web app's nearbyTitle. */
@Composable
fun nearbyTitle(place: Place): String =
    if (place.isPin) stringResource(R.string.nearbyPin) else stringResource(R.string.nearbyPlace, place.name)

/**
 * Home, work and the nearby categories, in one row that scrolls sideways. `near`: the
 * categories around that place (its card is open), without the ways home and to work.
 */
@Composable
fun ShortcutChips(
    vm: AppViewModel,
    saved: Places,
    modifier: Modifier = Modifier,
    scroll: Boolean = true,
    near: Place? = null,
    /** A first chip that searches around `near` (where no search bar is above it). */
    withSearch: Boolean = false,
) {
    val content: @Composable () -> Unit = {
        if (withSearch) MapChip(R.drawable.ic_search, stringResource(R.string.search)) { vm.openSearch(near = near) }
        // where the car was parked, first (web: HomePanel.tsx `ParkedCar`, shown on phones too)
        val parked = vm.prefs.collectAsStateWithLifecycle().value.parked
        if (near == null && parked != null) {
            val context = LocalContext.current
            val name = stringResource(R.string.parkedCar)
            val since = stringResource(R.string.parkedSince, clockTime(context, parked.atMs))
            MapChip(R.drawable.ic_parking, name, Modifier.testTag("parkedCar")) { vm.showPlace(parkedPlace(parked, name, since)) }
        }
        if (near == null) for (label in PlaceLabel.entries) {
            val place = saved.saved.firstOrNull { it.label == label }?.place ?: continue
            MapChip(
                if (label == PlaceLabel.HOME) R.drawable.ic_home else R.drawable.ic_work,
                stringResource(if (label == PlaceLabel.HOME) R.string.home else R.string.work),
            ) { vm.directionsTo(place) }
        }
        for (category in Category.entries.filterNot { it.searchOnly }) {
            MapChip(category.icon, stringResource(category.label)) { vm.openCategory(category, near) }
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
private fun MapChip(@DrawableRes icon: Int, label: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    AssistChip(
        onClick = onClick,
        modifier = modifier,
        label = { Text(label) },
        leadingIcon = { OwmIcon(icon, null, size = 18.dp) },
        colors = androidx.compose.material3.AssistChipDefaults.assistChipColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = androidx.compose.material3.AssistChipDefaults.assistChipElevation(elevation = 2.dp),
        border = null,
    )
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
    onRadar: (Boolean) -> Unit = {},
    /** The rain radar's time bar, while the radar is on. */
    radarBar: @Composable () -> Unit = {},
) {
    var layersOpen by remember { mutableStateOf(false) }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp), horizontalAlignment = Alignment.End) {
        if (prefs.radar) radarBar()
        // (comes and goes with offline mode, faded)
        var note by remember { mutableStateOf(offlineNote) }
        if (offlineNote != null) note = offlineNote
        AnimatedVisibility(visible = offlineNote != null, enter = fadeIn(), exit = fadeOut()) {
            Surface(
                Modifier.widthIn(max = 220.dp).testTag("offlineBadge"),
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.inverseSurface,
                contentColor = MaterialTheme.colorScheme.inverseOnSurface,
                shadowElevation = 2.dp,
            ) { Text(note.orEmpty(), Modifier.padding(horizontal = 10.dp, vertical = 6.dp), style = MaterialTheme.typography.labelMedium) }
        }
        MapCreditsButton(satellite = prefs.baseLayer == BaseLayer.SATELLITE, radar = prefs.radar)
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
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.layerRadar)) },
                    onClick = { onRadar(!prefs.radar) },
                    leadingIcon = { OwmIcon(R.drawable.ic_rain, null) },
                    trailingIcon = { Switch(checked = prefs.radar, onCheckedChange = null) },
                    modifier = Modifier.testTag("layerRadar"),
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
fun MapCreditsButton(satellite: Boolean, modifier: Modifier = Modifier, radar: Boolean = false) {
    var open by remember { mutableStateOf(false) }
    if (open) MapCreditsDialog(satellite, radar) { open = false }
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
private fun MapCreditsDialog(satellite: Boolean, radar: Boolean, onClose: () -> Unit) {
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
                if (radar) Text("${stringResource(R.string.attrRadar)} Deutscher Wetterdienst")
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
