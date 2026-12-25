package org.openwebmap.app.ui

import android.content.Context
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.api.PlannedTime
import org.openwebmap.app.core.api.StopTime
import org.openwebmap.app.core.api.routeTimes
import org.openwebmap.app.core.api.sectionTimes
import org.openwebmap.app.core.api.visitsOf
import org.openwebmap.app.core.api.waits
import org.openwebmap.app.core.geo.isElsewhere
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.MAX_STAY_MIN
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.model.Visit
import org.openwebmap.app.core.text.AppStrings
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.core.text.nextChange
import org.openwebmap.app.core.text.openAt
import org.openwebmap.app.core.text.placeNow
import org.openwebmap.app.core.text.simpleSchedule
import org.openwebmap.app.data.Prefs
import java.time.ZoneId

private val STAYS = listOf(5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 360, 480, 720, MAX_STAY_MIN)

/** What happens at each waypoint of the trip on the screen. */
internal fun UiState.visits(prefs: Prefs): List<Visit?> {
    val electric = !prefs.transit && prefs.mode == TravelMode.CAR && (linkOptions ?: prefs.routing).electric
    return listOf(null) + visitsOf(via, electric) + null
}

/**
 * When the route on the screen is at each waypoint (web: DirectionsPanel.tsx `stopTimes`); null
 * where the router didn't say how long each leg takes, and for an Outing's Tour, which starts
 * when its Approach arrives.
 */
internal fun UiState.stopTimes(prefs: Prefs, now: Long = System.currentTimeMillis()): List<StopTime>? {
    if (prefs.transit) return shownTrip?.sections?.let { sectionTimes(it, visits(prefs), tripTime?.let { at -> PlannedTime(at, arriveBy) }) }
    val route = route?.takeIf { outing == null && activeTrack == null && it.legTimesS.size == via.size + 1 } ?: return null
    // (a walk or ride leaves now, whatever time was chosen for the car)
    val planned = tripTime?.takeIf { route.mode == TravelMode.CAR }?.let { PlannedTime(it, arriveBy) }
    return routeTimes(route, visits(prefs), planned, now)
}

/** Seconds at the stops altogether. */
internal fun List<StopTime>?.stayedS(): Int = this?.let(::waits)?.sum() ?: 0

/** "10:25" on the clock there, with the day when it isn't the one of `day`. */
private fun clock(context: Context, at: Long, zone: ZoneId, day: Long) = clockSpan(context, at, zone, now = day)

/** When a route arrives, with the day when a stay moves it to another one. */
internal fun arrivalClock(context: Context, times: List<StopTime>?, otherwise: Long, zone: ZoneId): String {
    val arrival = times?.lastOrNull()?.arrive ?: otherwise
    return if (times.stayedS() == 0) localClock(context, arrival, zone) else clock(context, arrival, zone, times!!.first().leave)
}

/**
 * When the trip is at its stops, how long it stays there (a tap changes it), and what goes
 * wrong: too late, or the place is closed. A destination has only the warnings (web: StopTimes.tsx).
 */
