package org.openwebmap.app.ui

import android.text.format.Formatter
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.Hyphens
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.material3.DropdownMenu
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import org.openwebmap.app.R
import org.openwebmap.app.core.api.ImageryNote
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.IMAGERY_YEARS
import org.openwebmap.app.core.model.MapLayers
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.splitEmoji
import org.openwebmap.app.core.offline.OfflineRegion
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
            Modifier.padding(start = 12.dp, end = 12.dp, top = 8.dp).fillMaxWidth(),
            shape = RoundedCornerShape(28.dp),
            shadowElevation = MAP_ELEVATION,
            color = MaterialTheme.colorScheme.surface,
        ) {
            HomeSearchRow(vm, near, onMap = true)
        }
        ShortcutChips(vm, saved, Modifier.padding(top = 8.dp), near = near)
        OfflineOffer(offer.takeIf { near == null }, onShown = vm::offerShown, onDownload = vm::downloadOffer, onClose = vm::closeOffer)
        LiveBanners(vm)
    }
}

/** Shared by the floating bar and the wide home panel. A place card has its own Directions button. */
@Composable
internal fun HomeSearchRow(vm: AppViewModel, near: Place? = null, onMap: Boolean = false) {
    @Composable
    fun RowScope.SearchAndActions() {
        Row(
            Modifier.weight(1f).testTag("searchBar").clickable(role = Role.Button, onClick = { vm.openSearch(near = near) })
                .heightIn(min = 52.dp).padding(start = if (onMap) 16.dp else 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OwmIcon(R.drawable.ic_search, null)
            Text(
                when {
                    near == null -> stringResource(R.string.search)
                    near.isPin -> stringResource(R.string.searchNearPin)
                    else -> stringResource(R.string.searchNear, near.name)
                },
                Modifier.padding(start = if (onMap) 12.dp else 8.dp),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Row {
            IconButton(onClick = vm::openSaved) { OwmIcon(R.drawable.ic_star, stringResource(R.string.savedPlaces)) }
            IconButton(onClick = vm::openSettings) { OwmIcon(R.drawable.ic_settings, stringResource(R.string.settings)) }
        }
    }

    Row(Modifier.padding(end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        if (onMap) {
            SearchAndActions()
        } else {
            // The side panel can be just 270 dp wide. Move Saved and Settings together below
            // the prompt if it would be cut short, keeping Directions beside Search.
            FlowRow(Modifier.weight(1f), Arrangement.End, itemVerticalAlignment = Alignment.CenterVertically) {
                SearchAndActions()
            }
        }
        if (near == null) {
            FilledIconButton(onClick = { vm.openDirections() }, Modifier.align(Alignment.Top).padding(top = 2.dp)) {
                OwmIcon(R.drawable.ic_directions, stringResource(R.string.directions))
            }
        }
    }
}

/**
 * A region of the server for where the map is, not on the phone yet: offered for download
 * right there (as other map apps do), not only in the settings. It comes and goes animated.
 */
@Composable
private fun OfflineOffer(offer: OfflineRegion?, onShown: (OfflineRegion) -> Unit, onDownload: () -> Unit, onClose: () -> Unit) {
    // the last one offered, to show while it goes away
    var shown by remember { mutableStateOf(offer) }
    if (offer != null) shown = offer
    // seen once: the next time the app opens it isn't offered again (#136)
    if (offer != null) LaunchedEffect(offer.id) { onShown(offer) }
    val context = LocalContext.current
    AnimatedVisibility(visible = offer != null, enter = fadeIn() + expandVertically(), exit = fadeOut() + shrinkVertically()) {
        val region = shown ?: return@AnimatedVisibility
        Surface(
            Modifier.padding(start = 12.dp, end = 12.dp, top = 8.dp).fillMaxWidth().testTag("offlineOffer"),
            shape = RoundedCornerShape(16.dp),
            shadowElevation = MAP_ELEVATION,
            color = MaterialTheme.colorScheme.surface,
        ) {
            Row(Modifier.padding(start = 16.dp, top = 2.dp, bottom = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                OwmIcon(R.drawable.ic_arrow_down, null)
                // the button goes below a name that doesn't fit beside it
                FlowRow(Modifier.weight(1f), Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.padding(start = 12.dp, top = 6.dp, bottom = 6.dp)) {
                        Text(
                            region.displayName(stringResource(R.string.languageCode)),
                            // breaks "Mecklenburg-Vorpommern" at its hyphen, which Android doesn't do by itself
                            style = MaterialTheme.typography.titleSmall.copy(hyphens = Hyphens.Auto),
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            stringResource(R.string.offlineOffer, Formatter.formatShortFileSize(context, region.bytes)),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    TextButton(onClick = onDownload, Modifier.testTag("offlineOfferDownload")) { Text(stringResource(R.string.offlineDownload)) }
                }
                IconButton(onClick = onClose) { OwmIcon(R.drawable.ic_close, stringResource(R.string.close)) }
            }
        }
    }
}

/** "Near Nordsee" (a pin: "near the dropped pin"), as the web app's nearbyTitle. */
@Composable
fun nearbyTitle(place: Place): String = when {
    // "pizza near me": around the user
    place.isMyLocation -> stringResource(R.string.nearby)
    place.isPin -> stringResource(R.string.nearbyPin)
    else -> stringResource(R.string.nearbyPlace, place.name)
}

private class Shortcut(
    @DrawableRes val icon: Int,
    @StringRes val label: Int,
    val tag: String? = null,
    /** The user's own label of a place, instead of `label`. */
    val own: String? = null,
    val open: () -> Unit,
)

/** So many places with the user's own label next to home and work: the categories come after them. */
private const val OWN_SHORTCUTS = 4

/**
 * Home, work, places with the user's own label and nearby categories. With a place card open (`near`), only the categories around it.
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
    /** Over the map (raised, white) or in a panel (flat, outlined). */
    onMap: Boolean = true,
) {
    // When a map label resolves, keep the same chips but use the resolved place on a tap.
    val currentNear by rememberUpdatedState(near)
    val atHome = near == null
    val parked = atHome && vm.screenPrefs.collectAsStateWithLifecycle().value.parked != null
    val homePlaces = if (atHome) saved.saved else emptyList()
    val onTrip = atHome && vm.following.collectAsStateWithLifecycle().value != null
    val chips = remember(vm, onTrip, parked, homePlaces, atHome, withSearch) {
        buildList {
            if (withSearch) add(Shortcut(R.drawable.ic_search, R.string.search) { vm.openSearch(near = currentNear) })
            if (onTrip) add(Shortcut(R.drawable.ic_train, R.string.followResume, "followResume") { vm.openFollowing() })
            if (parked) add(Shortcut(R.drawable.ic_parking, R.string.parkedCar, "parkedCar") { vm.showParkedCar() })
            if (atHome) for (label in PlaceLabel.entries) {
                val place = homePlaces.firstOrNull { it.label == label }?.place ?: continue
                val icon = if (label == PlaceLabel.HOME) R.drawable.ic_home else R.drawable.ic_work
                val title = if (label == PlaceLabel.HOME) R.string.home else R.string.work
                add(Shortcut(icon, title) { vm.directionsTo(place) })
            }
            for (s in homePlaces.filter { it.ownLabel != null }.take(OWN_SHORTCUTS)) {
                add(Shortcut(R.drawable.ic_star, R.string.ownLabel, own = s.ownLabel) { vm.directionsTo(s.place) })
            }
            for (category in Category.entries) {
                if (!category.searchOnly) add(Shortcut(category.icon, category.label) { vm.openCategory(category, currentNear) })
            }
            if (atHome) add(Shortcut(R.drawable.ic_mountain, R.string.hikesAction, "hikesChip") { vm.showHikes() })
        }
    }
    if (scroll) {
        // A phone shows only a few of the shortcuts. Compose their icons and labels
        // as they come into view. Keep the scroll position by index so Back can
        // put Parked car, Home or Work before the categories without hiding them.
        LazyRow(
            modifier.testTag("shortcutRow"),
            contentPadding = PaddingValues(horizontal = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) { items(chips) { MapChip(it, onMap) } }
    } else {
        @OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
        androidx.compose.foundation.layout.FlowRow(
            modifier.padding(horizontal = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) { for (chip in chips) MapChip(chip, onMap) }
    }
}

/**
 * A shortcut: a pill like the search bar above it. Over the map it is raised and white, as the
 * search bar and the map buttons; in a panel it is flat with an outline, as the panel's chips.
 */
@Composable
private fun MapChip(chip: Shortcut, onMap: Boolean) {
    AssistChip(
        onClick = chip.open,
        modifier = chip.tag?.let { Modifier.testTag(it) } ?: Modifier,
        label = { Text(chip.own ?: stringResource(chip.label), maxLines = 1) },
        // (a label that begins with an emoji brings its own icon)
        leadingIcon = if (chip.own != null && splitEmoji(chip.own).emoji != null) null else ({ OwmIcon(chip.icon, null, size = 18.dp, tint = MaterialTheme.colorScheme.primary) }),
        shape = CircleShape,
        colors = androidx.compose.material3.AssistChipDefaults.assistChipColors(
            containerColor = MaterialTheme.colorScheme.surface,
            labelColor = MaterialTheme.colorScheme.onSurface,
        ),
        elevation = androidx.compose.material3.AssistChipDefaults.assistChipElevation(elevation = if (onMap) MAP_ELEVATION else 0.dp),
        border = if (onMap) null else BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    )
}

/** The shadow of everything that floats over the map: search bar, chips, buttons. */
internal val MAP_ELEVATION = 3.dp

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
    /** A tap on that note switches offline mode off (null: it can't, there is no connection). */
    onGoOnline: (() -> Unit)? = null,
    onRadar: (Boolean) -> Unit = {},
    /** The rain radar's time bar, while the radar is on. */
    radarBar: @Composable () -> Unit = {},
    /** The other layers' legends and states (MapLegends.kt). */
    legends: @Composable () -> Unit = {},
    onLayers: (MapLayers) -> Unit = {},
    /** The map is tilted: buildings in 3D. */
    tilted: Boolean = false,
    exploring: Boolean = false,
    on3d: () -> Unit = {},
    /** The indoor maps' levels in view (a picker from two on), and the one shown. */
    indoorLevels: List<String> = emptyList(),
    indoorLevel: String? = null,
    onIndoorLevel: (String) -> Unit = {},
    /** Where the traffic data comes from (web: the traffic panel). */
    onTrafficSources: () -> Unit = {},
    /** On the satellite map: whose photos are in view (always behind the ⓘ button), or why there are none (beside it). */
    imagery: ImageryNote? = null,
    /** The credit stands beside the ⓘ button too (`CreditLine`; web: `ImageryCredit`, all the time). */
    imageryCreditShown: Boolean = false,
    /** A high sheet hides all of this: the credit isn't seen. */
    covered: Boolean = false,
    /** The credit stood on the map for 5 seconds: it can leave. */
    onImageryCreditSeen: () -> Unit = {},
    /** The layers open in a sheet from below, at most this high; null: a menu at the button (beside a side panel). */
    layersMaxHeight: Dp? = Dp.Infinity,
    /** Space inside the map padding. Above a sheet the whole stack can fade away instead. */
    availableHeight: Dp? = null,
    /** Too narrow for a legend beside the buttons. */
    narrow: Boolean = false,
) {
    var layersOpen by remember(exploring) { mutableStateOf(false) }
    // (not while the layers' sheet covers it: it stays open when the satellite map is switched on)
    if (imageryCreditShown && !layersOpen && !covered) CreditTimeout(imagery?.credits, onImageryCreditSeen)
    val layers = prefs.layers
    val spacing = Arrangement.spacedBy(8.dp)
    // Four 48 dp buttons including north, three gaps, and one row for layer information.
    val columnHeight = 216.dp + 56.dp + if (showZoom) 105.dp else 0.dp
    val compact = availableHeight != null && availableHeight < columnHeight
    val imageryLine: @Composable () -> Unit = {
        val line = imageryText(imagery).takeIf { imageryCreditShown || imagery?.credits.isNullOrEmpty() }
        if (line != null) {
            Surface(
                Modifier.widthIn(max = 260.dp).testTag("imageryCredit"),
                shape = LabelShape,
                color = MaterialTheme.colorScheme.surface.copy(alpha = 0.85f),
                contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
            ) {
                // whole, however many lines: the licences require all of it, and the
                // licence names in it link to the licences (CC BY, dl-de ask for it).
                // No live region: TalkBack mustn't read it out each time it comes back
                Text(line, Modifier.padding(horizontal = 8.dp, vertical = 2.dp), style = MaterialTheme.typography.labelSmall)
            }
        }
    }
    val details: @Composable ColumnScope.() -> Unit = {
        if (compact) imageryLine()
        // (first: it is for use, and the legends below may need scrolling)
        if (prefs.radar) radarBar()
        legends()
        if (indoorLevels.size >= 2 && indoorLevel != null) IndoorLevelPicker(indoorLevels, indoorLevel, onIndoorLevel)
        // (comes and goes with offline mode, faded)
        var note by remember { mutableStateOf(offlineNote) }
        var tappable by remember { mutableStateOf(onGoOnline != null) }
        if (offlineNote != null) {
            note = offlineNote
            tappable = onGoOnline != null
        }
        AnimatedVisibility(visible = offlineNote != null, enter = fadeIn(), exit = fadeOut()) {
            val badge = Modifier.widthIn(max = 220.dp).testTag("offlineBadge")
            val content: @Composable () -> Unit = {
                Row(Modifier.padding(horizontal = 10.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(note.orEmpty(), Modifier.weight(1f, fill = false), style = MaterialTheme.typography.labelMedium)
                    // what a tap does, in the colour of a snackbar's action
                    if (tappable) {
                        Text(
                            stringResource(R.string.offlineGoOnline),
                            Modifier.padding(start = 12.dp),
                            color = MaterialTheme.colorScheme.inversePrimary,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
            val color = MaterialTheme.colorScheme.inverseSurface
            val contentColor = MaterialTheme.colorScheme.inverseOnSurface
            // (while it fades away after the tap the action still shows, but is done; it keeps
            // the clickable one's touch size, or it would jump)
            if (onGoOnline != null) {
                Surface(
                    onClick = onGoOnline,
                    modifier = badge,
                    shape = LabelShape,
                    color = color,
                    contentColor = contentColor,
                    shadowElevation = 2.dp,
                ) { content() }
            } else {
                Surface(
                    if (tappable) badge.minimumInteractiveComponentSize() else badge,
                    shape = LabelShape,
                    color = color,
                    contentColor = contentColor,
                    shadowElevation = 2.dp,
                ) { content() }
            }
        }
    }
    val controls: @Composable () -> Unit = {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (!compact) Box(Modifier.weight(1f, fill = false)) { imageryLine() }
            MapCreditsButton(satellite = prefs.baseLayer == BaseLayer.SATELLITE || imagery != null, radar = prefs.radar, air = layers.air, warnings = layers.warnings, forecast = layers.forecast != null, imagery = imagery)
        }
        if (kotlin.math.abs(bearing) > 1 && kotlin.math.abs(bearing - 360) > 1) {
            MapButton(R.drawable.ic_north, stringResource(R.string.resetNorth), onNorth, rotation = -bearing.toFloat())
        }
        if (showZoom) ZoomButtons(onZoom)
        Box {
            MapButton(R.drawable.ic_layers, stringResource(R.string.layers), { layersOpen = true })
            val list: @Composable () -> Unit = {
                LayerList(prefs, tilted, onTraffic, onBaseLayer, onRadar, onLayers, close = { layersOpen = false }, onTrafficSources, on3d)
            }
            if (layersOpen && layersMaxHeight == null) {
                // beside the side panel: a menu at its button, over the map pane (a sheet from
                // below would span the panel and the map, or a hinge between them)
                DropdownMenu(
                    expanded = true,
                    onDismissRequest = { layersOpen = false },
                    modifier = Modifier.widthIn(min = 280.dp).testTag("layersSheet"),
                ) { list() }
            } else if (layersOpen) {
                // a sheet from below, as Material's maps: eleven switches were too many for a menu
                // over the phone's map; in tabletop it stays in the lower half
                ModalBottomSheet(
                    onDismissRequest = { layersOpen = false },
                    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                    modifier = Modifier.heightIn(max = layersMaxHeight!!).testTag("layersSheet"),
                ) {
                    Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) { list() }
                }
            }
        }
        val locateLabel = stringResource(R.string.locate)
        val followingLabel = stringResource(R.string.followingLocation)
        MapButton(
            R.drawable.ic_locate,
            locateLabel,
            onLocate,
            modifier = Modifier.testTag("locate").semantics { if (following) stateDescription = followingLabel },
            tint = if (following) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
        )
    }
    // Reserve the buttons first. A stack of layer legends scrolls independently of them.
    if (compact && !showZoom && !narrow) {
        Row(modifier, horizontalArrangement = spacing, verticalAlignment = Alignment.Bottom) {
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), spacing, Alignment.End, details)
            controls()
        }
    } else {
        Column(modifier, verticalArrangement = spacing, horizontalAlignment = Alignment.End) {
            if (availableHeight == null) details()
            else Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), spacing, Alignment.End, details)
            if (compact) Row(horizontalArrangement = spacing, verticalAlignment = Alignment.Bottom) { controls() }
            else controls()
        }
    }
}

/** Keep guidance on the native map. No links to other panels or the terrain viewer here. */
@Composable
internal fun NavigationMapButtons(
    prefs: Prefs,
    offline: Boolean,
    tilted: Boolean,
    imageryNote: ImageryNote?,
    onTraffic: (Boolean) -> Unit,
    onBaseLayer: (BaseLayer) -> Unit,
    onLayers: (MapLayers) -> Unit,
    on3d: () -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val satellite = prefs.baseLayer == BaseLayer.SATELLITE && !offline
    // (no general line for the driver: it is behind the ⓘ button)
    val note = imageryText(imageryNote.takeIf { it != ImageryNote.Unknown })
    Box {
        MapButton(R.drawable.ic_layers, stringResource(R.string.layers), { open = true }, Modifier.testTag("navLayers"))
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, modifier = Modifier.widthIn(min = 260.dp)) {
            if (!offline) {
                TrafficSwitch(prefs.showTraffic, onTraffic)
                SatelliteSwitch(satellite, onBaseLayer)
                StreetPhotosSwitch(prefs.layers, onLayers)
            }
            LayerSwitch(R.string.layer3d, R.drawable.ic_cube, tilted, "layer3d", on3d)
            if (satellite && note != null) {
                Text(note, Modifier.padding(horizontal = 16.dp, vertical = 4.dp), style = MaterialTheme.typography.labelSmall)
            }
        }
    }
    MapCreditsButton(satellite, radar = prefs.radar, air = prefs.layers.air, warnings = prefs.layers.warnings, forecast = prefs.layers.forecast != null, imagery = imageryNote)
}

@Composable
private fun TrafficSwitch(show: Boolean, onTraffic: (Boolean) -> Unit) {
    LayerSwitch(R.string.layerTraffic, R.drawable.ic_traffic, show, "layerTraffic") { onTraffic(!show) }
}

@Composable
private fun SatelliteSwitch(satellite: Boolean, onBaseLayer: (BaseLayer) -> Unit) {
    LayerSwitch(R.string.layerSatellite, R.drawable.ic_satellite, satellite, "layerSatellite") {
        onBaseLayer(if (satellite) BaseLayer.MAP else BaseLayer.SATELLITE)
    }
}

@Composable
private fun StreetPhotosSwitch(layers: MapLayers, onLayers: (MapLayers) -> Unit) {
    LayerSwitch(R.string.layerStreetPhotos, R.drawable.ic_camera, layers.streetPhotos, "layerStreetPhotos") { onLayers(layers.copy(streetPhotos = !layers.streetPhotos)) }
}

/** The map's layers: a title, then a switch row each (and the traffic sources, the aerial photos' year). */
@Composable
private fun LayerList(
    prefs: Prefs,
    tilted: Boolean,
    onTraffic: (Boolean) -> Unit,
    onBaseLayer: (BaseLayer) -> Unit,
    onRadar: (Boolean) -> Unit,
    onLayers: (MapLayers) -> Unit,
    close: () -> Unit,
    onTrafficSources: () -> Unit,
    on3d: () -> Unit,
) {
    val layers = prefs.layers
    Text(
        stringResource(R.string.layers),
        Modifier.padding(start = 24.dp, end = 24.dp, top = 4.dp, bottom = 8.dp).semantics { heading() },
        style = MaterialTheme.typography.titleLarge,
    )
    TrafficSwitch(prefs.showTraffic, onTraffic)
    DropdownMenuItem(
        text = { Text(stringResource(R.string.trafficSources)) },
        onClick = {
            close()
            onTrafficSources()
        },
        leadingIcon = { OwmIcon(R.drawable.ic_info, null) },
        modifier = Modifier.testTag("trafficSources"),
    )
    val satellite = prefs.baseLayer == BaseLayer.SATELLITE
    SatelliteSwitch(satellite, onBaseLayer)
    LayerSwitch(R.string.layerRadar, R.drawable.ic_rain, prefs.radar, "layerRadar") { onRadar(!prefs.radar) }
    LayerSwitch(R.string.airQuality, R.drawable.ic_wind, layers.air, "layerAir") { onLayers(layers.copy(air = !layers.air)) }
    LayerSwitch(R.string.wxWarnings, R.drawable.ic_warning, layers.warnings, "layerWarnings") { onLayers(layers.copy(warnings = !layers.warnings)) }
    // (one at a time: two sets of colours can't be told apart)
    LayerSwitch(R.string.layerTemperature, R.drawable.ic_thermometer, layers.temperature, "layerTemperature") { onLayers(layers.copy(temperature = !layers.temperature, wind = false)) }
    LayerSwitch(R.string.layerWind, R.drawable.ic_wind_down, layers.wind, "layerWind") { onLayers(layers.copy(wind = !layers.wind, temperature = false)) }
    if (satellite) {
        // aerial photos of an earlier year, in the Netherlands (web: the layer panel's year)
        Text(
            stringResource(R.string.imageryYear),
            Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            for (year in listOf(0) + IMAGERY_YEARS) {
                FilterChip(
                    selected = layers.imageryYear == year,
                    onClick = { onLayers(layers.copy(imageryYear = year)) },
                    label = { Text(if (year == 0) stringResource(R.string.imageryCurrent) else year.toString()) },
                    modifier = Modifier.testTag("imageryYear$year"),
                )
            }
        }
    }
    HorizontalDivider()
    LayerSwitch(R.string.layerTerrain, R.drawable.ic_mountain, layers.terrain, "layerTerrain") { onLayers(layers.copy(terrain = !layers.terrain)) }
    LayerSwitch(R.string.layerContours, R.drawable.ic_contours, layers.contours, "layerContours") { onLayers(layers.copy(contours = !layers.contours)) }
    LayerSwitch(R.string.layerTransit, R.drawable.ic_train, layers.transit, "layerTransit") { onLayers(layers.copy(transit = !layers.transit)) }
    LayerSwitch(R.string.layerHiking, R.drawable.ic_walk, layers.hiking, "layerHiking") { onLayers(layers.copy(hiking = !layers.hiking)) }
    LayerSwitch(R.string.layerCycling, R.drawable.ic_bike, layers.cycling, "layerCycling") { onLayers(layers.copy(cycling = !layers.cycling)) }
    LayerSwitch(R.string.layerIndoor, R.drawable.ic_indoor, layers.indoor, "layerIndoor") { onLayers(layers.copy(indoor = !layers.indoor)) }
    StreetPhotosSwitch(layers, onLayers)
    LayerSwitch(R.string.layer3d, R.drawable.ic_cube, tilted, "layer3d") {
        close()
        on3d()
    }
}

/** A layer's row: one switch for a screen reader (on or off), the whole row its target. */
@Composable
private fun LayerSwitch(@StringRes label: Int, @DrawableRes icon: Int, on: Boolean, tag: String, onClick: () -> Unit) {
    DropdownMenuItem(
        text = { Text(stringResource(label)) },
        onClick = onClick,
        leadingIcon = { OwmIcon(icon, null) },
        trailingIcon = { Switch(checked = on, onCheckedChange = null, modifier = Modifier.clearAndSetSemantics {}) },
        modifier = Modifier.testTag(tag).semantics {
            role = Role.Switch
            toggleableState = ToggleableState(on)
        },
    )
}

/** The floors of the indoor maps in view, the top one first (web: IndoorLevels). */
@Composable
private fun IndoorLevelPicker(levels: List<String>, shown: String, onPick: (String) -> Unit) {
    val title = stringResource(R.string.indoorLevel)
    Surface(
        // as wide as its header needs ("Verdieping"), 48 dp at least
        Modifier.width(IntrinsicSize.Max).widthIn(min = 48.dp).testTag("indoorLevels").semantics { contentDescription = title },
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surface,
        shadowElevation = 2.dp,
    ) {
        Column {
            // what the buttons are (their group already says it to a screen reader)
            Column(
                Modifier.fillMaxWidth().clearAndSetSemantics {}.padding(start = 6.dp, end = 6.dp, top = 6.dp, bottom = 4.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                val muted = MaterialTheme.colorScheme.onSurfaceVariant
                OwmIcon(R.drawable.ic_indoor, null, size = 16.dp, tint = muted)
                Text(title, color = muted, fontSize = 10.sp, lineHeight = 11.sp, maxLines = 1)
            }
            HorizontalDivider()
            // six floors high at most, the rest scrolled to: on a phone the map buttons go when
            // their column reaches the status bar (a station's seven floors over a place card)
            Column(Modifier.heightIn(max = 264.dp).verticalScroll(rememberScrollState())) {
                for (level in levels.reversed()) {
                    val label = stringResource(R.string.indoorLevelN, level)
                    // the chosen floor filled with the accent, like the web app's: a container
                    // tint is too faint on the panel to tell which floor the map shows
                    val chosen = level == shown
                    Box(
                        Modifier.fillMaxWidth().heightIn(min = 44.dp)
                            .background(if (chosen) MaterialTheme.colorScheme.primary else Color.Transparent)
                            .clickable(role = Role.RadioButton) { onPick(level) }
                            .semantics { contentDescription = label; selected = chosen },
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            level,
                            style = MaterialTheme.typography.labelLarge,
                            color = if (chosen) MaterialTheme.colorScheme.onPrimary else Color.Unspecified,
                        )
                    }
                }
            }
        }
    }
}

/** While composed, the photos' credit stands on the map: 5 seconds after its last change it can move behind the ⓘ button. */
@Composable
internal fun CreditTimeout(credits: Set<String>?, onSeen: () -> Unit) {
    // (not in the background, nor under a full-screen dialog: it counts anew afterwards)
    if (!LocalWindowInfo.current.isWindowFocused) return
    val accessibility = LocalAccessibilityManager.current
    val seen by rememberUpdatedState(onSeen)
    LaunchedEffect(credits) {
        delay(accessibility?.calculateRecommendedTimeoutMillis(5_000L, containsText = true) ?: 5_000L)
        seen()
    }
}

/**
 * Who made what the map shows (MapLibre's own credits button is off: it knows nothing of the
 * imagery and can't be placed clear of the panels). Small to look at, 48 dp to touch.
 */
@Composable
fun MapCreditsButton(
    satellite: Boolean,
    modifier: Modifier = Modifier,
    radar: Boolean = false,
    air: Boolean = false,
    warnings: Boolean = false,
    forecast: Boolean = false,
    imagery: ImageryNote? = null,
) {
    var open by remember { mutableStateOf(false) }
    if (open) MapCreditsDialog(satellite, radar, air, warnings, forecast, imagery) { open = false }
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
private fun MapCreditsDialog(satellite: Boolean, radar: Boolean, air: Boolean, warnings: Boolean, forecast: Boolean, imagery: ImageryNote?, onClose: () -> Unit) {
    androidx.compose.material3.AlertDialog(
        onDismissRequest = onClose,
        confirmButton = { androidx.compose.material3.TextButton(onClick = onClose) { Text(stringResource(R.string.close)) } },
        title = { Text(stringResource(R.string.mapCredits)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                // the photos in view first: the map itself names them only for a moment
                val inView = imageryText(imagery).takeIf { satellite && !imagery?.credits.isNullOrEmpty() }
                if (inView != null) Text(inView, Modifier.testTag("imageryCreditInView"))
                MapCredits(satellite)
                if (radar) Text(licensed("${stringResource(R.string.attrRadar)} Deutscher Wetterdienst (CC BY 4.0), MeteoSwiss (CC BY 4.0), GeoSphere Austria (CC BY 4.0), EUMETNET OPERA (CC BY 4.0)") +
                    licensed(" · OPERA + Radar-DPC (${stringResource(R.string.attrRadarAdapted)}, CC BY-SA 4.0)", "https://dpc-radar.readthedocs.io/it/latest/"))
                if (air) Text(licensed("AirGradient · ${stringResource(R.string.airSensor)} · ${stringResource(R.string.airSensorFiltered)} (CC BY-SA 4.0)", "https://www.airgradient.com/air-quality-api/"))
                if (air) Text(licensed("${stringResource(R.string.attrAir)} Umweltbundesamt (dl-de/by-2-0), IRCEL-CELINE (CC BY 4.0), ${stringResource(R.string.airAttributionEea)} (CC BY 4.0), Miljødirektoratet (NLOD 2.0), ARSO, FMI / mittausverkot, Datenquelle: Land Oberösterreich - data.ooe.gv.at, Amt für Umwelt und Energie Basel-Stadt, ČHMÚ, Ayuntamiento de Madrid, Arpae Emilia-Romagna (CC BY 4.0), LCSQA / Geod’air (Licence Ouverte 2.0), Naturvårdsverket / SMHI (CC0 1.0), SEPA / Košava (SODL), Federalni hidrometeorološki zavod (FHMZ) (zrak.fhmzbih.gov.ba), © Crown ${java.time.Year.now(java.time.ZoneOffset.UTC)} copyright Defra via uk-air.defra.gov.uk, licenced under the Open Government Licence v3.0 (OGL), Department of Labour Inspection (Cyprus) (CC BY-SA 4.0). ${stringResource(R.string.airProcessed)} ${stringResource(R.string.airDatabase)}"))
                if (warnings) Text(licensed("${stringResource(R.string.wxWarnings)}: Deutscher Wetterdienst (CC BY 4.0), KNMI (CC BY 4.0), GeoSphere Austria (CC BY 4.0), MeteoLux (CC0), Fuente: AEMET, FMI (CC BY 4.0), ANM (CC BY 4.0), DHMZ (Otvorena dozvola), EUMETNET – MeteoAlarm (www.meteoalarm.org)"))
                if (forecast) Text(licensed("${stringResource(R.string.layerTemperature)}, ${stringResource(R.string.layerWind)}: ${stringResource(R.string.wxModelSource)} Deutscher Wetterdienst (CC BY 4.0)"))
            }
        },
    )
}

/** A round white button over the map, with the shadow of the search bar and the chips. */
@Composable
internal fun MapButton(
    @DrawableRes icon: Int,
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    rotation: Float = 0f,
    tint: Color = MaterialTheme.colorScheme.onSurface,
) {
    Surface(
        onClick = onClick,
        modifier = modifier.size(48.dp),
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surface,
        contentColor = tint,
        shadowElevation = MAP_ELEVATION,
    ) {
        Box(contentAlignment = Alignment.Center) { OwmIcon(icon, label, Modifier.rotate(rotation)) }
    }
}

/** Zooming in and out: one pill, as on other maps (wide windows only: phones pinch). */
@Composable
internal fun ZoomButtons(onZoom: (Double) -> Unit) {
    Surface(shape = CircleShape, color = MaterialTheme.colorScheme.surface, shadowElevation = MAP_ELEVATION) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Box(
                Modifier.size(48.dp).clickable(role = Role.Button) { onZoom(1.0) },
                contentAlignment = Alignment.Center,
            ) { OwmIcon(R.drawable.ic_plus, stringResource(R.string.zoomIn)) }
            HorizontalDivider(Modifier.width(28.dp), color = MaterialTheme.colorScheme.outlineVariant)
            Box(
                Modifier.size(48.dp).clickable(role = Role.Button) { onZoom(-1.0) },
                contentAlignment = Alignment.Center,
            ) { OwmIcon(R.drawable.ic_minus, stringResource(R.string.zoomOut)) }
        }
    }
}

@Composable
fun Gap(height: Dp) = Spacer(Modifier.height(height))
