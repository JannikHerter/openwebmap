package org.openwebmap.app.ui

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import org.openwebmap.app.R
import org.openwebmap.app.core.api.Chances
import org.openwebmap.app.core.api.FollowedTrip
import org.openwebmap.app.core.api.LegKind
import org.openwebmap.app.core.api.Lost
import org.openwebmap.app.core.api.Ride
import org.openwebmap.app.core.api.Said
import org.openwebmap.app.core.api.TransitItinerary
import org.openwebmap.app.core.api.TransitLeg
import org.openwebmap.app.core.api.TripMoment
import org.openwebmap.app.core.api.TripStep
import org.openwebmap.app.core.api.deutschlandticketCovers
import org.openwebmap.app.core.api.failureOf
import org.openwebmap.app.core.api.itineraryFare
import org.openwebmap.app.core.api.ridesOf
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.text.formatDuration
import org.openwebmap.app.nav.TripService
import java.time.ZoneId
import kotlin.math.roundToInt

/**
 * Somebody's trip while it runs: the next step in large, then when they are there, and another way
 * only when they need one (web: transit/Following.tsx).
 */
@Composable
internal fun FollowingPanel(vm: AppViewModel, regionalOnly: Boolean) {
    val following by vm.following.collectAsStateWithLifecycle()
    var now by remember { mutableLongStateOf(vm.now()) }
    LaunchedEffect(following) {
        while (true) {
            now = vm.now()
            delay(5_000)
        }
    }
    val context = LocalContext.current
    Column(Modifier.verticalScroll(rememberScrollState()).testTag("followingPanel")) {
        PanelHeader(stringResource(R.string.followTitle), onBack = { vm.back() })
        val trip = following
        if (trip == null) {
            StatusRow(stringResource(R.string.followOver))
            return@Column
        }
        val shown = trip.shown
        val moment = trip.at(now)
        val answer = trip.answer
        // (above what they were told before when that doesn't work any more)
        if (moment.lost != null) OtherWay(vm, moment, now)
        if (!moment.stuck) StepCard(moment, shown, now)
        if (moment.lost == null && moment.way != null) OtherWay(vm, moment, now)
        if (!moment.stuck) There(shown, answer?.ownChances, now, Modifier.padding(horizontal = 16.dp))
        FlowRow(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val step = moment.step
            val maybeOn = moment.maybeOn
            if (maybeOn != null) {
                OutlinedButton(onClick = { vm.sayAboutRide(Said(maybeOn.index, aboard = true)) }, Modifier.testTag("followOn")) { Text(stringResource(R.string.followOn, maybeOn.name.forDisplay(40))) }
            } else if (step is TripStep.Alight && !moment.stuck) {
                OutlinedButton(onClick = { vm.sayAboutRide(Said(step.ride.index, aboard = false)) }, Modifier.testTag("followNotOn")) { Text(stringResource(R.string.followNotOn)) }
            }
            OutlinedButton(onClick = vm::endFollowing, Modifier.testTag("followEnd")) { Text(stringResource(R.string.followEnd)) }
        }
        if (!TripService.canAlert(context)) {
            Text(stringResource(R.string.followSilent), Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("followSilent"))
            TextButton(
                onClick = {
                    runCatching {
                        context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
                    }
                },
                Modifier.padding(horizontal = 4.dp),
            ) { Text(stringResource(R.string.openAppSettings)) }
        }
        staleText(context, trip, now)?.let {
            Text(
                it,
                Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("followOld"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        val localTicket = remember(shown, regionalOnly) { regionalOnly && deutschlandticketCovers(itineraryFare(shown)) }
        TripLegs(vm, shown, found = shown, failure = failureOf(shown), localTicket)
        TransitAttribution()
    }
}

/** How old the times are, where they aren't of now. */
internal fun staleText(context: Context, trip: FollowedTrip, now: Long): String? {
    val answer = trip.answer
    val since = answer?.takeIf { it.rides != null }?.let { it.since ?: it.at.takeIf { trip.failed } }
    return when {
        since != null -> context.getString(if (trip.failed) R.string.followStale else R.string.followHeld, dayTime(context, since, ZoneId.systemDefault(), now))
        trip.failed || (answer != null && answer.rides == null) -> context.getString(R.string.followTimetable)
        else -> null
    }
}

@Composable
private fun StepCard(moment: TripMoment, trip: TransitItinerary, now: Long) {
    val context = LocalContext.current
    Surface(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag("followStep"),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.primaryContainer,
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            when (val step = moment.step) {
                TripStep.Walk -> Text(stringResource(R.string.followWalk), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
                is TripStep.Board -> {
                    Told {
                        LineTo(stringResource(R.string.followTake), step.ride)
                        Where(step.ride.on.from.name)
                    }
                    When(step.ride.on, off = false, now, large = true)
                }
                is TripStep.Alight -> {
                    GetOff(step.ride, now)
                    // (one that will be missed is said below)
                    step.next?.takeIf { it != moment.lost }?.let {
                        LineTo(stringResource(R.string.followThen), it, Modifier.padding(top = 8.dp))
                        When(it.on, off = false, now, large = false)
                    }
                }
            }
            val first = trip.legs.first()
            if (first.kind != LegKind.TRANSIT && now < first.start) {
                Text(stringResource(R.string.followLeave, dayTime(context, first.start, zoneAt(first.from.lngLat), now)), Modifier.padding(top = 8.dp), style = MaterialTheme.typography.titleMedium)
            }
        }
    }
}

@Composable
private fun GetOff(ride: Ride, now: Long) {
    Told {
        Text(stringResource(R.string.followGetOff), style = MaterialTheme.typography.titleMedium)
        Where(ride.off.to.name)
    }
    When(ride.off, off = true, now, large = true)
}

/** What to do and where, read out in one when it changes (not with the minutes, which do all the time). */
@Composable
private fun Told(what: @Composable () -> Unit) {
    Column(Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }, verticalArrangement = Arrangement.spacedBy(4.dp)) { what() }
}

/** The stop to go to or to get off at. */
@Composable
private fun Where(name: String) {
    Text(
        name.forDisplay(80),
        style = MaterialTheme.typography.headlineSmall,
        fontWeight = FontWeight.Bold,
    )
}

@Composable
private fun LineTo(what: String, ride: Ride, modifier: Modifier = Modifier) {
    val leg = ride.on
    FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
        Text(what, style = MaterialTheme.typography.titleMedium)
        LineBadge(leg.vehicle, leg.line, leg.color, leg.textColor)
        leg.headsign?.let { Text(it.forDisplay(60), style = MaterialTheme.typography.titleMedium) }
    }
}

/** "10:31 +4 min · Platform 7 · in 12 min" */
@Composable
private fun When(leg: TransitLeg, off: Boolean, now: Long, large: Boolean) {
    val stop = if (off) leg.to else leg.from
    val at = if (off) leg.end else leg.start
    val min = ((at - now) / 60_000.0).roundToInt()
    val style = if (large) MaterialTheme.typography.titleLarge else MaterialTheme.typography.titleMedium
    FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), itemVerticalAlignment = Alignment.CenterVertically) {
        Text(dayTime(LocalContext.current, at, zoneAt(stop.lngLat), now), style = style, fontWeight = FontWeight.SemiBold)
        delayText(if (off) leg.arrivalDelayMin else leg.departureDelayMin)?.let { Text(it, style = style, color = MaterialTheme.colorScheme.error) }
        stop.track?.let { Text(platformText(leg.vehicle, it, stop.trackChanged), style = style, color = if (stop.trackChanged) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface) }
        if (min < 60) Text(if (min > 0) stringResource(R.string.followInMinutes, min.toString()) else stringResource(R.string.followNow), style = style)
    }
}

