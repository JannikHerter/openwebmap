package org.openwebmap.app.ui

import android.content.Intent
import android.net.Uri
import androidx.core.net.toUri
import androidx.annotation.DrawableRes
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.distanceM
import org.openwebmap.app.core.model.Fix
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.PlaceLabel
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.TrafficEvent
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.text.AppStrings
import org.openwebmap.app.core.text.eventTitle
import org.openwebmap.app.core.text.formatDistance
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.core.text.placeShareText
import org.openwebmap.app.core.text.tidyInstruction
import org.openwebmap.app.core.text.withOneLanguage
import org.openwebmap.app.data.Places
import org.openwebmap.app.data.Prefs
import java.util.Locale

/** The panel's content for the current view; the same on a phone's sheet and a tablet's side panel. */
@Composable
fun PanelContent(
    vm: AppViewModel,
    ui: UiState,
    prefs: Prefs,
    saved: Places,
    fix: Fix?,
    layout: PaneLayout,
    requestLocation: () -> Unit,
) {
    when (ui.panel) {
        Panel.HOME -> HomePanel(vm, saved)
        Panel.SEARCH -> SearchPanel(vm, ui, saved)
        Panel.PLACE -> ui.place?.let { PlacePanel(vm, it, saved, prefs, fix) }
        Panel.CATEGORY -> CategoryPanel(vm, ui, fix)
        Panel.DIRECTIONS -> DirectionsPanel(vm, ui, prefs, requestLocation)
        Panel.STEPS -> ui.route?.let { StepsPanel(vm, it) }
        Panel.EVENT -> ui.event?.let { EventPanel(vm, it, ui.eventLoad) }
        Panel.SAVED -> SavedPanel(vm, saved)
        Panel.SETTINGS -> SettingsPanel(vm, prefs)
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

@Composable
fun StatusRow(text: String, loading: Boolean = false, onRetry: (() -> Unit)? = null) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        if (loading) CircularProgressIndicator(Modifier.size(18.dp).padding(end = 0.dp), strokeWidth = 2.dp)
        Text(text, Modifier.weight(1f).padding(start = if (loading) 12.dp else 0.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (onRetry != null) TextButton(onClick = onRetry) { Text(stringResource(R.string.tryAgain)) }
    }
}

@Composable
fun PlaceRow(
    place: Place,
    @DrawableRes icon: Int,
    onClick: () -> Unit,
    trailing: String? = null,
    action: (@Composable () -> Unit)? = null,
) {
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        OwmIcon(icon, null, Modifier.padding(end = 0.dp))
        Column(Modifier.weight(1f).padding(start = 16.dp)) {
            Text(place.name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge)
            place.address?.let {
                Text(it, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        trailing?.let { Text(it, Modifier.padding(start = 8.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        action?.invoke()
    }
}

@DrawableRes
private fun savedIcon(label: PlaceLabel?): Int = when (label) {
    PlaceLabel.HOME -> R.drawable.ic_home
    PlaceLabel.WORK -> R.drawable.ic_work
    null -> R.drawable.ic_star
}

/** Home on a wide screen: search, shortcuts and the last places, always at hand. */
@Composable
private fun HomePanel(vm: AppViewModel, saved: Places) {
    LazyColumn(Modifier.fillMaxWidth()) {
        item {
            Surface(
                Modifier.padding(12.dp).fillMaxWidth().testTag("searchBar"),
                shape = MaterialTheme.shapes.extraLarge,
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Row(
                        Modifier.weight(1f).clickable(role = Role.Button, onClick = { vm.openSearch() }).heightIn(min = 52.dp).padding(start = 16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        OwmIcon(R.drawable.ic_search, null)
                        Text(stringResource(R.string.searchPlaceholder), Modifier.padding(start = 12.dp), color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    IconButton(onClick = vm::openSaved) { OwmIcon(R.drawable.ic_star, stringResource(R.string.savedPlaces)) }
                    IconButton(onClick = vm::openSettings, Modifier.padding(end = 4.dp)) { OwmIcon(R.drawable.ic_settings, stringResource(R.string.settings)) }
                }
            }
        }
        item { ShortcutChips(vm, saved, scroll = false) }
        if (saved.recent.isNotEmpty()) {
            item { SectionTitle(stringResource(R.string.recent)) }
            items(saved.recent.take(8), key = { "recent-${it.id}" }) { place ->
                PlaceRow(place, R.drawable.ic_history, onClick = { vm.showPlace(place) })
            }
        }
    }
}

@Composable
private fun SectionTitle(text: String) {
    Text(
        text,
        Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp).semantics { heading() },
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun SearchPanel(vm: AppViewModel, ui: UiState, saved: Places) {
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(Unit) { focus.requestFocus() }
    Column {
        Row(Modifier.fillMaxWidth().padding(end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { vm.back() }, Modifier.padding(start = 4.dp)) { OwmIcon(R.drawable.ic_back, stringResource(R.string.back)) }
            TextField(
                value = ui.query,
                onValueChange = vm::onQueryChange,
                modifier = Modifier.weight(1f).focusRequester(focus).testTag("searchField"),
                placeholder = {
                    Text(
                        stringResource(
                            when (ui.searchTarget) {
                                SearchTarget.EXPLORE -> R.string.searchPlaceholder
                                SearchTarget.FROM -> R.string.fromPoint
                                SearchTarget.TO -> R.string.to
                            },
                        ),
                    )
                },
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { keyboard?.hide() }),
                trailingIcon = {
                    if (ui.query.isNotEmpty()) {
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
        HorizontalDivider()
        LazyColumn(Modifier.fillMaxWidth().testTag("searchResults")) {
            if (ui.query.isBlank()) {
                if (ui.searchTarget == SearchTarget.FROM) {
                    item {
                        Row(
                            Modifier.fillMaxWidth().clickable(role = Role.Button) { vm.useMyLocationAsStart() }.heightIn(min = 56.dp).padding(horizontal = 16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            OwmIcon(R.drawable.ic_locate, null)
                            Text(stringResource(R.string.myLocation), Modifier.padding(start = 16.dp))
                        }
                    }
                }
                val labelled = saved.saved.sortedBy { it.label?.ordinal ?: 9 }
                if (labelled.isNotEmpty()) item { SectionTitle(stringResource(R.string.savedPlaces)) }
                items(labelled.take(6), key = { "saved-${it.place.id}" }) { s ->
                    PlaceRow(s.place, savedIcon(s.label), onClick = { vm.choose(s.place) })
                }
                if (saved.recent.isNotEmpty()) item { SectionTitle(stringResource(R.string.recent)) }
                items(saved.recent, key = { "recent-${it.id}" }) { place ->
                    PlaceRow(place, R.drawable.ic_history, onClick = { vm.choose(place) })
                }
            } else {
                when {
                    ui.searchLoad == Load.ERROR -> item { StatusRow(stringResource(R.string.searchError), onRetry = { vm.onQueryChange(ui.query) }) }
                    ui.searchLoad == Load.DONE && ui.results.isEmpty() -> item { StatusRow(stringResource(R.string.noResults)) }
                    ui.searchLoad == Load.LOADING && ui.results.isEmpty() -> item { StatusRow(stringResource(R.string.searching), loading = true) }
                }
                items(ui.results, key = { "result-${it.id}" }) { place ->
                    PlaceRow(place, R.drawable.ic_pin, onClick = { vm.choose(place) })
                }
            }
        }
    }
}

@Composable
private fun PlacePanel(vm: AppViewModel, place: Place, saved: Places, prefs: Prefs, fix: Fix?) {
    val context = LocalContext.current
    val locale = Locale.forLanguageTag(vm.strings.locale)
    val entry = saved.saved.firstOrNull { it.place.id == place.id }
    Column(Modifier.verticalScroll(rememberScrollState()).testTag("placePanel")) {
        PanelHeader(if (place.isPin) stringResource(R.string.droppedPin) else place.name, onBack = { vm.back() })
        Column(Modifier.padding(horizontal = 16.dp)) {
            place.address?.let { Text(it, style = MaterialTheme.typography.bodyLarge) }
            val coordinates = "%.5f, %.5f".format(Locale.ROOT, place.lngLat.lat, place.lngLat.lon)
            val distance = fix?.let { formatDistance(distanceM(it.lngLat, place.lngLat), locale) }
            Text(
                listOfNotNull(distance, coordinates.takeIf { place.isPin || place.address == null }).joinToString(" · "),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Button(onClick = { vm.directionsTo(place) }, Modifier.testTag("directionsButton")) {
                OwmIcon(R.drawable.ic_directions, null, size = 18.dp)
                Text(stringResource(R.string.directions), Modifier.padding(start = 8.dp))
            }
            FilledTonalButton(onClick = { vm.toggleSaved(place) }, Modifier.testTag("saveButton")) {
                OwmIcon(R.drawable.ic_star, null, size = 18.dp)
                Text(stringResource(if (entry != null) R.string.saved else R.string.save), Modifier.padding(start = 8.dp))
            }
            OutlinedButton(
                onClick = {
                    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, placeShareText(prefs.serverUrl, place))
                    context.startActivity(Intent.createChooser(send, null))
                },
            ) {
                OwmIcon(R.drawable.ic_share, null, size = 18.dp)
                Text(stringResource(R.string.share), Modifier.padding(start = 8.dp))
            }
        }
        Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(
                selected = entry?.label == PlaceLabel.HOME,
                onClick = { vm.toggleLabel(place, PlaceLabel.HOME) },
                label = { Text(stringResource(R.string.home)) },
                leadingIcon = { OwmIcon(R.drawable.ic_home, null, size = 18.dp) },
            )
            FilterChip(
                selected = entry?.label == PlaceLabel.WORK,
                onClick = { vm.toggleLabel(place, PlaceLabel.WORK) },
                label = { Text(stringResource(R.string.work)) },
                leadingIcon = { OwmIcon(R.drawable.ic_work, null, size = 18.dp) },
            )
        }
        // what OpenStreetMap knows about it; texts from the map are shown as plain text
        val hours = place.tags["opening_hours"]
        val phone = place.tags["phone"] ?: place.tags["contact:phone"]
        val website = (place.tags["website"] ?: place.tags["contact:website"])?.takeIf { it.startsWith("https://") || it.startsWith("http://") }
        if (hours != null || phone != null || website != null) HorizontalDivider(Modifier.padding(top = 12.dp))
        hours?.let { DetailRow(R.drawable.ic_clock, stringResource(R.string.openingHours), it.replace(";", "\n").trim(), null) }
        phone?.let { number ->
            DetailRow(R.drawable.ic_phone, stringResource(R.string.phone), number) {
                runCatching { context.startActivity(Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", number, null))) }
            }
        }
        website?.let { url ->
            DetailRow(R.drawable.ic_globe, stringResource(R.string.website), url.removePrefix("https://").removePrefix("http://").trimEnd('/')) {
                runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri())) }
            }
        }
        Gap(12.dp)
    }
}

@Composable
private fun DetailRow(@DrawableRes icon: Int, label: String, value: String, onClick: (() -> Unit)?) {
    Row(
        Modifier.fillMaxWidth().then(if (onClick != null) Modifier.clickable(role = Role.Button, onClickLabel = label, onClick = onClick) else Modifier)
            .heightIn(min = 48.dp).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        OwmIcon(icon, label)
        Text(value, Modifier.padding(start = 16.dp), color = if (onClick != null) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface)
    }
}

@Composable
private fun CategoryPanel(vm: AppViewModel, ui: UiState, fix: Fix?) {
    val category = ui.category ?: return
    val locale = Locale.forLanguageTag(vm.strings.locale)
    Column {
        PanelHeader(stringResource(category.label), onBack = { vm.back() })
        when (ui.categoryLoad) {
            Load.LOADING -> StatusRow(stringResource(R.string.searching), loading = true)
            Load.ERROR -> StatusRow(stringResource(R.string.searchError), onRetry = { vm.openCategory(category) })
            Load.DONE -> if (ui.categoryPlaces.isEmpty()) StatusRow(stringResource(R.string.noneInView))
            Load.IDLE -> Unit
        }
        LazyColumn(Modifier.testTag("categoryResults")) {
            items(ui.categoryPlaces, key = { it.id }) { place ->
                PlaceRow(
                    place,
                    category.icon,
                    onClick = { vm.showPlace(place) },
                    trailing = fix?.let { formatDistance(distanceM(it.lngLat, place.lngLat), locale) },
                )
            }
        }
    }
}

@Composable
private fun DirectionsPanel(vm: AppViewModel, ui: UiState, prefs: Prefs, requestLocation: () -> Unit) {
    val strings = vm.strings
    val locale = Locale.forLanguageTag(strings.locale)
    Column(Modifier.verticalScroll(rememberScrollState()).testTag("directionsPanel")) {
        PanelHeader(stringResource(R.string.directions), onBack = { vm.back() })
        Row(Modifier.padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                EndpointField(stringResource(R.string.fromPoint), ui.from?.name ?: stringResource(R.string.myLocation), "fromField") { vm.openSearch(SearchTarget.FROM) }
                EndpointField(stringResource(R.string.to), ui.to?.name ?: "", "toField") { vm.openSearch(SearchTarget.TO) }
            }
            IconButton(onClick = vm::swap) { OwmIcon(R.drawable.ic_swap, stringResource(R.string.swap)) }
        }
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
            TravelMode.entries.forEachIndexed { i, mode ->
                SegmentedButton(
                    selected = prefs.mode == mode,
                    onClick = { vm.setMode(mode) },
                    shape = SegmentedButtonDefaults.itemShape(i, TravelMode.entries.size),
                    icon = {},
                    modifier = Modifier.testTag("mode-${mode.name}"),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        OwmIcon(mode.icon, null, size = 18.dp)
                        Text(stringResource(mode.label), Modifier.padding(start = 6.dp), maxLines = 1)
                    }
                }
            }
        }
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val o = prefs.routeOptions
            if (prefs.mode == TravelMode.CAR) {
                FilterChip(o.avoidTolls, { vm.setOptions(o.copy(avoidTolls = !o.avoidTolls)) }, { Text(stringResource(R.string.avoidTolls)) })
                FilterChip(o.avoidHighways, { vm.setOptions(o.copy(avoidHighways = !o.avoidHighways)) }, { Text(stringResource(R.string.avoidHighways)) })
            }
            FilterChip(o.avoidFerries, { vm.setOptions(o.copy(avoidFerries = !o.avoidFerries)) }, { Text(stringResource(R.string.avoidFerries)) })
        }
        when (ui.routeLoad) {
            RouteLoad.IDLE -> Unit
            RouteLoad.LOCATING -> StatusRow(stringResource(R.string.locating), loading = true)
            RouteLoad.LOADING -> StatusRow(stringResource(R.string.routing), loading = true)
            RouteLoad.NO_ROUTE -> StatusRow(stringResource(R.string.noRoute))
            RouteLoad.TOO_FAR -> StatusRow(stringResource(R.string.routeTooFar))
            RouteLoad.OUTSIDE_REGION -> StatusRow(stringResource(R.string.outsideRegion))
            RouteLoad.ERROR -> StatusRow(stringResource(R.string.routeError), onRetry = vm::loadRoutes)
            RouteLoad.NO_LOCATION -> StatusRow(
                stringResource(R.string.routeNeedsLocation),
                onRetry = { if (vm.hasLocationPermission) vm.loadRoutes() else requestLocation() },
            )
            RouteLoad.READY -> {
                ui.routes.forEachIndexed { i, route ->
                    RouteCard(route, i, selected = i == ui.selectedRoute, strings = strings, locale = locale) { vm.selectRoute(i) }
                }
                if (ui.incidents.isNotEmpty()) {
                    Text(
                        if (ui.incidents.size == 1) stringResource(R.string.trafficIncidentOnRoute) else stringResource(R.string.trafficIncidentsOnRoute, ui.incidents.size),
                        Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp),
                        style = MaterialTheme.typography.titleSmall,
                    )
                    for (event in ui.incidents.take(5)) {
                        Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                            OwmIcon(R.drawable.ic_warning, null, size = 18.dp)
                            Text(eventTitle(event, strings), Modifier.padding(start = 8.dp), style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }
                Row(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { vm.startNavigation() }, Modifier.weight(1f).testTag("startButton")) {
                        OwmIcon(R.drawable.ic_navigation, null, size = 18.dp)
                        Text(
                            stringResource(if (prefs.simulate) R.string.startSimulated else R.string.start),
                            Modifier.padding(start = 8.dp),
                            maxLines = 1,
                        )
                    }
                    OutlinedButton(onClick = vm::showSteps) { Text(stringResource(R.string.steps)) }
                }
            }
        }
    }
}

@Composable
private fun EndpointField(label: String, value: String, tag: String, onClick: () -> Unit) {
    Surface(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = label, onClick = onClick).testTag(tag),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
    ) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 6.dp)) {
            Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(value.ifEmpty { "–" }, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun RouteCard(route: Route, index: Int, selected: Boolean, strings: AppStrings, locale: Locale, onClick: () -> Unit) {
    Surface(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag("route-$index")
            .semantics { this.selected = selected }
            .clickable(role = Role.RadioButton, onClick = onClick),
        shape = MaterialTheme.shapes.medium,
        color = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainer,
    ) {
        Column(Modifier.padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(formatDuration(route.timeS, strings), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Text(
                    formatDistance(route.lengthM, locale),
                    Modifier.padding(start = 12.dp).weight(1f),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (index == 0) Text(stringResource(R.string.fastest), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            }
            val notes = buildList {
                if (route.via.isNotEmpty()) add("${stringResource(R.string.viaRoads)} ${route.via.joinToString(", ")}")
                if (route.hasToll) add(stringResource(R.string.routeHasToll))
                if (route.hasFerry) add(stringResource(R.string.routeHasFerry))
            }
            if (notes.isNotEmpty()) Text(notes.joinToString(" · "), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (route.timeRestricted) {
                Text(
                    stringResource(R.string.routeTimeRestricted),
                    Modifier.testTag("routeTimeRestricted"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error,
                )
            }
            route.trafficDelayS?.let {
                Text(
                    stringResource(R.string.trafficDelay, Math.round(it / 60).toInt()),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error,
                )
            }
        }
    }
}

@Composable
private fun StepsPanel(vm: AppViewModel, route: Route) {
    val strings = vm.strings
    val locale = Locale.forLanguageTag(strings.locale)
    Column {
        PanelHeader(stringResource(R.string.steps), onBack = { vm.back() })
        LazyColumn(Modifier.testTag("steps")) {
            itemsIndexed(route.maneuvers) { _, m ->
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    OwmIcon(maneuverIcon(m.type), null, size = 26.dp)
                    Text(
                        tidyInstruction(withOneLanguage(m.instruction, m.streetNames, strings.language), strings.language),
                        Modifier.weight(1f).padding(horizontal = 16.dp),
                    )
                    if (m.lengthM > 0) Text(formatDistance(m.lengthM, locale), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                }
                HorizontalDivider(Modifier.padding(start = 58.dp))
            }
        }
    }
}

@Composable
private fun EventPanel(vm: AppViewModel, event: TrafficEvent, load: Load) {
    Column(Modifier.verticalScroll(rememberScrollState()).testTag("eventPanel")) {
        val title = eventTitle(event, vm.strings).ifBlank { stringResource(R.string.traffic) }
        PanelHeader(title, onBack = { vm.back() })
        Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (event.blocking) Text(stringResource(R.string.blocksRoute), color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.SemiBold)
            listOfNotNull(event.road, event.direction).joinToString(" · ").takeIf { it.isNotEmpty() }?.let {
                Text(it, style = MaterialTheme.typography.titleSmall)
            }
            // texts of the road authorities' feeds: plain text, never markup
            for (line in event.description) Text(line, style = MaterialTheme.typography.bodyMedium)
            event.delayMinutes?.takeIf { it > 0 }?.let { Text(stringResource(R.string.delay, it)) }
            when (load) {
                Load.LOADING -> StatusRow(stringResource(R.string.loading), loading = true)
                Load.ERROR -> Text(stringResource(R.string.trafficEventGone), color = MaterialTheme.colorScheme.onSurfaceVariant)
                else -> Unit
            }
            if (event.source.isNotEmpty()) {
                Text(
                    stringResource(R.string.reportedBy, sourceName(event.source)),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Gap(16.dp)
    }
}

/** The publisher behind a traffic source id (docs/data-sources/traffic.md). */
private fun sourceName(id: String): String = when (id) {
    "autobahn" -> "Autobahn GmbH"
    "ndw-speed", "ndw-traveltime", "ndw-closures", "ndw-bridges" -> "NDW"
    "cita" -> "CITA"
    "verkeerscentrum" -> "Vlaams Verkeerscentrum"
    "gipod" -> "GIPOD"
    else -> id
}

@Composable
private fun SavedPanel(vm: AppViewModel, saved: Places) {
    Column {
        PanelHeader(stringResource(R.string.savedPlaces), onBack = { vm.back() })
        LazyColumn(Modifier.testTag("savedList")) {
            if (saved.saved.isEmpty()) item { StatusRow(stringResource(R.string.noSavedPlaces)) }
            items(saved.saved.sortedBy { it.label?.ordinal ?: 9 }, key = { "saved-${it.place.id}" }) { s ->
                PlaceRow(s.place, savedIcon(s.label), onClick = { vm.showPlace(s.place) }) {
                    IconButton(onClick = { vm.toggleSaved(s.place) }) {
                        OwmIcon(R.drawable.ic_trash, stringResource(R.string.removePlace, s.place.name))
                    }
                }
            }
            if (saved.recent.isNotEmpty()) {
                item {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.weight(1f)) { SectionTitle(stringResource(R.string.recent)) }
                        TextButton(onClick = vm::clearRecent, Modifier.padding(end = 8.dp)) { Text(stringResource(R.string.clearRecent)) }
                    }
                }
                items(saved.recent, key = { "recent-${it.id}" }) { place ->
                    PlaceRow(place, R.drawable.ic_history, onClick = { vm.showPlace(place) })
                }
            }
        }
    }
}

@Composable
fun ServerField(initial: String, onSave: (String) -> Unit) {
    val text = remember(initial) { androidx.compose.runtime.mutableStateOf(initial) }
    val keyboard = LocalSoftwareKeyboardController.current
    Column(Modifier.padding(horizontal = 16.dp)) {
        OutlinedTextField(
            value = text.value,
            onValueChange = { text.value = it.take(200) },
            modifier = Modifier.fillMaxWidth().testTag("serverField"),
            label = { Text(stringResource(R.string.serverAddress)) },
            placeholder = { Text("https://maps.example.org") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done, autoCorrectEnabled = false, keyboardType = androidx.compose.ui.text.input.KeyboardType.Uri),
            keyboardActions = KeyboardActions(onDone = {
                keyboard?.hide()
                onSave(text.value)
            }),
        )
        Text(stringResource(R.string.serverHint), Modifier.padding(top = 4.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Button(onClick = { keyboard?.hide(); onSave(text.value) }, Modifier.padding(top = 8.dp).testTag("serverSave")) {
            Text(stringResource(R.string.save))
        }
    }
}
