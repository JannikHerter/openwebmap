package org.openwebmap.app.ui

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import java.util.Locale
import org.openwebmap.app.R
import org.openwebmap.app.core.model.Place

/** Both handoffs use exactly what was previewed, even if the device moves in the meantime. */
private class RidePoint(place: Place) {
    val lat = "%.5f".format(Locale.ROOT, place.lngLat.lat)
    val lon = "%.5f".format(Locale.ROOT, place.lngLat.lon)
    val name = place.name.takeUnless { place.isMyLocation || it.isBlank() } ?: "$lat, $lon"
    val description = if (name == "$lat, $lon") name else "$name\n$lat, $lon"
    val preview = if (place.isMyLocation) "${place.name}\n$description" else description
}

// https://developer.uber.com/docs/riders/ride-requests/tutorials/deep-links/introduction
// The native app needs a dropoff nickname. Restrict the custom scheme to the rider app.
private fun uberRide(start: RidePoint, end: RidePoint): Intent {
    val uri = Uri.Builder().scheme("uber").authority("riderequest")
    for ((key, point) in listOf("pickup" to start, "dropoff" to end)) {
        uri.appendQueryParameter("$key[latitude]", point.lat)
        uri.appendQueryParameter("$key[longitude]", point.lon)
        uri.appendQueryParameter("$key[nickname]", point.name)
    }
    return Intent(Intent.ACTION_VIEW, uri.build()).setPackage("com.ubercab")
}

@Composable
internal fun RideButton(vm: AppViewModel, from: Place?, to: Place) {
    var open by remember(from, to) { mutableStateOf(false) }
    TextButton(onClick = { open = true }, Modifier.padding(start = 8.dp)) {
        OwmIcon(R.drawable.ic_car, null, size = 18.dp)
        Text(stringResource(R.string.getRide), Modifier.padding(start = 6.dp))
    }
    if (!open) return

    val context = LocalContext.current
    val resources = LocalResources.current
    // Swapping the ends can leave an old "Your location" at either end of the trip.
    fun point(place: Place?): RidePoint? =
        (place?.takeUnless { it.isMyLocation } ?: vm.recentLocationPlace())?.let(::RidePoint)
    val start = remember { point(from) }
    val end = remember { point(to) }
    var failed by remember { mutableStateOf(false) }
    fun launch(intent: Intent) {
        try {
            context.startActivity(intent)
            open = false
        } catch (_: ActivityNotFoundException) {
            failed = true
        } catch (_: SecurityException) {
            failed = true
        }
    }

    AlertDialog(
        onDismissRequest = { open = false },
        title = { Text(stringResource(R.string.getRide)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (start == null || end == null) {
                    Text(stringResource(R.string.locationUnavailable))
                } else {
                    Text(stringResource(R.string.rideDetails, start.preview, end.preview), color = MaterialTheme.colorScheme.onSurface)
                    Text(stringResource(R.string.ridePrivacy))
                    OutlinedButton(onClick = { launch(uberRide(start, end)) }, Modifier.fillMaxWidth()) {
                        Text(stringResource(R.string.rideUber))
                    }
                    if (failed) Text(stringResource(R.string.rideUnavailable), color = MaterialTheme.colorScheme.error)
                    OutlinedButton(
                        onClick = {
                            val details = resources.getString(R.string.rideDetails, start.description, end.description)
                            val send = Intent(Intent.ACTION_SEND).setType("text/plain")
                                .putExtra(Intent.EXTRA_TEXT, resources.getString(R.string.rideRequest, details))
                            launch(Intent.createChooser(send, null))
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        OwmIcon(R.drawable.ic_share, null, size = 18.dp)
                        Text(stringResource(R.string.rideShare), Modifier.padding(start = 6.dp))
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = { open = false }) { Text(stringResource(R.string.cancel)) } },
    )
}
