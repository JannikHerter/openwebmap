package org.openwebmap.app.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.widget.Toast
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedIconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import org.openwebmap.app.core.api.parseTime
import org.openwebmap.app.core.geo.REGION_ZONE
import org.openwebmap.app.core.geo.isElsewhere
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.FORECAST_HOUR_MS
import org.openwebmap.app.core.text.plusCodeOf
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.currentStateAsState
import androidx.lifecycle.repeatOnLifecycle
import java.time.ZoneId
import java.util.Locale
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.openwebmap.app.R
import org.openwebmap.app.core.outing.isTourGoal
import org.openwebmap.app.core.api.DepartureEstimate
import org.openwebmap.app.core.api.RowMedia
import org.openwebmap.app.core.api.canCompareDepartures
import org.openwebmap.app.core.api.feedSourceOf
import org.openwebmap.app.core.api.freeLabel
import org.openwebmap.app.core.api.forCard
import org.openwebmap.app.core.api.osmKey
import org.openwebmap.app.core.api.isFuelStation
import org.openwebmap.app.core.api.isTransitStop
import org.openwebmap.app.core.api.laterDepartureTimes
import org.openwebmap.app.core.api.staysS
import org.openwebmap.app.core.api.withoutNumber
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Filter
import org.openwebmap.app.core.model.parseQuery
import org.openwebmap.app.core.model.Category
import org.openwebmap.app.core.model.kindWords
import org.openwebmap.app.core.model.ChargerFilter
import org.openwebmap.app.core.model.FilterGroup
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.MAX_ROW_MEDIA
import org.openwebmap.app.core.model.NearbyAttr
import org.openwebmap.app.core.model.NearbyFilter
import org.openwebmap.app.core.model.NearbyHours
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.categoryOf
import org.openwebmap.app.core.model.filterOptions
import org.openwebmap.app.core.model.SavedPlace
import org.openwebmap.app.core.model.hasChargerData
import org.openwebmap.app.core.model.rowMediaWanted
import org.openwebmap.app.core.nav.PARKED_ID
import org.openwebmap.app.core.nav.destinationGapM
import org.openwebmap.app.core.place.AdmissionFee
import org.openwebmap.app.core.place.admission
import org.openwebmap.app.core.place.cardAddress
import org.openwebmap.app.core.place.isApproximate
import org.openwebmap.app.core.place.cardPhones
import org.openwebmap.app.core.place.dialDigits
import org.openwebmap.app.core.place.reservationUrl
import org.openwebmap.app.core.text.menuUrl
import org.openwebmap.app.core.text.servesFood
import org.openwebmap.app.core.text.AppStrings
import org.openwebmap.app.core.text.EventCause
import org.openwebmap.app.core.text.cuisineLabel
import org.openwebmap.app.core.text.eventCause
import org.openwebmap.app.core.text.eventTitle
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.core.text.humanizeCode
import org.openwebmap.app.core.text.kindLabel
import org.openwebmap.app.core.text.placeShareText
import org.openwebmap.app.core.text.tidyInstruction
import org.openwebmap.app.core.text.withOneLanguage
import org.openwebmap.app.data.Places
import org.openwebmap.app.data.Prefs
import org.openwebmap.app.location.ROUTE_START_MAX_AGE_MS
import org.openwebmap.app.location.ageMs
import androidx.compose.ui.semantics.clearAndSetSemantics
import org.openwebmap.app.core.model.calledBy
import org.openwebmap.app.core.model.findSaved
import org.openwebmap.app.core.text.spokenNames
import org.openwebmap.app.core.text.namesInBothScripts

/** The panel's content for the current view; the same on a phone's sheet and a tablet's side panel. */
@Composable
internal fun PanelContent(
    vm: AppViewModel,
    ui: UiState,
    prefs: Prefs,
    saved: Places,
    fix: Fix?,
    layout: PaneLayout,
    requestLocation: () -> Unit,
    steps: StepsState?,
    measureTarget: State<LngLat?>,
) {
    // Trip details replace Directions. Keep the list's place only across that visit.
    val position = if (ui.transitSearch != null && (ui.panel == Panel.DIRECTIONS || ui.panel == Panel.TRANSIT_TRIP)) {
        remember(ui.transitSearch.foundAt) { TransitListPosition() }
    } else null
    when (ui.panel) {
        Panel.HOME -> HomePanel(vm, saved)
        Panel.SEARCH -> SearchPanel(vm, ui, saved, fix)
        // (a phone has the search bar and the chips over the map, a wide screen in the card)
        Panel.PLACE -> ui.place?.let { place ->
            val directory = ui.directory
            if (directory != null && directory.venue.id == place.id) VenueDirectoryPanel(vm, directory)
            else if (place.id == PARKED_ID) ParkedPanel(vm, prefs.parked, ui.movingParked, prefs.serverUrl)
            else PlacePanel(
                vm, place, saved, prefs, fix, nearbyChips = layout != PaneLayout.Sheet,
                extras = ui.placeExtras.takeIf { it.id == place.id },
                tour = ui.tourDesign?.takeIf { it.goal.id == place.id },
                // (public transport goes from start to destination only)
                stops = ui.via.size.takeIf { ui.takesCardStop && !prefs.transit },
            )
        }
        Panel.CATEGORY -> CategoryPanel(vm, ui, fix, prefs.serverUrl)
        Panel.DIRECTIONS -> DirectionsPanel(vm, ui, prefs, requestLocation, position)
        Panel.RENTALS -> RentalsPanel(vm, ui)
        Panel.STEPS -> steps?.let { StepsPanel(vm, it, ui, prefs, legLabels(ui, vm.strings)) }
        Panel.TRANSIT_TRIP -> ui.itinerary?.let { trip ->
            key(trip) { TransitTripPanel(vm, trip, ui, tripPrefs(ui, prefs).regionalOnly) }
        }
        Panel.FOLLOWING -> FollowingPanel(vm, tripPrefs(ui, prefs).regionalOnly)
        Panel.EVENT -> ui.event?.let { EventPanel(vm, it, ui.eventLoad) }
        Panel.SAVED -> SavedPanel(vm, saved, prefs.serverUrl)
        Panel.SAVED_LIST -> ui.savedList?.let { SavedListPanel(vm, saved, it, prefs.serverUrl) }
        Panel.SETTINGS -> SettingsPanel(vm, prefs, requestLocation)
        Panel.OFFLINE -> OfflinePanel(vm, ui, prefs)
        Panel.OFFLINE_AREA -> Unit // its frame and controls share the map in OwmScreen
        Panel.REACH -> ui.reach?.let { ReachPanel(vm, it, ui.failed(R.string.reachError)) }
        Panel.MEASURE -> ui.measure?.let { MeasurePanel(vm, it, measureTarget) }
        Panel.TRAFFIC -> TrafficPanel(vm, ui, prefs)
        Panel.LICENCES -> LicencesPanel(vm)
        Panel.TIMELINE -> ui.timeline?.let { TimelinePanel(vm, it, prefs) }
        Panel.DRIVES -> DrivesPanel(vm, ui.drives)
        Panel.DRIVE -> ui.drive?.let { DrivePanel(vm, it) }
        Panel.SHARED_LIST -> SharedListPanel(vm, saved)
        Panel.HIKES -> ui.hikes?.let { HikesPanel(vm, it) }
        Panel.ADD_PLACE -> ui.addPlace?.let { AddPlacePanel(vm, it) }
    }
}

@Composable
fun PanelHeader(title: String, onBack: () -> Unit, actions: @Composable () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onBack) { OwmIcon(R.drawable.ic_back, stringResource(R.string.back)) }
        Text(
            title,
            Modifier.weight(1f).padding(horizontal = 4.dp).semantics { heading() },
            style = MaterialTheme.typography.titleLarge,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        actions()
    }
}

/** What a panel says after an `ERROR`: `other`, unless the server has had enough of this connection for now. */
@Composable
fun UiState.failed(other: Int): String = stringResource(if (tooManyRequests) R.string.tooManyRequests else other)

@Composable
fun StatusRow(text: String, loading: Boolean = false, onRetry: (() -> Unit)? = null) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        if (loading) CircularProgressIndicator(Modifier.size(18.dp).padding(end = 0.dp), strokeWidth = 2.dp)
        Text(text, Modifier.weight(1f).padding(start = if (loading) 12.dp else 0.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (onRetry != null) TextButton(onClick = onRetry) { Text(stringResource(R.string.tryAgain)) }
    }
}

