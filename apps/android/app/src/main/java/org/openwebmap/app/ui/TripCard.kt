package org.openwebmap.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Button
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.util.Locale
import org.openwebmap.app.R
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.place.cardAddress
import org.openwebmap.app.core.place.isApproximate
import org.openwebmap.app.core.text.kindLabel
import org.openwebmap.app.core.text.namesInBothScripts
import org.openwebmap.app.data.Prefs

/**
 * A place opened while a trip is planned, where the trip's panel is beside the map: a small card at
 * the bottom of the map. "Details" opens the place's whole card in the panel (web: TripCard.tsx).
 */
@Composable
internal fun TripCard(vm: AppViewModel, ui: UiState, place: Place, prefs: Prefs, modifier: Modifier) {
    val language = vm.strings.language
    val summary = if (isApproximate(place)) stringResource(R.string.importRoughAddress) else remember(place, language) {
        val where = cardAddress(place, null, language)?.let { namesInBothScripts(it.text, emptyList(), place.country) }
            ?: if (place.isPin) "%.5f, %.5f".format(Locale.ROOT, place.lngLat.lat, place.lngLat.lon) else null
        listOfNotNull(if (place.isPin) null else kindLabel(place.category, language), where).joinToString(" · ")
    }
    Surface(
        modifier.widthIn(max = 380.dp).fillMaxWidth().testTag("tripCard"),
        shape = MaterialTheme.shapes.large,
        color = MaterialTheme.colorScheme.surface,
        shadowElevation = 6.dp,
    ) {
        Column(Modifier.padding(start = 16.dp, end = 4.dp, top = 4.dp, bottom = 8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    if (place.isPin) stringResource(R.string.droppedPin) else place.name,
                    Modifier.weight(1f).semantics { heading() },
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                IconButton(onClick = { vm.back() }, Modifier.testTag("closeTripCard")) {
                    OwmIcon(R.drawable.ic_close, stringResource(R.string.close))
                }
            }
            if (summary.isNotEmpty()) {
                Text(
                    summary,
                    Modifier.padding(end = 12.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Row(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                // (public transport goes from start to destination only)
                if (!prefs.transit && ui.takesCardStop) {
                    Button(onClick = { vm.addCardStop(place) }, Modifier.testTag("addCardStop"), enabled = ui.via.size < MAX_STOPS) {
                        OwmIcon(R.drawable.ic_plus, null, size = 18.dp)
                        Text(stringResource(R.string.addStop), Modifier.padding(start = 8.dp))
                    }
                }
                OutlinedButton(onClick = { vm.showPlaceDetails() }, Modifier.testTag("placeDetails")) {
                    Text(stringResource(R.string.placeDetails))
                }
            }
        }
    }
}
