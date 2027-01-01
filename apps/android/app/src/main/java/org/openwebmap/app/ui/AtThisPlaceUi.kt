package org.openwebmap.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.api.Inside
import org.openwebmap.app.core.api.InsideKind
import org.openwebmap.app.core.api.MAX_INSIDE
import org.openwebmap.app.core.api.filteredFloors
import org.openwebmap.app.core.api.insideKind
import org.openwebmap.app.core.api.levelsOfPlace
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.cuisineLabel
import org.openwebmap.app.core.text.kindLabel
import org.openwebmap.app.core.text.openingHours

/** Places shown before "View all". */
private const val FIRST = 4

/**
 * "At this place": the shops, cafés and services inside a mall, station, museum or airport,
 * with their floor and whether they're open; all of them by floor, each floor on the indoor
 * map (web: place/AtThisPlace.tsx).
 */
@Composable
internal fun AtThisPlaceSection(vm: AppViewModel, venue: Place, inside: Inside) {
    Text(
        stringResource(R.string.atThisPlace),
        Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp).semantics { heading() }.testTag("atThisPlace"),
        style = MaterialTheme.typography.titleSmall,
    )
    for (p in inside.places.take(FIRST)) InsideRow(vm, p) { vm.showPlace(p) }
    if (inside.places.size > FIRST) {
        val n = if (inside.places.size >= MAX_INSIDE) "$MAX_INSIDE+" else inside.places.size.toString()
        val raiseSheet = LocalRaiseSheet.current
        TextButton(onClick = {
            vm.setDirectory(VenueDirectory(venue, inside, parent = vm.ui.value.directory))
            raiseSheet()
        }, Modifier.padding(horizontal = 8.dp).testTag("atThisPlaceAll")) {
            Text(stringResource(R.string.viewAllN, n))
        }
    }
}

@Composable
internal fun VenueDirectoryPanel(vm: AppViewModel, directory: VenueDirectory) {
    val focus = LocalFocusManager.current
    val floors = remember(directory) { directory.inside.filteredFloors(directory.query, directory.kind) }
    Column {
        PanelHeader(directory.venue.name, onBack = { vm.back() })
        LazyColumn(Modifier.fillMaxWidth().testTag("directory")) {
            item {
                OutlinedTextField(
                    value = directory.query,
                    onValueChange = { vm.setDirectory(directory.copy(query = it)) },
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag("directorySearch"),
                    label = { Text(stringResource(R.string.searchInside)) },
                    leadingIcon = { OwmIcon(R.drawable.ic_search, null) },
                    singleLine = true,
                    trailingIcon = {
                        if (directory.query.isNotEmpty()) {
                            IconButton(onClick = { vm.setDirectory(directory.copy(query = "")) }) {
                                OwmIcon(R.drawable.ic_close, stringResource(R.string.clearSearch))
                            }
                        }
                    },
                )
                DirectoryFilters(directory) { vm.setDirectory(directory.copy(kind = it)) }
                if (directory.inside.places.size >= MAX_INSIDE) {
                    StatusRow(stringResource(R.string.insideLimit, MAX_INSIDE.toString()))
                }
            }
            if (floors.isEmpty()) item { StatusRow(stringResource(R.string.noResults)) }
            for (floor in floors) {
                if (floor.level != null || floors.size > 1) item {
                    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            floor.level?.let { stringResource(R.string.indoorLevelN, it) } ?: stringResource(R.string.floorUnknown),
                            Modifier.weight(1f).semantics { heading() },
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        floor.level?.let { level ->
                            TextButton(onClick = { vm.showIndoorFloor(level, floor.places) }, Modifier.testTag("floorPlan")) {
                                Text(stringResource(R.string.floorPlan))
                            }
                        }
                    }
                }
                items(floor.places) { p ->
                    InsideRow(vm, p) {
                        focus.clearFocus()
                        vm.showPlace(p, directory = directory)
                    }
                }
            }
        }
    }
}

@Composable
private fun DirectoryFilters(directory: VenueDirectory, select: (InsideKind?) -> Unit) {
    val kinds = remember(directory.inside) { directory.inside.places.map(::insideKind).distinct().sorted() }
    if (kinds.size < 2) return
    val options = listOf(null) + kinds
    LazyRow(
        state = rememberLazyListState(initialFirstVisibleItemIndex = options.indexOf(directory.kind)),
        contentPadding = PaddingValues(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        items(options) { kind ->
            val label = when (kind) {
                null -> R.string.insideAll
                InsideKind.FOOD -> R.string.addPlaceFood
                InsideKind.SHOPS -> R.string.insideShops
                InsideKind.SIGHTS -> R.string.sights
                InsideKind.ART -> R.string.insideArt
                InsideKind.TOILETS -> R.string.toilets
                InsideKind.OTHER -> R.string.addPlaceOther
            }
            val selected = directory.kind == kind
            FilterChip(
                selected = selected,
                onClick = { select(if (selected) null else kind) },
                label = { Text(stringResource(label)) },
                leadingIcon = if (selected) ({ OwmIcon(R.drawable.ic_check, null, size = 18.dp) }) else null,
            )
        }
    }
}

@Composable
private fun InsideRow(vm: AppViewModel, p: Place, onClick: () -> Unit) {
    val language = vm.strings.language
    val floor = levelsOfPlace(p).takeIf { it.isNotEmpty() }?.let { stringResource(R.string.indoorLevelN, it.joinToString(" / ")) }
    val detail = remember(p.id, language, floor) {
        listOfNotNull(kindLabel(p.category, language), cuisineLabel(p.tags["cuisine"], language), floor).joinToString(" · ")
    }
    // the row's second line: what it is and its floor instead of the address (the venue's own)
    PlaceRow(
        p.copy(address = detail.ifEmpty { null }),
        placeIcon(p),
        onClick = onClick,
        testTag = "insidePlace",
        extra = {
<<<<<<< HEAD
            openState(p.openingHours(), zoneAt(p.lngLat))?.let { (open, text) ->
=======
            p.tags["opening_hours"]?.let { openState(vm, it, zoneAt(p.lngLat)) }?.let { (open, text) ->
>>>>>>> t3/search-small-tables
                Text(
                    text,
                    color = goodOrBad(open),
                    fontWeight = FontWeight.SemiBold,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        },
    )
}