/** Results that came from the phone's downloaded regions, not from the server. */
@Composable
private fun OfflineHint(searchingOnline: Boolean = false) {
    Text(
        stringResource(if (searchingOnline) R.string.searchRegionsPending else R.string.searchOfflineHint),
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).testTag("searchOfflineHint"),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

/** Search can't work offline without a region: the way to download one. */
@Composable
private fun OfflineMapsLink(vm: AppViewModel) {
    TextButton(onClick = { vm.openOffline() }, Modifier.padding(horizontal = 4.dp).testTag("searchOfflineMaps")) {
        Text(stringResource(R.string.offlineMaps))
    }
}

@Composable
fun PlaceRow(
    place: Place,
    @DrawableRes icon: Int,
    onClick: () -> Unit,
    /** In place of the icon: the user's own, of a list or label. */
    emoji: String? = null,
    trailing: String? = null,
    testTag: String? = null,
    action: (@Composable () -> Unit)? = null,
    extra: (@Composable () -> Unit)? = null,
) {
    Row(
        Modifier.fillMaxWidth().then(if (testTag != null) Modifier.testTag(testTag) else Modifier)
            .clickable(role = Role.Button, onClick = onClick).heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PlaceIcon(icon, emoji)
        Column(Modifier.weight(1f).padding(start = 16.dp)) {
            Text(place.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge)
            val detail = if (isApproximate(place)) stringResource(R.string.importRoughAddress) else place.address
            detail?.let { address ->
                val language = LocalConfiguration.current.locales[0]
                Text(
                    // (one line: names in other alphabets in Latin letters only)
                    remember(address, language) { spokenNames(shortAddress(address, language, language.country), emptyList(), place.country) },
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            extra?.invoke()
        }
        trailing?.let { Text(it, Modifier.padding(start = 8.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        action?.invoke()
    }
}

/** A row's icon, or the user's own emoji in its place. */
@Composable
fun PlaceIcon(@DrawableRes icon: Int, emoji: String?) {
    if (emoji == null) return OwmIcon(icon, null)
    // (as wide as the icons above and below; not read out: the name beside it says what it is)
    val size = with(LocalDensity.current) { 18.dp.toSp() }
    Box(Modifier.size(22.dp).clearAndSetSemantics {}, contentAlignment = Alignment.Center) {
        Text(emoji, fontSize = size, lineHeight = size, softWrap = false, overflow = TextOverflow.Visible)
    }
}

@DrawableRes
fun savedIcon(label: PlaceLabel?): Int = when (label) {
    PlaceLabel.HOME -> R.drawable.ic_home
    PlaceLabel.WORK -> R.drawable.ic_work
    null -> R.drawable.ic_star_filled
}

/** Home on a wide screen: search, shortcuts and the last places, always at hand. */
@Composable
private fun HomePanel(vm: AppViewModel, saved: Places) {
    LazyColumn(Modifier.fillMaxWidth()) {
        item {
            Surface(
                Modifier.padding(12.dp).fillMaxWidth(),
                shape = MaterialTheme.shapes.extraLarge,
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
            ) {
                HomeSearchRow(vm)
            }
        }
        item { LiveBanners(vm) }
        item { ShortcutChips(vm, saved, scroll = false, onMap = false) }
        if (saved.recent.isNotEmpty()) {
            item { SectionTitle(stringResource(R.string.recent)) }
            items(saved.recent.take(8), key = { "recent-${it.id}" }) { place ->
                PlaceRow(place, R.drawable.ic_history, onClick = { vm.showPlace(place) })
            }
        }
    }
}

@Composable
fun SectionTitle(text: String) {
    Text(
        text,
        Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp).semantics { heading() },
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

// Results, distances and the loading indicator can change independently of the editor.
@Composable
private fun SearchField(
    vm: AppViewModel, query: String, target: SearchTarget, near: Place?, editor: MutableState<TextFieldValue>, focus: FocusRequester,
) {
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(Unit) { focus.requestFocus() }
    // A text that wasn't typed here (cleared, shared from another app, cut to the longest query).
    // Compared with the newest query: this one can be a key behind the editor.
    LaunchedEffect(query, editor.value.text) {
        val now = vm.ui.value.query
        if (editor.value.text != now) editor.value = TextFieldValue(now, TextRange(now.length))
    }
    Row(Modifier.fillMaxWidth().padding(end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = { vm.back() }, Modifier.padding(start = 4.dp)) { OwmIcon(R.drawable.ic_back, stringResource(R.string.back)) }
        TextField(
            value = editor.value,
            onValueChange = {
                // (moving the cursor alone is no new search)
                val typed = it.text != editor.value.text
                editor.value = it
                if (typed) vm.onQueryChange(it.text)
            },
            modifier = Modifier.weight(1f).focusRequester(focus).testTag("searchField"),
            placeholder = {
                Text(
                    when {
                        target != SearchTarget.EXPLORE || near == null -> stringResource(
                            when (target) {
                                SearchTarget.EXPLORE -> R.string.searchPlaceholder
                                SearchTarget.FROM -> R.string.fromPoint
                                SearchTarget.TO -> R.string.to
                                SearchTarget.VIA -> R.string.addStop
                            },
                        )
                        near.isPin -> stringResource(R.string.searchNearPin)
                        else -> stringResource(R.string.searchNear, near.name)
                    },
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            },
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = {
                keyboard?.hide()
                vm.submitSearch()
            }),
            trailingIcon = {
                if (query.isNotEmpty()) {
                    IconButton(onClick = { vm.onQueryChange("") }) { OwmIcon(R.drawable.ic_close, stringResource(R.string.clearSearch)) }
                }
            },
            colors = TextFieldDefaults.colors(
                focusedContainerColor = Color.Transparent,
                unfocusedContainerColor = Color.Transparent,
                focusedIndicatorColor = Color.Transparent,
                unfocusedIndicatorColor = Color.Transparent,
            ),
        )
    }
}

@Composable
private fun SearchPanel(vm: AppViewModel, ui: UiState, saved: Places, fix: Fix?) {
    val locale = Locale.forLanguageTag(vm.strings.locale)
    val preview by vm.regionSuggestions.preview.collectAsStateWithLifecycle()
    val downloaded = preview?.takeIf { it.key.text == ui.query && ui.searchLoad == Load.LOADING && ui.results.isEmpty() }
    val holdRows = if (downloaded == null) Modifier else Modifier.pointerInput(downloaded.touched) {
        awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            downloaded.touched.value = true
            try {
                // Observe without consuming. The row handles the click before the final pass.
                do {
                    val event = awaitPointerEvent(PointerEventPass.Final)
                } while (event.changes.any { it.pressed })
            } finally {
                downloaded.touched.value = false
            }
        }
    }
    val parsed = remember(ui.query, ui.searchTarget, vm.strings.language) {
        if (ui.searchTarget == SearchTarget.EXPLORE && ui.query.isNotBlank()) parseQuery(ui.query, kindWords(vm.strings.language)) else null
    }
    // "Köln Apotheke": once Köln was found to be a town
    val intent = parsed?.intent ?: parsed?.guess?.takeIf { ui.query in ui.townQueries }
    // the user's own words for places come first: their label for one, or the name of a list
    val own = remember(ui.query, saved.saved) { calledBy(saved.saved, ui.query) }
    val editor = remember { mutableStateOf(TextFieldValue(ui.query, TextRange(ui.query.length))) }
    val focus = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    // End the text input session before switching panels. Hiding only the
    // keyboard lets Android resume that editor when guidance takes focus.
    fun finishSearch() {
        focusManager.clearFocus()
        keyboard?.hide()
    }
    fun choose(place: Place) {
        finishSearch()
        vm.choose(place)
    }
    Column {
        ui.sharedDirections?.let { trip ->
            trip.next?.let { SectionTitle(stringResource(R.string.chooseSharedStop, it + 1, trip.stops.size)) }
        }
        SearchField(vm, ui.query, ui.searchTarget, ui.near, editor, focus)
        HorizontalDivider()
        val list = rememberLazyListState()
        // Better results may arrive above the ones shown. A list keeps its first row in place
        // then, and the best one would be out of sight above it.
        DisposableEffect(ui.results) {
            if (!list.canScrollBackward) list.requestScrollToItem(0)
            onDispose {}
        }
        LazyColumn(Modifier.fillMaxWidth().testTag("searchResults").then(holdRows), state = list) {
            if (ui.query.isBlank()) {
                if (ui.searchTarget == SearchTarget.FROM) {
                    item {
                        Row(
                            Modifier.fillMaxWidth().clickable(role = Role.Button) {
                                finishSearch()
                                vm.useMyLocationAsStart()
                            }.heightIn(min = 56.dp).padding(horizontal = 16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            OwmIcon(R.drawable.ic_locate, null)
                            Text(stringResource(R.string.myLocation), Modifier.padding(start = 16.dp))
                        }
                    }
                }
                val labelled = byLabel(saved.saved)
                if (labelled.isNotEmpty()) item { SectionTitle(stringResource(R.string.savedPlaces)) }
                items(labelled.take(6), key = { "saved-${it.place.id}" }) { s ->
                    OwnRow(s, onClick = { choose(s.place) })
                }
                if (saved.recent.isNotEmpty()) item { SectionTitle(stringResource(R.string.recent)) }
                items(saved.recent, key = { "recent-${it.id}" }) { place ->
                    PlaceRow(place, R.drawable.ic_history, onClick = { choose(place) })
                }
            } else {
                items(own, key = { "saved-${it.place.id}" }) { s -> OwnRow(s, onClick = { choose(s.place) }) }
                // a word for a kind of place ("Metzger", "Apotheke"), or a question for one ("pizza
                // near me", "Café mit Terrasse geöffnet"): those around, first (as the web app);
                // the places with the word in their name follow
                val category = intent?.categories?.firstOrNull()
                if (intent != null && category != null) {
                    item(key = "category") {
                        val near = ui.near
                        // the cuisine's name ("Pizza"), else the categories' names (web: intentTitle)
                        val title = intent.cuisine?.let { cuisineLabel(it.id, vm.strings.language) }
                            ?: intent.categories.map { label(it) }.joinToString(" · ")
                        val where = when {
                            intent.location != null -> stringResource(R.string.nearbyPlace, intent.location)
                            near != null && !intent.nearMe -> nearbyTitle(near)
                            else -> stringResource(R.string.nearby)
                        }
                        val details = listOfNotNull(intent.cuisine?.let { label(category) }) +
                            intent.filters.map { stringResource(it.label) } + where
                        PlaceRow(
                            Place(
                                id = "category",
                                name = title,
                                lngLat = LngLat(0.0, 0.0),
                                address = details.joinToString(" · "),
                            ),
                            category.icon,
                            onClick = {
                                finishSearch()
                                vm.openIntent(intent, title)
                            },
                            testTag = "searchCategory",
                        )
                    }
                }
                if (downloaded != null) {
                    item(key = "regionHint") { OfflineHint(searchingOnline = true) }
                    items(downloaded.places, key = { "region-${it.id}" }) { place ->
                        PlaceRow(
                            place,
                            placeIcon(place),
                            onClick = { if (vm.regionSuggestions.canChoose(downloaded)) choose(place) },
                            trailing = (ui.near?.lngLat ?: fix?.lngLat)?.let { displayDistance(distanceM(it, place.lngLat), locale) },
                        )
                    }
                    return@LazyColumn
                }
                when {
                    ui.searchLoad == Load.ERROR -> item {
                        StatusRow(ui.failed(R.string.searchError), onRetry = { vm.onQueryChange(ui.query) })
                        if (ui.searchNeedsRegion) OfflineMapsLink(vm)
                    }
                    ui.searchLoad == Load.DONE && ui.results.isEmpty() && own.isEmpty() && category == null -> item {
                        StatusRow(stringResource(R.string.noResults))
                    }
                    ui.searchLoad == Load.LOADING && ui.results.isEmpty() -> item { StatusRow(stringResource(R.string.searching), loading = true) }
                }
                if (ui.resultsFromPhone && ui.searchLoad == Load.DONE) item(key = "offlineHint") { OfflineHint() }
                items(ui.results, key = { "result-${it.id}" }) { place ->
                    // what it is at a glance (a station, a bus stop, a café), and how far
                    PlaceRow(
                        place,
                        placeIcon(place),
                        onClick = { choose(place) },
                        // (from the place searched around, if it was)
                        trailing = (ui.near?.lngLat ?: fix?.lngLat)?.let { displayDistance(distanceM(it, place.lngLat), locale) },
                    )
                    // below the row, not in it: a tap in the middle of the row opens the street
                    withoutNumber(place, ui.query)?.let { next ->
                        AssistChip(
                            onClick = {
                                editor.value = TextFieldValue(next.text, TextRange(next.caret))
                                vm.onQueryChange(next.text)
                                focus.requestFocus()
                                keyboard?.show()
                            },
                            label = { Text(stringResource(R.string.addStreetNumber)) },
                            leadingIcon = { OwmIcon(R.drawable.ic_plus, null, size = 18.dp, tint = MaterialTheme.colorScheme.primary) },
                            shape = CircleShape,
                            modifier = Modifier.padding(start = 56.dp).testTag("addStreetNumber"),
                        )
                    }
                }
                // the one searched for may be missing from the map: easy to tell OpenStreetMap
                // (also below results: it may not be among them; web: PlaceInput's last row)
                if (ui.searchTarget == SearchTarget.EXPLORE && ui.searchLoad == Load.DONE && ui.query.trim().length >= 3) {
                    item(key = "addMissing") {
                        Row(
                            Modifier.fillMaxWidth().clickable(role = Role.Button) {
                                keyboard?.hide()
                                // a kind of place ("Bäckerei", "pizza near me") is no name for it
                                vm.addMissingPlace(if (intent != null) "" else ui.query)
                            }.heightIn(min = 56.dp).padding(horizontal = 16.dp).testTag("addMissingPlace"),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            OwmIcon(R.drawable.ic_plus, null, tint = MaterialTheme.colorScheme.primary)
                            Text(stringResource(R.string.addPlaceMissing), Modifier.padding(start = 16.dp), color = MaterialTheme.colorScheme.primary)
                        }
                    }
                }
            }
        }
    }
}

/** Opening a card alone mustn't send the phone's position to the router. A tap asks once,
 * even as new GPS fixes arrive. Leaving the card or the foreground cancels that request. */
@Composable
private fun PlaceTime(vm: AppViewModel, place: Place, prefs: Prefs, fix: Fix) {
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    if (lifecycle != Lifecycle.State.RESUMED || !vm.canTimeTrip(fix)) return
    val mode = prefs.mode
    val name = stringResource(if (mode == TravelMode.CAR) prefs.routeOptions.vehicle.label else mode.label)
    val context = LocalContext.current
    key(place.id, place.lngLat, prefs.serverUrl, mode, prefs.routing, prefs.offline) {
        var origin by remember { mutableStateOf<Fix?>(null) }
        val start = origin
        LaunchedEffect(fix) {
            // Ignore jitter, but don't leave a time from a previous street on screen.
            if (start != null && distanceM(start.lngLat, fix.lngLat) > 100) origin = null
        }
        if (start == null) {
            TextButton(onClick = { origin = fix }, modifier = Modifier.testTag("placeTimeRequest")) {
                OwmIcon(mode.icon, name, size = 18.dp)
                Text(stringResource(R.string.placeTime), Modifier.padding(start = 6.dp))
            }
        } else {
            var seconds by remember { mutableStateOf<Double?>(null) }
            LaunchedEffect(start) {
                val time = vm.placeDuration(start, place.lngLat, prefs)
                if (time == null) {
                    Toast.makeText(context, R.string.routeError, Toast.LENGTH_SHORT).show()
                } else if (vm.canTimeTrip(start)) {
                    seconds = time
                    delay(ROUTE_START_MAX_AGE_MS - start.ageMs())
                }
                origin = null
            }
            val duration = seconds?.let { formatDuration(it, vm.strings) }
            Row(Modifier.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                OwmIcon(mode.icon, null, size = 18.dp)
                Text(
                    listOf(name, duration ?: stringResource(R.string.loading)).joinToString(" · "),
                    Modifier.padding(start = 6.dp).semantics { liveRegion = LiveRegionMode.Polite }
                        .testTag(if (duration == null) "placeTimeLoading" else "placeTimeResult"),
                    style = MaterialTheme.typography.labelLarge,
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PlacePanel(
    vm: AppViewModel,
    place: Place,
    saved: Places,
    prefs: Prefs,
    fix: Fix?,
    nearbyChips: Boolean,
    extras: PlaceExtras?,
    tour: TourDesign?,
    /** The stops of the trip under the card, if it can take this place as one. */
    stops: Int?,
) {
    val context = LocalContext.current
    val serverUrl = prefs.serverUrl
    val locale = Locale.forLanguageTag(vm.strings.locale)
    val language = vm.strings.language
    val entry = remember(saved.saved, place) { findSaved(saved.saved, place) }
    val contact = extras?.media?.contact
    Column(Modifier.verticalScroll(rememberScrollState()).testTag("placePanel")) {
        PanelHeader(if (place.isPin) stringResource(R.string.droppedPin) else place.name, onBack = { vm.back() }) {
            PronunciationAction(place, contact, locale)
        }
        Column(Modifier.padding(horizontal = 16.dp)) {
            place.localName?.let {
                Text(
                    it,
                    Modifier.padding(bottom = 4.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.titleMedium,
                )
            }
            val approximate = isApproximate(place)
            if (approximate) Text(stringResource(R.string.importRoughAddress), style = MaterialTheme.typography.bodyLarge)
            // the place's own address, else its Wikidata item's, else "near" the nearest street
            // (web: place/address.ts); long-pressed, it can be selected and copied
            val country = LocalConfiguration.current.locales[0].country
            val address = remember(place, contact, language, locale, country) {
                cardAddress(place, contact, language)?.let {
                    namesInBothScripts(shortAddress(it.text, locale, country), emptyList(), place.country) + (it.source?.let { s -> " · ${s.name}" } ?: "")
                }
            }
            address?.let {
                SelectionContainer {
                    Text(it, Modifier.testTag("placeAddress"), style = MaterialTheme.typography.bodyLarge)
                }
            }
            val coordinates = if (place.isPin || (address == null && !approximate)) remember(place.lngLat) {
                "%.5f, %.5f".format(Locale.ROOT, place.lngLat.lat, place.lngLat.lon)
            } else null
            var expired by remember(fix) { mutableStateOf(false) }
            LaunchedEffect(fix) {
                if (fix != null) {
                    delay(ROUTE_START_MAX_AGE_MS - fix.ageMs())
                    expired = true
                }
            }
            val here = fix?.takeIf { !expired && vm.hasLocationPermission }
            val distance = here?.let { displayDistance(distanceM(it.lngLat, place.lngLat), locale) }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
                Text(
                    listOfNotNull(distance, coordinates).joinToString(" · "),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
                if (here != null && !place.isMyLocation) PlaceTime(vm, place, prefs, here)
            }
        }
        // what kind of place, its kitchen, and what it offers (web: osmLabels.ts)
        val reservation = remember(place) { reservationUrl(place) }
        PlaceKind(place, language, hasReservationLink = reservation != null)
        PlaceActions(vm, place, entry, tour != null, serverUrl, stops)
        // "Hike up here": the Tours proposed to this goal (another card's are not shown here)
        if (tour != null) DesignTourCard(vm, tour)
        // the lists and a private note, once it is saved (web: SavedDetails)
        if (entry != null) SavedDetails(vm, entry, saved.saved)
        if (nearbyChips) {
            SectionTitle(nearbyTitle(place))
            ShortcutChips(vm, saved, near = place, withSearch = true, onMap = false)
        }
        // what OpenStreetMap knows about it; texts from the map are shown as plain text
        place.facility?.let { facility ->
            val kind = stringResource(if (facility.kind == "drinking_water") R.string.facilityWater else R.string.toilets)
            val label = listOfNotNull(kind, facility.location.takeUnless { it == place.name }, facilityLine(facility)).filter { it.isNotBlank() }
            Text(label.joinToString(" · "), style = MaterialTheme.typography.bodyMedium)
            Text(licensed(stringResource(R.string.facilityCheck) + " · " + facility.credit), style = MaterialTheme.typography.bodySmall)
        }
        val hours = place.tags["opening_hours"]
        // OSM's numbers, else the Wikidata item's (web: cardPhones)
        val phones = remember(place, contact) { cardPhones(place, contact) }
        val website = (place.tags["website"] ?: place.tags["contact:website"])?.takeIf { it.startsWith("https://") || it.startsWith("http://") }
        val menu = menuUrl(place.tags)
        // a menu the map doesn't know yet: easy to pass on to OpenStreetMap's mappers (web: the
        // card's "Add the menu"). Only for a mapped place whose details are known: a place from
        // a link or an imported list has none, and its menu may well be mapped. The tag itself
        // decides, not whether it makes a link ("ask at the bar" is the mappers' to fix).
        val canAddMenu = place.osmId != null && place.tags.isNotEmpty() && place.tags["website:menu"] == null &&
            servesFood(place.category)
        HorizontalDivider(Modifier.padding(top = 12.dp))
        PlaceAccessibilitySection(place, extras?.inside) { vm.showPlace(it) }
        remember(place) { admission(place) }?.let { details ->
            val fee = when (details.fee) {
                AdmissionFee.FREE -> stringResource(R.string.admissionFree)
                AdmissionFee.VARIABLE -> stringResource(R.string.admissionVariable)
                AdmissionFee.PAID -> details.charge?.let { stringResource(R.string.admissionPrice, it) }
                    ?: stringResource(R.string.admissionPaid)
                null -> null
            }
            val to = details.link
            val toLabel = to?.let { stringResource(if (it.tickets) R.string.ticketsAt else R.string.checkPrices, it.site) }
            DetailRow(
                R.drawable.ic_info,
                stringResource(R.string.admission),
                listOfNotNull(fee, toLabel).joinToString("\n"),
                actionLabel = toLabel ?: stringResource(R.string.admission),
                onClick = if (to == null) null else ({ runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, to.url.toUri())) } }),
            )
        }
        hours?.let { value ->
            val zone = remember(place.lngLat) { zoneAt(place.lngLat) }
            val opening = vm.openingHours(place, week = true, zone = zone)
            // "open now" where that is known; the value itself always
            if (place.facility?.report?.working != false) openState(vm, opening, zone)?.let { (open, text) ->
                Text(
                    text,
                    Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp).testTag("openState"),
                    color = goodOrBad(open),
                    fontWeight = FontWeight.SemiBold,
                )
            }
            // the week from today on, opened by a tap (web: the `oh-week` details)
            var showWeek by rememberSaveable(place.id) { mutableStateOf(false) }
            val holidays = stringResource(R.string.publicHolidays)
            val closed = stringResource(R.string.closedNow)
            DetailRow(
                R.drawable.ic_clock,
                stringResource(R.string.openingHours),
                remember(value, locale, holidays, closed) { displayHours(value, locale, holidays, closed) },
                onClick = if (opening != null) ({ showWeek = !showWeek }) else null,
            )
            if (opening != null && showWeek) WeekHours(opening.week, zone)
        }
        reservation?.let { url ->
            val label = stringResource(R.string.reserveTable, url.host)
            DetailRow(R.drawable.ic_calendar, label, label, Modifier.testTag("reserveTable")) {
                runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, url.toString().toUri())) }
            }
        }
        for (number in phones.numbers) {
            val formatted = remember(number, locale) { displayPhone(number, locale.country.ifEmpty { "DE" }) }
            val shown = formatted + (phones.source?.let { " · ${it.name}" } ?: "")
            DetailRow(
                R.drawable.ic_phone,
                stringResource(R.string.phone),
                shown,
                onClick = { runCatching { context.startActivity(Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", dialDigits(number), null))) } },
                onLongClick = { copyText(context, number) },
            )
        }
        website?.let { url ->
            DetailRow(R.drawable.ic_globe, stringResource(R.string.website), url.removePrefix("https://").removePrefix("http://").trimEnd('/'), onClick = {
                runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri())) }
            })
        }
        if (menu != null) {
            DetailRow(R.drawable.ic_food, stringResource(R.string.menuLink), stringResource(R.string.menuLink), Modifier.testTag("placeMenu")) {
                runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, menu.toUri())) }
            }
        } else if (canAddMenu) {
            var addingMenu by rememberSaveable(place.id) { mutableStateOf(false) }
            DetailRow(R.drawable.ic_food, stringResource(R.string.menuAdd), stringResource(R.string.menuAdd), Modifier.testTag("addMenu")) { addingMenu = true }
            if (addingMenu) ReportDialog(vm, place.lngLat, place.name, menuFor = place) { addingMenu = false }
        }
        // its plus code, copied by a tap (web: PlaceCard's `place-plus-code`)
        val plusCode = remember(place.lngLat) { plusCodeOf(place.lngLat) }
        val copyPlusCode = stringResource(R.string.copyPlusCode)
        DetailRow(R.drawable.ic_plus_code, stringResource(R.string.plusCode), plusCode, Modifier.testTag("plusCode"), actionLabel = copyPlusCode) {
            copyText(context, plusCode, R.string.plusCodeCopied)
        }
        // what our servers know about it, each as it arrives
        var boardNow by remember { mutableLongStateOf(vm.now()) }
        if (extras != null && isTransitStop(place)) key(place.id, serverUrl) { DepartureBoard(vm, place, serverUrl) }
        // Refresh live readings only while their card is visible.
        val refreshMs = if (isChargingStation(place)) CHARGING_REFRESH_MS else PARKING_REFRESH_MS
        if (extras != null && (isChargingStation(place) || isCarPark(place) || isFuelStation(place) || osmKey(place) != null)) {
            val owner = LocalLifecycleOwner.current
            LaunchedEffect(place.id, owner, osmKey(place), refreshMs) {
                owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                    while (true) {
                        // Coming back to the app can be the first tick in hours. Age the card before waiting for the network.
                        boardNow = vm.now()
                        vm.refreshLive(place)
                        boardNow = vm.now()
                        delay(refreshMs)
                    }
                }
            }
        }
        val occupancy = extras?.live?.occupancy
        remember(occupancy, place, boardNow) { occupancy?.forCard(place, boardNow) }?.let {
            HorizontalDivider(Modifier.padding(top = 12.dp))
            VenueBusyness(it, boardNow)
        }
        // A routine refresh can take a moment. After a missed one, wait for an answer to say "now" again.
        val stale = extras?.live?.requestedAtMs?.let { boardNow - it >= 2 * refreshMs } ?: true
        extras?.live?.charger?.let { loc ->
            HorizontalDivider(Modifier.padding(top = 12.dp))
            ChargingInfo(loc, extras.live.chargerFetched, boardNow, stale)
        }
        extras?.live?.parking?.takeIf { freeLabel(it) != null }?.let { site ->
            HorizontalDivider(Modifier.padding(top = 12.dp))
            ParkingInfo(site, boardNow, extras.live.parkingTypical, stale)
        }
        extras?.live?.takeIf { it.fuel?.prices.orEmpty().isNotEmpty() || it.fuelMax != null }?.let { live ->
            HorizontalDivider(Modifier.padding(top = 12.dp))
            FuelInfo(vm, live.fuel, live.fuelSource, live.fuelMax, boardNow, locale, stale)
        }
        extras?.media?.takeIf { it.photos.isNotEmpty() || it.description != null || it.travel != null }?.let { media ->
            HorizontalDivider(Modifier.padding(top = 12.dp))
            PlaceMediaSection(vm, media, place, extras.server, extras.downloaded != null)
        }
        if (extras?.warnings != null || extras?.forecast != null || extras?.air != null) HorizontalDivider(Modifier.padding(top = 12.dp))
        // the weather: official warnings, the forecast, the air (as the web app's card)
        extras?.warnings?.let { PointWarnings(it, language, zoneAt(place.lngLat)) }
        if (extras != null && !place.isMyLocation) {
            val owner = LocalLifecycleOwner.current
            var at by remember { mutableLongStateOf(vm.now()) }
            LaunchedEffect(place.id, place.lngLat, extras.server, owner) {
                owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                    launch { vm.followPlaceForecast(place, extras.server) }
                    launch { vm.followPlaceAir(place, extras.server) }
                    // An hour can end while the same forecast is still cached.
                    while (true) {
                        at = vm.now()
                        delay(FORECAST_HOUR_MS - at % FORECAST_HOUR_MS)
                    }
                }
            }
            extras.forecast?.let { ForecastSection(it, place.id, zoneAt(place.lngLat), at) }
        }
        extras?.air?.let { AirQualityRow(it, locale, zoneAt(place.lngLat)) }
        // the shops and services inside (web: AtThisPlace)
        extras?.inside?.let { inside ->
            HorizontalDivider(Modifier.padding(top = 12.dp))
            AtThisPlaceSection(vm, place, inside)
        }
        // open reviews, then what to do when the map is wrong (web: PlaceReviews, the card's footer)
        if (extras?.reviews != null || extras?.reviewDone != null) {
            HorizontalDivider(Modifier.padding(top = 12.dp))
            PlaceReviewsSection(vm, place, extras.reviews, extras.reviewDone, extras.server)
        }
        HorizontalDivider(Modifier.padding(top = 12.dp))
        PlaceFooter(vm, place)
        Gap(12.dp)
    }
}

/** Photos, weather, departures and GPS fixes can arrive independently. None changes these buttons. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PlaceActions(vm: AppViewModel, place: Place, entry: SavedPlace?, designingTour: Boolean, serverUrl: String, stops: Int?) {
    val context = LocalContext.current
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        val directions: @Composable RowScope.() -> Unit = {
            OwmIcon(R.drawable.ic_directions, null, size = 18.dp)
            Text(stringResource(R.string.directions), Modifier.padding(start = 8.dp))
        }
        // opened while a trip is planned: a stop of it (web: PlaceCard's "Add stop")
        if (stops != null) {
            Button(onClick = { vm.addCardStop(place) }, Modifier.testTag("addCardStop"), enabled = stops < MAX_STOPS) {
                OwmIcon(R.drawable.ic_plus, null, size = 18.dp)
                Text(stringResource(R.string.addStop), Modifier.padding(start = 8.dp))
            }
            OutlinedButton(
                onClick = { vm.directionsTo(place) },
                Modifier.testTag("directionsButton"),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                content = directions,
            )
        } else {
            Button(onClick = { vm.directionsTo(place) }, Modifier.testTag("directionsButton"), content = directions)
        }
        // the secondary actions share one look: outlined, the saved state in the brand's green
        OutlinedButton(
            onClick = { vm.toggleSaved(place) },
            Modifier.testTag("saveButton"),
            colors = if (entry != null) {
                ButtonDefaults.outlinedButtonColors(containerColor = MaterialTheme.colorScheme.primaryContainer, contentColor = MaterialTheme.colorScheme.onPrimaryContainer)
            } else {
                ButtonDefaults.outlinedButtonColors()
            },
            border = BorderStroke(1.dp, if (entry != null) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.outlineVariant),
        ) {
            OwmIcon(
                if (entry != null) R.drawable.ic_star_filled else R.drawable.ic_star,
                null,
                Modifier.testTag(if (entry != null) "starFilled" else "starEmpty"),
                size = 18.dp,
                tint = if (entry != null) MaterialTheme.colorScheme.primary else LocalContentColor.current,
            )
            Text(stringResource(if (entry != null) R.string.saved else R.string.save), Modifier.padding(start = 8.dp))
        }
        val shared = if (place.approximate && place.address == null) {
            place.copy(address = stringResource(R.string.importRoughAddress))
        } else place
        // an icon: with its word the row didn't fit large fonts and was cut off
        OutlinedIconButton(
            onClick = {
                val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, placeShareText(serverUrl, shared))
                context.startActivity(Intent.createChooser(send, null))
            },
            Modifier.size(40.dp),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            OwmIcon(R.drawable.ic_share, stringResource(R.string.share), size = 18.dp)
        }
    }
    LabelChips(vm, place, entry)
    // what the web app offers on its cards and its map menu at a spot
    FlowRow(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        AssistChip(
            onClick = { vm.openStreetPhotos(place.lngLat, place.name.takeUnless { place.isPin }) },
            label = { Text(stringResource(R.string.streetPhotos)) },
            leadingIcon = { OwmIcon(R.drawable.ic_camera, null, size = 18.dp) },
            modifier = Modifier.testTag("streetChip"),
        )
        if (isTourGoal(place.category)) {
            AssistChip(
                onClick = { vm.designTourTo(if (designingTour) null else place) },
                label = { Text(stringResource(R.string.designTourAction)) },
                leadingIcon = { OwmIcon(R.drawable.ic_mountain, null, size = 18.dp) },
                modifier = Modifier.testTag("tourChip"),
            )
        }
        AssistChip(
            onClick = { vm.showReach(place) },
            label = { Text(stringResource(R.string.reachable)) },
            leadingIcon = { OwmIcon(R.drawable.ic_timer, null, size = 18.dp) },
            modifier = Modifier.testTag("reachChip"),
        )
        if (place.isPin || isCarPark(place)) {
            AssistChip(
                onClick = { vm.parkHere(place.lngLat) },
                label = { Text(stringResource(R.string.parkedHere)) },
                leadingIcon = { OwmIcon(R.drawable.ic_parking, null, size = 18.dp) },
                modifier = Modifier.testTag("parkedHere"),
            )
        }
        // a spot or a house without a place: the one the user looks for may be missing (web:
        // PlaceCard's "Add a place here")
        if (place.isPin || place.category == "place=house" || place.category?.startsWith("building=") == true) {
            AssistChip(
                onClick = { vm.openAddPlace(place.lngLat) },
                label = { Text(stringResource(R.string.addPlaceHere)) },
                leadingIcon = { OwmIcon(R.drawable.ic_plus, null, size = 18.dp) },
                modifier = Modifier.testTag("addPlaceChip"),
            )
        }
        if (place.isPin) {
            AssistChip(
                onClick = { vm.directionsFrom(place) },
                label = { Text(stringResource(R.string.directionsFromHere)) },
                leadingIcon = { OwmIcon(R.drawable.ic_depart, null, size = 18.dp) },
                modifier = Modifier.testTag("fromHereChip"),
            )
            AssistChip(
                onClick = { vm.startMeasure(place.lngLat) },
                label = { Text(stringResource(R.string.measureDistance)) },
                leadingIcon = { OwmIcon(R.drawable.ic_ruler, null, size = 18.dp) },
                modifier = Modifier.testTag("measureChip"),
            )
        }
    }
}

@Composable
private fun DetailRow(
    @DrawableRes icon: Int,
    label: String,
    value: String,
    modifier: Modifier = Modifier,
    actionLabel: String = label,
    onLongClick: (() -> Unit)? = null,
    onClick: (() -> Unit)?,
) {
    Row(
        modifier.fillMaxWidth()
            .then(
                when {
                    onClick != null && onLongClick != null -> Modifier.combinedClickable(
                        role = Role.Button,
                        onClickLabel = actionLabel,
                        onLongClickLabel = stringResource(R.string.copyPhone),
                        onLongClick = onLongClick,
                        onClick = onClick,
                    )
                    onClick != null -> Modifier.clickable(role = Role.Button, onClickLabel = actionLabel, onClick = onClick)
                    else -> Modifier
                },
            )
            .heightIn(min = 48.dp).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        OwmIcon(icon, label)
        Text(value, Modifier.padding(start = 16.dp), color = if (onClick != null) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface)
    }
}

/** Puts a detail (a phone number, the plus code) on the clipboard; Android 13 on says so itself. */
private fun copyText(context: Context, text: String, @StringRes copied: Int = R.string.copied) {
    val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return
    clipboard.setPrimaryClip(ClipData.newPlainText(text, text))
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) Toast.makeText(context, copied, Toast.LENGTH_SHORT).show()
}

