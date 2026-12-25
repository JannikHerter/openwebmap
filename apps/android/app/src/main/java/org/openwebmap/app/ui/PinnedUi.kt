package org.openwebmap.app.ui

import androidx.annotation.DrawableRes
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.IconButton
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.Incoming
import org.openwebmap.app.core.text.MAX_PIN_NAME
import org.openwebmap.app.core.text.pinName
import org.openwebmap.app.core.text.pinOf
import org.openwebmap.app.core.text.pinnedTrip

/* Pinned trips, "my way to work" (web: directions/PinnedRoutes.tsx). */

/** The icon and the name of a trip's way to travel. */
@DrawableRes
fun pinIcon(trip: Incoming.Directions): Int = when (trip.mode) {
    "transit" -> R.drawable.ic_train
    "bicycle" -> R.drawable.ic_bike
    "pedestrian" -> R.drawable.ic_walk
    else -> R.drawable.ic_car
}

private fun modeName(trip: Incoming.Directions): Int = when (trip.mode) {
    "transit" -> R.string.transit
    "bicycle" -> R.string.bike
    "pedestrian" -> R.string.walk
    else -> R.string.car
}

/** What a pinned trip is called: the user's name for it, else where it goes. */
fun pinTitle(pin: String, trip: Incoming.Directions): String = pinName(pin).ifEmpty { trip.stops.last()?.name.orEmpty() }

/** Among the saved places: a tap opens the trip, from now. */
@Composable
fun PinnedRow(vm: AppViewModel, pin: String) {
    val trip = remember(pin) { pinnedTrip(pin) } ?: return
    val title = pinTitle(pin, trip)
    val to = trip.stops.last()?.name.orEmpty()
    val way = "${stringResource(modeName(trip))} · ${trip.stops.first()?.name ?: stringResource(R.string.myLocation)}"
    var naming by rememberSaveable { mutableStateOf(false) }
    PlaceRow(
        Place(id = "trip", name = title, lngLat = LngLat(0.0, 0.0)),
        pinIcon(trip),
        onClick = { vm.openPin(pin) },
        testTag = "pinned-$title",
        action = {
            Row {
                IconButton(onClick = { naming = true }) { OwmIcon(R.drawable.ic_edit, stringResource(R.string.offlineRename, title)) }
                IconButton(onClick = { vm.togglePin(pin) }) { OwmIcon(R.drawable.ic_trash, stringResource(R.string.removePlace, title)) }
            }
        },
        extra = {
            Text(
                // (the user's name says nothing about where it goes)
                if (title == to) way else "$way – $to",
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        },
    )
    if (naming) PinNameDialog(vm, pin, onDismiss = { naming = false })
}

@Composable
private fun PinNameDialog(vm: AppViewModel, pin: String, onDismiss: () -> Unit) = NameDialog(
    title = stringResource(R.string.nameRoute),
    initial = pinName(pin),
    max = MAX_PIN_NAME,
    placeholder = stringResource(R.string.nameRouteHint),
    canBeEmpty = true,
    onDismiss = onDismiss,
) {
    onDismiss()
    vm.namePin(pin, it)
}

/**
 * Pins the planned trip in the app with one tap, a name is offered after; and puts it on the phone's home screen.
 * `now`: says that it always leaves now, where a connection can be saved too.
 */
@Composable
fun PinTripButtons(vm: AppViewModel, to: Place?, @DrawableRes icon: Int, modifier: Modifier = Modifier, enabled: Boolean = true, now: Boolean = false) {
    val trip = vm.tripPin() ?: return
    val places by vm.places.collectAsStateWithLifecycle()
    val pin = remember(places.trips, trip) { pinOf(places.trips, trip) }
    var naming by rememberSaveable { mutableStateOf(false) }
    TextButton(onClick = { vm.togglePin(trip) }, enabled = enabled, modifier = modifier.testTag("pinTrip")) {
        OwmIcon(if (pin != null) R.drawable.ic_star_filled else R.drawable.ic_star, null, size = 16.dp)
        Text(stringResource(if (pin != null) R.string.unpinTrip else if (now) R.string.pinTripNow else R.string.pinTrip), Modifier.padding(start = 6.dp))
    }
    if (pin != null) {
        TextButton(onClick = { naming = true }, enabled = enabled, modifier = modifier.testTag("nameTrip")) {
            OwmIcon(R.drawable.ic_edit, null, size = 16.dp)
            Text(stringResource(R.string.nameRoute), Modifier.padding(start = 6.dp))
        }
        if (naming) PinNameDialog(vm, pin, onDismiss = { naming = false })
    }
    PinRouteButton(vm.tripLink(forShortcut = true), to, pin?.let(::pinName)?.ifEmpty { null }, icon, modifier, enabled)
}