@Composable
internal fun StopTimes(vm: AppViewModel, ui: UiState, prefs: Prefs) {
    val to = ui.to ?: return
    val context = LocalContext.current
    val visits = ui.visits(prefs)
    val times = if (ui.routeLoad == RouteLoad.READY) ui.stopTimes(prefs) else null
    val day = ui.tripTime?.takeIf { prefs.transit || prefs.mode == TravelMode.CAR } ?: System.currentTimeMillis()
    var editing by rememberSaveable { mutableStateOf<Int?>(null) }
    Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp).testTag("stopTimes")) {
        (ui.via + to).forEachIndexed { i, place ->
            val zone = zoneAt(place.lngLat)
            val time = times?.getOrNull(i + 1)
            if (i < ui.via.size) {
                val summary = summary(visits[i + 1], context, zone, day, vm.strings)
                val label = stringResource(R.string.stopTimesAt, place.name)
                FlowRow(
                    Modifier.fillMaxWidth().testTag("stopTime-$i"),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    itemVerticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("${i + 1}. ${place.name}", style = MaterialTheme.typography.bodyMedium)
                    if (time != null) Text(
                        if (time.leave - time.arrive < 60_000) clock(context, time.arrive, zone, day)
                        else "${clock(context, time.arrive, zone, day)} – ${clock(context, time.leave, zone, time.arrive)}",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    TextButton({ editing = i }, Modifier.testTag("editStop-$i").semantics { contentDescription = "$label: $summary" }) {
                        OwmIcon(R.drawable.ic_clock, null, size = 18.dp)
                        Text(summary, Modifier.padding(start = 6.dp))
                    }
                }
            }
            if (time != null) for (text in problems(place, time, context, zone, day, vm.strings)) {
                Row(Modifier.padding(bottom = 6.dp, end = 8.dp).testTag("stopWarning"), verticalAlignment = Alignment.CenterVertically) {
                    OwmIcon(R.drawable.ic_warning, null, size = 18.dp, tint = MaterialTheme.colorScheme.error)
                    Text(text, Modifier.padding(start = 8.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
                }
            }
        }
    }
    val index = editing ?: return
    val place = ui.via.getOrNull(index)
    if (place == null) editing = null
    else VisitDialog(place, visits[index + 1], times?.getOrNull(index + 1)?.arrive ?: day, vm.strings, onDismiss = { editing = null }) {
        editing = null
        vm.setVisit(index, it)
    }
}

/** "45 min stay · there by 10:30", or the offer to add a stay. */
@Composable
private fun summary(visit: Visit?, context: Context, zone: ZoneId, day: Long, strings: AppStrings): String {
    if (visit == null) return stringResource(R.string.addStay)
    return listOfNotNull(
        visit.stayMin?.let { stringResource(R.string.stayFor, formatDuration(it * 60.0, strings)) },
        visit.leaveAfter?.let { stringResource(R.string.leaveFromTime, clock(context, it, zone, day)) },
        visit.arriveBy?.let { stringResource(R.string.thereByTime, clock(context, it, zone, day)) },
    ).joinToString(" · ")
}

/** Too late for the time to be there by, or the place is closed then (only simple hours: SimpleHours.kt). */
@Composable
private fun problems(place: Place, time: StopTime, context: Context, zone: ZoneId, day: Long, strings: AppStrings): List<String> = buildList {
    time.lateS?.let { add(stringResource(R.string.stopTooLate, place.name, formatDuration(it.toDouble(), strings))) }
    val hours = place.tags["opening_hours"]
    val schedule = remember(hours) { hours?.let(::simpleSchedule) } ?: return@buildList
    val arrival = placeNow(zone, time.arrive)
    val next = nextChange(schedule, arrival)
    if (!openAt(schedule, arrival)) {
        val closed = stringResource(R.string.closedOnArrival, place.name, clock(context, time.arrive, zone, day))
        add(if (next == null) closed else "$closed · ${stringResource(R.string.opensAt, clock(context, next, zone, time.arrive))}")
    } else if (next != null && next < time.leave) {
        add(stringResource(R.string.closesDuringStay, place.name, clock(context, next, zone, time.arrive)))
    }
}

/** Rounded up to the next five minutes. */
private fun rounded(at: Long) = (at + 299_999) / 300_000 * 300_000

/** How long to stay at a stop, and the times there, on the clock of the place. */
@Composable
private fun VisitDialog(place: Place, visit: Visit?, arrive: Long, strings: AppStrings, onDismiss: () -> Unit, onDone: (Visit?) -> Unit) {
    val zone = zoneAt(place.lngLat)
    var stayMin by rememberSaveable { mutableStateOf(visit?.stayMin) }
    var arriveBy by rememberSaveable { mutableStateOf(visit?.arriveBy) }
    var leaveAfter by rememberSaveable { mutableStateOf(visit?.leaveAfter) }
    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag("visitDialog"),
        title = { Text(stringResource(R.string.stopTimesAt, place.name)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (isElsewhere(arrive, zone)) Text(stringResource(R.string.localTimes), style = MaterialTheme.typography.bodySmall)
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.stay), Modifier.weight(1f))
                    var menu by remember { mutableStateOf(false) }
                    val none = stringResource(R.string.noStay)
                    fun name(min: Int?) = if (min == null) none else formatDuration(min * 60.0, strings)
                    Box {
                        DisclosureChip(name(stayMin), menu, onClick = { menu = !menu }, Modifier.testTag("stayChip"), chevron = true)
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            for (min in listOf(null) + (STAYS + listOfNotNull(stayMin)).distinct().sorted()) {
                                DropdownMenuItem({ Text(name(min)) }, onClick = { menu = false; stayMin = min }, Modifier.testTag("stay-${min ?: 0}"))
                            }
                        }
                    }
                }
                TimeRow(stringResource(R.string.beThereBy), arriveBy, zone, "arriveBy", { rounded(arrive) }) { arriveBy = it }
                TimeRow(stringResource(R.string.leaveNotBefore), leaveAfter, zone, "leaveAfter", { rounded(arrive + (stayMin ?: 0) * 60_000L) }) { leaveAfter = it }
                if (place.visit != null) TextButton({ onDone(null) }, Modifier.testTag("removeStopTimes")) { Text(stringResource(R.string.removeStopTimes)) }
            }
        },
        confirmButton = {
            // (the planned time to charge isn't one the driver set, unless they changed it)
            val planned = place.visit?.stayMin == null && stayMin == visit?.stayMin
            TextButton({ onDone(Visit(stayMin.takeUnless { planned }, leaveAfter, arriveBy).takeUnless { it == Visit() }) }, Modifier.testTag("visitDone")) {
                Text(stringResource(R.string.done))
            }
        },
        dismissButton = { TextButton(onDismiss) { Text(stringResource(R.string.cancel)) } },
    )
}

/** A time that may be set: a tick, and then its day and its clock. */
@Composable
private fun TimeRow(label: String, at: Long?, zone: ZoneId, tag: String, initial: () -> Long, onChange: (Long?) -> Unit) {
    val context = LocalContext.current
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(at != null, role = Role.Checkbox) { onChange(if (it) initial() else null) }.testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(checked = at != null, onCheckedChange = null)
        Text(label, Modifier.padding(start = 12.dp))
    }
    if (at != null) FlowRow(Modifier.padding(start = 36.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        DisclosureChip(mediumDate(context, at, zone), open = false, onClick = { pickDate(context, at, zone, onChange) }, Modifier.testTag("$tag-date"), icon = R.drawable.ic_calendar)
        DisclosureChip(clockTime(context, at, zone), open = false, onClick = { pickTime(context, at, zone, onChange) }, Modifier.testTag("$tag-time"), icon = R.drawable.ic_clock)
    }
}