/** The list, filter chips and map all follow the clock only with "Open now". */
@Composable
internal fun UiState.rememberCategoryBase(vm: AppViewModel): List<Place> {
    val now = if (nearbyHours == NearbyHours.Now) vm.currentMinute() else null
    return remember(categoryPlaces, nearbyHours, now, chargerFilters, categories) { categoryFilterBase(now ?: vm.now()) }
}

@Composable
private fun CategoryPanel(vm: AppViewModel, ui: UiState, fix: Fix?, server: String) {
    val base = ui.rememberCategoryBase(vm)
    val shown = ui.categoryShown(base)
    val live = remember(ui.categoryLive, ui.chargerFilters) { ui.categoryLive.counts(ui.chargerFilters) }
    val locale = Locale.forLanguageTag(vm.strings.locale)
    // the live counts and prices asked again every two minutes while the list is looked at
    val owner = LocalLifecycleOwner.current
    // The first list may still be waiting for those same live feeds.
    LaunchedEffect(ui.categoryPlaces, ui.categoryLoad, ui.categoryFromPhone, owner) {
        if (ui.categoryLoad != Load.DONE || ui.categoryFromPhone || ui.categoryPlaces.isEmpty()) return@LaunchedEffect
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                // back in the foreground after a while: at once, not up to two minutes later
                delay((PARKING_REFRESH_MS - vm.categoryLiveAgeMs()).coerceAtLeast(0))
                vm.refreshCategoryLive()
            }
        }
    }
    Column {
        // the chosen categories (one or more: their chips below; web: CategoryPanel.tsx)
        val title = ui.categories.map { label(it) }.joinToString(", ").ifEmpty { stringResource(R.string.nearby) }
        PanelHeader(title, onBack = { vm.back() })
        // around what: a place (and the distances from it), or where the map looks
        val near = ui.near
        // (no category chosen: the title says "Nearby" already)
        if (ui.categoryLoad != Load.IDLE && (near != null || ui.categories.isNotEmpty())) Text(
            if (near != null) nearbyTitle(near) else stringResource(R.string.nearby),
            Modifier.padding(start = 56.dp, end = 16.dp).testTag("categoryNear"),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        when (ui.categoryLoad) {
            Load.LOADING -> StatusRow(stringResource(R.string.searching), loading = true)
            Load.ERROR -> {
                StatusRow(ui.failed(R.string.searchError), onRetry = { vm.retryCategory() })
                if (ui.searchNeedsRegion) OfflineMapsLink(vm)
            }
            Load.DONE -> when {
                ui.categories.isEmpty() -> StatusRow(stringResource(R.string.chooseCategory))
                shown.isEmpty() -> StatusRow(stringResource(if (ui.nearbyHours != null) R.string.noKnownOpen else R.string.noneInView))
                ui.categoryFromPhone -> OfflineHint()
            }
            Load.IDLE -> if (!ui.categoryMoved) StatusRow(stringResource(R.string.nearbyZoomIn))
        }
        CategoryFilters(vm, ui, base)
        // words of the search OpenStreetMap can't answer ("cheap"): said, not ignored
        for (note in ui.nearbyAsk?.notes.orEmpty()) Text(
            stringResource(note.text),
            Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("askNote"),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        val language = vm.strings.language
        val media = rowMedia(vm, shown, server)
        LazyColumn(Modifier.testTag("categoryResults")) {
            items(shown, key = { it.id }) { place ->
                val extra = media[place.id]
                val kind = if (place.facility?.kind == "drinking_water") stringResource(R.string.facilityWater) else kindLabel(place.category, language)
                // what it is (web: CategoryPanel.tsx `detail`), and Wikidata's line unless it says the same
                val detail = listOfNotNull(kind, hotelLabel(place), cuisineLabel(place.tags["cuisine"], language)).joinToString(" · ")
                val summary = extra?.summary?.takeIf { !it.equals(kind, ignoreCase = true) }
                // (rows fade in as results arrive, and slide when the list changes)
                Box(Modifier.animateItem()) {
                    PlaceRow(
                        place,
                        // its own kind's icon: a drugstore among the pharmacies isn't one
                        placeIcon(place, (categoryOf(place, ui.categories) ?: ui.categories.firstOrNull())?.icon ?: R.drawable.ic_pin),
                        onClick = { vm.showPlace(place) },
                        // from where the list was searched, as it is ordered (web: the search centre)
                        trailing = (near?.lngLat ?: ui.categoryAt ?: fix?.lngLat)?.let { displayDistance(distanceM(it, place.lngLat), locale) },
                        action = extra?.thumb?.let { path -> { RowThumb(vm, path, server) } },
                        extra = {
                            summary?.let { Text(it, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.testTag("rowSummary")) }
                            if (detail.isNotEmpty()) Text(detail, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            place.facility?.let { f ->
                                val line = facilityLine(f)
                                if (line.isNotEmpty()) Text(line, style = MaterialTheme.typography.bodySmall)
                            }
                            if (ui.nearbyHours !is NearbyHours.At && place.facility?.report?.working != false) openState(vm, vm.openingHours(place), zoneAt(place.lngLat))?.let { (open, text) ->
                                Text(text, style = MaterialTheme.typography.bodyMedium, color = goodOrBad(open))
                            }
                            live[place.id]?.let { LiveBadge(it) }
                            ResultRating(ui.categoryRatings[place.id])
                            ui.categoryFuel[place.id]?.let { FuelPriceBadge(it, locale) }
                        },
                    )
                }
            }
            // the thumbnails' source, and each one's author and licence a tap away
            val credited = shown.mapNotNull { p -> media[p.id]?.takeIf { it.thumb != null && it.credit != null }?.let { p to it } }
            if (credited.isNotEmpty()) item(key = "photoCredit") { PhotoCredits(credited) }
            // every price in the list names its source (§ 7 MTSKraftV); the card adds the station's
            val credits = shown.mapNotNull { it.facility?.credit }.distinct()
            if (credits.isNotEmpty()) item(key = "facilityCredits") {
                Text(licensed(credits.joinToString(" · ")), Modifier.padding(16.dp), style = MaterialTheme.typography.bodySmall)
            }
            val fuelSources = shown.mapNotNull { ui.categoryFuel[it.id]?.source }.distinct()
            if (fuelSources.isNotEmpty()) item(key = "fuelSource") { FuelListSource(fuelSources) }
            val parkingCredits = shown.mapNotNull { live[it.id]?.takeIf { c -> c.parking }?.source }.distinct()
            if (parkingCredits.isNotEmpty()) item(key = "parkingSource") { ParkingListSource(parkingCredits) }
            // the charging counts and the feeds' own stations name their publishers once (the
            // BFE's terms ask for it), also without a live count
            val chargingSources = shown.mapNotNull { live[it.id]?.takeIf { c -> !c.parking }?.source } +
                shown.mapNotNull { feedSourceOf(it.id) }
            if (chargingSources.isNotEmpty()) item(key = "chargingSource") { ChargingListSource(chargingSources) }
        }
    }
}

/**
 * Pictures and one-liners for the first rows that have a Wikidata item, article or photo (web:
 * CategoryPanel.tsx `useRowMedia`): at most [MAX_ROW_MEDIA] requests, none for a row asked before.
 */
@Composable
private fun rowMedia(vm: AppViewModel, shown: List<Place>, server: String): Map<String, RowMedia> {
    val wanted = rowMediaWanted(shown) { it.tags }
    val ids = wanted.map { it.id }
    // (another server signs its own thumbnail paths: start over with it)
    val media = remember(server) { mutableStateMapOf<String, RowMedia>() }
    LaunchedEffect(ids, server) {
        // (an incomplete answer is asked again when its row comes back: the view model didn't keep it)
        for (p in wanted) if (media[p.id]?.incomplete != false) launch { vm.rowMedia(p, server)?.let { media[p.id] = it } }
    }
    // only the rows asked for now (after a filter came and went, not the 8 of before as well)
    return ids.mapNotNull { id -> media[id]?.let { id to it } }.toMap()
}

/**
 * Under a list with thumbnails: where they are from, and on a tap each one's author and licence,
 * opening its page (web: CategoryPanel.tsx `PhotoCredits`).
 */
@Composable
private fun PhotoCredits(credited: List<Pair<Place, RowMedia>>) {
    val context = LocalContext.current
    var open by rememberSaveable { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().testTag("nearbyPhotoCredit")) {
        Text(
            stringResource(R.string.nearbyPhotoCredit),
            Modifier.fillMaxWidth().clickable(role = Role.Button) { open = !open }.heightIn(min = 48.dp).padding(horizontal = 16.dp, vertical = 12.dp),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (open) for ((place, m) in credited) {
            val url = m.sourceUrl
            Text(
                licensed("${place.name.take(60)}: ${m.credit}"),
                Modifier.fillMaxWidth().then(if (url != null) Modifier.clickable(role = Role.Button) { openPage(context, url) } else Modifier)
                    .heightIn(min = 40.dp).padding(horizontal = 16.dp, vertical = 8.dp),
                style = MaterialTheme.typography.bodySmall,
                color = if (url != null) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/** A row's photo (56 dp, cropped square); its credit is under the list. Nothing while it loads or when it fails. */
@Composable
private fun RowThumb(vm: AppViewModel, path: String, server: String) {
    val px = with(LocalDensity.current) { 56.dp.roundToPx() }
    val image by key(server, path, px) {
        produceState<ImageBitmap?>(null) { value = vm.photo(path, px, server)?.asImageBitmap() }
    }
    image?.let {
        Image(it, null, Modifier.padding(start = 12.dp).size(56.dp).clip(MaterialTheme.shapes.small).testTag("rowThumb"), contentScale = ContentScale.Crop)
    }
}

/**
 * Over the list: opening hours, the charging list's plug and power filters (only those some station
 * of the list has, and those switched on), and "Search this area" once the map was moved.
 */
@Composable
private fun CategoryFilters(vm: AppViewModel, ui: UiState, base: List<Place>) {
    Column {
        if (ui.categoryMoved) {
            TextButton(onClick = { vm.searchThisArea() }, modifier = Modifier.padding(horizontal = 8.dp).testTag("searchThisArea")) {
                OwmIcon(R.drawable.ic_search, null, size = 18.dp)
                Text(stringResource(R.string.searchThisArea), Modifier.padding(start = 8.dp))
            }
        }
        if (ui.categoryLoad == Load.IDLE) return@Column
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            NearbyHoursChips(ui.nearbyHours, (ui.categoryAt ?: ui.near?.lngLat)?.let(::zoneAt) ?: REGION_ZONE, vm::setNearbyHours)
            // what the search asked for ("Pizza", "Outdoor seating"), each on or off
            val ask = ui.nearbyAsk
            if (ask != null) {
                if (ask.cuisine != null) FilterChip(
                    selected = ask.cuisineOn,
                    onClick = { vm.toggleAsk(null) },
                    label = { Text(ask.cuisineLabel) },
                    modifier = Modifier.testTag("askCuisine"),
                )
                for (f in ask.filters.filter { it != Filter.OPEN }) FilterChip(
                    selected = f !in ask.off,
                    onClick = { vm.toggleAsk(f) },
                    label = { Text(stringResource(f.label)) },
                    modifier = Modifier.testTag("askFilter_${f.name}"),
                )
            }
            // the categories, each on or off (web: `toggleCategory`); one asked for by a word
            // in the search ("Metzger") has no chip of its own: it comes first while chosen
            for (c in ui.categories.filter { it.searchOnly } + Category.entries.filter { !it.searchOnly }) {
                FilterChip(
                    selected = c in ui.categories,
                    onClick = { vm.toggleCategory(c) },
                    label = { Text(label(c)) },
                    leadingIcon = { OwmIcon(c.icon, null, size = 18.dp) },
                    modifier = Modifier.testTag("categoryChip_$c"),
                )
            }
        }
        if (Category.CHARGING in ui.categories) Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            val prefs by vm.prefs.collectAsStateWithLifecycle()
            prefs.vehicle?.takeIf { it.electric }?.let { car ->
                val fits = car.plugs.map { it.filter }.toSet()
                val on = ui.chargerFilters == fits
                FilterChip(
                    selected = on,
                    onClick = { vm.setChargerFilters(if (on) emptySet() else fits) },
                    label = { Text(stringResource(R.string.chargerFits, car.name)) },
                    modifier = Modifier.testTag("charger_own"),
                )
            }
            for (filter in ChargerFilter.entries) {
                val on = filter in ui.chargerFilters
                if (!on && ui.categoryPlaces.none { hasChargerData(it.tags, filter) }) continue
                FilterChip(
                    selected = on,
                    onClick = { vm.toggleChargerFilter(filter) },
                    label = { Text(stringResource(filter.label)) },
                    modifier = Modifier.testTag("charger_${filter.name.lowercase()}"),
                )
            }
        }
        NearbyFilterChips(vm, ui, base)
    }
}

/** A tag chip's name ("Vegan", "Museum", "Pizza"); null: none in the user's language. */
@Composable
private fun nearbyFilterLabel(filter: NearbyFilter, language: String): String? = when (filter.group) {
    FilterGroup.KIND -> kindLabel("x=${filter.value}", language)
    FilterGroup.CUISINE -> cuisineLabel(filter.value, language)
    FilterGroup.ATTR -> when (NearbyAttr.entries.firstOrNull { it.name == filter.value }) {
        NearbyAttr.VEGETARIAN -> stringResource(R.string.filterVegetarian)
        NearbyAttr.VEGAN -> stringResource(R.string.filterVegan)
        NearbyAttr.GLUTEN_FREE -> stringResource(R.string.filterGlutenFree)
        NearbyAttr.OUTDOOR -> stringResource(R.string.filterOutdoor)
        NearbyAttr.WHEELCHAIR -> stringResource(R.string.filterWheelchair)
        NearbyAttr.TAKEAWAY -> stringResource(R.string.filterTakeaway)
        NearbyAttr.FREE -> stringResource(R.string.filterFree)
        null -> null
    }
}

/**
 * "Nearest first" where the list puts notable places first, and chips made from the tags of the
 * places it found (web: CategoryPanel.tsx `nearby-filters`; core/model/NearbyRank.kt).
 */
@Composable
private fun NearbyFilterChips(vm: AppViewModel, ui: UiState, base: List<Place>) {
    val language = vm.strings.language
    val ask = ui.nearbyAsk
    val options = remember(base, ui.nearbyFilters, language, ask) {
        // not a second chip for what the search asked ("Vegan" twice), its own one on or off
        val asked = ask?.filters.orEmpty().map { NearbyFilter(FilterGroup.ATTR, it.name) } +
            listOfNotNull(ask?.cuisine?.let { NearbyFilter(FilterGroup.CUISINE, it.id) })
        filterOptions(base, ui.nearbyFilters) { f ->
            f.group != FilterGroup.KIND || kindLabel("x=${f.value}", language) != null
        }.filter { it.filter !in asked || it.filter in ui.nearbyFilters }
    }
    if (!ui.categoryRanked && options.isEmpty()) return
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp).testTag("nearbyFilters"),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (ui.categoryRanked) FilterChip(
            selected = ui.nearestFirst,
            onClick = { vm.setNearestFirst(!ui.nearestFirst) },
            label = { Text(stringResource(R.string.sortNearest)) },
            modifier = Modifier.testTag("nearestFirst"),
        )
        for (o in options) {
            val label = nearbyFilterLabel(o.filter, language) ?: continue
            FilterChip(
                selected = o.filter in ui.nearbyFilters,
                onClick = { vm.toggleNearbyFilter(o.filter) },
                label = { Text(label) },
                modifier = Modifier.testTag("nearbyFilter_${o.filter.group.name.lowercase()}_${o.filter.value}"),
            )
        }
    }
}

/**
 * The list keeps its scroll position, and the compared departures their times, while a preview
 * takes its place on the map: a phone shows that one in the sheet, so the panel starts anew there.
 */
internal class StepsState(val route: Route) {
    val list = LazyListState()
    var index by mutableStateOf<Int?>(null)
    val step get() = index?.let { route.maneuvers[it] }
    val point get() = step?.let { route.shape.getOrNull(it.beginShapeIndex) }

    /** The departure the later estimates were requested from, even as Leave now advances. */
    var departure by mutableStateOf<Long?>(null)
    var comparing by mutableStateOf(false)

    /** A missing key is still loading. Keep each answer at its original departure time. */
    val later = mutableStateMapOf<Long, DepartureEstimate>()
    var attempt by mutableIntStateOf(0)
        private set

    val canRetry: Boolean get() {
        val start = departure ?: return false
        return later.containsValue(DepartureEstimate.Failed) && laterDepartureTimes(start).all { it in later }
    }

    fun retryFailed() {
        if (!canRetry) return
        later.entries.removeAll { it.value == DepartureEstimate.Failed }
        attempt++
    }
}

/** The server to ask for later departures of the selected drive; null where they can't be compared. */
private fun departureServer(ui: UiState, prefs: Prefs): String? {
    val route = ui.route ?: return null
    return ui.routeServer?.takeIf {
        it == prefs.serverUrl && !ui.offline && ui.routeLoad == RouteLoad.READY && ui.activeTrack == null &&
            route.mode.motorised && !route.onPhone && !route.timeRestricted && !route.passesClosure && !route.trafficIncomplete &&
            (ui.linkOptions ?: prefs.routing).canCompareDepartures() && ui.via.none { it.visit?.isFixed == true }
    }
}

/** Asks for the later departures once they are wanted. Leaving Steps cancels it, previewing a turn doesn't. */
@Composable
internal fun LoadLaterDepartures(vm: AppViewModel, steps: StepsState, ui: UiState, prefs: Prefs) {
    val server = departureServer(ui, prefs) ?: return
    val departure = steps.departure ?: return
    // Keep estimates at the departures we asked for. Once the first is due, only a new
    // tap starts another comparison, even if the app was in the background until then.
    if (steps.route.departAt == null && vm.currentMinute() >= laterDepartureTimes(departure).first()) {
        SideEffect {
            steps.comparing = false
            steps.departure = null
            steps.later.clear()
        }
        return
    }
    LaunchedEffect(steps, server, departure, steps.attempt) {
        // Coming back online can restart the effect. Keep the rows already answered.
        val pending = laterDepartureTimes(departure).filterNot { it in steps.later }
        vm.laterDepartures(server, ui.linkOptions ?: prefs.routing, pending, ui.route?.nearbyStops ?: steps.route.nearbyStops) { at, estimate ->
            steps.later[at] = estimate
        }
    }
}

@Composable
private fun StepsPanel(vm: AppViewModel, steps: StepsState, ui: UiState, prefs: Prefs, legs: List<LegLabel>) {
    val strings = vm.strings
    val locale = Locale.forLanguageTag(strings.locale)
    val route = steps.route
    val photos = !ui.offline && prefs.serverUrl.isNotEmpty()
    // The same roads and turns, with the times as they are now.
    val drive = ui.route ?: route
    val endNote = route.destinationGapM(ui.to)?.let { stringResource(R.string.routeEndsShort, displayDistance(it, locale)) }
    fun stepInstruction(index: Int): String {
        val m = route.maneuvers[index]
        if (index == route.maneuvers.lastIndex && m.isArrival && endNote != null) return endNote
        return tidyInstruction(withOneLanguage(m.instruction, m.streetNames, strings.language), strings.language)
    }

    val index = steps.index
    val step = steps.step
    val at = steps.point
    if (index != null && step != null && at != null) {
        Column(Modifier.verticalScroll(rememberScrollState()).testTag("stepPreview")) {
            PanelHeader(stringResource(R.string.stepNumber, index + 1, route.maneuvers.size), onBack = { steps.index = null }) {
                for (delta in listOf(-1, 1)) {
                    val next = route.maneuvers.getOrNull(index + delta)
                    IconButton(
                        onClick = { steps.index = index + delta },
                        enabled = next != null && next.beginShapeIndex in route.shape.indices,
                    ) {
                        if (delta < 0) OwmIcon(R.drawable.ic_chevron_left, stringResource(R.string.previousStep))
                        else OwmIcon(R.drawable.ic_chevron_right, stringResource(R.string.nextStep))
                    }
                }
            }
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                OwmIcon(maneuverIcon(step.type, step.driveOnLeft), null, size = 40.dp, tint = MaterialTheme.colorScheme.primary)
                Column(Modifier.weight(1f).padding(start = 16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(stepInstruction(index), style = MaterialTheme.typography.titleMedium)
                    if (step.lengthM > 0) Text(
                        stringResource(R.string.stepLength, displayDistance(step.lengthM, locale)),
                        color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium,
                    )
                    if (photos) AssistChip(
                        onClick = { vm.openStreetPhotos(at) },
                        label = { Text(stringResource(R.string.streetPhotos)) },
                        leadingIcon = { OwmIcon(R.drawable.ic_camera, null, size = 18.dp) },
                        modifier = Modifier.testTag("streetChip"),
                    )
                }
            }
        }
        return
    }
    Column {
        PanelHeader(stringResource(R.string.steps), onBack = { vm.back() })
        LazyColumn(Modifier.testTag("steps"), state = steps.list) {
            if (departureServer(ui, prefs) != null) item {
                Column(Modifier.padding(horizontal = 16.dp)) {
                    val departure = drive.departAt ?: vm.currentMinute()
                    DisclosureChip(
                        stringResource(R.string.compareDepartures), steps.comparing,
                        onClick = {
                            if (steps.departure == null) steps.departure = departure
                            if (!steps.comparing) steps.retryFailed()
                            steps.comparing = !steps.comparing
                        },
                        modifier = Modifier.testTag("compareDepartures"),
                        icon = R.drawable.ic_clock, chevron = true, wrapLabel = true,
                    )
                    val start = steps.departure
                    if (steps.comparing && start != null) {
                        val later = steps.later
                        val stayS = staysS(ui.visits(prefs)).sum()
                        DepartureRow(drive, departure, DepartureEstimate.Duration(drive.timeS), strings, stayS, selected = true)
                        for (at in laterDepartureTimes(start)) {
                            DepartureRow(drive, at, later[at], strings, stayS)
                        }
                        if (steps.canRetry) TextButton(onClick = steps::retryFailed) {
                            Text(stringResource(R.string.tryAgain))
                        }
                        Text(
                            stringResource(R.string.departureEstimatesNote), Modifier.padding(vertical = 8.dp),
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        HorizontalDivider()
                    }
                }
            }
            itemsIndexed(route.maneuvers) { i, m ->
                val mapped = m.beginShapeIndex in route.shape.indices
                Row(
                    Modifier.fillMaxWidth().clickable(enabled = mapped, role = Role.Button, onClickLabel = stringResource(R.string.previewStep)) {
                        vm.onMapMovedByUser()
                        vm.setCollapsed(false)
                        steps.index = i
                    }.heightIn(min = 48.dp).padding(start = 16.dp, end = 8.dp, top = 10.dp, bottom = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    OwmIcon(maneuverIcon(m.type, m.driveOnLeft), null, size = 26.dp)
                    val leg = if (m.isArrival) legs.getOrNull((m.stop ?: legs.size) - 1) else null
                    val instruction = stepInstruction(i)
                    Column(Modifier.weight(1f).padding(horizontal = 16.dp)) {
                        Text(if (leg == null) instruction else "${instruction.removeSuffix(".")} · ${leg.destination}")
                        leg?.durationFrom?.let { Text(it, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelLarge) }
                    }
                    if (m.lengthM > 0) Text(displayDistance(m.lengthM, locale), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                    if (mapped) OwmIcon(R.drawable.ic_chevron_right, null, Modifier.padding(start = 4.dp), size = 18.dp)
                }
                HorizontalDivider(Modifier.padding(start = 58.dp))
            }
        }
    }
}

@Composable
private fun DepartureRow(
    route: Route, at: Long, estimate: DepartureEstimate?, strings: AppStrings, stayS: Int, selected: Boolean = false,
) {
    val context = LocalContext.current
    val color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface
    Row(Modifier.fillMaxWidth().padding(vertical = 5.dp).semantics(mergeDescendants = true) {}) {
        val seconds = (estimate as? DepartureEstimate.Duration)?.seconds
        val span = if (seconds == null) stringResource(R.string.departAt, localClock(context, at, route.startZone))
        else clockSpan(context, at, route.startZone, at + ((seconds + stayS) * 1000).toLong(), route.endZone)
        Text(span, Modifier.weight(1f), color = color)
        val duration = when (estimate) {
            null -> stringResource(R.string.loading)
            DepartureEstimate.Unavailable -> stringResource(R.string.noDepartureEstimate)
            DepartureEstimate.Failed -> stringResource(R.string.stateFailed)
            is DepartureEstimate.Duration -> formatDuration(estimate.seconds, strings)
        }
        // A long translated error must leave room for the departure time.
        val width = if (estimate == DepartureEstimate.Failed) Modifier.weight(1.5f) else Modifier
        Text(duration, width, color = color, fontWeight = FontWeight.Medium, textAlign = TextAlign.End)
    }
}

@Composable
private fun EventPanel(vm: AppViewModel, event: TrafficEvent, load: Load) {
    Column(Modifier.verticalScroll(rememberScrollState()).testTag("eventPanel")) {
        PanelHeader(eventHeading(event, vm.strings), onBack = { vm.back() })
        EventDetails(event, load, vm.strings, Modifier.padding(horizontal = 16.dp))
        Gap(16.dp)
    }
}

/** A traffic event's heading: what it is, or "Traffic". */
@Composable
internal fun eventHeading(event: TrafficEvent, strings: AppStrings): String =
    eventTitle(event, strings).ifBlank { stringResource(R.string.traffic) }

/** What is known of a traffic event, under its heading (the panel; the card while navigating). */
@Composable
internal fun EventDetails(event: TrafficEvent, load: Load, strings: AppStrings, modifier: Modifier = Modifier) {
    val locale = Locale.forLanguageTag(strings.locale)
    Column(modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        listOfNotNull(event.road, event.direction).joinToString(" · ").takeIf { it.isNotEmpty() }?.let {
            Text(it, style = MaterialTheme.typography.titleSmall)
        }
        // in force now or later, the speeds, the cause (web: TrafficLayer.tsx `eventPopup`)
        val facts = listOfNotNull(
            stringResource(if (event.active) R.string.activeNow else R.string.scheduled),
            event.averageSpeedKph?.takeIf { it > 0 }?.let { stringResource(R.string.avgSpeed, it) },
            event.delayMinutes?.takeIf { it > 0 }?.let { stringResource(R.string.delay, it) },
            event.maxSpeedKph?.takeIf { it > 0 }?.let { stringResource(R.string.maxSpeed, it) },
            event.cause?.let { code -> eventCause(code)?.let { stringResource(causeLabel(it)) } ?: humanizeCode(code) },
            stringResource(R.string.trafficAdvisory).takeIf { event.advisory },
        )
        Text(facts.joinToString(" · "), Modifier.testTag("eventFacts"), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
        when {
            event.blocking -> Text(stringResource(R.string.blocksRoute), color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.SemiBold)
            event.penalized -> Text(stringResource(R.string.penalizedRoute), color = MaterialTheme.colorScheme.onSurfaceVariant)
            event.notPlaced -> Text(stringResource(R.string.notPlacedRoute), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        // texts of the road authorities' feeds: plain text, never markup
        for (line in event.description.take(8)) Text(line, style = MaterialTheme.typography.bodyMedium)
        if (event.startsAt != null || event.endsAt != null) {
            val zone = event.geometry.points.firstOrNull()?.let(::zoneAt) ?: REGION_ZONE
            val ends = listOf(event.startsAt, event.endsAt)
            val times = ends.joinToString(" – ") { it?.let { iso -> eventTime(iso, locale, zone) }.orEmpty() }
            Text(
                if (ends.any { iso -> parseTime(iso)?.let { isElsewhere(it, zone) } == true }) stringResource(R.string.localTime, times) else times,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        when (load) {
            Load.LOADING -> StatusRow(stringResource(R.string.loading), loading = true)
            Load.ERROR -> Text(stringResource(R.string.trafficEventGone), color = MaterialTheme.colorScheme.onSurfaceVariant)
            else -> Unit
        }
        if (event.source.isNotEmpty()) {
            val ago = event.updatedAt?.let { formatAgo(it, System.currentTimeMillis()) }
            Text(
                listOfNotNull(stringResource(R.string.reportedBy, sourceName(event.source)), ago?.let { stringResource(R.string.lastUpdate, it) }).joinToString(" · "),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

internal fun causeLabel(cause: EventCause): Int = when (cause) {
    EventCause.MAINTENANCE -> R.string.causeMaintenance
    EventCause.CONSTRUCTION -> R.string.causeConstruction
    EventCause.ACCIDENT -> R.string.causeAccident
    EventCause.EVENT -> R.string.causeEvent
    EventCause.DAMAGE -> R.string.causeDamage
    EventCause.OBSTRUCTION -> R.string.causeObstruction
    EventCause.WEATHER -> R.string.causeWeather
}

/** "Fri 4 Dec, 10:00" where it happens (with the year when it is another; web: `formatDateTime`). */
private fun eventTime(iso: String, locale: Locale, zone: ZoneId): String = runCatching {
    val at = java.time.OffsetDateTime.parse(iso).atZoneSameInstant(zone)
    val pattern = if (at.year == java.time.LocalDate.now().year) "EEE d MMM, HH:mm" else "EEE d MMM yyyy, HH:mm"
    at.format(java.time.format.DateTimeFormatter.ofPattern(pattern, locale))
}.getOrDefault("")

/** The publisher behind a traffic source id (docs/data-sources/traffic.md). */
private fun sourceName(id: String): String = when (id) {
    "attiki-odos" -> "Attiki Odos"
    "vegvesen-flow" -> "Statens vegvesen"
    "autobahn" -> "Autobahn GmbH"
    "ndw-speed", "ndw-traveltime", "ndw-closures", "ndw-bridges" -> "NDW"
    "cita", "cita-flow" -> "CITA"
    "verkeerscentrum" -> "Vlaams Verkeerscentrum"
    "gipod" -> "GIPOD"
    "bw-roadworks", "bw-incidents" -> "MobiData BW"
    "berlin" -> "Verkehrsinformationszentrale Berlin"
    "hamburg" -> "Polizei Hamburg"
    "hamburg-flow" -> "Stadt Hamburg"
    "miv" -> "Meten-in-Vlaanderen"
    "dgt" -> "DGT"
    "bison-fute", "bison-fute-flow" -> "Bison Futé"
    "bordeaux-flow" -> "Bordeaux Métropole"
    "rennes-flow" -> "Rennes Métropole"
    "strasbourg-flow" -> "Eurométropole de Strasbourg"
    "charente-maritime" -> "Département de la Charente-Maritime"
    "zagreb" -> "Grad Zagreb"
    "digitraffic", "digitraffic-tms" -> "Fintraffic"
    "eismoinfo", "eismoinfo-flow" -> "Via Lietuva"
    "vegagerdin" -> "Vegagerðin"
    "a22" -> "Autostrada del Brennero"
    "barcelona-flow" -> "Ajuntament de Barcelona"
    "madrid-flow" -> "Ayuntamiento de Madrid"
    "sct" -> "Servei Català de Trànsit"
    "saxony" -> "Baustelleninformationssystem Sachsen"
    "brandenburg" -> "Landesbetrieb Straßenwesen Brandenburg"
    "bologna" -> "Comune di Bologna, Settore Mobilità"
    "copenhagen" -> "Københavns Kommune"
    "dortmund" -> "Stadt Dortmund"
    "madrid-works" -> "Ayuntamiento de Madrid"
    "paris" -> "Ville de Paris"
    "pch" -> "Administration des ponts et chaussées"
    "salzburg" -> "Stadt Salzburg"
    "south-tyrol" -> "Provincia autonoma di Bolzano / Autonome Provinz Bozen"
    "vegvesen" -> "Statens vegvesen"
    "wales" -> "Traffic Wales © Crown copyright"
    "zurich" -> "Tiefbauamt Kanton Zürich"
    "schleswig-holstein" -> "LBV.SH"
    else -> id
}

/**
 * The server address with its Save button. A refused address is said under the field, not in a
 * snackbar: the snackbar sits at the bottom edge, where the Save button is after scrolling to it,
 * and would cover it while the address is corrected.
 */
@Composable
fun ServerField(initial: String, onSave: (String) -> Boolean) {
    val text = remember(initial) { androidx.compose.runtime.mutableStateOf(initial) }
    val invalid = remember(initial) { androidx.compose.runtime.mutableStateOf(false) }
    val keyboard = LocalSoftwareKeyboardController.current
    val invalidText = stringResource(R.string.serverInvalid)
    val save = {
        keyboard?.hide()
        invalid.value = !onSave(text.value)
    }
    Column(Modifier.padding(horizontal = 16.dp)) {
        OutlinedTextField(
            value = text.value,
            onValueChange = {
                text.value = it.take(200)
                invalid.value = false
            },
            modifier = Modifier.fillMaxWidth().testTag("serverField")
                .semantics { if (invalid.value) error(invalidText) },
            label = { Text(stringResource(R.string.serverAddress)) },
            placeholder = { Text("https://maps.example.org") },
            singleLine = true,
            isError = invalid.value,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done, autoCorrectEnabled = false, keyboardType = androidx.compose.ui.text.input.KeyboardType.Uri),
            keyboardActions = KeyboardActions(onDone = { save() }),
        )
        if (invalid.value) {
            Text(
                invalidText,
                Modifier.padding(top = 4.dp).testTag("serverError").semantics { liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
            )
        }
        Text(stringResource(R.string.serverHint), Modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Button(onClick = save, Modifier.padding(top = 8.dp).testTag("serverSave")) {
            Text(stringResource(R.string.save))
        }
    }
}

/** An icon for what a place is (by its OpenStreetMap tag), [fallback] for anything else. */
internal fun placeIcon(place: Place, @DrawableRes fallback: Int = R.drawable.ic_pin): Int {
    val category = place.category ?: return fallback
    val value = category.substringAfter('=', "")
    // Give bus and tram stops their specific icons before the general stop check.
    if (value == "bus_stop" || value == "bus_station") return R.drawable.ic_bus
    if (value == "tram_stop") return R.drawable.ic_tram
    if (isTransitStop(place) || value == "train_station") return R.drawable.ic_train
    return when (value) {
        "cafe", "bakery", "ice_cream" -> R.drawable.ic_cafe
        "restaurant", "fast_food", "pub", "bar", "biergarten" -> R.drawable.ic_food
        "supermarket", "convenience", "greengrocer" -> R.drawable.ic_cart
        "fuel" -> R.drawable.ic_fuel
        "parking", "parking_entrance" -> R.drawable.ic_parking
        "pharmacy" -> R.drawable.ic_pharmacy
        "chemist" -> R.drawable.ic_drugstore
        "hotel", "guest_house", "hostel", "motel" -> R.drawable.ic_bed
        "charging_station" -> R.drawable.ic_charging
        "atm" -> R.drawable.ic_atm
        "toilets" -> R.drawable.ic_toilets
        "aerodrome", "airport" -> R.drawable.ic_plane
        "ferry_terminal" -> R.drawable.ic_ferry
        "peak", "mountain_range" -> R.drawable.ic_mountain
        else -> fallback
    }
}

@Composable
internal fun facilityLine(f: org.openwebmap.app.core.api.Facility): String {
    val status = f.report?.let { stringResource(if (it.working) R.string.facilityWorking else R.string.facilityOut) + " · " + it.date }
    return listOfNotNull(status, f.access).filter { it.isNotBlank() }.joinToString(" · ")
}
