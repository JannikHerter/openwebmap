package org.openwebmap.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.openwebmap.app.R
import org.openwebmap.app.core.geo.LngLat
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.outing.ApproachMode
import org.openwebmap.app.core.outing.OutingLeg
import org.openwebmap.app.core.outing.OutingPlan
import org.openwebmap.app.core.model.TravelMode
import org.openwebmap.app.core.text.formatDuration

/*
 * An Outing around the selected route (its Tour): how to get to its start and back home, by
 * public transport or by car, with the times of the day (web: outing/OutingCard.tsx, ADR 0019).
 */

@Composable
internal fun OutingCard(vm: AppViewModel, ui: UiState) {
    val outing = ui.outing ?: return
    OutlinedCard(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("outingCard")) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                OwmIcon(R.drawable.ic_mountain, null, size = 18.dp)
                Text(stringResource(R.string.outing), Modifier.weight(1f).padding(start = 6.dp), style = MaterialTheme.typography.titleSmall)
                IconButton(onClick = { vm.setOuting(null) }, Modifier.testTag("outingEnd")) {
                    OwmIcon(R.drawable.ic_close, stringResource(R.string.outingEnd), size = 18.dp)
                }
            }
            // three ways: wrapped on a narrow phone
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (a in ApproachMode.entries) {
                    FilterChip(
                        outing.approach == a,
                        { vm.setOuting(a) },
                        { Text(stringResource(a.label)) },
                        Modifier.testTag("outing-${a.name.lowercase()}"),
                        leadingIcon = { OwmIcon(a.icon, null, size = 16.dp) },
                    )
                }
            }
            val plan = ui.outingPlan
            when (ui.outingStatus) {
                OutingStatus.BUSY -> Status(stringResource(R.string.outingPlanning))
                OutingStatus.NO_START -> Status(stringResource(R.string.outingNoStart), error = true)
                OutingStatus.NO_APPROACH -> Status(stringResource(R.string.outingNoApproach), error = true)
                OutingStatus.NO_RETURN -> Status(stringResource(R.string.outingNoReturn), error = true)
                OutingStatus.FAILED -> Status(stringResource(R.string.outingFailed), error = true)
                OutingStatus.DONE -> if (plan != null) {
                    if (outing.approach == ApproachMode.PARK_RIDE && plan.parking == null) Status(stringResource(R.string.outingParkRideNone))
                    if (ui.route?.mode == TravelMode.BIKE && outing.approach != ApproachMode.CAR) Status(stringResource(R.string.transitBikeNote))
                    val start = ui.outingStart
                    Timeline(vm, plan, outing.approach, ui.route, start?.lngLat, if (start?.isMyLocation == true) stringResource(R.string.outingYourLocation) else start?.name)
                }
                OutingStatus.IDLE -> Unit
            }
        }
    }
}

private val ApproachMode.label: Int
    get() = when (this) {
        ApproachMode.TRANSIT -> R.string.outingByTransit
        ApproachMode.CAR -> R.string.outingByCar
        ApproachMode.PARK_RIDE -> R.string.outingByParkRide
    }

private val ApproachMode.icon: Int
    get() = when (this) {
        ApproachMode.TRANSIT -> R.drawable.ic_train
        ApproachMode.CAR -> R.drawable.ic_car
        ApproachMode.PARK_RIDE -> R.drawable.ic_car
    }

@Composable
private fun Status(text: String, error: Boolean = false) = Text(
    text,
    Modifier.testTag("outingStatus"),
    style = MaterialTheme.typography.bodyMedium,
    color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
)

@Composable
private fun Muted(text: String) = Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)

/** One step of the day: its time on the left, what happens on the right. */
@Composable
private fun Step(time: String, title: String, tag: String, content: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth().testTag(tag)) {
        Text(time, Modifier.width(52.dp), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
            content()
        }
    }
}

/**
 * One way between home and the Tour in the order it goes: there, the drive and the walk from
 * the car (or public transport); back, the walk or public transport to the car, then the drive.
 */