/** What went wrong, and the way to take instead. */
@Composable
private fun OtherWay(vm: AppViewModel, moment: TripMoment, now: Long) {
    val way = moment.way
    val lost = moment.lost
    val line = lost?.name.orEmpty().forDisplay(40)
    Surface(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("followWay"),
        shape = MaterialTheme.shapes.medium,
        border = BorderStroke(2.dp, MaterialTheme.colorScheme.tertiary),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                when (moment.why) {
                    Lost.MISSED -> stringResource(R.string.followMissed, line)
                    Lost.CANCELLED -> stringResource(R.string.followCancelled, line)
                    Lost.SKIPS -> stringResource(R.string.followSkips, line, lost?.off?.to?.name.orEmpty().forDisplay(60))
                    Lost.WILL_MISS -> stringResource(R.string.followMissing, line, lost?.on?.from?.name.orEmpty().forDisplay(60))
                    null -> stringResource(R.string.followBetter)
                },
                Modifier.semantics {
                    heading()
                    liveRegion = LiveRegionMode.Assertive
                },
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            if (moment.walkFirst) WalkThere(vm, moment, now)
            if (way != null) {
                // (where to get off, for who sits in its first vehicle, and what to take then)
                val aboard = ridesOf(way).firstOrNull()?.takeIf { moment.aboard }
                if (aboard != null && aboard.off.end > now - 60_000) GetOff(aboard, now)
                val legs = if (aboard == null) way.legs else way.legs.drop(way.legs.indexOf(aboard.off) + 1)
                val walkS = legs.sumOf { it.durationS }
                if (legs.any { it.kind == LegKind.TRANSIT }) {
                    TripRides(way.copy(legs = legs), now = now)
                } else if (walkS > 0) {
                    Text(stringResource(R.string.walkFor, formatDuration(walkS, vm.strings)), style = MaterialTheme.typography.titleMedium)
                }
                BookingNote(legs)
                There(way, way.chances, now)
                if (way.legs.any { it.stepsUnchecked }) {
                    Text(stringResource(R.string.walkStepsUnchecked), Modifier.testTag("followSteps"), color = MaterialTheme.colorScheme.error)
                }
                Button(onClick = { vm.takeWay(way) }, Modifier.testTag("followTakeWay")) { Text(stringResource(R.string.followTakeWay)) }
            } else if (moment.none) {
                Text(stringResource(R.string.followNone), Modifier.padding(top = 6.dp))
            }
            if (!moment.walkFirst) WalkThere(vm, moment, now)
        }
    }
}

