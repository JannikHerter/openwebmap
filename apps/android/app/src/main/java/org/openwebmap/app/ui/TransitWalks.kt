package org.openwebmap.app.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import org.openwebmap.app.R
import org.openwebmap.app.core.api.FailureKind
import org.openwebmap.app.core.api.TransitItinerary
import org.openwebmap.app.core.api.TransitLeg
import org.openwebmap.app.core.api.TripFailure
import org.openwebmap.app.core.api.mappedWay
import org.openwebmap.app.core.api.rideToCatch
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.nav.RouteStatus
import java.util.Locale

/** Shorter than this, it isn't worth saying that the map ends before the stop. */
private const val REST_M = 30

/** "From platform 3 to platform 7", where the timetable knows both and they aren't the same. */
@Composable
internal fun platformChange(trip: TransitItinerary, walk: Int): String? {
    val (before, after) = trip.legs.getOrNull(walk - 1) to trip.legs.getOrNull(walk + 1)
    val from = before?.to?.track ?: return null
    val to = after?.from?.track?.takeIf { it != from } ?: return null
    return stringResource(R.string.platformChange, platformText(before.vehicle, from, changed = false), platformText(after.vehicle, to, changed = false))
}

/** Below a walk of the open connection: its turns, and navigation along it (web: transit/WalkLeg.tsx). */
@Composable
internal fun WalkSteps(vm: AppViewModel, ui: UiState, leg: TransitLeg, index: Int) {
    var open by remember { mutableStateOf(false) }
    val row = remember { BringIntoViewRequester() }
    // back from walking it: where one was in the connection
    if (ui.showLeg == index) LaunchedEffect(Unit) {
        row.bringIntoView()
        vm.legShown()
    }
    Column(Modifier.bringIntoViewRequester(row)) {
        DisclosureChip(stringResource(R.string.walkSteps), open, { open = !open }, Modifier.padding(start = 48.dp).testTag("walkSteps-$index"), chevron = true)
        if (open) Steps(vm, ui, leg, index)
    }
}

@Composable
private fun Steps(vm: AppViewModel, ui: UiState, leg: TransitLeg, index: Int) {
    val texts = Modifier.padding(start = 48.dp, end = 16.dp, top = 4.dp, bottom = 4.dp)
    var attempt by remember { mutableIntStateOf(0) }
    // (a delay gives the same walk other times: its line stays)
    val found by produceState(vm.knownWalkSteps(leg), IdentityKey(leg.shape), attempt) {
        value = vm.knownWalkSteps(leg)
        if (value == null) value = vm.loadWalkSteps(leg)
    }
    val result = found ?: return StatusRow(stringResource(R.string.loading), loading = true)
    val route = result.getOrElse {
        Column(texts) {
            Text(stringResource(R.string.walkStepsFailed), style = MaterialTheme.typography.bodyMedium)
            TextButton({ attempt++ }, Modifier.testTag("walkStepsAgain")) { Text(stringResource(R.string.tryAgain)) }
        }
        return
    }
    if (route == null) return Text(stringResource(R.string.walkNoSteps), texts.testTag("walkNoSteps"), style = MaterialTheme.typography.bodyMedium)
    // (a preview of shared vehicles has no connection to come back to)
    if (Panel.RENTALS !in ui.stack) StartWalk(vm, ui, leg, index, route, texts)
    route.maneuvers.forEach { m ->
        val at = route.shape.getOrNull(m.beginShapeIndex)
        ManeuverRow(m, vm.strings, leg = null, mapped = at != null) { at?.let(vm::showWalkStep) }
    }
    val restM = mappedWay(leg).restM
    if (restM > REST_M) Text(
        stringResource(R.string.walkUnmapped, displayDistance(restM, Locale.forLanguageTag(vm.strings.locale))),
        texts.testTag("walkUnmapped"), style = MaterialTheme.typography.bodyMedium,
    )
}

@Composable
private fun StartWalk(vm: AppViewModel, ui: UiState, leg: TransitLeg, index: Int, route: Route, modifier: Modifier) {
    Button({ vm.startWalk(index, route) }, modifier.testTag("startWalk")) {
        OwmIcon(R.drawable.ic_navigation, null, Modifier.padding(end = 8.dp), size = 18.dp)
        Text(stringResource(R.string.walkNavigate))
    }
    val from = ui.from?.takeIf { index == 0 }
    val fromHere = index == 0 && (from == null || from.isMyLocation)
    if (!fromHere) Text(stringResource(R.string.startsFromHere, (from?.name ?: leg.from.name).forDisplay(60)), modifier.testTag("startsFromHereWalk"), style = MaterialTheme.typography.bodySmall)
}

/**
 * In the banner while a walk of a connection is walked: the ride it leads to, as it runs now, and
 * whether they get there in time (web: transit/NextRide.tsx).
 */
@Composable
internal fun NextRide(vm: AppViewModel, walk: WalkedLeg, nav: NavState) {
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(walk.trip.id, owner) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) { vm.followTrip(walk.trip) }
    }
    val now by produceState(vm.now(), nav.progress) {
        while (true) {
            value = vm.now()
            delay(10_000)
        }
    }
    // who got there in time is not late any more while they wait
    val there = remember(walk.trip.id, walk.leg, nav.arrived) { vm.now().takeIf { nav.arrived } }
    // beside the way, or while a new one is asked for, how long it takes from there isn't known
    val progress = nav.progress?.takeIf { it.onRoute && nav.status == RouteStatus.READY && nav.gps == null }
    val at = there ?: progress?.let { now + (it.remainingS * 1000).toLong() }
    val trip = walk.before.transitSearch?.live(walk.trip)?.trip ?: walk.trip
    val ride = rideToCatch(trip, walk.leg, at ?: 0) ?: return
    val leg = ride.leg
    val context = LocalContext.current
    val waitMin = Math.floorDiv(leg.start - now, 60_000L)
    Column(Modifier.padding(top = 8.dp).testTag("nextRide")) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            LineBadge(leg.vehicle, leg.line ?: leg.headsign, leg.color, leg.textColor)
            Text(
                listOfNotNull(
                    clockTime(context, leg.start, zoneAt(leg.from.lngLat)),
                    leg.from.track?.let { platformText(leg.vehicle, it, changed = false) },
                ).joinToString(" · "),
                Modifier.padding(start = 8.dp),
                fontWeight = FontWeight.SemiBold,
            )
        }
        val text = when (ride.why) {
            FailureKind.MISSED -> stringResource(R.string.catchLate, (-ride.spareMin).toString())
            FailureKind.CANCELLED, FailureKind.SKIPPED -> failureText(TripFailure(0, leg, ride.why))
            null -> when {
                at == null -> null
                nav.arrived -> if (waitMin >= 0) stringResource(R.string.inMinutes, waitMin.toString()) else null
                ride.spareMin > 0 -> stringResource(R.string.catchSpare, ride.spareMin.toString())
                else -> stringResource(R.string.catchTight)
            }
        }
        // (the minutes aren't read out each time they change, that they are too late is)
        val spoken = if (ride.why == null) Modifier else Modifier.semantics { liveRegion = LiveRegionMode.Polite }
        Column(spoken) {
            listOfNotNull(text, ride.wayOn?.let { wayOnText(it) }).forEach {
                Text(it, color = if (ride.why == null) Color.Unspecified else Color(0xFFFDE68A), style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}
