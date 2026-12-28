package org.openwebmap.app.ui

import android.content.Context
import android.text.format.DateUtils
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.openwebmap.app.R
import org.openwebmap.app.core.api.SavedConnection
import org.openwebmap.app.core.api.TransitItinerary
import org.openwebmap.app.core.api.keyOf
import org.openwebmap.app.core.api.unkept
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.text.MAX_PIN_NAME
import org.openwebmap.app.core.text.pinnedTrip
import java.time.Instant
import java.time.ZoneId
import java.util.Formatter
import java.util.Locale

/* Saved connections, "the train on Friday at 9:12" (web: transit/SavedConnections.tsx, SaveConnection.tsx). */

private const val DAY = DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_ALL

/** The time on the phone's clock, with its day if that isn't today. */
internal fun clockOrDay(context: Context, at: Long, now: Long): String {
    fun day(ms: Long) = Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()).toLocalDate()
    return if (day(at) == day(now)) clockTime(context, at) else DateUtils.formatDateTime(context, at, DAY or DateUtils.FORMAT_SHOW_TIME)
}

/** "Fri, 20 Nov, 18:50 – 19:26": always with its day, on the clocks of its stations. */
internal fun daySpan(context: Context, trip: TransitItinerary, withEnd: Boolean = true): String {
    val from = zoneAt(trip.legs.first().from.lngLat)
    val day = DateUtils.formatDateRange(context, Formatter(StringBuilder(), Locale.getDefault()), trip.start, trip.start, DAY, from.id)
    return "$day, ${clockSpan(context, trip.start, from, trip.end.takeIf { withEnd }, zoneAt(trip.legs.last().to.lngLat), now = trip.start)}"
}

/** What a saved connection is called: the user's name for it, else where it goes. */
internal fun connectionTitle(c: SavedConnection): String = c.name ?: pinnedTrip(c.query)?.stops?.last()?.name.orEmpty()

/** Among the saved places: a tap opens exactly these trains. */
@Composable
fun SavedConnectionRow(vm: AppViewModel, c: SavedConnection) {
    val stops = remember(c.query) { pinnedTrip(c.query)?.stops } ?: return
    val trip = remember(c) { unkept(c.latest) }
    val context = LocalContext.current
    val title = connectionTitle(c)
    var naming by rememberSaveable { mutableStateOf(false) }
    PlaceRow(
        Place(id = "connection", name = title, lngLat = LngLat(0.0, 0.0)),
        R.drawable.ic_calendar,
        onClick = { vm.openConnection(c) },
        testTag = "connection-$title",
        action = {
            Row {
                IconButton(onClick = { naming = true }) { OwmIcon(R.drawable.ic_edit, stringResource(R.string.offlineRename, title)) }
                IconButton(onClick = { vm.removeConnection(c.key) }) { OwmIcon(R.drawable.ic_trash, stringResource(R.string.removePlace, title)) }
            }
        },
        extra = {
            val colors = MaterialTheme.colorScheme
            val fails = if (trip.legs.any { it.gone }) R.string.connectionGone else if (trip.cancelled) R.string.cancelled else null
            Text(
                listOfNotNull(
                    daySpan(context, trip),
                    fails?.let { stringResource(it) },
                    stringResource(R.string.connectionPast).takeIf { c.isOver(vm.now()) },
                ).joinToString(" · "),
                style = MaterialTheme.typography.bodyMedium,
                color = if (fails != null) colors.error else colors.onSurfaceVariant,
            )
            val way = listOfNotNull(stops.first()?.name ?: stringResource(R.string.myLocation), stops.last()?.name.takeIf { c.name != null }).joinToString(" – ")
            Text(
                (listOf(way) + trip.legs.mapNotNull { leg -> leg.line.takeIf { leg.run != null } }).joinToString(" · "),
                style = MaterialTheme.typography.bodyMedium,
                color = colors.onSurfaceVariant,
            )
        },
    )
    if (naming) ConnectionNameDialog(vm, c, onDismiss = { naming = false })
}

@Composable
private fun ConnectionNameDialog(vm: AppViewModel, c: SavedConnection, onDismiss: () -> Unit) = NameDialog(
    title = stringResource(R.string.nameConnection),
    initial = c.name.orEmpty(),
    max = MAX_PIN_NAME,
    canBeEmpty = true,
    onDismiss = onDismiss,
) {
    onDismiss()
    vm.nameConnection(c.key, it)
}

/** Keeps exactly the connection that is open: its day and trains, not the way in general. */
@Composable
internal fun SaveConnectionButtons(vm: AppViewModel, found: TransitItinerary, hasStops: Boolean) {
    if (found.legs.none { it.run != null } || vm.tripPin() == null) return
    if (hasStops) {
        Text(stringResource(R.string.connectionWithStops), Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodyMedium)
        return
    }
    val places by vm.places.collectAsStateWithLifecycle()
    val key = remember(found) { keyOf(found) }
    val own = places.connections.firstOrNull { it.key == key }
    var naming by rememberSaveable { mutableStateOf(false) }
    FlowRow(Modifier.padding(horizontal = 8.dp)) {
        TextButton(onClick = { if (own != null) vm.removeConnection(key) else vm.saveConnection(found) }, Modifier.testTag("saveConnection")) {
            OwmIcon(R.drawable.ic_calendar, null, size = 16.dp)
            val text = if (own != null) stringResource(R.string.unsaveConnection)
            else "${stringResource(R.string.saveConnection)} (${daySpan(LocalContext.current, found, withEnd = false)})"
            Text(text, Modifier.padding(start = 6.dp))
        }
        if (own != null) {
            TextButton(onClick = { naming = true }, Modifier.testTag("nameConnection")) {
                OwmIcon(R.drawable.ic_edit, null, size = 16.dp)
                Text(stringResource(R.string.nameConnection), Modifier.padding(start = 6.dp))
            }
        }
    }
    if (naming && own != null) ConnectionNameDialog(vm, own, onDismiss = { naming = false })
}