@Composable
private fun LegLine(vm: AppViewModel, leg: OutingLeg, back: Boolean) {
    val drive: @Composable () -> Unit = { leg.drive?.let { Part(R.drawable.ic_car, formatDuration(it.timeS, vm.strings)) } }
    // (ridden on a bike Tour)
    val walk: @Composable () -> Unit = { leg.walk?.let { Part(if (it.mode == TravelMode.BIKE) R.drawable.ic_bike else R.drawable.ic_walk, formatDuration(it.timeS, vm.strings)) } }
    val transit: @Composable () -> Unit = { leg.itinerary?.let { LegChips(it) } }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp), itemVerticalAlignment = Alignment.CenterVertically) {
        for (part in if (back) listOf(transit, walk, drive) else listOf(drive, walk, transit)) part()
    }
}

@Composable
private fun Part(icon: Int, text: String) = Row(verticalAlignment = Alignment.CenterVertically) {
    OwmIcon(icon, null, size = 14.dp)
    Text(text, Modifier.padding(start = 4.dp), style = MaterialTheme.typography.bodyMedium)
}

/** The Outing's timeline: Approach, Tour, Return, the last Return home and the whole day. */
@Composable
private fun Timeline(vm: AppViewModel, plan: OutingPlan, approach: ApproachMode, tour: Route?, home: LngLat?, fromName: String?) {
    val context = LocalContext.current
    // each on the clock of its place: at home, where the Tour starts, where it ends
    fun time(ms: Long, at: LngLat?) = at?.let { localClock(context, ms, zoneAt(it)) } ?: clockTime(context, ms)
    val tourStart = tour?.shape?.firstOrNull() ?: home
    val tourEnd = tour?.shape?.lastOrNull() ?: home
    val duration = { s: Double -> formatDuration(s, vm.strings) }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Step(time(plan.approach.start, home), stringResource(R.string.outingApproach), "outingApproach") {
            fromName?.let { Muted(stringResource(R.string.outingFromPlace, it)) }
            LegLine(vm, plan.approach, back = false)
            if (plan.parking != null) Muted(stringResource(R.string.outingParkAt, plan.parking.name))
            else if (approach == ApproachMode.CAR) Muted(stringResource(R.string.outingParkNearStart))
        }
        Step(time(plan.tourStart, tourStart), stringResource(R.string.outingTour), "outingTour") {
            Text(
                stringResource(if (plan.tourDin) R.string.outingTourDin else R.string.outingTourTime, duration(plan.tourS)),
                style = MaterialTheme.typography.bodyMedium,
            )
            Muted(stringResource(R.string.outingTourEnds, time(plan.tourEnd, tourEnd)))
        }
        val ret = plan.ret
        Step(ret?.let { time(it.start, tourEnd) } ?: "–", stringResource(R.string.outingReturn), "outingReturn") {
            if (ret != null) {
                LegLine(vm, ret, back = true)
                Muted(stringResource(R.string.outingHomeAt, time(ret.end, home)))
            } else {
                Text(stringResource(R.string.outingNoReturn), style = MaterialTheme.typography.bodyMedium)
            }
            plan.lastReturn?.let {
                Muted(stringResource(if (approach == ApproachMode.CAR || plan.parking != null) R.string.outingLastToCar else R.string.outingLastReturn, time(it.start, tourEnd)))
            }
        }
        if (plan.late) {
            Row(Modifier.testTag("outingLate"), verticalAlignment = Alignment.Top) {
                OwmIcon(R.drawable.ic_warning, null, size = 16.dp, tint = MaterialTheme.colorScheme.error)
                Text(stringResource(R.string.outingLate), Modifier.padding(start = 8.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
            }
        }
        if (ret != null) {
            HorizontalDivider()
            Text(
                stringResource(R.string.outingTotal, duration((ret.end - plan.approach.start) / 1000.0)),
                Modifier.testTag("outingTotal"),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
            )
        }
    }
}
