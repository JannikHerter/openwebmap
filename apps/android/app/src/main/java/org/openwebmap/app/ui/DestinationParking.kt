package org.openwebmap.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import kotlinx.coroutines.CancellationException
import org.openwebmap.app.R
import org.openwebmap.app.core.api.PARKING_SOURCES
import org.openwebmap.app.core.api.ParkWalk
import org.openwebmap.app.core.api.ParkingApproach
import org.openwebmap.app.core.api.parkingApproach
import org.openwebmap.app.core.api.tooManyRequests
import org.openwebmap.app.core.geo.zoneAt
import org.openwebmap.app.core.model.Onward
import org.openwebmap.app.core.model.Place
import org.openwebmap.app.core.model.Route
import org.openwebmap.app.core.model.RouteOptions
import org.openwebmap.app.core.model.Vehicle
import org.openwebmap.app.core.nav.NavState
import org.openwebmap.app.core.text.formatDuration
import java.time.Instant
import java.time.format.DateTimeFormatter
import kotlin.math.roundToInt

/** One request per opening, disposed as soon as the car moves (web: DestinationParking.tsx). */
@Composable
internal fun DestinationParking(
    vm: AppViewModel, route: Route, to: Place, options: RouteOptions, server: String,
    stayS: Int = 0, arriveBy: Long? = null, drive: NavState? = null,
) {
    if (route.costing != "auto" || options.vehicle != Vehicle.CAR) return
    val onward = to.onward
    if (onward != null) {
        if (drive == null) {
            Column(Modifier.padding(horizontal = 16.dp)) {
                Text(stringResource(R.string.parkOnward, formatDuration(onward.walkS, vm.strings), onward.destination.name))
                TextButton({ vm.planParking(onward.destination, -onward.walkS, null) }, Modifier.testTag("parkDirect")) {
                    Text(stringResource(R.string.parkDirect))
                }
            }
        } else if (drive.arrived) {
            Button(vm::walkFromParking, Modifier.testTag("parkWalk")) { Text(stringResource(R.string.walk)) }
        }
        return
    }
    if (to.category == "amenity=parking") return
    var request by remember(IdentityKey(route.shape), to, options, server) { mutableStateOf<ParkingApproach?>(null) }
    if (drive == null) {
        OutlinedButton({ request = parkingApproach(route, stayS, arriveBy) }, Modifier.padding(horizontal = 16.dp).testTag("parkNear")) {
            OwmIcon(R.drawable.ic_parking, null)
            Text(stringResource(R.string.parkNear), Modifier.padding(start = 8.dp))
        }
    } else {
        FilledTonalIconButton({ drive.fix?.let { request = ParkingApproach(it.lngLat) } }, Modifier.testTag("parkNear")) {
            OwmIcon(R.drawable.ic_parking, stringResource(R.string.parkNear))
        }
    }
    val trip = request ?: return
    Dialog(onDismissRequest = { request = null }) {
        var rows by remember { mutableStateOf<List<ParkWalk>?>(null) }
        var status by remember { mutableStateOf(R.string.loading) }
        LaunchedEffect(trip) {
            try {
                rows = vm.findParking(trip, to, options, server)
                status = R.string.parkNone
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                status = if (e.tooManyRequests) R.string.tooManyRequests else R.string.searchError
            }
        }
        Surface(shape = MaterialTheme.shapes.extraLarge) {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.parkNear), Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    TextButton({ request = null }) { Text(stringResource(R.string.close)) }
                }
                Text(stringResource(R.string.parkCheck), style = MaterialTheme.typography.bodySmall)
                if (rows.isNullOrEmpty()) Text(stringResource(status))
                rows?.forEachIndexed { index, row ->
                    HorizontalDivider()
                    ParkingOffer(vm, row)
                    Button({
                        request = null
                        vm.planParking(row.park.place.copy(onward = Onward(to, row.walkS)), row.walkS, drive)
                    }, Modifier.testTag("parkDrive-$index")) { Text(stringResource(R.string.parkDrive)) }
                }
            }
        }
    }
}

@Composable
private fun ParkingOffer(vm: AppViewModel, row: ParkWalk) {
    val (place, site, height) = row.park
    val tags = place.tags
    val fee = when {
        "fee:conditional" in tags || "charge:conditional" in tags -> null
        "charge" in tags -> tags["charge"]
        tags["fee"] == "yes" -> stringResource(R.string.parkPaid)
        tags["fee"] == "no" -> stringResource(R.string.fareFree)
        else -> null
    }
    Text(place.name, style = MaterialTheme.typography.titleMedium)
    fun duration(seconds: Double) = formatDuration(seconds, vm.strings)
    fun minutes(seconds: Double) = maxOf(1, (seconds / 60).roundToInt())
    val total = 60.0 * (minutes(row.driveS) + minutes(row.walkS))
    Text(stringResource(R.string.parkTotal, duration(total), duration(row.driveS), duration(row.walkS)))
    Text(listOfNotNull(fee ?: stringResource(R.string.parkFeeUnknown), tags["opening_hours"] ?: stringResource(R.string.parkHoursUnknown),
        height?.let { "↕ $it m" }).joinToString(" · "))
    val free = when {
        site?.open == false -> stringResource(R.string.closedNow)
        site?.full == true || site?.free == 0 -> stringResource(R.string.parkingFull)
        site?.free == null -> stringResource(R.string.surfaceUnknown)
        site.free == 1 -> stringResource(R.string.parkingFreeOne)
        else -> stringResource(R.string.parkingFree, site.free.toString())
    }
    Text("${stringResource(R.string.parkingLive)} · $free")
    row.usual?.let {
        val time = Instant.ofEpochMilli(row.at).atZone(zoneAt(place.lngLat)).format(DateTimeFormatter.ofPattern("HH:mm"))
        Text(stringResource(R.string.parkingUsualAt, time, "$it%"))
    }
    if (site != null) Text(licensed(listOfNotNull(site.publisher, PARKING_SOURCES[site.source] ?: site.source).joinToString(", ")), style = MaterialTheme.typography.bodySmall)
}