/** "Walk 20 min · There at 9:19" */
@Composable
private fun WalkThere(vm: AppViewModel, moment: TripMoment, now: Long) {
    val walk = moment.walk ?: return
    Text(
        listOf(
            stringResource(R.string.walkFor, formatDuration(walk.durationS, vm.strings)),
            stringResource(R.string.followThere, dayTime(LocalContext.current, walk.end, zoneAt(walk.legs.last().to.lngLat), now)),
        ).joinToString(" · "),
        Modifier.padding(vertical = 6.dp).testTag("followWalk"),
        style = MaterialTheme.typography.titleMedium,
    )
}

/** "There at 13:20 · 95% sure by 13:50" */
@Composable
private fun There(trip: TransitItinerary, chances: Chances?, now: Long, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val zone = zoneAt(trip.legs.last().to.lngLat)
    Text(
        listOfNotNull(
            stringResource(R.string.followThere, dayTime(context, trip.end, zone, now)),
            chances?.sure?.let { stringResource(if (chances.guessed) R.string.chancesGuess else R.string.chancesSure, clockSpan(context, it, zone, now = trip.end)) },
        ).joinToString(" · "),
        modifier.padding(vertical = 8.dp).testTag("followThere"),
        style = MaterialTheme.typography.titleMedium,
    )
}
