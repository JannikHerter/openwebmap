package org.openwebmap.app.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.api.FailureKind
import org.openwebmap.app.core.api.LegKind
import org.openwebmap.app.core.api.LiveTrip
import org.openwebmap.app.core.api.TransitItinerary
import org.openwebmap.app.core.api.TransitLeg
import org.openwebmap.app.core.api.TripChange
import org.openwebmap.app.core.api.TripFailure
import org.openwebmap.app.core.api.changesSince
import org.openwebmap.app.core.api.failureOf
import org.openwebmap.app.core.api.runsToAsk
import org.openwebmap.app.core.geo.zoneAt

internal val TransitLeg.shownName: String get() = (line ?: headsign ?: to.name).forDisplay(40)

/** Why the trip doesn't work any more. */
@Composable
internal fun failureText(failure: TripFailure): String {
    val context = LocalContext.current
    val leg = failure.leg
    val line = leg.shownName
    return when (failure.why) {
        FailureKind.GONE -> stringResource(R.string.tripRideGone, line, clockTime(context, leg.start, zoneAt(leg.from.lngLat)), leg.from.name.forDisplay(60))
        FailureKind.CANCELLED -> stringResource(R.string.tripRideCancelled, line, leg.from.name.forDisplay(60))
        FailureKind.SKIPPED -> stringResource(R.string.tripStopSkipped, line, (if (leg.from.cancelled) leg.from else leg.to).name.forDisplay(60))
        FailureKind.MISSED -> {
            val zone = zoneAt(leg.from.lngLat)
            stringResource(R.string.tripChangeFails, leg.from.name.forDisplay(60), line, clockTime(context, leg.start, zone), clockTime(context, failure.ready ?: leg.start, zone))
        }
    }
}

@Composable
private fun changeText(change: TripChange): String {
    val context = LocalContext.current
    val leg = change.leg
    val line = leg.shownName
    return when (change) {
        is TripChange.Platform -> {
            val platform = platformText(leg.vehicle, change.track, changed = false)
            change.was?.let { stringResource(R.string.tripPlatformChanged, line, platform, platformText(leg.vehicle, it, changed = false)) }
                ?: stringResource(R.string.tripPlatform, line, platform)
        }
        is TripChange.Departure -> {
            val zone = zoneAt(leg.from.lngLat)
            stringResource(R.string.tripDepartureChanged, line, leg.from.name.forDisplay(60), clockTime(context, change.at, zone), clockTime(context, change.was, zone))
        }
        is TripChange.Arrival -> {
            val zone = zoneAt(leg.to.lngLat)
            stringResource(R.string.tripArrivalChanged, clockTime(context, change.at, zone), clockTime(context, change.was, zone))
        }
    }
}

@Composable
private fun wayOnText(trip: TransitItinerary): String? {
    val context = LocalContext.current
    val first = trip.legs.firstOrNull { it.kind == LegKind.TRANSIT } ?: return null
    return stringResource(
        R.string.tripGoOnWith, first.shownName, clockTime(context, first.start, zoneAt(first.from.lngLat)),
        clockTime(context, trip.end, zoneAt(trip.legs.last().to.lngLat)),
    )
}

/**
 * Above the open connection: what changed since it was found, and how old its times are (web:
 * LiveTrip.tsx). `saved`: it was opened from the saved ones, there are no others beside it.
 */
@Composable
internal fun LiveStatus(found: TransitItinerary, live: LiveTrip, saved: Boolean, now: Long, onSearch: () -> Unit, onRetry: () -> Unit) {
    val rides = live.trip.legs.filter { it.kind == LegKind.TRANSIT }
    if (rides.isEmpty()) return
    val failure = failureOf(live.trip)
    val changes = changesSince(found, live.trip, maxOf(live.at, live.askedAt))
    val colors = MaterialTheme.colorScheme
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag("liveTrip")) {
        val others = @Composable {
            TextButton(onClick = onSearch, modifier = Modifier.testTag("tripSearchAgain"), contentPadding = PaddingValues(0.dp)) {
                Text(stringResource(R.string.tripSearchAgain))
            }
        }
        if (live.trip.end < now && runsToAsk(live.trip, now, live.at).isEmpty()) {
            Text(stringResource(R.string.connectionOver), Modifier.testTag("tripOver"))
            others()
            return@Column
        }
        // read out when something changes, not once a minute for the new time below
        Column(Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
            if (failure != null) {
                Surface(Modifier.fillMaxWidth().padding(vertical = 4.dp).testTag("tripFails"), shape = MaterialTheme.shapes.medium, color = colors.errorContainer) {
                    Row(Modifier.padding(12.dp)) {
                        OwmIcon(R.drawable.ic_warning, null, size = 20.dp, tint = colors.onErrorContainer)
                        Column(Modifier.padding(start = 8.dp)) {
                            Text(failureText(failure), fontWeight = FontWeight.SemiBold, color = colors.onErrorContainer)
                            failure.wayOn?.let { wayOnText(it) }?.let { Text(it, color = colors.onErrorContainer) }
                        }
                    }
                }
            }
            changes.forEach { Text("• ${changeText(it)}", style = MaterialTheme.typography.bodyMedium) }
        }
        if (failure != null || saved) others()
        val context = LocalContext.current
        val time = clockOrDay(context, live.at, now)
        val known = rides.count { it.realTime }
        val text = when {
            live.failed -> R.string.tripStale
            known == rides.size -> R.string.tripLive
            known > 0 -> R.string.tripPartlyLive
            else -> R.string.tripNotLive
        }
        Text(stringResource(text, time), Modifier.testTag("tripAsOf"), style = MaterialTheme.typography.bodySmall, color = if (live.failed) colors.error else colors.onSurfaceVariant)
        if (live.failed) TextButton(onClick = onRetry, contentPadding = PaddingValues(0.dp)) { Text(stringResource(R.string.tryAgain)) }
    }
}
