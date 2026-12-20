package org.openwebmap.app.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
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
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.api.Inside
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.place.WheelchairAccess
import org.openwebmap.app.core.place.placeAccessibility

private const val FIRST_TOILETS = 3

@Composable
internal fun PlaceAccessibilitySection(place: Place, inside: Inside?, open: (Place) -> Unit) {
    val access = remember(place, inside) { placeAccessibility(place, inside?.places.orEmpty()) } ?: return
    Row(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp)) {
        OwmIcon(R.drawable.ic_accessibility, null)
        Column(Modifier.padding(start = 16.dp)) {
            Text(stringResource(R.string.accessibility), Modifier.semantics { heading() }, style = MaterialTheme.typography.titleSmall)
            access.wheelchair?.let {
                val label = when (it) {
                    WheelchairAccess.YES -> R.string.wheelchairYes
                    WheelchairAccess.LIMITED -> R.string.wheelchairLimited
                    WheelchairAccess.NO -> R.string.wheelchairNo
                }
                Text(stringResource(label))
            }
            access.description?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
            access.toilets?.let {
                val label = when (it) {
                    WheelchairAccess.YES -> R.string.toiletAccessYes
                    WheelchairAccess.LIMITED -> R.string.toiletAccessLimited
                    WheelchairAccess.NO -> R.string.toiletAccessNo
                }
                Text(stringResource(label))
            }
            val facilities = access.accessibleToiletsInside
            var all by rememberSaveable(place.id) { mutableStateOf(false) }
            for (p in if (all) facilities else facilities.take(FIRST_TOILETS)) {
                TextButton(onClick = { open(p) }) {
                    Text(stringResource(R.string.accessibleToiletAt, p.name))
                }
            }
            if (facilities.size > FIRST_TOILETS) {
                TextButton(onClick = { all = !all }) {
                    Text(if (all) stringResource(R.string.showFewer) else stringResource(R.string.viewAllN, facilities.size.toString()))
                }
            }
        }
    }
}
