package org.openwebmap.app.ui

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.api.Inside
import org.openwebmap.app.core.api.MAX_INSIDE
import org.openwebmap.app.core.api.groupByFloor
import org.openwebmap.app.core.api.levelsOfPlace
import org.openwebmap.app.core.geo.bboxOf
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.cuisineLabel
import org.openwebmap.app.core.text.kindLabel

/** Places shown before "View all". */
private const val FIRST = 4

/**
 * "At this place": the shops, cafés and services inside a mall, station, museum or airport,
 * with their floor and whether they're open; all of them by floor, each floor on the indoor
 * map (web: place/AtThisPlace.tsx).
 */
@Composable
internal fun AtThisPlaceSection(vm: AppViewModel, venue: Place, inside: Inside) {
    var all by rememberSaveable(venue.id) { mutableStateOf(false) }
    val language = vm.strings.language
    Text(
        stringResource(R.string.atThisPlace),
        Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp).semantics { heading() }.testTag("atThisPlace"),
        style = MaterialTheme.typography.titleSmall,
    )
    if (all) {
        val floors = remember(inside) { groupByFloor(inside.places) }
        for (floor in floors) {
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    floor.level?.let { stringResource(R.string.indoorLevelN, it) } ?: stringResource(R.string.floorUnknown),
                    Modifier.weight(1f).semantics { heading() },
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                floor.level?.let { level ->
                    TextButton(onClick = { vm.showIndoorFloor(level, bboxOf(floor.places.map { it.lngLat })) }, Modifier.testTag("floorPlan")) {
                        Text(stringResource(R.string.floorPlan))
                    }
                }
            }
            for (p in floor.places) InsideRow(vm, p, language)
        }
    } else {
        for (p in inside.places.take(FIRST)) InsideRow(vm, p, language)
    }
    if (inside.places.size > FIRST) {
        val n = if (inside.places.size >= MAX_INSIDE) "$MAX_INSIDE+" else inside.places.size.toString()
        TextButton(onClick = { all = !all }, Modifier.padding(horizontal = 8.dp).testTag("atThisPlaceAll")) {
            Text(if (all) stringResource(R.string.showFewer) else stringResource(R.string.viewAllN, n))
        }
    }
}

@Composable
private fun InsideRow(vm: AppViewModel, p: Place, language: String) {
    val floor = levelsOfPlace(p).takeIf { it.isNotEmpty() }?.let { stringResource(R.string.indoorLevelN, it.joinToString(" / ")) }
    val detail = remember(p.id, language, floor) {
        listOfNotNull(kindLabel(p.category, language), cuisineLabel(p.tags["cuisine"], language), floor).joinToString(" · ")
    }
    // the row's second line: what it is and its floor instead of the address (the venue's own)
    PlaceRow(
        p.copy(address = detail.ifEmpty { null }),
        placeIcon(p),
        onClick = { vm.showPlace(p) },
        testTag = "insidePlace",
        extra = {
            p.tags["opening_hours"]?.let { openState(it) }?.let { (open, text) ->
                Text(
                    text,
                    color = if (open) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error,
                    fontWeight = FontWeight.SemiBold,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        },
    )
}
